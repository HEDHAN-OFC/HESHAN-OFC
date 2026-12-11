import { downloadContentFromMessage } from 'baileys';
import { saveSettings } from '../auth.js';

const VV_EMOJIS = new Set(
  [
    '🌝', '😁', '❤️', '💗', '😗', '🥺', '🤭', '💔', '🎭', '😹',
    '🥵', '☺️', '🤫', '🫶', '😋', '🙂', '🥲', '🖤', '🤍', '🌚',
    '😒', '🫢', '✊', '👎', '🙏', '🖕', '👍', '🙄'
  ].map((e) => e.replace(/\uFE0F/g, ''))
);

const normalizeEmoji = (str) => String(str || '').trim().replace(/\uFE0F/g, '');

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

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  return Buffer.concat(chunks);
}

// Unwrap all possible Baileys v7 wrappers (including deviceSentMessage)
function unwrapAll(raw) {
  let msg = raw;
  for (let i = 0; i < 6; i++) {
    if (!msg || typeof msg !== 'object') break;
    if (msg.deviceSentMessage?.message) msg = msg.deviceSentMessage.message;
    else if (msg.ephemeralMessage?.message) msg = msg.ephemeralMessage.message;
    else if (msg.viewOnceMessage?.message) msg = msg.viewOnceMessage.message;
    else if (msg.viewOnceMessageV2?.message) msg = msg.viewOnceMessageV2.message;
    else if (msg.viewOnceMessageV2Extension?.message) msg = msg.viewOnceMessageV2Extension.message;
    else break;
  }
  return msg;
}

// Extract quotedMessage even when wrapped in deviceSentMessage / ephemeralMessage
function getQuotedMessage(raw) {
  const msg = unwrapAll(raw);
  return (
    msg?.extendedTextMessage?.contextInfo?.quotedMessage ||
    msg?.imageMessage?.contextInfo?.quotedMessage ||
    msg?.videoMessage?.contextInfo?.quotedMessage ||
    null
  );
}

// Deep check if a message is View-Once
function isViewOnceMsg(raw, depth = 0) {
  if (!raw || typeof raw !== 'object' || depth > 6) return false;
  if (raw.viewOnceMessage || raw.viewOnceMessageV2 || raw.viewOnceMessageV2Extension) return true;
  if (raw.imageMessage?.viewOnce || raw.videoMessage?.viewOnce || raw.audioMessage?.viewOnce) return true;
  if (raw.deviceSentMessage?.message) return isViewOnceMsg(raw.deviceSentMessage.message, depth + 1);
  if (raw.ephemeralMessage?.message) return isViewOnceMsg(raw.ephemeralMessage.message, depth + 1);
  return false;
}

async function sendUnlocked(sock, targetJid, rawMsg, header, quoted) {
  const msg = unwrapAll(rawMsg);
  if (!msg) return false;

  if (msg.imageMessage) {
    const buf = await streamToBuffer(await downloadContentFromMessage(msg.imageMessage, 'image'));
    const cap = msg.imageMessage.caption ? `${header}\n\n${msg.imageMessage.caption}` : header;
    await sock.sendMessage(targetJid, { image: buf, caption: cap }, quoted ? { quoted } : {});
    return true;
  }

  if (msg.videoMessage) {
    const buf = await streamToBuffer(await downloadContentFromMessage(msg.videoMessage, 'video'));
    const cap = msg.videoMessage.caption ? `${header}\n\n${msg.videoMessage.caption}` : header;
    await sock.sendMessage(targetJid, { video: buf, caption: cap }, quoted ? { quoted } : {});
    return true;
  }

  if (msg.audioMessage) {
    const buf = await streamToBuffer(await downloadContentFromMessage(msg.audioMessage, 'audio'));
    await sock.sendMessage(targetJid, { text: header }, quoted ? { quoted } : {});
    await sock.sendMessage(targetJid, {
      audio: buf,
      mimetype: msg.audioMessage.mimetype || 'audio/mp4',
      ptt: Boolean(msg.audioMessage.ptt)
    });
    return true;
  }

  return false;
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

  // 1) Auto Anti-View-Once
  onRawMessage: async (sock, m, inst) => {
    try {
      if (!m?.message || m.key?.remoteJid === 'status@broadcast') return;
      const s = inst.settings || {};
      if (s.antiViewOnce === false) return;
      if (!isViewOnceMsg(m.message)) return;

      const from = m.key.remoteJid;
      if (!allowScope(s.vvScope || 'all', from)) return;

      const senderJid = m.key.participant || from;
      const senderNum = String(senderJid).split('@')[0].split(':')[0];
      const destJid = resolveTargetJid(sock, s.vvTarget || 'inbox', from);
      const header =
        `👁️ *ANTI-VIEW-ONCE RECOVERED*\n` +
        `👤 From: +${senderNum}${m.pushName ? ` (${m.pushName})` : ''}\n` +
        `💬 Chat: ${from.endsWith('@g.us') ? 'Group' : 'Inbox'}`;

      await sendUnlocked(sock, destJid, m.message, header, destJid === from ? m : null);
    } catch (e) {
      console.error(`[${inst.sessionId}] vv auto error:`, e?.message || e);
    }
  },

  // 2) Emoji reply on View-Once ONLY (normal emoji messages are 100% ignored)
  onMessage: async (sock, m, inst, text) => {
    try {
      const clean = normalizeEmoji(text);
      if (!VV_EMOJIS.has(clean)) return;

      const quoted = getQuotedMessage(m.message);
      if (!quoted || !isViewOnceMsg(quoted)) return;

      const s = inst.settings || {};
      const from = m.key.remoteJid;
      const destJid = resolveTargetJid(sock, s.vvTarget || 'inbox', from);

      await sendUnlocked(
        sock,
        destJid,
        quoted,
        '👁️ *VIEW-ONCE UNLOCKED*',
        destJid === from ? m : null
      );
    } catch (e) {
      console.error(`[${inst.sessionId}] vv emoji error:`, e?.message || e);
    }
  },

  // 3) Manual command: .vv (reply) | .vv on/off | .vv target | .vv scope
  run: async (sock, m, ctx) => {
    const inst = ctx.inst;
    const s = inst.settings;
    const [sub, val] = ctx.args.map((x) => String(x || '').toLowerCase());

    const quoted = getQuotedMessage(m.message);
    if (quoted && !sub) {
      if (!isViewOnceMsg(quoted)) return ctx.reply('⚠️ View-Once message එකකට reply කරලා ගහන්න.');
      const destJid = resolveTargetJid(sock, s.vvTarget || 'inbox', ctx.from);
      const ok = await sendUnlocked(
        sock,
        destJid,
        quoted,
        '👁️ *VIEW-ONCE UNLOCKED*',
        destJid === ctx.from ? m : null
      );
      if (ok) return;
      return ctx.reply('❌ View-Once media එක download කරන්න බැරි වුණා (දැනටමත් expire වෙලා ඇති).');
    }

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
