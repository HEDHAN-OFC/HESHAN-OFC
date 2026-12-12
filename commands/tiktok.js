import axios from 'axios';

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

function pickUrl(candidates) {
  return candidates.find((u) => typeof u === 'string' && /^https?:\/\//i.test(u)) || null;
}

function parseTikTokPayload(payload) {
  const root = payload?.result || payload?.data || payload || {};
  const videoObj = typeof root?.video === 'object' ? root.video : {};
  const musicObj = typeof root?.music === 'object' ? root.music : {};
  const authorObj = typeof root?.author === 'object' ? root.author : {};

  const noWatermark = pickUrl([
    root?.nowm,
    root?.no_watermark,
    root?.noWatermark,
    root?.hd,
    root?.hdplay,
    root?.play,
    videoObj?.noWatermark,
    videoObj?.nowm,
    videoObj?.hd,
    videoObj?.play,
    typeof root?.video === 'string' ? root.video : null,
    root?.url,
    root?.download_url
  ]);

  const watermark = pickUrl([
    root?.wm,
    root?.watermark,
    root?.wmplay,
    videoObj?.watermark,
    videoObj?.wm,
    videoObj?.wmplay,
    noWatermark
  ]);

  const audio = pickUrl([
    root?.audio,
    root?.music_url,
    root?.mp3,
    typeof root?.music === 'string' ? root.music : null,
    musicObj?.play_url,
    musicObj?.playUrl,
    musicObj?.url
  ]);

  const cover = pickUrl([
    root?.cover,
    root?.thumbnail,
    root?.origin_cover,
    root?.dynamic_cover,
    root?.image,
    videoObj?.cover,
    videoObj?.origin_cover,
    videoObj?.thumbnail,
    authorObj?.avatar,
    authorObj?.avatar_larger
  ]);

  const title = String(root?.title || root?.desc || root?.caption || 'TikTok Video').trim();
  const author = String(
    authorObj?.nickname || authorObj?.unique_id || root?.author || root?.nickname || 'TikTok Creator'
  ).trim();
  const duration = root?.duration ? `${root.duration}s` : 'N/A';

  return { noWatermark, watermark, audio, cover, title, author, duration };
}

async function fetchTikTokData(tiktokUrl) {
  const endpoint = `https://api.chamindu.site/api/v1/tiktok?url=${encodeURIComponent(tiktokUrl)}&api_key=${API_KEY}`;
  const { data } = await axios.get(endpoint, {
    timeout: 25000,
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
  });

  const parsed = parseTikTokPayload(data);
  if (!parsed.noWatermark && !parsed.watermark && !parsed.audio) {
    throw new Error(data?.message || data?.error || 'Could not fetch TikTok media links');
  }
  return parsed;
}

async function fetchCoverBuffer(coverUrl) {
  if (!coverUrl) return null;
  try {
    const res = await axios.get(coverUrl, {
      responseType: 'arraybuffer',
      timeout: 7000,
      headers: {
        'User-Agent': 'Mozilla/5.0',
        Referer: 'https://www.tiktok.com/'
      }
    });
    const buf = Buffer.from(res.data);
    return buf && buf.length > 512 ? buf : null;
  } catch {
    return null;
  }
}

export default {
  name: 'tiktok',
  alias: ['tt', 'ttdl', 'tik'],
  desc: 'Download TikTok videos without watermark or MP3 audio',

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

      const liveSock = getLiveSock(inst, sock);
      await liveSock.sendMessage(chatId, { react: { text: '⬇️', key: msg.key } }).catch(() => {});

      const safeTitle =
        (item.title || 'HESHAN_OFC_TT').replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 65) ||
        'HESHAN_OFC_TT';

      if (choice === '1') {
        if (!item.noWatermark) throw new Error('No-Watermark video link unavailable');
        await liveSock.sendMessage(
          chatId,
          {
            video: { url: item.noWatermark },
            mimetype: 'video/mp4',
            caption: `🎬 *${item.title}*\n👤 _${item.author} • No Watermark_\n\n${FOOTER}`
          },
          { quoted: msg }
        );
      } else if (choice === '2') {
        const wmUrl = item.watermark || item.noWatermark;
        if (!wmUrl) throw new Error('Video link unavailable');
        await liveSock.sendMessage(
          chatId,
          {
            video: { url: wmUrl },
            mimetype: 'video/mp4',
            caption: `🎬 *${item.title}*\n👤 _${item.author} • Watermark_\n\n${FOOTER}`
          },
          { quoted: msg }
        );
      } else if (choice === '3') {
        if (!item.audio) throw new Error('Audio link unavailable for this video');
        await liveSock.sendMessage(
          chatId,
          {
            audio: { url: item.audio },
            mimetype: 'audio/mpeg',
            fileName: `${safeTitle}.mp3`,
            ptt: false
          },
          { quoted: msg }
        );
      }

      await liveSock.sendMessage(chatId, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
      console.error('[tiktok-reply]', err?.message || err);
      const liveSock = getLiveSock(inst, sock);
      await liveSock.sendMessage(msg.key.remoteJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await liveSock
        .sendMessage(
          msg.key.remoteJid,
          { text: `❌ *TikTok Download Failed:* ${err?.message || 'Error'}\n\n${FOOTER}` },
          { quoted: msg }
        )
        .catch(() => {});
    }
  },

  run: async (sock, msg, ctx) => {
    const liveSock = getLiveSock(ctx.inst, sock);
    const input = ctx.text.trim();
    const urlMatch = input.match(/https?:\/\/(?:www\.|vm\.|vt\.|m\.)?tiktok\.com\/[^\s]+/i);

    if (!urlMatch) {
      return await liveSock.sendMessage(
        ctx.from,
        {
          text:
            `🎵 *${ctx.settings.botName} TIKTOK DOWNLOADER*\n\n` +
            `Usage: *${ctx.prefix}tt <TikTok video link>*\n\n` +
            `${FOOTER}`
        },
        { quoted: msg }
      );
    }

    const ttUrl = urlMatch[0];
    await liveSock.sendMessage(ctx.from, { react: { text: '⏳', key: msg.key } }).catch(() => {});

    try {
      const info = await fetchTikTokData(ttUrl);
      const cardText =
        `╭━━━〔 🎵 *${ctx.settings.botName} TIKTOK* 〕━━━╮\n` +
        `┃\n` +
        `┃ 📝 *Title:* ${info.title.slice(0, 120)}\n` +
        `┃ 👤 *Creator:* ${info.author}\n` +
        `┃ ⏱️ *Duration:* ${info.duration}\n` +
        `┃\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
        `🔢 *Reply with a number to download:*\n\n` +
        `1️⃣  *Video* 🎬 _(No Watermark)_\n` +
        `2️⃣  *Video* 📹 _(With Watermark)_\n` +
        `3️⃣  *Audio* 🎧 _(MP3)_\n\n` +
        `${FOOTER}`;

      const activeSock = getLiveSock(ctx.inst, liveSock);
      let sentCard = null;

      // Send with TikTok video thumbnail image if available
      const coverBuf = await fetchCoverBuffer(info.cover);
      if (coverBuf) {
        try {
          sentCard = await activeSock.sendMessage(
            ctx.from,
            { image: coverBuf, caption: cardText },
            { quoted: msg }
          );
        } catch {}
      }

      if (!sentCard) {
        sentCard = await activeSock.sendMessage(ctx.from, { text: cardText }, { quoted: msg });
      }

      const cardId = sentCard?.key?.id;
      if (cardId) {
        const botKey = getBotKey(activeSock, ctx.inst);
        pendingByCard.set(`${botKey}:${ctx.from}:${cardId}`, {
          ...info,
          at: Date.now()
        });
        if (pendingByCard.size > MAX_SESSIONS) {
          pendingByCard.delete(pendingByCard.keys().next().value);
        }
      }

      await activeSock.sendMessage(ctx.from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
      console.error('[tiktok]', err?.message || err);
      const activeSock = getLiveSock(ctx.inst, liveSock);
      await activeSock.sendMessage(ctx.from, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await activeSock
        .sendMessage(
          ctx.from,
          { text: `❌ *TikTok Error:* ${err?.message || 'Error'}\n\n${FOOTER}` },
          { quoted: msg }
        )
        .catch(() => {});
    }
  }
};
