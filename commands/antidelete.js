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
  const inner = m.message?.ephemeralMessage?.message || m.message;
  if (inner?.protocolMessage) return;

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
  for (let i = 0; i < 4; i++) {
    if (msg?.ephemeralMessage?.message) msg = msg.ephemeralMessage.message;
    else if (msg?.viewOnceMessage?.message) msg = msg.viewOnceMessage.message;
    else if (msg?.viewOnceMessageV2?.message) msg = msg.viewOnceMessageV2.message;
    else if (msg?.viewOnceMessageV2Extension?.message) msg = msg.viewOnceMessageV2Extension.message;
    else break;
  }
  return msg;
}

async function sendRecovered(sock, targetJid, rawMsg, header, quoted) {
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
  alias: ['antidel', 'ad'],
  desc: 'Anti-Delete පාලනය කරන්න',

  settingsSchema: {
    section: 'Anti-Delete',
    fields: [
      { key: 'antiDelete', label: 'Anti-Delete Messages', type: 'toggle', default: true },
      {
        key: 'antiDeleteTarget',
        label: 'Deleted Message Destination',
        type: 'select',
        default: 'inbox',
        options: [
          { value: 'inbox', label: 'My Inbox (Bot Self-Chat)' },
          { value: 'from', label: 'Same Chat (Where it was deleted)' }
        ]
      },
      {
        key: 'antiDeleteScope',
        label: 'Anti-Delete Chat Scope',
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

      const inner = m.message?.ephemeralMessage?.message || m.message;
      const protoMsg = inner?.protocolMessage;

      if (protoMsg && (protoMsg.type === 0 || protoMsg.type === 'REVOKE')) {
        if (s.antiDelete === false) return;
        if (!allowScope(s.antiDeleteScope || 'all', from)) return;

        const targetId = protoMsg.key?.id;
        const cached = targetId ? getCache(inst).get(targetId) : null;
        if (!cached) return;

        const senderJid = m.key.participant || protoMsg.key?.participant || from;
        const senderNum = String(senderJid).split('@')[0].split(':')[0];
        const destJid = resolveTargetJid(sock, s.antiDeleteTarget || 'inbox', from);
        const header =
          `🗑️ *ANTI-DELETE DETECTED*\n` +
          `👤 From: +${senderNum}${cached.pushName ? ` (${cached.pushName})` : ''}\n` +
          `💬 Chat: ${from.endsWith('@g.us') ? 'Group' : 'Inbox'}`;

        await sendRecovered(sock, destJid, cached.message, header, destJid === from ? m : null);
        return;
      }

      cacheMessage(inst, m);
    } catch (e) {
      console.error(`[${inst.sessionId}] antidelete error:`, e?.message || e);
    }
  },

  run: async (sock, m, ctx) => {
    const inst = ctx.inst;
    const s = inst.settings;
    const [sub, val] = ctx.args.map((x) => String(x || '').toLowerCase());

    if (sub === 'on' || sub === 'off') {
      if (!ctx.isOwner) return ctx.reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      s.antiDelete = sub === 'on';
      await saveSettings(s, inst.sessionId);
      return ctx.reply(`✅ Anti-Delete → *${sub.toUpperCase()}* (Saved)`);
    }

    if (sub === 'target' && ['inbox', 'from'].includes(val)) {
      if (!ctx.isOwner) return ctx.reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      s.antiDeleteTarget = val;
      await saveSettings(s, inst.sessionId);
      return ctx.reply(`✅ Anti-Delete Destination → *${val.toUpperCase()}* (Saved)`);
    }

    if (sub === 'scope' && ['all', 'inbox', 'group'].includes(val)) {
      if (!ctx.isOwner) return ctx.reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      s.antiDeleteScope = val;
      await saveSettings(s, inst.sessionId);
      return ctx.reply(`✅ Anti-Delete Scope → *${val.toUpperCase()}* (Saved)`);
    }

    await ctx.reply(
      `*🗑️ ANTI-DELETE*\n\n` +
      `• Status : ${s.antiDelete !== false ? 'ON ✅' : 'OFF ❌'}\n` +
      `• Send To: ${(s.antiDeleteTarget || 'inbox').toUpperCase()}\n` +
      `• Scope  : ${(s.antiDeleteScope || 'all').toUpperCase()}\n\n` +
      `*Usage:*\n` +
      `• ${ctx.prefix}antidelete on/off\n` +
      `• ${ctx.prefix}antidelete target inbox/from\n` +
      `• ${ctx.prefix}antidelete scope all/inbox/group`
    );
  }
};
