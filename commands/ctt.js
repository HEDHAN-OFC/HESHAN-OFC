import axios from 'axios';
import { generateWAMessageFromContent, prepareWAMessageMedia, proto } from 'baileys';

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

function extractInviteCode(text) {
  const m = String(text || '').match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i);
  return m ? m[1] : '';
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

async function searchChannelFromInput(sock, input) {
  const raw = String(input || '').trim();
  const inviteCode = extractInviteCode(raw);

  if (inviteCode) {
    if (typeof sock.newsletterMetadata !== 'function') {
      throw new Error('This Baileys version does not support newsletterMetadata.');
    }
    const meta = await sock.newsletterMetadata('invite', inviteCode);
    const jid = normalizeChannelJid(meta?.id || meta?.jid);
    const name =
      meta?.name ||
      meta?.thread_metadata?.name?.text ||
      meta?.subject ||
      'WhatsApp Channel';
    const subscribers =
      meta?.subscribers ??
      meta?.thread_metadata?.subscribers_count ??
      null;

    if (!jid) throw new Error('Channel not found for this invite link.');
    return { jid, name: String(name).trim(), subscribers, inviteCode };
  }

  const jidMatch = raw.match(/(\d{10,25}@newsletter)/i) || raw.match(/^(\d{10,25})$/);
  if (jidMatch) {
    const jid = normalizeChannelJid(jidMatch[1]);
    let name = '';
    let subscribers = null;
    if (typeof sock.newsletterMetadata === 'function') {
      try {
        const meta = await sock.newsletterMetadata('jid', jid);
        name = meta?.name || meta?.thread_metadata?.name?.text || '';
        subscribers = meta?.subscribers ?? meta?.thread_metadata?.subscribers_count ?? null;
      } catch {}
    }
    return { jid, name: String(name || '').trim(), subscribers, inviteCode: '' };
  }

  return null;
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

// Baileys v7 Newsletter Media Upload & Delivery
async function forwardTikTokToChannel(sock, ttData, channel) {
  const jid = normalizeChannelJid(channel.jid);
  if (!jid) throw new Error('Invalid Channel JID');

  const videoBuf = await downloadVideoBuffer(ttData.videoUrl);
  const cleanCaption = String(ttData.caption || '').trim();

  // Method 1: Native newsletterSendMessage if exposed by Baileys fork
  if (typeof sock.newsletterSendMessage === 'function') {
    const payload = cleanCaption
      ? { video: videoBuf, caption: cleanCaption, mimetype: 'video/mp4' }
      : { video: videoBuf, mimetype: 'video/mp4' };
    return await sock.newsletterSendMessage(jid, payload);
  }

  // Method 2: Newsletter-compatible media preparation (upload with newsletter flag / relayMessage)
  try {
    const media = await prepareWAMessageMedia(
      {
        video: videoBuf,
        caption: cleanCaption || undefined,
        mimetype: 'video/mp4'
      },
      {
        upload: sock.waUploadToServer,
        options: { newsletter: true }
      }
    );

    const waMsg = generateWAMessageFromContent(
      jid,
      proto.Message.fromObject({
        videoMessage: media.videoMessage
      }),
      { userJid: sock.user?.id }
    );

    await sock.relayMessage(jid, waMsg.message, {
      messageId: waMsg.key.id,
      additionalAttributes: {
        mediatype: 'video'
      }
    });

    return waMsg;
  } catch (relayErr) {
    console.warn('[ctt] relayMessage fallback:', relayErr?.message);
    // Method 3: Standard sendMessage with mediatype attribute
    const payload = cleanCaption
      ? { video: videoBuf, caption: cleanCaption, mimetype: 'video/mp4' }
      : { video: videoBuf, mimetype: 'video/mp4' };
    return await sock.sendMessage(jid, payload);
  }
}

export default {
  name: 'ctt',
  alias: ['channeltt', 'ttchannel', 'addch', 'addchannel', 'listch', 'delch', 'testch'],
  owner: true,
  desc: 'Search & add WhatsApp Channels via link and forward TikTok videos with clean captions',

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

      const liveSock = getLiveSock(inst, sock);

      // Case A: Reply "1" to confirm adding searched channel
      if (session.type === 'add_channel') {
        if (idx !== 0) return;
        if (session.busy) return;
        session.busy = true;

        try {
          const current = getChannels(inst);
          if (current.some((c) => c.jid === session.channel.jid)) {
            await liveSock.sendMessage(
              chatId,
              { text: `⚠️ *${session.channel.name}* is already in your channel list!\n\n${FOOTER}` },
              { quoted: msg }
            );
            pendingByCard.delete(cardKey);
            return;
          }

          const updated = [
            ...current,
            {
              id: `ch_${Date.now()}`,
              name: session.channel.name.slice(0, 50),
              jid: session.channel.jid
            }
          ];
          inst.settings.cttChannels = updated;
          await inst.save();
          pendingByCard.delete(cardKey);

          await liveSock.sendMessage(chatId, { react: { text: '✅', key: msg.key } }).catch(() => {});
          await liveSock.sendMessage(
            chatId,
            {
              text:
                `✅ *Channel Added Successfully!*\n\n` +
                `${numBadge(updated.length - 1)} - *${session.channel.name}*\n` +
                `🆔 \`${session.channel.jid}\`\n\n` +
                `Now send \`.ctt <tiktok link>\` to forward videos!\n\n` +
                `${FOOTER}`
            },
            { quoted: msg }
          );
        } finally {
          session.busy = false;
        }
        return;
      }

      // Case B: Reply "1, 2, 3..." to forward TikTok video to selected channel
      if (session.type === 'forward_tt') {
        const targetChannel = session.channels[idx];
        if (!targetChannel) return;

        if (session.busy) return;
        session.busy = true;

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
      }
    } catch (err) {
      console.error('[ctt-reply]', err?.message || err);
      const liveSock = getLiveSock(inst, sock);
      await liveSock.sendMessage(msg.key.remoteJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await liveSock
        .sendMessage(
          msg.key.remoteJid,
          { text: `❌ *Failed:* ${err?.message || 'Error'}\n\n${FOOTER}` },
          { quoted: msg }
        )
        .catch(() => {});
    }
  },

  run: async (sock, msg, ctx) => {
    const liveSock = getLiveSock(ctx.inst, sock);
    const cmd = String(ctx.cmd || 'ctt').toLowerCase();
    const rawText = ctx.text.trim();

    const hasChannelLink = /whatsapp\.com\/channel\/[A-Za-z0-9_-]+/i.test(rawText);

    // ── 1) .addch <channel link> [optional custom name] ──
    if (cmd === 'addch' || cmd === 'addchannel' || (cmd === 'ctt' && hasChannelLink)) {
      if (!rawText) {
        return liveSock.sendMessage(
          ctx.from,
          {
            text:
              `📢 *SEARCH & ADD WHATSAPP CHANNEL*\n\n` +
              `Send your WhatsApp Channel invite link:\n` +
              `\`${ctx.prefix}addch https://whatsapp.com/channel/0029VaXXXXXX\`\n\n` +
              `_(Optional custom name: \`${ctx.prefix}addch <link> | රැප්\`)_\n\n` +
              `${FOOTER}`
          },
          { quoted: msg }
        );
      }

      await liveSock.sendMessage(ctx.from, { react: { text: '🔍', key: msg.key } }).catch(() => {});

      try {
        const [linkPart, customNamePart] = rawText.includes('|')
          ? rawText.split('|').map((s) => s.trim())
          : [rawText, ''];

        const found = await searchChannelFromInput(liveSock, linkPart);
        if (!found || !found.jid) {
          await liveSock.sendMessage(ctx.from, { react: { text: '❌', key: msg.key } }).catch(() => {});
          return ctx.reply(`❌ Could not find a valid WhatsApp Channel from that link.`);
        }

        const finalName = (customNamePart || found.name || `Channel ${getChannels(ctx.inst).length + 1}`).trim();
        const subsLine = found.subscribers !== null ? `\n👥 *Followers:* ${found.subscribers}` : '';

        const cardText =
          `╭━━━〔 🔍 *CHANNEL FOUND* 〕━━━╮\n` +
          `┃\n` +
          `┃ 📢 *Name:* ${finalName}\n` +
          `┃ 🆔 *JID:* \`${found.jid}\`${subsLine ? `\n┃ 👥 *Followers:* ${found.subscribers}` : ''}\n` +
          `┃\n` +
          `╰━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
          `1️⃣ - *Select & Add Channel*\n\n` +
          `_Reply *1* to save this channel._\n\n` +
          `${FOOTER}`;

        const sentCard = await liveSock.sendMessage(ctx.from, { text: cardText }, { quoted: msg });
        await liveSock.sendMessage(ctx.from, { react: { text: '✅', key: msg.key } }).catch(() => {});

        const cardId = sentCard?.key?.id;
        if (cardId) {
          pendingByCard.set(`${getBotKey(liveSock, ctx.inst)}:${ctx.from}:${cardId}`, {
            type: 'add_channel',
            channel: { jid: found.jid, name: finalName },
            at: Date.now()
          });
          if (pendingByCard.size > MAX_SESSIONS) {
            pendingByCard.delete(pendingByCard.keys().next().value);
          }
        }
        return;
      } catch (err) {
        await liveSock.sendMessage(ctx.from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        return ctx.reply(`❌ *Channel Search Error:* ${err?.message || 'Unable to fetch channel info'}`);
      }
    }

    // ── 2) .listch ──
    if (cmd === 'listch') {
      const channels = getChannels(ctx.inst);
      if (!channels.length) {
        return ctx.reply(`📢 No channels saved yet. Send \`${ctx.prefix}addch <channel link>\` to add one.`);
      }
      const lines = channels.map((c, i) => `${numBadge(i)} - *${c.name}*\n    └ \`${c.jid}\``).join('\n');
      return liveSock.sendMessage(
        ctx.from,
        { text: `📢 *SAVED CHANNELS (${channels.length})*\n\n${lines}\n\n${FOOTER}` },
        { quoted: msg }
      );
    }

    // ── 3) .delch <number> ──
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

    // ── 4) .testch <number> (Diagnostic test send to verify channel posting) ──
    if (cmd === 'testch') {
      const channels = getChannels(ctx.inst);
      const idx = Math.max(0, (parseInt(ctx.args[0], 10) || 1) - 1);
      const target = channels[idx];
      if (!target) return ctx.reply('❌ No channel found at that number.');
      try {
        await liveSock.sendMessage(target.jid, { text: '✅ Test post from HESHAN OFC Bot' });
        return ctx.reply(`✅ Test text sent to *${target.name}* (\`${target.jid}\`). Check your channel!`);
      } catch (e) {
        return ctx.reply(`❌ Test failed: ${e?.message || e}`);
      }
    }

    // ── 5) .ctt <tiktok link> ──
    const channels = getChannels(ctx.inst);
    if (!channels.length) {
      return liveSock.sendMessage(
        ctx.from,
        {
          text:
            `📢 *No Channels Saved!*\n\n` +
            `First add your channel using its link:\n` +
            `\`${ctx.prefix}addch https://whatsapp.com/channel/0029VaXXXXXX\`\n\n` +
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
            `• *Forward Video:* \`${ctx.prefix}ctt <tiktok link>\`\n` +
            `• *Add Channel:* \`${ctx.prefix}addch <channel link>\`\n` +
            `• *Saved Channels:* \`${ctx.prefix}listch\`\n` +
            `• *Delete Channel:* \`${ctx.prefix}delch 1\`\n\n` +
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
          type: 'forward_tt',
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
