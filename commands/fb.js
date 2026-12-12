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

function pickUrl(list) {
  return list.find((u) => typeof u === 'string' && /^https?:\/\//i.test(u)) || null;
}

function parseFbData(payload) {
  const root = payload?.result || payload?.data || payload || {};
  const links = Array.isArray(root?.links) ? root.links : Array.isArray(root?.videos) ? root.videos : [];

  const hdFromArr = links.find((x) => /hd|720|1080/i.test(String(x?.quality || x?.resolution || '')))?.url;
  const sdFromArr = links.find((x) => /sd|360|480/i.test(String(x?.quality || x?.resolution || '')))?.url;
  const anyFromArr = links.find((x) => x?.url)?.url;

  const hd = pickUrl([
    root?.hd,
    root?.hd_url,
    root?.hdUrl,
    root?.video_hd,
    hdFromArr,
    root?.url,
    root?.download_url,
    anyFromArr
  ]);

  const sd = pickUrl([
    root?.sd,
    root?.sd_url,
    root?.sdUrl,
    root?.video_sd,
    sdFromArr,
    hd
  ]);

  const audio = pickUrl([
    root?.audio,
    root?.mp3,
    root?.music,
    sd,
    hd
  ]);

  const thumbnail = pickUrl([
    root?.thumbnail,
    root?.thumb,
    root?.cover,
    root?.image
  ]);

  const title = String(root?.title || root?.caption || root?.description || 'Facebook Video').trim();
  const duration = String(root?.duration || 'N/A');

  return { hd, sd, audio, thumbnail, title, duration };
}

async function fetchFbInfo(fbUrl) {
  const ep = `https://api.chamindu.site/api/v1/facebook?url=${encodeURIComponent(fbUrl)}&api_key=${API_KEY}`;
  const { data } = await axios.get(ep, {
    timeout: 25000,
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
  });

  const parsed = parseFbData(data);
  if (!parsed.hd && !parsed.sd) {
    throw new Error(data?.message || data?.error || 'Could not extract Facebook video link');
  }
  return parsed;
}

export default {
  name: 'fb',
  alias: ['fbdl', 'facebook', 'fbreel'],
  desc: 'Download Facebook videos & reels (HD / SD / Audio)',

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

      const safeTitle = (item.title || 'HESHAN_OFC_FB').replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 65) || 'HESHAN_OFC_FB';

      if (choice === '1') {
        const videoUrl = item.hd || item.sd;
        await liveSock.sendMessage(
          chatId,
          {
            video: { url: videoUrl },
            mimetype: 'video/mp4',
            caption: `📘 *${item.title.slice(0, 120)}*\n🎬 _HD Quality_\n\n${FOOTER}`
          },
          { quoted: msg }
        );
      } else if (choice === '2') {
        const videoUrl = item.sd || item.hd;
        await liveSock.sendMessage(
          chatId,
          {
            video: { url: videoUrl },
            mimetype: 'video/mp4',
            caption: `📘 *${item.title.slice(0, 120)}*\n📹 _SD Quality_\n\n${FOOTER}`
          },
          { quoted: msg }
        );
      } else if (choice === '3') {
        await liveSock.sendMessage(
          chatId,
          {
            audio: { url: item.audio },
            mimetype: 'audio/mp4',
            fileName: `${safeTitle}.mp3`,
            ptt: false
          },
          { quoted: msg }
        );
      }

      await liveSock.sendMessage(chatId, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
      console.error('[fb-reply]', err?.message || err);
      const liveSock = getLiveSock(inst, sock);
      await liveSock.sendMessage(msg.key.remoteJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await liveSock
        .sendMessage(msg.key.remoteJid, { text: `❌ *FB Download Failed:* ${err?.message || 'Error'}\n\n${FOOTER}` }, { quoted: msg })
        .catch(() => {});
    }
  },

  run: async (sock, msg, ctx) => {
    const liveSock = getLiveSock(ctx.inst, sock);
    const urlMatch = ctx.text.trim().match(/https?:\/\/(?:www\.|web\.|m\.|mbasic\.)?(?:facebook\.com|fb\.watch)\/[^\s]+/i);

    if (!urlMatch) {
      return liveSock.sendMessage(
        ctx.from,
        {
          text:
            `📘 *${ctx.settings.botName} FACEBOOK DOWNLOADER*\n\n` +
            `Usage: *${ctx.prefix}fb <Facebook video / reel link>*\n\n` +
            `${FOOTER}`
        },
        { quoted: msg }
      );
    }

    await liveSock.sendMessage(ctx.from, { react: { text: '⏳', key: msg.key } }).catch(() => {});

    try {
      const info = await fetchFbInfo(urlMatch[0]);
      const cardText =
        `╭━━━〔 📘 *${ctx.settings.botName} FACEBOOK* 〕━━━╮\n` +
        `┃\n` +
        `┃ 📝 *Title:* ${info.title.slice(0, 120)}\n` +
        `┃ ⏱️ *Duration:* ${info.duration}\n` +
        `┃\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
        `🔢 *Reply with a number to download:*\n\n` +
        `1️⃣  *Video* 🎬 _(HD Quality)_\n` +
        `2️⃣  *Video* 📹 _(SD Quality)_\n` +
        `3️⃣  *Audio* 🎧 _(MP3)_\n\n` +
        `${FOOTER}`;

      const activeSock = getLiveSock(ctx.inst, liveSock);
      let sentCard = null;
      if (info.thumbnail) {
        try {
          const imgRes = await axios.get(info.thumbnail, { responseType: 'arraybuffer', timeout: 7000 });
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
      console.error('[fb]', err?.message || err);
      const activeSock = getLiveSock(ctx.inst, liveSock);
      await activeSock.sendMessage(ctx.from, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await activeSock
        .sendMessage(ctx.from, { text: `❌ *FB Error:* ${err?.message || 'Error'}\n\n${FOOTER}` }, { quoted: msg })
        .catch(() => {});
    }
  }
};
