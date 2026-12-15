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

function normalizeChannelJid(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.endsWith('@newsletter')) return s;
  const digits = s.replace(/\D/g, '');
  return digits ? `${digits}@newsletter` : '';
}

function getChannels(inst) {
  const list = Array.isArray(inst?.settings?.cttChannels) ? inst.settings.cttChannels : [];
  return list
    .map((c, idx) => ({
      id: String(c?.id || `ch_${idx}`),
      name: String(c?.name || `Channel ${idx + 1}`).trim(),
      jid: normalizeChannelJid(c?.jid)
    }))
    .filter((c) => c.jid.endsWith('@newsletter'));
}

async function fetchTikTokData(url) {
  const endpoint = `https://api.chamindu.site/api/v1/tiktok/download?url=${encodeURIComponent(url)}&api_key=${API_KEY}`;
  const { data } = await axios.get(endpoint, {
    timeout: 30000,
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
  });

  const res = data?.data || data?.result || data;
  const videoUrl =
    res?.hdplay ||
    res?.play ||
    res?.no_watermark ||
    res?.nowm ||
    res?.video?.no_watermark ||
    res?.video?.hd ||
    res?.video ||
    res?.download_url ||
    res?.url;

  if (!videoUrl || typeof videoUrl !== 'string' || !/^https?:\/\//i.test(videoUrl)) {
    throw new Error(data?.message || data?.error || 'Could not fetch TikTok video');
  }

  const rawCaption =
    res?.title ||
    res?.caption ||
    res?.desc ||
    res?.description ||
    '';

  const cover =
    res?.cover ||
    res?.origin_cover ||
    res?.thumbnail ||
    null;

  const author =
    res?.author?.nickname ||
    res?.author?.unique_id ||
    res?.author ||
    'TikTok';

  return {
    videoUrl,
    caption: String(rawCaption || '').trim(),
    cover,
    author
  };
}

async function downloadVideoBuffer(videoUrl) {
  const res = await axios.get(videoUrl, {
    responseType: 'arraybuffer',
    timeout: 90000,
    maxRedirects: 5,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36',
      Accept: '*/*'
    }
  });
  const buf = Buffer.from(res.data);
  if (!buf || buf.length < 4096) {
    throw new Error('Downloaded video file is empty or invalid');
  }
  return buf;
}

async function forwardTikTokToChannel(sock, ttData, channel) {
  const videoBuf = await downloadVideoBuffer(ttData.videoUrl);
  // Send ONLY the original TikTok caption (or empty if no caption)
  const payload = ttData.caption
    ? { video: videoBuf, caption: ttData.caption, mimetype: 'video/mp4' }
    : { video: videoBuf, mimetype: 'video/mp4' };

  await sock.sendMessage(channel.jid, payload);
}

export default {
  name: 'ctt',
  alias: ['channeltt', 'ttchannel', 'ttch'],
  owner: true,
  desc: 'Download TikTok video and forward with clean caption to a saved WhatsApp Channel',

  onRawMessage: async (sock, msg, inst) => {
    try {
      if (!msg?.message || !msg?.key?.remoteJid || msg.key.remoteJid === 'status@broadcast') return;
      const m = unwrapAll(msg.message);
      const rawChoice = (m?.conversation || m?.extendedTextMessage?.text || '')
        .replace(/[\uFE0F\u20E3\s]/g, '');

      if (!/^\d{1,2}$/.test(rawChoice)) return;
      const idx = parseInt(rawChoice, 10) - 1;
      if (idx < 0) return;

      const stanzaId = m?.extendedTextMessage?.contextInfo?.stanzaId;
      if (!stanzaId) return;

      const chatId = msg.key.remoteJid;
      const cardKey = `${getBotKey(sock, inst)}:${chatId}:${stanzaId}`;
      const session = pendingByCard.get(cardKey);
      if (!session) return;

      if (Date.now() - session.at > SESSION_TTL_MS) {
        pendingByCard.delete(cardKey);
        return;
      }

      const targetChannel = session.channels[idx];
      if (!targetChannel) return;

      if (session.busy) return;
      session.busy = true;

      const liveSock = getLiveSock(inst, sock);
      await liveSock.sendMessage(chatId, { react: { text: '⏳', key: msg.key } }).catch(() => {});

      try {
        await forwardTikTokToChannel(liveSock, session.ttData, targetChannel);
        await liveSock.sendMessage(chatId, { react: { text: '✅', key: msg.key } }).catch(() => {});
        await liveSock.sendMessage(
          chatId,
          {
            text:
              `✅ *Forwarded to Channel!*\n\n` +
              `📢 *Channel:* ${targetChannel.name}\n` +
              `📝 *Caption:* ${session.ttData.caption || '_(No caption)_'}\n\n` +
              `${FOOTER}`
          },
          { quoted: msg }
        );
      } finally {
        session.busy = false;
      }
    } catch (err) {
      console.error('[ctt-reply]', err?.message || err);
      const liveSock = getLiveSock(inst, sock);
      await liveSock.sendMessage(msg.key.remoteJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await liveSock
        .sendMessage(
          msg.key.remoteJid,
          { text: `❌ *Channel Forward Failed:* ${err?.message || 'Error'}\n\n${FOOTER}` },
          { quoted: msg }
        )
        .catch(() => {});
    }
  },

  run: async (sock, msg, ctx) => {
    const liveSock = getLiveSock(ctx.inst, sock);
    const channels = getChannels(ctx.inst);

    if (!channels.length) {
      return liveSock.sendMessage(
        ctx.from,
        {
          text:
            `📢 *No Channels Configured!*\n\n` +
            `Please add your WhatsApp Channel JID (\`120363...@newsletter\`) from the Web Settings Panel first.\n\n` +
            `${FOOTER}`
        },
        { quoted: msg }
      );
    }

    // Extract URL & optional direct channel number (e.g. ".ctt 1 https://vt.tiktok.com/...")
    const rawArgs = ctx.args || [];
    let directIndex = null;
    let urlArg = '';

    for (const part of rawArgs) {
      if (/^https?:\/\//i.test(part)) {
        urlArg = part.trim();
      } else if (/^\d{1,2}$/.test(part) && directIndex === null) {
        directIndex = parseInt(part, 10) - 1;
      }
    }

    // Also allow replying to a message containing a TikTok link
    if (!urlArg) {
      const unwrapped = unwrapAll(msg.message);
      const quoted = unwrapAll(
        unwrapped?.extendedTextMessage?.contextInfo?.quotedMessage ||
        unwrapped?.imageMessage?.contextInfo?.quotedMessage
      );
      const qText =
        quoted?.conversation ||
        quoted?.extendedTextMessage?.text ||
        quoted?.imageMessage?.caption ||
        quoted?.videoMessage?.caption ||
        '';
      const match = qText.match(/https?:\/\/(?:www\.|vm\.|vt\.)?tiktok\.com\/\S+/i);
      if (match) urlArg = match[0];
    }

    if (!urlArg || !/tiktok\.com/i.test(urlArg)) {
      return liveSock.sendMessage(
        ctx.from,
        {
          text:
            `🎵 *CHANNEL TIKTOK FORWARDER*\n\n` +
            `• *Select Channel:* \`${ctx.prefix}ctt <tiktok link>\`\n` +
            `• *Direct Forward:* \`${ctx.prefix}ctt 1 <tiktok link>\`\n\n` +
            `${FOOTER}`
        },
        { quoted: msg }
      );
    }

    await liveSock.sendMessage(ctx.from, { react: { text: '⏳', key: msg.key } }).catch(() => {});

    try {
      const ttData = await fetchTikTokData(urlArg);

      // Direct forward if user passed channel number (e.g. ".ctt 1 <link>")
      if (directIndex !== null) {
        const chosen = channels[directIndex];
        if (!chosen) {
          await liveSock.sendMessage(ctx.from, { react: { text: '❌', key: msg.key } }).catch(() => {});
          return ctx.reply(`❌ Invalid channel number! Available: 1 - ${channels.length}`);
        }
        await forwardTikTokToChannel(liveSock, ttData, chosen);
        await liveSock.sendMessage(ctx.from, { react: { text: '✅', key: msg.key } }).catch(() => {});
        return liveSock.sendMessage(
          ctx.from,
          {
            text:
              `✅ *Forwarded to Channel!*\n\n` +
              `📢 *Channel:* ${chosen.name}\n` +
              `📝 *Caption:* ${ttData.caption || '_(No caption)_'}\n\n` +
              `${FOOTER}`
          },
          { quoted: msg }
        );
      }

      // Build 1, 2, 3... channel selection menu
      const listLines = channels.map((ch, i) => `*${i + 1}.* 📢 ${ch.name}`).join('\n');
      const cardText =
        `╭━━━〔 📢 *FORWARD TO CHANNEL* 〕━━━╮\n` +
        `┃\n` +
        `┃ 👤 *Creator:* ${ttData.author}\n` +
        `┃ 📝 *Caption:* ${ttData.caption ? ttData.caption.slice(0, 120) : '_(No caption)_'}\n` +
        `┃\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
        `🔢 *Reply with a number to forward:*\n\n` +
        `${listLines}\n\n` +
        `${FOOTER}`;

      let sentCard = null;
      if (ttData.cover) {
        try {
          const imgRes = await axios.get(ttData.cover, { responseType: 'arraybuffer', timeout: 6000 });
          sentCard = await liveSock.sendMessage(
            ctx.from,
            { image: Buffer.from(imgRes.data), caption: cardText },
            { quoted: msg }
          );
        } catch {}
      }

      if (!sentCard) {
        sentCard = await liveSock.sendMessage(ctx.from, { text: cardText }, { quoted: msg });
      }

      await liveSock.sendMessage(ctx.from, { react: { text: '📲', key: msg.key } }).catch(() => {});

      const cardId = sentCard?.key?.id;
      if (cardId) {
        pendingByCard.set(`${getBotKey(liveSock, ctx.inst)}:${ctx.from}:${cardId}`, {
          ttData,
          channels,
          at: Date.now()
        });
        if (pendingByCard.size > MAX_SESSIONS) {
          pendingByCard.delete(pendingByCard.keys().next().value);
        }
      }
    } catch (err) {
      console.error('[ctt]', err?.message || err);
      await liveSock.sendMessage(ctx.from, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await liveSock
        .sendMessage(
          ctx.from,
          { text: `❌ *TikTok Fetch Error:* ${err?.message || 'Error'}\n\n${FOOTER}` },
          { quoted: msg }
        )
        .catch(() => {});
    }
  }
};
