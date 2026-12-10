import { downloadContentFromMessage } from 'baileys';
import { saveSettings } from '../auth.js';

const MAX_CACHE = 400;

function getCache(inst) {
  if (!inst._msgCache) inst._msgCache = new Map();
  return inst._msgCache;
}

function cacheMessage(inst, m) {
  const id = m?.key?.id;
  if (!id || !m?.message) return;
  if (m.message.protocolMessage) return;

  const cache = getCache(inst);
  cache.set(id, {
    key: m.key,
    message: m.message,
    pushName: m.pushName || '',
    ts: Date.now()
  });

  if (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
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

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  return Buffer.concat(chunks);
}

function unwrapMessage(raw) {
  let msg = raw;
  if (msg?.ephemeralMessage) msg = msg.ephemeralMessage.message;
  if (msg?.viewOnceMessage) msg = msg.viewOnceMessage.message;
  if (msg?.viewOnceMessageV2) msg = msg.viewOnceMessageV2.message;
  if (msg?.viewOnceMessageV2Extension) msg = msg.viewOnceMessageV2Extension.message;
  return msg;
}

function isViewOnceMsg(raw) {
  if (!raw) return false;
  if (raw.viewOnceMessage || raw.viewOnceMessageV2 || raw.viewOnceMessageV2Extension) return true;
  const inner = raw.ephemeralMessage?.message || raw;
  return Boolean(
    inner?.imageMessage?.viewOnce ||
    inner?.videoMessage?.viewOnce ||
    inner?.audioMessage?.viewOnce
  );
}

async function forwardRecovered(sock, targetJid, rawMsg, header, quoted) {
  const msg = unwrapMessage(rawMsg);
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

  if (msg.stickerMessage) {
    const buf = await streamToBuffer(await downloadContentFromMessage(msg.stickerMessage, 'sticker'));
    await sock.sendMessage(targetJid, { text: header }, quoted ? { quoted } : {});
    await sock.sendMessage(targetJid, { sticker: buf });
    return true;
  }

  if (msg.documentMessage) {
    const buf = await streamToBuffer(await downloadContentFromMessage(msg.documentMessage, 'document'));
    await sock.sendMessage(
      targetJid,
      {
        document: buf,
        mimetype: msg.documentMessage.mimetype || 'application/octet-stream',
        fileName: msg.documentMessage.fileName || 'file',
        caption: header
      },
      quoted ? { quoted } : {}
    );
    return true;
  }

  const txt = msg.conversation || msg.extendedTextMessage?.text || '';
  if (txt) {
    await sock.sendMessage(targetJid, { text: `${header}\n\n${txt}` }, quoted ? { quoted } : {});
    return true;
  }

  return false;
}

export default {
  name: 'antidelete',
  alias: ['anti', 'vv', 'antiviewonce'],
  desc: 'Anti-Delete & Anti-View-Once පාලනය කරන්න',

  settingsSchema: {
    section: 'Anti-Delete & View-Once',
    fields: [
      { key: 'antiDelete', label: 'Anti-Delete Messages', type: 'toggle', default: true },
      { key: 'antiViewOnce', label: 'Auto Anti-View-Once', type: 'toggle', default: true },
      {
        key: 'antiTarget',
        label: 'Recovered Message Destination',
        type: 'select',
        default: 'inbox',
        options: [
          { value: 'inbox', label: 'My Inbox (Bot Self-Chat)' },
          { value: 'from', label: 'Same Chat (Where it happened)' }
        ]
      },
      {
        key: 'antiScope',
        label: 'Active Chat Scope',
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

  onRawMessage: async (sock, m, inst) => {
    try {
      if (!m?.message || m.key?.remoteJid === 'status@broadcast') return;
      const from = m.key.remoteJid;
      const s = inst.settings || {};

      // Unwrap ephemeral if needed before checking protocolMessage
      const inner = m.message?.ephemeralMessage?.message || m.message;
      const protoMsg = inner?.protocolMessage;

      // 1) Handle Deleted Message (REVOKE = 0 or 'REVOKE')
      if (protoMsg && (protoMsg.type === 0 || protoMsg.type === 'REVOKE')) {
        if (s.antiDelete === false) return;
        if (!allowScope(s.antiScope || 'all', from)) return;

        const targetId = protoMsg.key?.id;
        const cached = targetId ? getCache(inst).get(targetId) : null;
        if (!cached) return;

        const senderJid = m.key.participant || protoMsg.key?.participant || from;
        const senderNum = String(senderJid).split('@')[0].split(':')[0];
        const destJid = resolveTargetJid(sock, s.antiTarget || 'inbox', from);
        const header =
          `🗑️ *ANTI-DELETE DETECTED*\n` +
          `👤 From: +${senderNum}${cached.pushName ? ` (${cached.pushName})` : ''}\n` +
          `💬 Chat: ${from.endsWith('@g.us') ? 'Group' : 'Inbox'}`;

        await forwardRecovered(sock, destJid, cached.message, header, destJid === from ? m : null);
        return;
      }

      // 2) Cache incoming messages (including own messages so self-testing works too)
      cacheMessage(inst, m);

      // 3) Auto Anti-View-Once
      if (s.antiViewOnce !== false && !m.key.fromMe && isViewOnceMsg(m.message)) {
        if (!allowScope(s.antiScope || 'all', from)) return;

        const senderJid = m.key.participant || from;
        const senderNum = String(senderJid).split('@')[0].split(':')[0];
        const destJid = resolveTargetJid(sock, s.antiTarget || 'inbox', from);
        const header =
          `👁️ *ANTI-VIEW-ONCE RECOVERED*\n` +
          `👤 From: +${senderNum}${m.pushName ? ` (${m.pushName})` : ''}\n` +
          `💬 Chat: ${from.endsWith('@g.us') ? 'Group' : 'Inbox'}`;

        await forwardRecovered(sock, destJid, m.message, header, destJid === from ? m : null);
      }
    } catch (e) {
      console.error(`[${inst.sessionId}] anti error:`, e?.message || e);
    }
  },

  run: async (sock, m, ctx) => {
    const inst = ctx.inst;
    const s = inst.settings;
    const [sub, val] = ctx.args.map((x) => String(x || '').toLowerCase());

    let msg = m.message;
    if (msg?.ephemeralMessage) msg = msg.ephemeralMessage.message;
    const quoted = msg?.extendedTextMessage?.contextInfo?.quotedMessage;
    if (quoted && !sub) {
      const ok = await forwardRecovered(sock, ctx.from, quoted, '👁️ *VIEW-ONCE UNLOCKED*', m);
      if (ok) return;
    }

    if (sub === 'on' || sub === 'off') {
      if (!ctx.isOwner) return ctx.reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      s.antiDelete = sub === 'on';
      await saveSettings(s, inst.sessionId);
      return ctx.reply(`✅ Anti-Delete → *${sub.toUpperCase()}* (Saved)`);
    }

    if (sub === 'vv' && ['on', 'off'].includes(val)) {
      if (!ctx.isOwner) return ctx.reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      s.antiViewOnce = val === 'on';
      await saveSettings(s, inst.sessionId);
      return ctx.reply(`✅ Anti-View-Once → *${val.toUpperCase()}* (Saved)`);
    }

    if (sub === 'target' && ['inbox', 'from'].includes(val)) {
      if (!ctx.isOwner) return ctx.reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      s.antiTarget = val;
      await saveSettings(s, inst.sessionId);
      return ctx.reply(`✅ Send Destination → *${val.toUpperCase()}* (Saved)`);
    }

    if (sub === 'scope' && ['all', 'inbox', 'group'].includes(val)) {
      if (!ctx.isOwner) return ctx.reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      s.antiScope = val;
      await saveSettings(s, inst.sessionId);
      return ctx.reply(`✅ Chat Scope → *${val.toUpperCase()}* (Saved)`);
    }

    await ctx.reply(
      `*🛡️ ANTI-DELETE & VIEW-ONCE*\n\n` +
      `🗑️ Anti-Delete    : ${s.antiDelete !== false ? 'ON ✅' : 'OFF ❌'}\n` +
      `👁️ Anti-View-Once : ${s.antiViewOnce !== false ? 'ON ✅' : 'OFF ❌'}\n` +
      `📨 Send To        : ${(s.antiTarget || 'inbox').toUpperCase()}\n` +
      `📂 Chat Scope     : ${(s.antiScope || 'all').toUpperCase()}\n\n` +
      `*Commands:*\n` +
      `• ${ctx.prefix}antidelete on/off\n` +
      `• ${ctx.prefix}antidelete vv on/off\n` +
      `• ${ctx.prefix}antidelete target inbox/from\n` +
      `• ${ctx.prefix}antidelete scope all/inbox/group\n` +
      `• Reply to View-Once with ${ctx.prefix}vv`
    );
  }
};
