import axios from 'axios';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegPath from 'ffmpeg-static';
import yts from 'yt-search';

if (ffmpegPath) {
  ffmpeg.setFfmpegPath(ffmpegPath);
}

const API_KEY = process.env.CHAMA_API_KEY || 'chama_api_9c55e3c6d014abbdf65054f9046a920b';
const FOOTER = '> *ᴩᴏᴡᴇᴇʀᴇᴅ ʙʏ ʜᴇꜱʜᴀɴ ᴏꜰᴄ*';
const SESSION_TTL_MS = 10 * 60 * 1000;
const MAX_SESSIONS = 100;

const pendingByCard = new Map();

function withTimeout(promise, ms, label = 'Timed out') {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function getBotKey(sock, inst) {
  if (inst?.sessionId) return inst.sessionId;
  const num = String(sock?.user?.id || '').split(':')[0].split('@')[0];
  const lid = String(sock?.user?.lid || '').split(':')[0].split('@')[0];
  return num || lid || 'default';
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

function getQuotedContext(msg) {
  const m = unwrapAll(msg?.message);
  const ctx =
    m?.extendedTextMessage?.contextInfo ||
    m?.imageMessage?.contextInfo ||
    m?.videoMessage?.contextInfo ||
    m?.documentMessage?.contextInfo ||
    null;
  return {
    stanzaId: ctx?.stanzaId || null,
    participant: ctx?.participant || null
  };
}

function extractUrl(payload) {
  if (!payload) return null;
  if (typeof payload === 'string' && /^https?:\/\//i.test(payload)) return payload;
  const list = [
    payload?.result?.download_url,
    payload?.result?.downloadUrl,
    payload?.result?.url,
    payload?.result?.dl,
    payload?.result?.link,
    payload?.result?.audio,
    payload?.data?.download_url,
    payload?.data?.downloadUrl,
    payload?.data?.url,
    payload?.data?.dl,
    payload?.data?.link,
    payload?.download_url,
    payload?.downloadUrl,
    payload?.url,
    payload?.dl
  ];
  return list.find((u) => typeof u === 'string' && /^https?:\/\//i.test(u)) || null;
}

async function searchSong(query) {
  const clean = String(query || '').trim();
  const ytMatch = clean.match(
    /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i
  );

  if (ytMatch) {
    const vid = ytMatch[1];
    try {
      const info = await withTimeout(yts({ videoId: vid }), 8000, 'Search timeout');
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

  // 1) Primary fast search with yt-search (max 8s)
  try {
    const res = await withTimeout(yts(clean), 8000, 'yts timeout');
    const v = res?.videos?.[0];
    if (v?.url) {
      return {
        url: v.url,
        title: v.title || clean,
        thumbnail: v.thumbnail || v.image || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
        duration: v.timestamp || 'N/A',
        author: v.author?.name || 'YouTube'
      };
    }
  } catch {}

  // 2) Fallback search APIs
  const endpoints = [
    `https://api.chamindu.site/api/v1/youtube/search?q=${encodeURIComponent(clean)}&api_key=${API_KEY}`,
    `https://api.siputzx.my.id/api/s/youtube?query=${encodeURIComponent(clean)}`,
    `https://api.ryzendesu.vip/api/search/yt?query=${encodeURIComponent(clean)}`
  ];

  for (const ep of endpoints) {
    try {
      const { data } = await axios.get(ep, { timeout: 10000 });
      const arr =
        data?.result?.videos ||
        data?.result?.results ||
        (Array.isArray(data?.result) ? data.result : null) ||
        data?.videos ||
        (Array.isArray(data?.data) ? data.data : null) ||
        [];
      const first = arr.find((x) => x?.url || x?.videoId || x?.id);
      if (first) {
        const url = first.url || `https://www.youtube.com/watch?v=${first.videoId || first.id}`;
        const vid = url.match(/(?:v=|\/)([A-Za-z0-9_-]{11})/)?.[1] || first.videoId || first.id;
        return {
          url,
          title: first.title || clean,
          thumbnail:
            first.thumbnail ||
            first.image ||
            (vid ? `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` : null),
          duration: first.duration || first.timestamp || 'N/A',
          author: first.author?.name || first.channel?.name || first.channel || 'YouTube'
        };
      }
    } catch {}
  }

  throw new Error('No song results found');
}

async function fetchMp3Buffer(videoUrl) {
  const eps = [
    `https://api.chamindu.site/api/v1/youtube/mp3?url=${encodeURIComponent(videoUrl)}&quality=320kbps&api_key=${API_KEY}`,
    `https://api.chamindu.site/api/v1/youtube/mp3?url=${encodeURIComponent(videoUrl)}&api_key=${API_KEY}`
  ];

  let dlUrl = null;
  let lastErr = 'Could not get MP3 download link';

  for (const ep of eps) {
    try {
      const { data } = await axios.get(ep, { timeout: 25000 });
      dlUrl = extractUrl(data);
      if (dlUrl) break;
      if (data?.message || data?.error) lastErr = data.message || data.error;
    } catch (e) {
      lastErr = e.response?.data?.message || e.response?.data?.error || e.message;
    }
  }

  if (!dlUrl) throw new Error(lastErr);

  const res = await axios.get(dlUrl, {
    responseType: 'arraybuffer',
    timeout: 45000,
    headers: { 'User-Agent': 'Mozilla/5.0' }
  });

  const buf = Buffer.from(res.data);
  if (!buf || buf.length < 1024) {
    throw new Error('Downloaded audio file is empty or invalid');
  }
  return buf;
}

async function toPtt(mp3Buf) {
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const inF = path.join(os.tmpdir(), `s_in_${id}.mp3`);
  const outF = path.join(os.tmpdir(), `s_out_${id}.ogg`);

  await fs.writeFile(inF, mp3Buf);
  try {
    await new Promise((resolve, reject) => {
      ffmpeg(inF)
        .audioCodec('libopus')
        .audioChannels(1)
        .audioFrequency(48000)
        .format('ogg')
        .on('end', resolve)
        .on('error', reject)
        .save(outF);
    });
    return await fs.readFile(outF);
  } finally {
    await fs.unlink(inF).catch(() => {});
    await fs.unlink(outF).catch(() => {});
  }
}

export default {
  name: 'song',
  alias: ['play', 'mp3', 'ytmp3', 'music'],
  desc: 'Search and download YouTube songs (1: MP3, 2: Document, 3: Voice Note)',

  onRawMessage: async (sock, msg, inst) => {
    try {
      if (!msg?.message || !msg?.key?.remoteJid || msg.key.remoteJid === 'status@broadcast') return;

      const m = unwrapAll(msg.message);
      const choice = (m?.conversation || m?.extendedTextMessage?.text || '').trim();
      if (choice !== '1' && choice !== '2' && choice !== '3') return;

      const { stanzaId } = getQuotedContext(msg);
      if (!stanzaId) return;

      const chatId = msg.key.remoteJid;
      const botKey = getBotKey(sock, inst);
      const cardKey = `${botKey}:${chatId}:${stanzaId}`;
      const item = pendingByCard.get(cardKey);

      if (!item) return;

      if (Date.now() - item.at > SESSION_TTL_MS) {
        pendingByCard.delete(cardKey);
        return;
      }

      await sock.sendMessage(chatId, { react: { text: '⬇️', key: msg.key } }).catch(() => {});

      const mp3 = await fetchMp3Buffer(item.url);
      const safeTitle =
        (item.title || 'HESHAN_OFC_SONG').replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 75) ||
        'HESHAN_OFC_SONG';

      if (choice === '1') {
        await sock.sendMessage(
          chatId,
          {
            audio: mp3,
            mimetype: 'audio/mpeg',
            fileName: `${safeTitle}.mp3`
          },
          { quoted: msg }
        );
      } else if (choice === '2') {
        await sock.sendMessage(
          chatId,
          {
            document: mp3,
            mimetype: 'audio/mpeg',
            fileName: `${safeTitle}.mp3`,
            caption: `🎵 *${item.title}*\n🎧 _320kbps HQ • ${item.botName}_\n\n${FOOTER}`
          },
          { quoted: msg }
        );
      } else if (choice === '3') {
        const ptt = await toPtt(mp3);
        await sock.sendMessage(
          chatId,
          {
            audio: ptt,
            mimetype: 'audio/ogg; codecs=opus',
            ptt: true
          },
          { quoted: msg }
        );
      }

      await sock.sendMessage(chatId, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
      console.error('[song-reply]', err?.message || err);
      await sock.sendMessage(msg.key.remoteJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await sock
        .sendMessage(
          msg.key.remoteJid,
          { text: `❌ *Song Download Failed:* ${err?.message || 'Error'}\n\n${FOOTER}` },
          { quoted: msg }
        )
        .catch(() => {});
    }
  },

  run: async (sock, msg, ctx) => {
    const query = ctx.text.trim();
    if (!query) {
      return ctx.reply(
        `🎵 *${ctx.settings.botName} MUSIC DOWNLOADER*\n\n` +
        `Usage: *${ctx.prefix}song <song name or YouTube link>*\n\n` +
        `${FOOTER}`
      );
    }

    await sock.sendMessage(ctx.from, { react: { text: '🎶', key: msg.key } }).catch(() => {});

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

      let sentCard = null;
      if (info.thumbnail) {
        try {
          const imgRes = await axios.get(info.thumbnail, {
            responseType: 'arraybuffer',
            timeout: 5000
          });
          sentCard = await sock.sendMessage(
            ctx.from,
            { image: Buffer.from(imgRes.data), caption: cardText },
            { quoted: msg }
          );
        } catch {}
      }

      if (!sentCard) {
        sentCard = await sock.sendMessage(ctx.from, { text: cardText }, { quoted: msg });
      }

      const cardId = sentCard?.key?.id;
      if (cardId) {
        const botKey = getBotKey(sock, ctx.inst);
        pendingByCard.set(`${botKey}:${ctx.from}:${cardId}`, {
          url: info.url,
          title: info.title,
          botName: ctx.settings.botName,
          at: Date.now()
        });
        if (pendingByCard.size > MAX_SESSIONS) {
          pendingByCard.delete(pendingByCard.keys().next().value);
        }
      }
    } catch (err) {
      console.error('[song]', err?.message || err);
      await sock.sendMessage(ctx.from, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await ctx.reply(`❌ *Song Error:* ${err?.message || 'Error'}\n\n${FOOTER}`);
    }
  }
};
