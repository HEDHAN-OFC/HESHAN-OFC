import { downloadContentFromMessage, downloadMediaMessage } from 'baileys';

const VV_EMOJIS = new Set(
  [
    '🌝', '😁', '❤️', '💗', '😗', '🥺', '🤭', '💔', '🎭', '😹',
    '🥵', '☺️', '🤫', '🫶', '😋', '🙂', '🥲', '🖤', '🤍', '🌚',
    '😒', '🫢', '✊', '👎', '🙏', '🖕', '👍', '🙄'
  ].map((e) => e.replace(/\uFE0F/g, ''))
);

// ctx.inst නැති වුනත් වැඩ කරන්න module-level state
const state = {
  settings: { antiViewOnce: true, vvTarget: 'inbox', vvScope: 'all' },
  cache: new Map()
};

const getSettings = (inst) => {
  if (inst?.settings) {
    const s = inst.settings;
    if (s.antiViewOnce === undefined) s.antiViewOnce = true;
    if (!s.vvTarget) s.vvTarget = 'inbox';
    if (!s.vvScope) s.vvScope = 'all';
    return s;
  }
  return state.settings;
};

const normalizeEmoji = (str) => String(str || '').trim().replace(/\uFE0F/g, '');

const allowScope = (scope, jid) => {
  const isGroup = String(jid || '').endsWith('@g.us');
  if (scope === 'group') return isGroup;
  if (scope === 'inbox') return !isGroup;
  return true;
};

const botJid = (sock, fallback) => {
  const num = sock?.user?.id ? sock.user.id.split('@')[0].split(':')[0] : '';
  return num ? `${num}@s.whatsapp.net` : fallback;
};

function unwrapAll(raw) {
  let msg = raw;
  for (let i = 0; i < 6; i++) {
    if (!msg || typeof msg !== 'object') break;
    if (msg.deviceSentMessage?.message) msg = msg.deviceSentMessage.message;
    else if (msg.ephemeralMessage?.message) msg = msg.ephemeralMessage.message;
    else if (msg.documentWithCaptionMessage?.message) msg = msg.documentWithCaptionMessage.message;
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
  if (raw.imageMessage?.viewOnce || raw.videoMessage?.viewOnce || raw.audioMessage?.viewOnce) return raw;
  return null;
}

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  return Buffer.concat(chunks);
}

async function downloadVvBuffer(payload, mediaObj, mediaType) {
  try {
    const stream = await downloadContentFromMessage(mediaObj, mediaType);
    const buf = await streamToBuffer(stream);
    if (buf?.length > 0) return buf;
  } catch {}

  const buf = await downloadMediaMessage(payload, 'buffer', {});
  if (!buf || buf.length === 0) throw new Error('Empty media buffer');
  return buf;
}

async function dispatchViewOnce({ sock, m, from, settings, viewOnce, stanzaId, participant, isAuto }) {
  let mediaType = null;
  let mediaObj = null;
  if (viewOnce.imageMessage) { mediaType = 'image'; mediaObj = viewOnce.imageMessage; }
  else if (viewOnce.videoMessage) { mediaType = 'video'; mediaObj = viewOnce.videoMessage; }
  else if (viewOnce.audioMessage) { mediaType = 'audio'; mediaObj = viewOnce.audioMessage; }
  if (!mediaType) return false;

  if (!isAuto) sock.sendMessage(from, { react: { text: '⏳', key: m.key } }).catch(() => {});

  const payload = {
    key: {
      remoteJid: from,
      id: stanzaId || m.key.id,
      participant: participant || m.key.participant || from
    },
    message: { ...viewOnce }
  };

  const buffer = await downloadVvBuffer(payload, mediaObj, mediaType);

  const dest = settings.vvTarget === 'from' ? 'from' : 'inbox';
  const targetJid = dest === 'from' ? from : botJid(sock, from);
  const senderJid = participant || m.key.participant || from;
  const senderNum = String(senderJid).split('@')[0].split(':')[0];
  const isGroup = from.endsWith('@g.us');

  const header =
    `👁️ *UNLOCKED VIEW-ONCE*\n` +
    `👤 From: +${senderNum}\n` +
    `💬 Origin: ${isGroup ? 'Group' : 'Inbox'}\n` +
    `📍 Sent To: ${dest === 'inbox' ? 'My Inbox' : 'Same Chat'}`;

  const opt = targetJid === from ? { quoted: m } : {};
  const cap = mediaObj.caption ? `${header}\n\n${mediaObj.caption}` : header;

  if (mediaType === 'image') {
    await sock.sendMessage(targetJid, { image: buffer, caption: cap }, opt);
  } else if (mediaType === 'video') {
    await sock.sendMessage(targetJid, { video: buffer, caption: cap }, opt);
  } else {
    await sock.sendMessage(targetJid, { text: header }, opt);
    await sock.sendMessage(
      targetJid,
      { audio: buffer, mimetype: mediaObj.mimetype || 'audio/mp4', ptt: Boolean(mediaObj.ptt) },
      opt
    );
  }

  if (!isAuto) {
    sock.sendMessage(from, { react: { text: dest === 'inbox' ? '📥' : '🔓', key: m.key } }).catch(() => {});
  }
  return true;
}

async function processQuotedViewOnce(sock, m, from, settings) {
  const raw = unwrapAll(m.message);
  const ctxInfo =
    raw?.extendedTextMessage?.contextInfo ||
    raw?.imageMessage?.contextInfo ||
    raw?.videoMessage?.contextInfo;
  if (!ctxInfo) return false;

  const stanzaId = ctxInfo.stanzaId;
  let viewOnce = extractViewOnce(ctxInfo.quotedMessage);
  if (!viewOnce && stanzaId && state.cache.has(stanzaId)) {
    viewOnce = state.cache.get(stanzaId).viewOnce;
  }
  if (!viewOnce) return false;

  return dispatchViewOnce({
    sock, m, from, settings, viewOnce, stanzaId,
    participant: ctxInfo.participant || from,
    isAuto: false
  });
}

async function persist(inst, settings) {
  try {
    const { saveSettings } = await import('../auth.js');
    if (typeof saveSettings === 'function') await saveSettings(settings, inst?.sessionId);
  } catch {}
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
        key: 'vvTarget', label: 'View-Once Destination', type: 'select', default: 'inbox',
        options: [
          { value: 'inbox', label: 'My Inbox (Bot Self-Chat)' },
          { value: 'from', label: 'Same Chat (Where it was sent)' }
        ]
      },
      {
        key: 'vvScope', label: 'View-Once Chat Scope', type: 'select', default: 'all',
        options: [
          { value: 'all', label: 'All Chats (Inbox + Groups)' },
          { value: 'inbox', label: 'Inbox Only' },
          { value: 'group', label: 'Groups Only' }
        ]
      }
    ]
  },

  // Auto mode + emoji trigger (loader එක onRawMessage support කරනවා නම්)
  onRawMessage: async (sock, m, inst) => {
    try {
      if (!m?.message || m.key?.remoteJid === 'status@broadcast') return;
      const from = m.key.remoteJid;
      const settings = getSettings(inst);

      const viewOnce = extractViewOnce(m.message);
      if (viewOnce) {
        if (m.key?.id) {
          state.cache.set(m.key.id, { viewOnce, ts: Date.now() });
          if (state.cache.size > 150) state.cache.delete(state.cache.keys().next().value);
        }
        if (settings.antiViewOnce !== false && allowScope(settings.vvScope, from)) {
          await dispatchViewOnce({
            sock, m, from, settings, viewOnce,
            stanzaId: m.key.id,
            participant: m.key.participant || from,
            isAuto: true
          });
        }
        return;
      }

      const inner = unwrapAll(m.message);
      const txt = inner?.conversation || inner?.extendedTextMessage?.text || '';
      if (!VV_EMOJIS.has(normalizeEmoji(txt))) return;

      await processQuotedViewOnce(sock, m, from, settings);
    } catch (e) {
      console.error('vv error:', e?.message || e);
      sock.sendMessage(m.key.remoteJid, { react: { text: '❌', key: m.key } }).catch(() => {});
    }
  },

  run: async (sock, m, ctx = {}) => {
    const from = ctx.from || m.key.remoteJid;
    const inst = ctx.inst;
    const settings = getSettings(inst);
    const reply = (text) => sock.sendMessage(from, { text }, { quoted: m });
    const prefix = ctx.prefix || '.';
    const isOwner = ctx.isOwner ?? m.key.fromMe ?? true;

    // ctx.args නැත්නම් text එකෙන්ම parse කරනවා
    let args = ctx.args;
    if (!Array.isArray(args)) {
      const inner = unwrapAll(m.message);
      const body = inner?.conversation || inner?.extendedTextMessage?.text || '';
      args = body.trim().split(/\s+/).slice(1);
    }
    const [sub, val] = args.map((x) => String(x || '').toLowerCase());

    if (sub === 'on' || sub === 'off') {
      if (!isOwner) return reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      settings.antiViewOnce = sub === 'on';
      await persist(inst, settings);
      return reply(`✅ Auto Anti-View-Once → *${sub.toUpperCase()}* (Saved)`);
    }

    if (sub === 'target' && ['inbox', 'from'].includes(val)) {
      if (!isOwner) return reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      settings.vvTarget = val;
      await persist(inst, settings);
      return reply(`✅ View-Once Destination → *${val.toUpperCase()}* (Saved)`);
    }

    if (sub === 'scope' && ['all', 'inbox', 'group'].includes(val)) {
      if (!isOwner) return reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      settings.vvScope = val;
      await persist(inst, settings);
      return reply(`✅ View-Once Scope → *${val.toUpperCase()}* (Saved)`);
    }

    try {
      if (await processQuotedViewOnce(sock, m, from, settings)) return;
    } catch (e) {
      sock.sendMessage(from, { react: { text: '❌', key: m.key } }).catch(() => {});
      return reply(`❌ VV Error: ${e?.message || e}`);
    }

    await reply(
      `*👁️ ANTI-VIEW-ONCE*\n\n` +
      `• Auto VV : ${settings.antiViewOnce !== false ? 'ON ✅' : 'OFF ❌'}\n` +
      `• Send To : ${(settings.vvTarget || 'inbox').toUpperCase()}\n` +
      `• Scope   : ${(settings.vvScope || 'all').toUpperCase()}\n\n` +
      `*Usage:*\n` +
      `• Reply to View-Once with ${prefix}vv or trigger emoji\n` +
      `• ${prefix}vv on/off\n` +
      `• ${prefix}vv target inbox/from\n` +
      `• ${prefix}vv scope all/inbox/group`
    );
  }
};
