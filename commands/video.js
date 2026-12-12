import axios from 'axios';
import yts from 'yt-search';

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

async function searchYouTubeVideo(query) {
  const clean = String(query || '').trim();
  const ytMatch = clean.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([A-Za-z0-9_-]{11})/i);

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
  if (!v?.url) throw new Error('No YouTube video results found');

  return {
    url: v.url,
    title: v.title || clean,
    thumbnail: v.thumbnail || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
    duration: v.timestamp || 'N/A',
    author: v.author?.name || 'YouTube'
  };
}

async function fetchVideoDownloadUrl(videoUrl, preferredQuality) {
  const fallbacks =
    preferredQuality === '1080p'
      ? ['1080p', '720p', '360p']
      : preferredQuality === '720p'
        ? ['720p', '360p']
        : ['360p', '480p'];

  let lastErr = 'Could not get video download link';
  for (const q of fallbacks) {
    const ep = `https://api.chamindu.site/api/v1/youtube/download?url=${encodeURIComponent(videoUrl)}&quality=${q}&format=mp4&api_key=${API_KEY}`;
    try {
      const { data } = await axios.get(ep, { timeout: 35000 });
      const dlUrl = extractUrl(data);
      if (dlUrl) {
        return { dlUrl, quality: q, title: data?.data?.title || data?.result?.title || null };
      }
      if (data?.message || data?.error) lastErr = data.message || data.error;
    } catch (e) {
      lastErr = e.response?.data?.message || e.response?.data?.error || e.message;
    }
  }
  throw new Error(lastErr);
}

export default {
  name: 'video',
  alias: ['ytv', 'ytmp4', 'mp4'],
  desc: 'Search and download YouTube videos (360p / 720p / 1080p)',

  onRawMessage: async (sock, msg, inst) => {
    try {
      if (!msg?.message || !msg?.key?.remoteJid || msg.key.remoteJid === 'status@broadcast') return;
      const m = unwrapAll(msg.message);
      const choice = (m?.conversation || m?.extendedTextMessage?.text || '').trim();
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

      const liveSock = getLiveSock(inst, sock);
      await liveSock.sendMessage(chatId, { react: { text: '⬇️', key: msg.key } }).catch(() => {});

      const qMap = { '1': '360p', '2': '720p', '3': '1080p' };
      const { dlUrl, quality, title } = await fetchVideoDownloadUrl(item.url, qMap[choice]);
      const finalTitle = title || item.title || 'YouTube Video';

      await liveSock.sendMessage(
        chatId,
        {
          video: { url: dlUrl },
          mimetype: 'video/mp4',
          caption: `🎬 *${finalTitle}*\n📺 _Quality: ${quality} MP4_\n\n${FOOTER}`
        },
        { quoted: msg }
      );

      await liveSock.sendMessage(chatId, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
      console.error('[video-reply]', err?.message || err);
      const liveSock = getLiveSock(inst, sock);
      await liveSock.sendMessage(msg.key.remoteJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await liveSock
        .sendMessage(msg.key.remoteJid, { text: `❌ *Video Download Failed:* ${err?.message || 'Error'}\n\n${FOOTER}` }, { quoted: msg })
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
            `🎬 *${ctx.settings.botName} VIDEO DOWNLOADER*\n\n` +
            `Usage: *${ctx.prefix}video <song/video name or YouTube link>*\n\n` +
            `${FOOTER}`
        },
        { quoted: msg }
      );
    }

    await liveSock.sendMessage(ctx.from, { react: { text: '🔎', key: msg.key } }).catch(() => {});

    try {
      const info = await searchYouTubeVideo(query);
      const cardText =
        `╭━━━〔 🎬 *${ctx.settings.botName} VIDEO* 〕━━━╮\n` +
        `┃\n` +
        `┃ 🎞️ *Title:* ${info.title}\n` +
        `┃ 👤 *Channel:* ${info.author}\n` +
        `┃ ⏱️ *Duration:* ${info.duration}\n` +
        `┃\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
        `🔢 *Reply with a number to download:*\n\n` +
        `1️⃣  *360p MP4* 📱 _(Fast)_\n` +
        `2️⃣  *720p MP4* 🎬 _(HD)_\n` +
        `3️⃣  *1080p MP4* 💎 _(Full HD)_\n\n` +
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

      await activeSock.sendMessage(ctx.from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
      console.error('[video]', err?.message || err);
      const activeSock = getLiveSock(ctx.inst, liveSock);
      await activeSock.sendMessage(ctx.from, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await activeSock
        .sendMessage(ctx.from, { text: `❌ *Video Error:* ${err?.message || 'Error'}\n\n${FOOTER}` }, { quoted: msg })
        .catch(() => {});
    }
  }
};
