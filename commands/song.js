import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import ffmpegPath from 'ffmpeg-static';

// ───────────── Config ─────────────
const API_BASE = 'https://api.chamindu.site/api/v1/youtube/mp3';
const API_KEY = process.env.CHAMA_API_KEY || 'chama_api_9c55e3c6d014abbdf65054f9046a920b';
const QUALITY = '320kbps';
const MENU_TTL = 15 * 60 * 1000;
const INFO_FRESH = 3 * 60 * 1000;
const MAX_BYTES = 100 * 1024 * 1024;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

// ───────────── State ─────────────
const pending = new Map();
const handled = new Set();

const trim = (map, max) => {
  while (map.size > max) map.delete(map.keys().next().value);
};

// ───────────── Helpers ─────────────
async function fetchT(url, opts = {}, ms = 60000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error('Request timed out');
    throw e;
  } finally {
    clearTimeout(t);
  }
}

function unwrap(raw) {
  let msg = raw;
  for (let i = 0; i < 6; i++) {
    if (!msg || typeof msg !== 'object') break;
    if (msg.ephemeralMessage?.message) msg = msg.ephemeralMessage.message;
    else if (msg.deviceSentMessage?.message) msg = msg.deviceSentMessage.message;
    else if (msg.viewOnceMessageV2?.message) msg = msg.viewOnceMessageV2.message;
    else break;
  }
  return msg;
}

const getText = (msg) => msg?.conversation || msg?.extendedTextMessage?.text || '';

const normalizeChoice = (s) => String(s || '').replace(/[\uFE0F\u20E3\s]/g, '');

const extractVideoId = (s) => {
  const m = String(s).match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([\w-]{11})/);
  return m ? m[1] : null;
};

const safeName = (s) =>
  String(s || 'song').replace(/[\\/:*?"<>|\n\r]/g, '').trim().slice(0, 100) || 'song';

// ───────────── YouTube search ─────────────
function findVideos(node, out = [], limit = 8) {
  if (!node || typeof node !== 'object' || out.length >= limit) return out;
  if (node.videoRenderer?.videoId) out.push(node.videoRenderer);
  for (const k of Object.keys(node)) {
    if (out.length >= limit) break;
    findVideos(node[k], out, limit);
  }
  return out;
}

async function searchYouTube(query) {
  try {
    const mod = await import('yt-search');
    const yts = mod.default || mod;
    const r = await yts(query);
    const v = (r?.videos || [])[0];
    if (v?.videoId) {
      return {
        videoId: v.videoId,
        title: v.title,
        channel: v.author?.name,
        duration: v.timestamp,
        views: v.views ? `${Number(v.views).toLocaleString('en-US')} views` : ''
      };
    }
  } catch {}

  const res = await fetchT(
    `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgIQAQ%3D%3D`,
    { headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'CONSENT=YES+1' } },
    20000
  );
  if (!res.ok) throw new Error(`YouTube search failed (HTTP ${res.status})`);
  const html = await res.text();
  const m = html.match(/var ytInitialData\s*=\s*(\{.+?\});\s*<\/script>/s);
  if (!m) throw new Error('Could not parse YouTube search results');
  const data = JSON.parse(m[1]);
  const v = findVideos(data).find((x) => x.lengthText);
  if (!v) throw new Error('No results found');
  return {
    videoId: v.videoId,
    title: v.title?.runs?.[0]?.text || 'Unknown title',
    channel: v.ownerText?.runs?.[0]?.text || '',
    duration: v.lengthText?.simpleText || '',
    views: v.viewCountText?.simpleText || ''
  };
}

// ───────────── Download API ─────────────
async function fetchAudioInfo(videoId) {
  const qualities = [...new Set([QUALITY, '192kbps', '128kbps'])];
  let lastErr = 'Unknown API error';

  for (const q of qualities) {
    const url =
      `${API_BASE}?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}` +
      `&quality=${q}&api_key=${API_KEY}`;
    try {
      const res = await fetchT(url, {}, 45000);
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {}

      const d = json?.data;
      if (res.ok && json?.status && d?.download_url) {
        return { title: d.title, thumbnail: d.thumbnail, url: d.download_url };
      }

      const apiMsg =
        json?.message || json?.error || d?.message || d?.error || text.slice(0, 150) || 'no details';
      lastErr = `API error (HTTP ${res.status}, ${q}): ${apiMsg}`;
    } catch (e) {
      lastErr = `API request failed (${q}): ${e?.message || e}`;
    }
  }
  throw new Error(lastErr);
}

async function downloadBuffer(url) {
  const res = await fetchT(
    url,
    {
      headers: {
        'User-Agent': UA,
        Accept: '*/*'
      }
    },
    180000
  );
  if (!res.ok) throw new Error(`Audio download failed (HTTP ${res.status})`);

  const ctype = String(res.headers.get('content-type') || '').toLowerCase();
  if (ctype.includes('text/html')) {
    throw new Error('Download link returned an invalid HTML page instead of audio');
  }

  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_BYTES) throw new Error('Audio file is too large to send');

  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf || buf.length < 2048) throw new Error('Downloaded audio file is empty or corrupt');
  if (buf.length > MAX_BYTES) throw new Error('Audio file is too large to send');

  // Guard against HTML/JSON responses disguised without content-type
  const head = buf.subarray(0, 32).toString('utf8').trim().toLowerCase();
  if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('{')) {
    throw new Error('Invalid audio stream from server');
  }

  return buf;
}

// Uses ffmpeg-static binary so it always works on Render
async function convert(buf, outExt, ffArgs) {
  const bin = ffmpegPath || 'ffmpeg';
  const id = crypto.randomBytes(6).toString('hex');
  const inp = path.join(os.tmpdir(), `song_${id}.in`);
  const out = path.join(os.tmpdir(), `song_${id}.${outExt}`);
  try {
    await fs.writeFile(inp, buf);
    await new Promise((resolve, reject) => {
      const p = spawn(bin, ['-y', '-i', inp, '-vn', ...ffArgs, out], { stdio: 'ignore' });
      p.on('error', reject);
      p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}`))));
    });
    const result = await fs.readFile(out);
    return result.length > 1024 ? result : null;
  } catch (e) {
    console.error('[song] ffmpeg convert error:', e?.message || e);
    return null;
  } finally {
    fs.unlink(inp).catch(() => {});
    fs.unlink(out).catch(() => {});
  }
}

// ───────────── Menu ─────────────
function buildMenu(info) {
  const lines = [`🎵 *SONG DOWNLOADER*`, ``, `📌 *${info.title}*`];
  if (info.channel) lines.push(`👤 ${info.channel}`);
  const meta = [info.duration && `⏱️ ${info.duration}`, info.views && `👁️ ${info.views}`]
    .filter(Boolean)
    .join('   ');
  if (meta) lines.push(meta);
  lines.push(
    ``,
    `━━━━━━━━━━━━━━━━`,
    `*Reply to this message with a number:*`,
    ``,
    `1️⃣  🎧 Audio`,
    `2️⃣  📁 Document`,
    `3️⃣  🎤 Voice Note`,
    `━━━━━━━━━━━━━━━━`,
    `_Menu expires in 15 minutes_`
  );
  return lines.join('\n');
}

// ───────────── Handle 1/2/3 reply ─────────────
async function handleChoice(sock, m, pend, n) {
  const from = m.key.remoteJid;

  if (pend.busy) {
    return sock
      .sendMessage(from, { text: '⏳ Still processing your previous choice. Please wait a moment.' }, { quoted: m })
      .catch(() => {});
  }
  pend.busy = true;
  sock.sendMessage(from, { react: { text: '⏳', key: m.key } }).catch(() => {});

  try {
    let info = pend.info;
    if (!info || Date.now() - pend.infoTs > INFO_FRESH) {
      info = await fetchAudioInfo(pend.videoId);
      pend.info = info;
      pend.infoTs = Date.now();
    }

    const rawBuf = await downloadBuffer(info.url);
    const title = safeName(info.title || pend.title);
    const opt = { quoted: m };

    if (n === 1) {
      // Re-encode to clean standard MP3 so WhatsApp plays it reliably without 0:00 error
      const mp3 = await convert(rawBuf, 'mp3', ['-c:a', 'libmp3lame', '-b:a', '128k', '-ar', '44100']);
      const finalAudio = mp3 || rawBuf;
      const mime = mp3 ? 'audio/mpeg' : 'audio/mp4';
      await sock.sendMessage(
        from,
        { audio: finalAudio, mimetype: mime, fileName: `${title}.mp3`, ptt: false },
        opt
      );
    } else if (n === 2) {
      const mp3 = await convert(rawBuf, 'mp3', ['-c:a', 'libmp3lame', '-b:a', '192k', '-ar', '44100']);
      await sock.sendMessage(
        from,
        mp3
          ? { document: mp3, mimetype: 'audio/mpeg', fileName: `${title}.mp3`, caption: `🎵 ${title}` }
          : { document: rawBuf, mimetype: 'audio/mp4', fileName: `${title}.m4a`, caption: `🎵 ${title}` },
        opt
      );
    } else {
      const opus = await convert(rawBuf, 'ogg', ['-c:a', 'libopus', '-b:a', '64k', '-ac', '1', '-ar', '48000']);
      await sock.sendMessage(
        from,
        opus
          ? { audio: opus, mimetype: 'audio/ogg; codecs=opus', ptt: true }
          : { audio: rawBuf, mimetype: 'audio/mpeg', ptt: true },
        opt
      );
    }

    sock.sendMessage(from, { react: { text: '✅', key: m.key } }).catch(() => {});
  } catch (e) {
    console.error('[song] error:', e);
    sock.sendMessage(from, { react: { text: '❌', key: m.key } }).catch(() => {});
    await sock.sendMessage(from, { text: `❌ Song Error: ${e?.message || e}` }, { quoted: m }).catch(() => {});
  } finally {
    pend.busy = false;
  }
}

async function handleIncoming(sock, m) {
  try {
    if (!m?.message || !m.key?.id || m.key.remoteJid === 'status@broadcast') return;

    const msg = unwrap(m.message);
    const ctxInfo = msg?.extendedTextMessage?.contextInfo;
    const stanzaId = ctxInfo?.stanzaId;
    if (!stanzaId || !pending.has(stanzaId)) return;

    const choice = normalizeChoice(getText(msg));
    if (!/^[123]$/.test(choice)) return;

    const pend = pending.get(stanzaId);
    if (Date.now() - pend.ts > MENU_TTL) {
      pending.delete(stanzaId);
      return;
    }
    if (pend.from !== m.key.remoteJid) return;

    if (handled.has(m.key.id)) return;
    handled.add(m.key.id);
    trim(handled, 500);

    await handleChoice(sock, m, pend, Number(choice));
  } catch (e) {
    console.error('[song] reply handler error:', e);
  }
}

function ensureHook(sock) {
  if (!sock?.ev?.on || sock.__songHooked) return;
  sock.__songHooked = true;
  sock.ev.on('messages.upsert', ({ messages }) => {
    for (const m of messages || []) handleIncoming(sock, m);
  });
}

// ───────────── Command ─────────────
export default {
  name: 'song',
  alias: ['play', 'ytmp3', 'yta'],
  desc: 'Download a song (Audio / Document / Voice Note)',

  onRawMessage: async (sock, m) => {
    ensureHook(sock);
    await handleIncoming(sock, m);
  },

  run: async (sock, m, ctx = {}) => {
    ensureHook(sock);

    const from = ctx.from || m.key.remoteJid;
    const prefix = ctx.prefix || '.';
    const reply = (text) => sock.sendMessage(from, { text }, { quoted: m });

    let args = ctx.args;
    if (!Array.isArray(args)) {
      args = getText(unwrap(m.message)).trim().split(/\s+/).slice(1);
    }
    const query = args.join(' ').trim();

    if (!query) {
      return reply(
        `🎵 *SONG DOWNLOADER*\n\n` +
        `Usage:\n` +
        `• ${prefix}song <song name>\n` +
        `• ${prefix}song <YouTube link>\n\n` +
        `Example: ${prefix}song shape of you`
      );
    }

    sock.sendMessage(from, { react: { text: '🔎', key: m.key } }).catch(() => {});

    try {
      let video;
      let info = null;

      const idFromUrl = extractVideoId(query);
      if (idFromUrl) {
        info = await fetchAudioInfo(idFromUrl);
        video = { videoId: idFromUrl, title: info.title, channel: '', duration: '', views: '' };
      } else {
        video = await searchYouTube(query);
      }

      const thumb = info?.thumbnail || `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`;
      const caption = buildMenu(video);

      let sent;
      try {
        sent = await sock.sendMessage(from, { image: { url: thumb }, caption }, { quoted: m });
      } catch {
        sent = await sock.sendMessage(from, { text: caption }, { quoted: m });
      }

      const menuId = sent?.key?.id;
      if (!menuId) throw new Error('Could not send the menu message');

      pending.set(menuId, {
        videoId: video.videoId,
        title: video.title,
        from,
        ts: Date.now(),
        info,
        infoTs: info ? Date.now() : 0
      });
      trim(pending, 100);

      sock.sendMessage(from, { react: { text: '🎵', key: m.key } }).catch(() => {});
    } catch (e) {
      console.error('[song] run error:', e);
      sock.sendMessage(from, { react: { text: '❌', key: m.key } }).catch(() => {});
      return reply(`❌ Song Error: ${e?.message || e}`);
    }
  }
};
