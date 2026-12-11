import axios from 'axios';
import yts from 'yt-search';

const API_KEY = process.env.CHAMA_API_KEY || 'chama_api_9c55e3c6d014abbdf65054f9046a920b';
const FOOTER = '> *ᴩᴏᴡᴇʀᴇᴅ ʙʏ ʜᴇꜱʜᴀɴ ᴏꜰᴄ*';
const SESSION_TTL_MS = 15 * 60 * 1000;
const MAX_SESSIONS = 100;

const pendingByCard = new Map();

function getLiveSock(inst, fallbackSock) {
  return inst?.sock || fallbackSock;
}

function getBotKey(sock, inst) {
  if (inst?.sessionId) return inst.sessionId;
  const num = String(sock?.user?.id || '').split(':')[0].split('@')[0];
  return num || 'default';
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
  if (typeof payload === 'string' && /^https?:\/\//i.test(payload)) return payload;
  const list = [
    payload?.data?.download_url,
    payload?.data?.downloadUrl,
    payload?.data?.url,
    payload?.data?.dl,
    payload?.data?.link,
    payload?.result?.download_url,
    payload?.result?.downloadUrl,
    payload?.result?.url,
    payload?.result?.dl,
    payload?.result?.link,
    payload?.download_url,
    payload?.downloadUrl,
    payload?.url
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
    return {
      url: `https://www.youtube.com/watch?v=${vid}`,
      title: clean,
      duration: 'N/A',
      author: 'YouTube'
    };
  }

  // 1) Fast yt-search
  try {
    const res = await Promise.race([
      yts(clean),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 7000))
    ]);
    const v = res?.videos?.[0];
    if (v?.url) {
      return {
        url: v.url,
        title: v.title || clean,
        duration: v.timestamp || 'N/A',
        author: v.author?.name || 'YouTube'
      };
    }
  } catch {}

  // 2) API fallback
  const endpoints = [
    `https://api.chamindu.site/api/v1/youtube/search?q=${encodeURIComponent(clean)}&api_key=${API_KEY}`,
    `https://api.siputzx.my.id/api/s/youtube?query=${encodeURIComponent(clean)}`
  ];

  for (const ep of endpoints) {
    try {
      const { data } = await axios.get(ep, { timeout: 8000 });
      const arr =
        data?.result?.videos ||
        data?.result?.results ||
        (Array.isArray(data?.result) ? data.result : null) ||
        data?.videos ||
        (Array.isArray(data?.data) ? data.data : null) ||
        [];
      const first = arr.find((x) => x?.url || x?.videoId || x?.id);
      if (first) {
        return {
          url: first.url || `https://www.youtube.com/watch?v=${first.videoId || first.id}`,
          title: first.title || clean,
          duration: first.duration || first.timestamp || 'N/A',
          author: first.author?.name || first.channel?.name || first.channel || 'YouTube'
        };
      }
    } catch {}
  }

  throw new Error('No song results found');
}

async function resolveDownloadLink(videoUrl) {
  const eps = [
    `https://api.chamindu.site/api/v1/youtube/mp3?url=${encodeURIComponent(videoUrl)}&quality=320kbps&api_key=${API_KEY}`,
    `https://api.chamindu.site/api/v1/youtube/mp3?url=${encodeURIComponent(videoUrl)}&api_key=${API_KEY}`
  ];

  let lastErr = 'Could not get MP3 download link';
  for (const ep of eps) {
    try {
      const { data } = await axios.get(ep, { timeout: 25000 });
      const dlUrl = extractUrl(data);
      if (dlUrl) {
        return {
          dlUrl,
          title: data?.data?.title || data?.result?.title || null
        };
      }
      if (data?.message || data?.error) lastErr = data.message || data.error;
    } catch (e) {
      lastErr = e.response?.data?.message || e.response?.data?.error || e.message;
    }
  }
  throw new Error(lastErr);
}

export default {
  name: 'song',
  alias: ['play', 'mp3', 'ytmp3', 'music'],
  desc: 'Search and download YouTube songs (1: Audio, 2: Document, 3: Voice Note)',

  onRawMessage: async (sock, msg, inst) => {
    try {
      if (!msg?.message || !msg?.key?.remoteJid || msg.key.remoteJid === 'status@broadcast') return;

      const m = unwrapAll(msg.message);
      const choice = (m?.conversation || m?.extendedTextMessage?.text || '').trim();
      if (choice !== '1' && choice !== '2' && choice !== '3') return;

      const stanzaId = m?.extendedTextMessage?.contextInfo?.stanzaId;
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

      const activeSock = getLiveSock(inst, sock);
      await activeSock.sendMessage(chatId, { react: { text: '⬇️', key: msg.key } }).catch(() => {});

      const { dlUrl, title } = await resolveDownloadLink(item.url);
      const finalTitle = title || item.title || 'HESHAN_OFC_SONG';
      const safeTitle =
        finalTitle.replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 75) || 'HESHAN_OFC_SONG';

      const liveSock = getLiveSock(inst, activeSock);

      if (choice === '1') {
        await liveSock.sendMessage(
          chatId,
          {
            audio: { url: dlUrl },
            mimetype: 'audio/mp4',
            ptt: false
          },
          { quoted: msg }
        );
      } else if (choice === '2') {
        await liveSock.sendMessage(
          chatId,
          {
            document: { url: dlUrl },
            mimetype: 'audio/mp4',
            fileName: `${safeTitle}.m4a`,
            caption: `🎵 *${finalTitle}*\n🎧 _320kbps HQ • ${item.botName}_\n\n${FOOTER}`
          },
          { quoted: msg }
        );
      } else if (choice === '3') {
        await liveSock.sendMessage(
          chatId,
          {
            audio: { url: dlUrl },
            mimetype: 'audio/mp4',
            ptt: true
          },
          { quoted: msg }
        );
      }

      await liveSock.sendMessage(chatId, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
      console.error('[song-reply]', err?.message || err);
      const liveSock = getLiveSock(inst, sock);
      await liveSock.sendMessage(msg.key.remoteJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await liveSock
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

    const s0 = getLiveSock(ctx.inst, sock);
    await s0.sendMessage(ctx.from, { react: { text: '🎶', key: msg.key } }).catch(() => {});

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
        `1️⃣  *Audio File* 🎵 _(Audio)_\n` +
        `2️⃣  *Document File* 📄 _(HQ File)_\n` +
        `3️⃣  *Voice Note* 🎙️ _(PTT)_\n\n` +
        `${FOOTER}`;

      const liveSock = getLiveSock(ctx.inst, s0);
      const sentCard = await liveSock.sendMessage(ctx.from, { text: cardText }, { quoted: msg });

      const cardId = sentCard?.key?.id;
      if (cardId) {
        const botKey = getBotKey(liveSock, ctx.inst);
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
      const liveSock = getLiveSock(ctx.inst, s0);
      await liveSock.sendMessage(ctx.from, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await liveSock
        .sendMessage(ctx.from, { text: `❌ *Song Error:* ${err?.message || 'Error'}\n\n${FOOTER}` }, { quoted: msg })
        .catch(() => {});
    }
  }
};
