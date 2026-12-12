import axios from 'axios';
import yts from 'yt-search';
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import ffmpegPath from 'ffmpeg-static';

const API_KEY = process.env.CHAMA_API_KEY || 'chama_api_9c55e3c6d014abbdf65054f9046a920b';
const FOOTER = '> *ᴩᴏᴡᴇᴇʀᴇᴅ ʙʏ ʜᴇꜱʜᴀɴ ᴏꜰᴄ*';
const SESSION_TTL_MS = 10 * 60 * 1000;
const MAX_SESSIONS = 100;

const pendingByCard = new Map();

function getLiveSock(inst, fallbackSock) {
  return inst?.sock || fallbackSock;
}

function getBotKey(sock, inst) {
  if (inst?.sessionId) return inst.sessionId;
  return String(sock?.user?.id || '').split(':')[0].split('@')[0] || 'default';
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

function extractUrl(payload) {
  if (!payload) return null;
  const list = [
    payload?.data?.download_url,
    payload?.data?.downloadUrl,
    payload?.data?.url,
    payload?.result?.download_url,
    payload?.result?.downloadUrl,
    payload?.result?.url,
    payload?.download_url,
    payload?.url
  ];
  return list.find((u) => typeof u === 'string' && /^https?:\/\//i.test(u)) || null;
}

async function searchSong(query) {
  const clean = String(query || '').trim();
  const ytMatch = clean.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([A-Za-z0-9_-]{11})/i);

  if (ytMatch) {
    const vid = ytMatch[1];
    try {
      const info = await Promise.race([
        yts({ videoId: vid }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 7000))
      ]);
      if (info?.title) {
        return {
          url: `https://www.youtube.com/watch?v=${vid}`,
          title: info.title,
          thumbnail: info.thumbnail || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
          duration: info.timestamp || 'N/A',
          author: info.author?.name || 'YouTube'
        };
      }
    } catch {}
    return {
      url: `https://www.youtube.com/watch?v=${vid}`,
      title: clean,
      thumbnail: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
      duration: 'N/A',
      author: 'YouTube'
    };
  }

  const res = await Promise.race([
    yts(clean),
    new Promise((_, rej) => setTimeout(() => rej(new Error('Search timed out')), 9000))
  ]);
  const v = res?.videos?.[0];
  if (!v?.url) throw new Error('No song results found');

  return {
    url: v.url,
    title: v.title || clean,
    thumbnail: v.thumbnail || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
    duration: v.timestamp || 'N/A',
    author: v.author?.name || 'YouTube'
  };
}

async function fetchSongAudioBuffer(videoUrl) {
  const enc = encodeURIComponent(videoUrl);
  const endpoints = [
    `https://api.chamindu.site/api/v1/youtube/mp3?url=${enc}&quality=320kbps&api_key=${API_KEY}`,
    `https://api.chamindu.site/api/v1/youtube/mp3?url=${enc}&quality=128kbps&api_key=${API_KEY}`,
    `https://api.chamindu.site/api/v1/youtube/download?url=${enc}&quality=320kbps&format=mp3&api_key=${API_KEY}`
  ];

  let dlUrl = null;
  let apiTitle = null;
  let lastErr = 'Could not get audio download link';

  for (const ep of endpoints) {
    try {
      const { data } = await axios.get(ep, {
        timeout: 30000,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
      });
      dlUrl = extractUrl(data);
      if (dlUrl) {
        apiTitle = data?.data?.title || data?.result?.title || null;
        break;
      }
      if (data?.message || data?.error) lastErr = data.message || data.error;
    } catch (e) {
      lastErr = e.response?.data?.message || e.response?.data?.error || e.message;
    }
  }

  if (!dlUrl) throw new Error(lastErr);

  const res = await axios.get(dlUrl, {
    responseType: 'arraybuffer',
    timeout: 90000,
    maxRedirects: 5,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36',
      Accept: '*/*'
    }
  });

  const ctype = String(res.headers?.['content-type'] || '').toLowerCase();
  if (ctype.includes('text/html')) {
    throw new Error('Server returned an invalid HTML page instead of audio');
  }

  const buf = Buffer.from(res.data);
  if (!buf || buf.length < 2048) {
    throw new Error('Downloaded audio file is empty');
  }

  const head = buf.subarray(0, 32).toString('utf8').trim().toLowerCase();
  if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('{')) {
    throw new Error('Invalid audio stream received');
  }

  return { buf, apiTitle };
}

async function convertAudio(buf, ext, args) {
  const bin = ffmpegPath || 'ffmpeg';
  const id = crypto.randomBytes(5).toString('hex');
  const inp = path.join(os.tmpdir(), `s_${id}.in`);
  const out = path.join(os.tmpdir(), `s_${id}.${ext}`);
  try {
    await fs.writeFile(inp, buf);
    await new Promise((resolve, reject) => {
      const p = spawn(bin, ['-y', '-i', inp, '-vn', ...args, out], { stdio: 'ignore' });
      p.on('error', reject);
      p.on('close', (c) => (c === 0 ? resolve() : reject(new Error(`ffmpeg ${c}`))));
    });
    const outBuf = await fs.readFile(out);
    return outBuf.length > 1024 ? outBuf : null;
  } catch (e) {
    console.error('[song] ffmpeg error:', e?.message || e);
    return null;
  } finally {
    fs.unlink(inp).catch(() => {});
    fs.unlink(out).catch(() => {});
  }
}

export default {
  name: 'song',
  alias: ['play', 'mp3', 'ytmp3', 'music'],
  desc: 'Search and download YouTube songs (1: Audio, 2: Document, 3: Voice Note)',

  onRawMessage: async (sock, msg, inst) => {
    try {
      if (!msg?.message || !msg?.key?.remoteJid || msg.key.remoteJid === 'status@broadcast') return;
      const m = unwrapAll(msg.message);
      const choice = (m?.conversation || m?.extendedTextMessage?.text || '')
        .replace(/[\uFE0F\u20E3\s]/g, '');
      if (choice !== '1' && choice !== '2' && choice !== '3') return;

      const stanzaId = m?.extendedTextMessage?.contextInfo?.stanzaId;
      if (!stanzaId) return;

      const chatId = msg.key.remoteJid;
      const cardKey = `${getBotKey(sock, inst)}:${chatId}:${stanzaId}`;
      const item = pendingByCard.get(cardKey);
      if (!item) return;

      if (Date.now() - item.at > SESSION_TTL_MS) {
        pendingByCard.delete(cardKey);
        return;
      }

      if (item.busy) return;
      item.busy = true;

      const liveSock = getLiveSock(inst, sock);
      await liveSock.sendMessage(chatId, { react: { text: '⬇️', key: msg.key } }).catch(() => {});

      try {
        const { buf, apiTitle } = await fetchSongAudioBuffer(item.url);
        const title = apiTitle || item.title || 'HESHAN_OFC_SONG';
        const safeTitle = title.replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 70) || 'HESHAN_OFC_SONG';

        if (choice === '1') {
          const mp3 = await convertAudio(buf, 'mp3', ['-c:a', 'libmp3lame', '-b:a', '128k', '-ar', '44100']);
          await liveSock.sendMessage(
            chatId,
            { audio: mp3 || buf, mimetype: mp3 ? 'audio/mpeg' : 'audio/mp4', ptt: false },
            { quoted: msg }
          );
        } else if (choice === '2') {
          const mp3 = await convertAudio(buf, 'mp3', ['-c:a', 'libmp3lame', '-b:a', '192k', '-ar', '44100']);
          await liveSock.sendMessage(
            chatId,
            {
              document: mp3 || buf,
              mimetype: mp3 ? 'audio/mpeg' : 'audio/mp4',
              fileName: `${safeTitle}.${mp3 ? 'mp3' : 'm4a'}`,
              caption: `🎵 *${title}*\n\n${FOOTER}`
            },
            { quoted: msg }
          );
        } else if (choice === '3') {
          const opus = await convertAudio(buf, 'ogg', ['-c:a', 'libopus', '-b:a', '64k', '-ac', '1', '-ar', '48000']);
          await liveSock.sendMessage(
            chatId,
            {
              audio: opus || buf,
              mimetype: opus ? 'audio/ogg; codecs=opus' : 'audio/mpeg',
              ptt: true
            },
            { quoted: msg }
          );
        }

        await liveSock.sendMessage(chatId, { react: { text: '✅', key: msg.key } }).catch(() => {});
      } finally {
        item.busy = false;
      }
    } catch (err) {
      console.error('[song-reply]', err?.message || err);
      const liveSock = getLiveSock(inst, sock);
      await liveSock.sendMessage(msg.key.remoteJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await liveSock
        .sendMessage(msg.key.remoteJid, { text: `❌ *Song Download Failed:* ${err?.message || 'Error'}\n\n${FOOTER}` }, { quoted: msg })
        .catch(() => {});
    }
  },

  run: async (sock, msg, ctx) => {
    const liveSock = getLiveSock(ctx.inst, sock);
    const query = ctx.text.trim();

    if (!query) {
      return liveSock.sendMessage(
        ctx.from,
        {
          text:
            `🎵 *${ctx.settings.botName} MUSIC DOWNLOADER*\n\n` +
            `Usage: *${ctx.prefix}song <song name or YouTube link>*\n\n` +
            `${FOOTER}`
        },
        { quoted: msg }
      );
    }

    await liveSock.sendMessage(ctx.from, { react: { text: '🎶', key: msg.key } }).catch(() => {});

    try {
      const info = await searchSong(query);
      const cardText =
        `╭━━━〔 🎧 *${ctx.settings.botName} MUSIC* 〕━━━╮\n` +
        `┃\n` +
        `┃ 🎼 *Title:* ${info.title}\n` +
        `┃ 👤 *Channel:* ${info.author}\n` +
        `┃ ⏱️ *Duration:* ${info.duration}\n` +
        `┃ 🎚️ *Quality:* 320kbps HQ\n` +
        `┃\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
        `🔢 *Reply with a number to download:*\n\n` +
        `1️⃣  *Audio File* 🎵 _(MP3)_\n` +
        `2️⃣  *Document File* 📄 _(HQ File)_\n` +
        `3️⃣  *Voice Note* 🎙️ _(PTT)_\n\n` +
        `${FOOTER}`;

      const activeSock = getLiveSock(ctx.inst, liveSock);
      let sentCard = null;
      if (info.thumbnail) {
        try {
          const imgRes = await axios.get(info.thumbnail, { responseType: 'arraybuffer', timeout: 6000 });
          sentCard = await activeSock.sendMessage(
            ctx.from,
            { image: Buffer.from(imgRes.data), caption: cardText },
            { quoted: msg }
          );
        } catch {}
      }

      if (!sentCard) {
        sentCard = await activeSock.sendMessage(ctx.from, { text: cardText }, { quoted: msg });
      }

      const cardId = sentCard?.key?.id;
      if (cardId) {
        pendingByCard.set(`${getBotKey(activeSock, ctx.inst)}:${ctx.from}:${cardId}`, {
          ...info,
          at: Date.now()
        });
        if (pendingByCard.size > MAX_SESSIONS) {
          pendingByCard.delete(pendingByCard.keys().next().value);
        }
      }
    } catch (err) {
      console.error('[song]', err?.message || err);
      const activeSock = getLiveSock(ctx.inst, liveSock);
      await activeSock.sendMessage(ctx.from, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await activeSock
        .sendMessage(ctx.from, { text: `❌ *Song Error:* ${err?.message || 'Error'}\n\n${FOOTER}` }, { quoted: msg })
        .catch(() => {});
    }
  }
};
