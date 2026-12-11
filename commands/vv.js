import { downloadMediaMessage, downloadContentFromMessage } from 'baileys';
import { saveSettings } from '../auth.js';

const VV_EMOJIS = new Set(
  [
    '🌝', '😁', '❤️', '💗', '😗', '🥺', '🤭', '💔', '🎭', '😹',
    '🥵', '☺️', '🤫', '🫶', '😋', '🙂', '🥲', '🖤', '🤍', '🌚',
    '😒', '🫢', '✊', '👎', '🙏', '🖕', '👍', '🙄'
  ].map((e) => e.replace(/\uFE0F/g, ''))
);

const normalizeEmoji = (str) => String(str || '').trim().replace(/\uFE0F/g, '');

function getVvCache(inst) {
  if (!inst._vvCache) inst._vvCache = new Map();
  return inst._vvCache;
}

function allowScope(scope, jid) {
  const isGroup = String(jid || '').endsWith('@g.us');
  if (scope === 'group') return isGroup;
  if (scope === 'inbox') return !isGroup;
  return true;
}

function resolveTargetJid(sock, target, from) {
  if (target === 'from') return from;
  const botNum = sock?.user?.id ? sock.user.id.split('@')[0].split(':')[0] : '';
  return botNum ? `${botNum}@s.whatsapp.net` : from;
}

function unwrapAll(raw) {
  let msg = raw;
  for (let i = 0; i < 6; i++) {
    if (!msg || typeof msg !== 'object') break;
    if (msg.deviceSentMessage?.message) msg = msg.deviceSentMessage.message;
    else if (msg.ephemeralMessage?.message) msg = msg.ephemeralMessage.message;
    else break;
  }
  return msg;
}

function extractViewOnce(raw, depth = 0) {
  if (!raw || typeof raw !== 'object' || depth > 6) return null;
  if (raw.viewOnceMessageV2?.message) return raw.viewOnceMessageV2.message;
  if (raw.viewOnceMessage?.message) return raw.viewOnceMessage.message;
  if (raw.viewOnceMessageV2Extension?.message) return raw.viewOnceMessageV2Extension.message;
  if (raw.ephemeralMessage?.message) return extractViewOnce(raw.ephemeralMessage.message, depth + 1);
  if (raw.deviceSentMessage?.message) return extractViewOnce(raw.deviceSentMessage.message, depth + 1);
  if (raw.imageMessage?.viewOnce || raw.videoMessage?.viewOnce || raw.audioMessage?.viewOnce) {
    return raw;
  }
  return null;
}

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  return Buffer.concat(chunks);
}

async function downloadVvBuffer(sock, payload, mediaObj, mediaType) {
  // 1) Primary: downloadMediaMessage with reuploadRequest
  try {
    const buf = await downloadMediaMessage(
      payload,
      'buffer',
      {},
      { reuploadRequest: sock.updateMediaMessage }
    );
    if (buf && buf.length > 0) return buf;
  } catch {}

  // 2) Fallback: downloadContentFromMessage
  const stream = await downloadContentFromMessage(mediaObj, mediaType);
  const buf = await streamToBuffer(stream);
  if (!buf || buf.length === 0) throw new Error('Empty media buffer');
  return buf;
}

async function dispatchViewOnce({ sock, m, inst, viewOnce, stanzaId, participant, isAuto = false }) {
  const from = m.key.remoteJid;
  const s = inst.settings || {};

  let mediaType = null;
  let mediaObj = null;
  if (viewOnce.imageMessage) {
    mediaType = 'image';
    mediaObj = viewOnce.imageMessage;
  } else if (viewOnce.videoMessage) {
    mediaType = 'video';
    mediaObj = viewOnce.videoMessage;
  } else if (viewOnce.audioMessage) {
    mediaType = 'audio';
    mediaObj = viewOnce.audioMessage;
  }
  if (!mediaType || !mediaObj) return false;

  if (!isAuto) {
    sock.sendMessage(from, { react: { text: '⏳', key: m.key } }).catch(() => {});
  }

  const decryptPayload = {
    key: {
      remoteJid: from,
      id: stanzaId || m.key.id,
      participant: participant || m.key.participant || from
    },
    message: { ...viewOnce }
  };

  const buffer = await downloadVvBuffer(sock, decryptPayload, mediaObj, mediaType);

  const dest = s.vvTarget === 'from' ? 'from' : 'inbox';
  const targetJid = resolveTargetJid(sock, dest, from);
  const senderJid = participant || m.key.participant || from;
  const senderNum = String(senderJid).split('@')[0].split(':')[0];
  const isGroup = from.endsWith('@g.us');

  const header =
    `👁️ *UNLOCKED VIEW-ONCE*\n` +
    `👤 From: +${senderNum}\n` +
    `💬 Origin: ${isGroup ? 'Group' : 'Inbox'}\n` +
    `📍 Sent To: ${dest === 'inbox' ? 'My Inbox' : 'Same Chat'}`;

  const quoteOpt = targetJid === from ? { quoted: m } : {};

  if (mediaType === 'image') {
    const cap = mediaObj.caption ? `${header}\n\n${mediaObj.caption}` : header;
    await sock.sendMessage(targetJid, { image: buffer, caption: cap }, quoteOpt);
  } else if (mediaType === 'video') {
    const cap = mediaObj.caption ? `${header}\n\n${mediaObj.caption}` : header;
    await sock.sendMessage(targetJid, { video: buffer, caption: cap }, quoteOpt);
  } else if (mediaType === 'audio') {
    await sock.sendMessage(targetJid, { text: header }, quoteOpt);
    await sock.sendMessage(
      targetJid,
      {
        audio: buffer,
        mimetype: mediaObj.mimetype || 'audio/mp4',
        ptt: Boolean(mediaObj.ptt)
      },
      quoteOpt
    );
  }

  if (!isAuto) {
    sock.sendMessage(from, { react: { text: dest === 'inbox' ? '📥' : '🔓', key: m.key } }).catch(() => {});
  }
  return true;
}

async function processQuotedViewOnce(sock, m, inst) {
  const rawMsg = unwrapAll(m.message);
  const contextInfo =
    rawMsg?.extendedTextMessage?.contextInfo ||
    rawMsg?.imageMessage?.contextInfo ||
    rawMsg?.videoMessage?.contextInfo;

  if (!contextInfo) return false;

  const stanzaId = contextInfo.stanzaId;
  const quoted = contextInfo.quotedMessage;

  // Check quotedMessage first, then fallback to VV Cache by stanzaId
  let viewOnce = extractViewOnce(quoted);
  if (!viewOnce && stanzaId && getVvCache(inst).has(stanzaId)) {
    viewOnce = getVvCache(inst).get(stanzaId).viewOnce;
  }

  if (!viewOnce) return false;

  return await dispatchViewOnce({
    sock,
    m,
    inst,
    viewOnce,
    stanzaId,
    participant: contextInfo.participant || m.key.remoteJid,
    isAuto: false
  });
}

export default {
  name: 'vv',
  alias: ['viewonce', 'antivv'],
  desc: 'View-Once unlock & Auto Anti-View-Once පාලනය කරන්න',

  settingsSchema: {
    section: 'Anti-View-Once',
    fields: [
      { key: 'antiViewOnce', label: 'Auto Anti-View-Once', type: 'toggle', default: true },
      {
        key: 'vvTarget',
        label: 'View-Once Destination',
        type: 'select',
        default: 'inbox',
        options: [
          { value: 'inbox', label: 'My Inbox (Bot Self-Chat)' },
          { value: 'from', label: 'Same Chat (Where it was sent)' }
        ]
      },
      {
        key: 'vvScope',
        label: 'View-Once Chat Scope',
        type: 'select',
        default: 'all',
        options: [
          { value: 'all', label: 'All Chats (Inbox + Groups)' },
          { value: 'inbox', label: 'Inbox Only' },
          { value: 'group', label: 'Groups Only' }
        ]
      }
    ]
  },

  // Handles: 1) Caching incoming VV, 2) Auto Anti-VV, 3) Emoji Reply on VV (works even with deviceSentMessage)
  onRawMessage: async (sock, m, inst) => {
    try {
      if (!m?.message || m.key?.remoteJid === 'status@broadcast') return;
      const from = m.key.remoteJid;
      const s = inst.settings || {};

      // A) Incoming View-Once message -> Cache it + Auto unlock if enabled
      const viewOnce = extractViewOnce(m.message);
      if (viewOnce) {
        const cache = getVvCache(inst);
        if (m.key?.id) {
          cache.set(m.key.id, { viewOnce, ts: Date.now() });
          if (cache.size > 150) cache.delete(cache.keys().next().value);
        }

        if (s.antiViewOnce !== false && allowScope(s.vvScope || 'all', from)) {
          await dispatchViewOnce({
            sock,
            m,
            inst,
            viewOnce,
            stanzaId: m.key.id,
            participant: m.key.participant || from,
            isAuto: true
          });
        }
        return;
      }

      // B) Emoji reply check (ignores normal emoji messages 100%)
      const inner = unwrapAll(m.message);
      const txt =
        inner?.conversation ||
        inner?.extendedTextMessage?.text ||
        '';

      const clean = normalizeEmoji(txt);
      if (!clean || !VV_EMOJIS.has(clean)) return;

      await processQuotedViewOnce(sock, m, inst);
    } catch (e) {
      console.error(`[${inst.sessionId}] vv error:`, e?.message || e);
    }
  },

  // Manual command: .vv (reply) | .vv on/off | .vv target | .vv scope
  run: async (sock, m, ctx) => {
    const inst = ctx.inst;
    const s = inst.settings;
    const [sub, val] = ctx.args.map((x) => String(x || '').toLowerCase());

    if (sub === 'on' || sub === 'off') {
      if (!ctx.isOwner) return ctx.reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      s.antiViewOnce = sub === 'on';
      await saveSettings(s, inst.sessionId);
      return ctx.reply(`✅ Auto Anti-View-Once → *${sub.toUpperCase()}* (Saved)`);
    }

    if (sub === 'target' && ['inbox', 'from'].includes(val)) {
      if (!ctx.isOwner) return ctx.reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      s.vvTarget = val;
      await saveSettings(s, inst.sessionId);
      return ctx.reply(`✅ View-Once Destination → *${val.toUpperCase()}* (Saved)`);
    }

    if (sub === 'scope' && ['all', 'inbox', 'group'].includes(val)) {
      if (!ctx.isOwner) return ctx.reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      s.vvScope = val;
      await saveSettings(s, inst.sessionId);
      return ctx.reply(`✅ View-Once Scope → *${val.toUpperCase()}* (Saved)`);
    }

    try {
      const handled = await processQuotedViewOnce(sock, m, inst);
      if (handled) return;
    } catch (e) {
      sock.sendMessage(ctx.from, { react: { text: '⚠️', key: m.key } }).catch(() => {});
      return ctx.reply(`❌ Could not decrypt view-once (${e.message})`);
    }

    await ctx.reply(
      `*👁️ ANTI-VIEW-ONCE*\n\n` +
      `• Auto VV : ${s.antiViewOnce !== false ? 'ON ✅' : 'OFF ❌'}\n` +
      `• Send To : ${(s.vvTarget || 'inbox').toUpperCase()}\n` +
      `• Scope   : ${(s.vvScope || 'all').toUpperCase()}\n\n` +
      `*Usage:*\n` +
      `• Reply to View-Once with ${ctx.prefix}vv or trigger emoji\n` +
      `• ${ctx.prefix}vv on/off\n` +
      `• ${ctx.prefix}vv target inbox/from\n` +
      `• ${ctx.prefix}vv scope all/inbox/group`
    );
  }
};
