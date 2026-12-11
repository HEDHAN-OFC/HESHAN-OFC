const API_KEY = 'chama_api_9c55e3c6d014abbdf65054f9046a920b';
const API_ORIGIN = 'https://api.chamindu.site';
const YT_MP3_API = `${API_ORIGIN}/api/v1/youtube/mp3`;
const SESSION_TTL_MS = 15 * 60 * 1000;
const MAX_SESSIONS = 100;

const GLOBAL_SESSIONS = new Map();

function getSongSessions(inst) {
  if (!inst) return GLOBAL_SESSIONS;
  if (!inst._songSessions) inst._songSessions = new Map();
  return inst._songSessions;
}

function unwrapAll(raw) {
  let msg = raw;
  for (let i = 0; i < 6; i++) {
    if (!msg || typeof msg !== 'object') break;
    if (msg.deviceSentMessage?.message) msg = msg.deviceSentMessage.message;
    else if (msg.ephemeralMessage?.message) msg = msg.ephemeralMessage.message;
    else if (msg.viewOnceMessage?.message) msg = msg.viewOnceMessage.message;
    else if (msg.viewOnceMessageV2?.message) msg = msg.viewOnceMessageV2.message;
    else break;
  }
  return msg;
}

function extractVideoId(input) {
  const m = String(input || '').match(
    /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
  );
  return m ? m[1] : null;
}

function sanitizeFilename(name) {
  return (
    String(name || 'audio')
      .replace(/[\\/:*?"<>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || 'audio'
  );
}

async function fetchWithTimeout(url, opts = {}, ms = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function extractYtInitialData(html) {
  const idx = html.indexOf('ytInitialData');
  if (idx === -1) return null;
  const start = html.indexOf('{', idx);
  if (start === -1) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else {
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(html.slice(start, i + 1)); } catch { return null; }
        }
      }
    }
  }
  return null;
}

async function searchYouTube(query) {
  try {
    const apiRes = await fetchWithTimeout(
      `${API_ORIGIN}/api/v1/youtube/search?query=${encodeURIComponent(query)}&api_key=${encodeURIComponent(API_KEY)}`,
      { headers: { 'User-Agent': 'Mozilla/5.0' } },
      15000
    );
    if (apiRes.ok) {
      const j = await apiRes.json().catch(() => null);
      const first = j?.data?.[0] || j?.results?.[0] || j?.result || (Array.isArray(j) ? j[0] : null);
      if (first?.videoId || first?.id) {
        const vid = first.videoId || first.id;
        return {
          videoId: vid,
          url: `https://www.youtube.com/watch?v=${vid}`,
          title: first.title || 'Unknown Title',
          author: first.author || first.channel || 'YouTube',
          duration: first.duration || 'N/A',
          thumbnail: first.thumbnail || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`
        };
      }
    }
  } catch {}

  try {
    const res = await fetchWithTimeout(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9'
        }
      },
      15000
    );
    if (!res.ok) return null;
    const html = await res.text();
    const data = extractYtInitialData(html);
    if (!data) return null;

    const sections = data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
    for (const sec of sections) {
      const items = sec?.itemSectionRenderer?.contents || [];
      for (const item of items) {
        const v = item?.videoRenderer;
        if (!v?.videoId) continue;
        return {
          videoId: v.videoId,
          url: `https://www.youtube.com/watch?v=${v.videoId}`,
          title: v.title?.runs?.[0]?.text || v.title?.simpleText || 'Unknown Title',
          author: v.ownerText?.runs?.[0]?.text || 'YouTube',
          duration: v.lengthText?.simpleText || 'N/A',
          thumbnail: `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`
        };
      }
    }
  } catch (e) {
    console.log('[song] search error:', e.message);
  }
  return null;
}

async function fetchOEmbed(ytUrl) {
  try {
    const res = await fetchWithTimeout(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(ytUrl)}&format=json`,
      {},
      10000
    );
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function normalizeUrl(val) {
  const s = String(val || '').trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('/')) return `${API_ORIGIN}${s}`;
  return null;
}

function isIgnoredUrl(u, key = '') {
  const kl = String(key).toLowerCase();
  return (
    /ytimg\.com|youtube\.com\/watch|youtube\.com\/@|youtube\.com\/channel|youtu\.be\/|\.(jpg|jpeg|png|webp|gif|svg)(\?|$)/i.test(u) ||
    kl.includes('thumb') ||
    kl.includes('image') ||
    kl.includes('avatar') ||
    kl.includes('channel')
  );
}

function findDownloadUrl(obj) {
  if (!obj || typeof obj !== 'object') return null;

  const preferred = [];
  const fallback = [];
  const seen = new Set();

  function walk(node) {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      const kl = k.toLowerCase();
      if (typeof v === 'string') {
        const u = normalizeUrl(v);
        if (!u || isIgnoredUrl(u, kl)) continue;
        if (
          kl.includes('download') ||
          kl.includes('mp3') ||
          kl.includes('audio') ||
          kl.includes('dl') ||
          kl.includes('link') ||
          kl.includes('url') ||
          kl.includes('file') ||
          kl.includes('stream')
        ) {
          preferred.push(u);
        } else {
          fallback.push(u);
        }
      } else if (v && typeof v === 'object') {
        walk(v);
      }
    }
  }

  walk(obj);
  return preferred[0] || fallback[0] || null;
}

async function fetchMp3Audio(ytUrl) {
  const qualities = ['320kbps', '128kbps'];
  let lastDebug = 'No response';

  for (const q of qualities) {
    const endpoint = `${YT_MP3_API}?url=${encodeURIComponent(ytUrl)}&quality=${encodeURIComponent(q)}&api_key=${encodeURIComponent(API_KEY)}`;
    try {
      const res = await fetchWithTimeout(
        endpoint,
        { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json, audio/*, */*' } },
        60000
      );
      const ct = (res.headers.get('content-type') || '').toLowerCase();

      if (res.ok && (ct.includes('audio/') || ct.includes('application/octet-stream'))) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length) return { media: buf, mime: 'audio/mpeg', isUrl: false };
        lastDebug = `HTTP ${res.status} empty audio stream`;
        continue;
      }

      const rawText = await res.text().catch(() => '');
      let json = null;
      try {
        json = JSON.parse(rawText);
      } catch {}

      console.log(`[song] API (${q}) HTTP ${res.status}:`, rawText.slice(0, 500));

      if (!res.ok) {
        lastDebug = `HTTP ${res.status} (${q}): ${json?.error || json?.message || rawText.slice(0, 140)}`;
        continue;
      }

      const dlUrl = findDownloadUrl(json);
      if (dlUrl) {
        return { media: dlUrl, mime: 'audio/mpeg', isUrl: true };
      }

      lastDebug = `No link in response (${q}): ${rawText.slice(0, 160)}`;
    } catch (err) {
      lastDebug = err?.name === 'AbortError' ? `Timeout (${q})` : (err?.message || 'Fetch error');
    }
  }

  throw new Error(lastDebug);
}

export default {
  name: 'song',
  alias: ['play', 'music', 'mp3', 'ytmp3'],
  desc: 'Search and download YouTube songs as Audio, Document, or Voice Note',

  onRawMessage: async (sock, m, inst) => {
    try {
      if (!m?.message || m.key?.remoteJid === 'status@broadcast') return;
      const inner = unwrapAll(m.message);
      const txt = (inner?.conversation || inner?.extendedTextMessage?.text || '').trim();
      if (txt !== '1' && txt !== '2' && txt !== '3') return;

      const stanzaId = inner?.extendedTextMessage?.contextInfo?.stanzaId;
      if (!stanzaId) return;

      const sessions = getSongSessions(inst);
      const session = sessions.get(stanzaId) || GLOBAL_SESSIONS.get(stanzaId);
      if (!session) return;

      if (Date.now() - session.createdAt > SESSION_TTL_MS) {
        sessions.delete(stanzaId);
        GLOBAL_SESSIONS.delete(stanzaId);
        return;
      }

      const from = m.key.remoteJid;
      await sock.sendMessage(from, { react: { text: '⬇️', key: m.key } }).catch(() => {});
      await sock.sendMessage(from, { text: '⏳ *Downloading...*\nPlease wait a moment.' }, { quoted: m }).catch(() => {});

      const result = await fetchMp3Audio(session.url);
      const safeName = sanitizeFilename(session.title);
      const audioSource = result.isUrl ? { url: result.media } : result.media;

      if (txt === '1') {
        await sock.sendMessage(from, { audio: audioSource, mimetype: result.mime, ptt: false }, { quoted: m });
      } else if (txt === '2') {
        await sock.sendMessage(
          from,
          {
            document: audioSource,
            mimetype: result.mime,
            fileName: `${safeName}.mp3`,
            caption: `🎵 *${session.title}*\n👤 ${session.author}`
          },
          { quoted: m }
        );
      } else if (txt === '3') {
        await sock.sendMessage(from, { audio: audioSource, mimetype: result.mime, ptt: true }, { quoted: m });
      }

      await sock.sendMessage(from, { react: { text: '✅', key: m.key } }).catch(() => {});
    } catch (e) {
      console.error(`[${inst?.sessionId}] song reply error:`, e?.message || e);
      await sock.sendMessage(m.key.remoteJid, { react: { text: '❌', key: m.key } }).catch(() => {});
      await sock
        .sendMessage(
          m.key.remoteJid,
          { text: `❌ *Download Failed*\n${e?.message || 'Unable to fetch the audio stream.'}` },
          { quoted: m }
        )
        .catch(() => {});
    }
  },

  run: async (sock, m, ctx) => {
    const query = ctx.text.trim();
    if (!query) {
      return ctx.reply(
        `🎵 *SONG DOWNLOADER*\n` +
        `──────────────────\n` +
        `Please provide a song name or YouTube link.\n\n` +
        `*Example:*\n` +
        `• ${ctx.prefix}song Faded Alan Walker\n` +
        `• ${ctx.prefix}song https://youtu.be/dQw4w9WgXcQ`
      );
    }

    await sock.sendMessage(ctx.from, { react: { text: '🔍', key: m.key } }).catch(() => {});

    try {
      const videoId = extractVideoId(query);
      let ytData = null;

      if (videoId) {
        const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;
        const meta = await fetchOEmbed(ytUrl);
        ytData = {
          videoId,
          url: ytUrl,
          title: meta?.title || 'YouTube Audio',
          author: meta?.author_name || 'YouTube',
          duration: 'N/A',
          thumbnail: meta?.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
        };
      } else {
        ytData = await searchYouTube(query);
        if (!ytData) {
          await sock.sendMessage(ctx.from, { react: { text: '❌', key: m.key } }).catch(() => {});
          return ctx.reply('❌ *No Results Found*\nTry searching with a different song name.');
        }
      }

      const caption =
        `🎵 *SONG DOWNLOADER*\n` +
        `──────────────────\n` +
        `📌 *Title:* ${ytData.title}\n` +
        `👤 *Artist:* ${ytData.author}\n` +
        `⏱️ *Duration:* ${ytData.duration}\n` +
        `──────────────────\n` +
        `*Reply with a number:*\n\n` +
        `1️⃣ ➥ Audio\n` +
        `2️⃣ ➥ Document\n` +
        `3️⃣ ➥ Voice Note\n` +
        `──────────────────\n` +
        `_Reply directly to this message_`;

      let sent = null;
      if (ytData.thumbnail) {
        sent = await sock
          .sendMessage(ctx.from, { image: { url: ytData.thumbnail }, caption }, { quoted: m })
          .catch(() => null);
      }
      if (!sent) {
        sent = await sock.sendMessage(ctx.from, { text: caption }, { quoted: m });
      }

      if (sent?.key?.id) {
        const sessions = getSongSessions(ctx.inst);
        const data = {
          url: ytData.url,
          title: ytData.title,
          author: ytData.author,
          duration: ytData.duration,
          thumbnail: ytData.thumbnail,
          createdAt: Date.now()
        };
        sessions.set(sent.key.id, data);
        GLOBAL_SESSIONS.set(sent.key.id, data);
        if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
      }

      await sock.sendMessage(ctx.from, { react: { text: '🎵', key: m.key } }).catch(() => {});
    } catch (e) {
      console.log('[song] run error:', e);
      await sock.sendMessage(ctx.from, { react: { text: '❌', key: m.key } }).catch(() => {});
      await ctx.reply(`❌ *Search Error*\n${e?.message || 'Unable to process your request.'}`);
    }
  }
};
