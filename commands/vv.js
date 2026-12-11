import { downloadContentFromMessage, downloadMediaMessage } from 'baileys';

const VV_EMOJIS = new Set(
  [
    '🌝', '😁', '❤️', '💗', '😗', '🥺', '🤭', '💔', '🎭', '😹',
    '🥵', '☺️', '🤫', '🫶', '😋', '🙂', '🥲', '🖤', '🤍', '🌚',
    '😒', '🫢', '✊', '👎', '🙏', '🖕', '👍', '🙄'
  ].map((e) => e.replace(/\uFE0F/g, ''))
);

// Module-level state (ctx.inst නැති වුනත් වැඩ කරන්න)
const state = {
  settings: { antiViewOnce: true, vvTarget: 'inbox', vvScope: 'all' },
  cache: new Map(),   // msgId -> { viewOnce, ts }
  done: new Set(),    // auto-unlock කළ msgId (double dispatch වළක්වන්න)
  inst: null
};

const getSettings = (inst) => {
  const i = inst || state.inst;
  if (i?.settings) {
    const s = i.settings;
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

const getMedia = (vo) => {
  if (vo?.imageMessage) return { type: 'image', obj: vo.imageMessage };
  if (vo?.videoMessage) return { type: 'video', obj: vo.videoMessage };
  if (vo?.audioMessage) return { type: 'audio', obj: vo.audioMessage };
  return null;
};

const hasMediaInfo = (obj) => Boolean(obj?.mediaKey && (obj?.url || obj?.directPath));

function cacheViewOnce(id, viewOnce) {
  if (!id || !viewOnce || state.cache.has(id)) return;
  state.cache.set(id, { viewOnce, ts: Date.now() });
  if (state.cache.size > 200) state.cache.delete(state.cache.keys().next().value);
}

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  return Buffer.concat(chunks);
}

async function downloadVvBuffer(sock, payload, mediaObj, mediaType) {
  // 1) Direct stream download
  try {
    const stream = await downloadContentFromMessage(mediaObj, mediaType);
    const buf = await streamToBuffer(stream);
    if (buf?.length > 0) return buf;
  } catch {}

  // 2) Fallback: downloadMediaMessage (reupload සහිතව)
  const buf = await downloadMediaMessage(
    payload,
    'buffer',
    {},
    { logger: console, reuploadRequest: sock.updateMediaMessage }
  );
  if (!buf || buf.length === 0) throw new Error('Empty media buffer');
  return buf;
}

async function dispatchViewOnce({ sock, m, from, settings, viewOnce, stanzaId, participant, isAuto }) {
  const media = getMedia(viewOnce);
  if (!media) return false;
  const { type: mediaType, obj: mediaObj } = media;

  if (!isAuto) sock.sendMessage(from, { react: { text: '⏳', key: m.key } }).catch(() => {});

  const payload = {
    key: {
      remoteJid: from,
      id: stanzaId || m.key.id,
      participant: participant || m.key.participant || from
    },
    message: { ...viewOnce }
  };

  const buffer = await downloadVvBuffer(sock, payload, mediaObj, mediaType);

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

  // Cache එකට මුල් තැන (quoted copy එකේ media key අයින් කරලා තියෙන නිසා)
  let viewOnce = stanzaId ? state.cache.get(stanzaId)?.viewOnce : null;

  // Cache එකේ නැත්නම් quoted එකේම media info තියෙනවද බලනවා
  if (!viewOnce) {
    const q = extractViewOnce(ctxInfo.quotedMessage);
    const qm = getMedia(q);
    if (qm && hasMediaInfo(qm.obj)) viewOnce = q;
    else if (!q) return false; // view-once එකක් නෙවෙයි
  }

  if (!viewOnce) {
    await sock.sendMessage(
      from,
      { text: '❌ මේ view-once එක bot එකට ආපු වෙලාවේ cache වෙලා නෑ. අලුතින් එන view-once එකකට reply කරන්න.' },
      { quoted: m }
    );
    return true;
  }

  return dispatchViewOnce({
    sock, m, from, settings, viewOnce, stanzaId,
    participant: ctxInfo.participant || from,
    isAuto: false
  });
}

// ප්‍රධාන handler: auto unlock + emoji trigger
async function handleIncoming(sock, m, inst) {
  try {
    if (!m?.message || m.key?.remoteJid === 'status@broadcast') return;
    const from = m.key.remoteJid;
    const settings = getSettings(inst);

    const viewOnce = extractViewOnce(m.message);
    if (viewOnce) {
      cacheViewOnce(m.key?.id, viewOnce);

      if (
        settings.antiViewOnce !== false &&
        allowScope(settings.vvScope, from) &&
        m.key?.id &&
        !state.done.has(m.key.id)
      ) {
        state.done.add(m.key.id);
        if (state.done.size > 500) state.done.delete(state.done.values().next().value);
        await dispatchViewOnce({
          sock, m, from, settings, viewOnce,
          stanzaId: m.key.id,
          participant: m.key.participant || from,
          isAuto: true
        });
      }
      return;
    }

    // Emoji reply on View-Once
    const inner = unwrapAll(m.message);
    const txt = inner?.conversation || inner?.extendedTextMessage?.text || '';
    if (!VV_EMOJIS.has(normalizeEmoji(txt))) return;

    const key = `emoji:${m.key?.id}`;
    if (state.done.has(key)) return;
    state.done.add(key);

    await processQuotedViewOnce(sock, m, from, settings);
  } catch (e) {
    console.error('vv error:', e);
    sock.sendMessage(m.key.remoteJid, { text: `❌ VV: ${e?.message || e}` }).catch(() => {});
  }
}

// Loader එකෙන් ස්වාධීනව messages අහගෙන ඉන්න hook එක
function ensureHook(sock, inst) {
  if (inst) state.inst = inst;
  if (!sock || sock.__vvHooked) return;
  sock.__vvHooked = true;
  sock.ev.on('messages.upsert', ({ messages }) => {
    for (const m of messages || []) handleIncoming(sock, m, null);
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

  // Loader එක මේක call කරනවා නම් මෙතනින් hook එක register වෙනවා
  onRawMessage: async (sock, m, inst) => {
    ensureHook(sock, inst);
    await handleIncoming(sock, m, inst);
  },

  run: async (sock, m, ctx = {}) => {
    ensureHook(sock, ctx.inst);

    const from = ctx.from || m.key.remoteJid;
    const settings = getSettings(ctx.inst);
    const reply = (text) => sock.sendMessage(from, { text }, { quoted: m });
    const prefix = ctx.prefix || '.';
    const isOwner = ctx.isOwner ?? m.key.fromMe ?? true;

    const persist = async () => {
      try {
        const { saveSettings } = await import('../auth.js');
        if (typeof saveSettings === 'function') await saveSettings(settings, ctx.inst?.sessionId);
      } catch {}
    };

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
      await persist();
      return reply(`✅ Auto Anti-View-Once → *${sub.toUpperCase()}* (Saved)`);
    }

    if (sub === 'target' && ['inbox', 'from'].includes(val)) {
      if (!isOwner) return reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      settings.vvTarget = val;
      await persist();
      return reply(`✅ View-Once Destination → *${val.toUpperCase()}* (Saved)`);
    }

    if (sub === 'scope' && ['all', 'inbox', 'group'].includes(val)) {
      if (!isOwner) return reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      settings.vvScope = val;
      await persist();
      return reply(`✅ View-Once Scope → *${val.toUpperCase()}* (Saved)`);
    }

    try {
      if (await processQuotedViewOnce(sock, m, from, settings)) return;
    } catch (e) {
      console.error('vv run error:', e);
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
