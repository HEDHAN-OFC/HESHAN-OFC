import axios from 'axios';

const API_KEY = process.env.CHAMA_API_KEY || 'chama_api_9c55e3c6d014abbdf65054f9046a920b';
const FOOTER = '> *ᴩᴏᴡᴇᴇʀᴇᴅ ʙʏ ʜᴇꜱʜᴀɴ ᴏꜰᴄ*';
const SESSION_TTL_MS = 10 * 60 * 1000;
const MAX_SESSIONS = 100;

const pendingByCard = new Map();
const NUM_EMOJIS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];

function numBadge(i) {
  return NUM_EMOJIS[i] || `${i + 1}.`;
}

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

async function resolveTikTokUrl(url) {
  const clean = String(url || '').trim();
  if (!/(?:vt|vm)\.tiktok\.com/i.test(clean)) return clean;
  try {
    const res = await axios.get(clean, {
      maxRedirects: 5,
      timeout: 10000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36'
      }
    });
    const finalUrl = res?.request?.res?.responseUrl;
    if (finalUrl && /tiktok\.com\/@/i.test(finalUrl)) {
      return finalUrl.split('?')[0];
    }
  } catch {}
  return clean;
}

function parseTikTokPayload(data) {
  const res = data?.data || data?.result || data;
  if (!res || typeof res !== 'object') return null;

  const videoUrl =
    res?.hdplay ||
    res?.play ||
    res?.no_watermark ||
    res?.nowm ||
    res?.wmplay ||
    res?.video?.no_watermark ||
    res?.video?.hd ||
    res?.video?.play ||
    (typeof res?.video === 'string' ? res.video : null) ||
    res?.download_url ||
    res?.url;

  if (!videoUrl || typeof videoUrl !== 'string' || !/^https?:\/\//i.test(videoUrl)) {
    return null;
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
    res?.ai_dynamic_cover ||
    res?.thumbnail ||
    null;

  const author =
    res?.author?.nickname ||
    res?.author?.unique_id ||
    (typeof res?.author === 'string' ? res.author : null) ||
    'TikTok';

  return {
    videoUrl,
    caption: String(rawCaption || '').trim(),
    cover,
    author
  };
}

async function fetchTikTokData(rawUrl) {
  const resolvedUrl = await resolveTikTokUrl(rawUrl);
  const enc = encodeURIComponent(resolvedUrl);

  // Exact primary API endpoint provided by user + fallback
  const endpoints = [
    `https://api.chamindu.site/api/v1/tiktok?url=${enc}&api_key=${API_KEY}`,
    `https://www.tikwm.com/api/?url=${enc}&hd=1`
  ];

  let lastErr = 'Could not fetch TikTok video';

  for (const ep of endpoints) {
    try {
      const { data } = await axios.get(ep, {
        timeout: 25000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36',
          Accept: 'application/json'
        }
      });

      const parsed = parseTikTokPayload(data);
      if (parsed) return parsed;

      if (data?.msg || data?.message || data?.error) {
        lastErr = data.msg || data.message || data.error;
      }
    } catch (e) {
      lastErr = e.response?.data?.message || e.response?.data?.error || e.message;
    }
  }

  throw new Error(lastErr);
}

async function downloadVideoBuffer(videoUrl) {
  const res = await axios.get(videoUrl, {
    responseType: 'arraybuffer',
    timeout: 90000,
    maxRedirects: 5,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36',
      Referer: 'https://www.tiktok.com/',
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
  // Forward ONLY the original TikTok caption (no bot watermark/footer)
  const payload = ttData.caption
    ? { video: videoBuf, caption: ttData.caption, mimetype: 'video/mp4' }
    : { video: videoBuf, mimetype: 'video/mp4' };

  await sock.sendMessage(channel.jid, payload);
}

// Helper: Extract Channel JID from a quoted forwarded channel message or text
function extractQuotedChannelInfo(msg) {
  const unwrapped = unwrapAll(msg.message);
  const ctxInfo =
    unwrapped?.extendedTextMessage?.contextInfo ||
    unwrapped?.imageMessage?.contextInfo ||
    unwrapped?.videoMessage?.contextInfo ||
    unwrapped?.audioMessage?.contextInfo ||
    unwrapped?.documentMessage?.contextInfo;

  const fwInfo = ctxInfo?.forwardedNewsletterMessageInfo;
  if (fwInfo?.newsletterJid) {
    return {
      jid: normalizeChannelJid(fwInfo.newsletterJid),
      name: String(fwInfo.newsletterName || '').trim()
    };
  }

  const quoted = unwrapAll(ctxInfo?.quotedMessage);
  const qText =
    quoted?.conversation ||
    quoted?.extendedTextMessage?.text ||
    quoted?.imageMessage?.caption ||
    quoted?.videoMessage?.caption ||
    '';

  const jidMatch = qText.match(/(\d{10,25}@newsletter)/i);
  if (jidMatch) {
    return { jid: normalizeChannelJid(jidMatch[1]), name: '' };
  }

  return null;
}

export default {
  name: 'ctt',
  alias: ['channeltt', 'ttchannel', 'addch', 'addchannel', 'listch', 'delch'],
  owner: true,
  desc: 'Forward TikTok videos with clean captions to saved WhatsApp Channels',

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
    const cmd = String(ctx.cmd || 'ctt').toLowerCase();

    // ── 1) .addch / .addchannel (Add Channel from WhatsApp) ──
    if (cmd === 'addch' || cmd === 'addchannel') {
      const current = getChannels(ctx.inst);
      const quotedInfo = extractQuotedChannelInfo(msg);
      const rawInput = ctx.text.trim();

      let jid = '';
      let name = '';

      if (quotedInfo?.jid) {
        jid = quotedInfo.jid;
        name = rawInput || quotedInfo.name || `Channel ${current.length + 1}`;
      } else if (rawInput) {
        // Supports: ".addch 120363xxx@newsletter | රැප්" OR ".addch 120363xxx@newsletter රැප්"
        const parts = rawInput.includes('|')
          ? rawInput.split('|').map((s) => s.trim())
          : rawInput.split(/\s+/);
        jid = normalizeChannelJid(parts[0]);
        name = (parts.slice(1).join(' ') || `Channel ${current.length + 1}`).trim();
      }

      if (!jid || !jid.endsWith('@newsletter')) {
        return liveSock.sendMessage(
          ctx.from,
          {
            text:
              `📢 *HOW TO ADD A CHANNEL*\n\n` +
              `1️⃣ *Easy Way:* Forward any post from your WhatsApp Channel to this chat, reply to it and type:\n` +
              `\`${ctx.prefix}addch රැප්\`\n\n` +
              `2️⃣ *Manual Way:*\n` +
              `\`${ctx.prefix}addch 120363xxxxxxx@newsletter | රැප්\`\n\n` +
              `${FOOTER}`
          },
          { quoted: msg }
        );
      }

      if (current.some((c) => c.jid === jid)) {
        return ctx.reply(`⚠️ This channel (\`${jid}\`) is already saved!`);
      }

      // Try fetching live newsletter metadata for exact channel name if user didn't give one
      if (!rawInput && typeof liveSock.newsletterMetadata === 'function') {
        try {
          const meta = await liveSock.newsletterMetadata('jid', jid);
          if (meta?.name) name = meta.name;
        } catch {}
      }

      const updated = [
        ...current,
        { id: `ch_${Date.now()}`, name: name.slice(0, 50), jid }
      ];
      ctx.inst.settings.cttChannels = updated;
      await ctx.save();

      return liveSock.sendMessage(
        ctx.from,
        {
          text:
            `✅ *Channel Added Successfully!*\n\n` +
            `${numBadge(updated.length - 1)} - *${name}*\n` +
            `🆔 \`${jid}\`\n\n` +
            `${FOOTER}`
        },
        { quoted: msg }
      );
    }

    // ── 2) .listch (View Saved Channels) ──
    if (cmd === 'listch') {
      const channels = getChannels(ctx.inst);
      if (!channels.length) {
        return ctx.reply(`📢 No channels saved yet. Use \`${ctx.prefix}addch\` or the Web Panel.`);
      }
      const lines = channels.map((c, i) => `${numBadge(i)} - *${c.name}*\n    └ \`${c.jid}\``).join('\n');
      return liveSock.sendMessage(
        ctx.from,
        { text: `📢 *SAVED CHANNELS (${channels.length})*\n\n${lines}\n\n${FOOTER}` },
        { quoted: msg }
      );
    }

    // ── 3) .delch <number> (Delete Saved Channel) ──
    if (cmd === 'delch') {
      const channels = getChannels(ctx.inst);
      const idx = parseInt(ctx.args[0], 10) - 1;
      if (isNaN(idx) || idx < 0 || idx >= channels.length) {
        return ctx.reply(`❌ Invalid number. Use \`${ctx.prefix}listch\` to check channel numbers.`);
      }
      const removed = channels[idx];
      channels.splice(idx, 1);
      ctx.inst.settings.cttChannels = channels;
      await ctx.save();
      return ctx.reply(`🗑️ Deleted channel: *${removed.name}*`);
    }

    // ── 4) .ctt <tiktok link> (Forward TikTok to Selected Channel) ──
    const channels = getChannels(ctx.inst);
    if (!channels.length) {
      return liveSock.sendMessage(
        ctx.from,
        {
          text:
            `📢 *No Channels Configured!*\n\n` +
            `Add a channel first using \`${ctx.prefix}addch\` or from the Web Settings Panel.\n\n` +
            `${FOOTER}`
        },
        { quoted: msg }
      );
    }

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
            `• *Direct Forward:* \`${ctx.prefix}ctt 1 <tiktok link>\`\n` +
            `• *Add Channel:* \`${ctx.prefix}addch\`\n\n` +
            `${FOOTER}`
        },
        { quoted: msg }
      );
    }

    await liveSock.sendMessage(ctx.from, { react: { text: '⏳', key: msg.key } }).catch(() => {});

    try {
      const ttData = await fetchTikTokData(urlArg);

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

      // Format exactly as requested: 1️⃣ - රැප් / 2️⃣ - tiktok
      const listLines = channels.map((ch, i) => `${numBadge(i)} - ${ch.name}`).join('\n');
      const cardText =
        `📢 *SELECT CHANNEL TO FORWARD*\n\n` +
        `📝 *Caption:* ${ttData.caption ? ttData.caption.slice(0, 120) : '_(No caption)_'}\n\n` +
        `${listLines}\n\n` +
        `_Reply with the number (1, 2, 3...) to send._\n\n` +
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
