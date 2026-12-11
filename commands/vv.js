import { downloadContentFromMessage, downloadMediaMessage } from 'baileys';

const VV_EMOJIS = new Set(
  [
    '🌝', '😁', '❤️', '💗', '😗', '🥺', '🤭', '💔', '🎭', '😹',
    '🥵', '☺️', '🤫', '🫶', '😋', '🙂', '🥲', '🖤', '🤍', '🌚',
    '😒', '🫢', '✊', '👎', '🙏', '🖕', '👍', '🙄'
  ].map((e) => e.replace(/\uFE0F/g, ''))
);

const MEDIA_KEYS = ['imageMessage', 'videoMessage', 'audioMessage'];

const state = {
  settings: { antiViewOnce: true, vvTarget: 'inbox', vvScope: 'all' },
  cache: new Map(), // msgId -> { content, type, obj, isViewOnce, ts }
  seen: new Map(),  // msgId -> short summary (debug)
  done: new Set(),  // processed ids (dedupe)
  resent: new Set(), // ids we asked the phone to re-send
  inst: null,
  rawCalls: 0
};

const trim = (map, max) => {
  while (map.size > max) map.delete(map.keys().next().value);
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

const hasMediaInfo = (obj) => Boolean(obj?.mediaKey && (obj?.url || obj?.directPath));

// Unwrap every known wrapper and report whether a view-once wrapper was passed
function unwrapContent(raw) {
  let msg = raw;
  let viewOnce = false;
  for (let i = 0; i < 8; i++) {
    if (!msg || typeof msg !== 'object') break;
    if (msg.viewOnceMessageV2?.message) { msg = msg.viewOnceMessageV2.message; viewOnce = true; }
    else if (msg.viewOnceMessage?.message) { msg = msg.viewOnceMessage.message; viewOnce = true; }
    else if (msg.viewOnceMessageV2Extension?.message) { msg = msg.viewOnceMessageV2Extension.message; viewOnce = true; }
    else if (msg.ephemeralMessage?.message) msg = msg.ephemeralMessage.message;
    else if (msg.deviceSentMessage?.message) msg = msg.deviceSentMessage.message;
    else if (msg.documentWithCaptionMessage?.message) msg = msg.documentWithCaptionMessage.message;
    else if (msg.editedMessage?.message) msg = msg.editedMessage.message;
    else break;
  }
  return { content: msg, viewOnce };
}

function parseMedia(raw) {
  const { content, viewOnce } = unwrapContent(raw);
  if (!content || typeof content !== 'object') return null;
  for (const key of MEDIA_KEYS) {
    const obj = content[key];
    if (obj) {
      return {
        content,
        type: key.replace('Message', ''),
        obj,
        isViewOnce: viewOnce || Boolean(obj.viewOnce)
      };
    }
  }
  return null;
}

function getText(raw) {
  const { content } = unwrapContent(raw);
  return content?.conversation || content?.extendedTextMessage?.text || '';
}

// Cache every incoming media message (with its original media key)
function remember(m) {
  const id = m?.key?.id;
  if (!id) return null;
  const msg = m.message;
  const keys = msg && typeof msg === 'object' ? Object.keys(msg).join(',') : 'none';
  state.seen.set(id, `${keys}${m.messageStubType ? ` stub:${m.messageStubType}` : ''}`);
  trim(state.seen, 150);

  const media = parseMedia(msg);
  if (media && hasMediaInfo(media.obj) && !state.cache.has(id)) {
    state.cache.set(id, { ...media, ts: Date.now() });
    trim(state.cache, 300);
  } else if (media?.isViewOnce && !hasMediaInfo(media.obj)) {
    console.error(`[vv] view-once ${id} arrived WITHOUT media key/url (cannot be cached)`);
  }
  return media;
}

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  return Buffer.concat(chunks);
}

async function downloadBuffer(sock, payload, obj, type) {
  let firstErr = null;
  try {
    const stream = await downloadContentFromMessage(obj, type);
    const buf = await streamToBuffer(stream);
    if (buf?.length > 0) return buf;
  } catch (e) {
    firstErr = e;
  }

  try {
    const buf = await downloadMediaMessage(
      payload,
      'buffer',
      {},
      { logger: console, reuploadRequest: sock.updateMediaMessage }
    );
    if (buf?.length > 0) return buf;
    throw new Error('Empty media buffer');
  } catch (e) {
    throw new Error(`Download failed (${e?.message || e}${firstErr ? ` | direct: ${firstErr.message}` : ''})`);
  }
}

async function dispatchMedia({ sock, m, from, settings, entry, stanzaId, participant, isAuto }) {
  const { type, obj, content } = entry;

  if (!isAuto) sock.sendMessage(from, { react: { text: '⏳', key: m.key } }).catch(() => {});

  const payload = {
    key: {
      remoteJid: from,
      id: stanzaId || m.key.id,
      participant: participant || m.key.participant || from
    },
    message: { ...content }
  };

  const buffer = await downloadBuffer(sock, payload, obj, type);

  const dest = settings.vvTarget === 'from' ? 'from' : 'inbox';
  const targetJid = dest === 'from' ? from : botJid(sock, from);
  const senderJid = participant || m.key.participant || from;
  const senderNum = String(senderJid).split('@')[0].split(':')[0];
  const isGroup = String(from).endsWith('@g.us');

  const header =
    `👁️ *UNLOCKED VIEW-ONCE*\n` +
    `👤 From: +${senderNum}\n` +
    `💬 Origin: ${isGroup ? 'Group' : 'Inbox'}\n` +
    `📍 Sent To: ${dest === 'inbox' ? 'My Inbox' : 'Same Chat'}`;

  const opt = targetJid === from ? { quoted: m } : {};
  const cap = obj.caption ? `${header}\n\n${obj.caption}` : header;

  if (type === 'image') {
    await sock.sendMessage(targetJid, { image: buffer, caption: cap }, opt);
  } else if (type === 'video') {
    await sock.sendMessage(targetJid, { video: buffer, caption: cap }, opt);
  } else {
    await sock.sendMessage(targetJid, { text: header }, opt);
    await sock.sendMessage(
      targetJid,
      { audio: buffer, mimetype: obj.mimetype || 'audio/mp4', ptt: Boolean(obj.ptt) },
      opt
    );
  }

  if (!isAuto) {
    sock.sendMessage(from, { react: { text: dest === 'inbox' ? '📥' : '🔓', key: m.key } }).catch(() => {});
  }
  return true;
}

function buildNotFoundText(sock, stanzaId) {
  const seenInfo = stanzaId ? state.seen.get(stanzaId) : null;
  return (
    `❌ Original view-once media was not found in the cache.\n\n` +
    `Reason: WhatsApp removes the media key from replies, so the bot must receive the ORIGINAL message live while it is running.\n\n` +
    `*Debug*\n` +
    `• Hook: ${sock.__vvHooked ? 'ON' : 'OFF'}\n` +
    `• Messages seen: ${state.seen.size}\n` +
    `• Cache size: ${state.cache.size}\n` +
    `• Target message seen: ${seenInfo ? `yes (content: ${seenInfo})` : 'no'}\n\n` +
    `Send a NEW view-once, then reply to it with .vv. If it still fails, send me these Debug lines.`
  );
}

async function processQuoted(sock, m, from, settings) {
  const { content } = unwrapContent(m.message);
  const ctxInfo =
    content?.extendedTextMessage?.contextInfo ||
    content?.imageMessage?.contextInfo ||
    content?.videoMessage?.contextInfo;
  if (!ctxInfo) return false;

  const stanzaId = ctxInfo.stanzaId;
  let entry = stanzaId ? state.cache.get(stanzaId) : null;

  // The cache always wins; the quoted copy is usually stripped of its media key
  if (!entry) {
    const q = parseMedia(ctxInfo.quotedMessage);
    if (q && hasMediaInfo(q.obj)) {
      entry = q;
    } else if (q || !getText(ctxInfo.quotedMessage)) {
      await sock.sendMessage(from, { text: buildNotFoundText(sock, stanzaId) }, { quoted: m });
      return true;
    } else {
      return false; // replied to a normal text message
    }
  }

  return dispatchMedia({
    sock, m, from, settings, entry, stanzaId,
    participant: ctxInfo.participant || from,
    isAuto: false
  });
}

async function handleIncoming(sock, m, inst) {
  try {
    if (!m?.key || m.key.remoteJid === 'status@broadcast') return;
    const from = m.key.remoteJid;
    const settings = getSettings(inst);

    const media = remember(m);

    // Message arrived WITHOUT content (linked devices often receive view-once as an empty placeholder)
    if (!m.message) {
      const id = m.key.id;
      console.log(`[vv] empty message ${id} stub=${m.messageStubType || 'none'} from=${from}`);
      if (
        !m.key.fromMe &&
        id &&
        !state.resent.has(id) &&
        (!m.messageStubType || m.messageStubType === 2) &&
        typeof sock.requestPlaceholderResend === 'function'
      ) {
        state.resent.add(id);
        trim(state.resent, 300);
        sock.requestPlaceholderResend(m.key)
          .then(() => console.log(`[vv] placeholder resend requested for ${id}`))
          .catch((e) => console.error('[vv] placeholder resend failed:', e?.message || e));
      }
      return;
    }

    // A) Auto unlock for incoming view-once
    if (media?.isViewOnce) {
      const id = m.key?.id;
      if (
        settings.antiViewOnce !== false &&
        allowScope(settings.vvScope, from) &&
        id &&
        !state.done.has(id) &&
        state.cache.has(id)
      ) {
        state.done.add(id);
        trim(state.done, 600);
        try {
          await dispatchMedia({
            sock, m, from, settings,
            entry: state.cache.get(id),
            stanzaId: id,
            participant: m.key.participant || from,
            isAuto: true
          });
        } catch (e) {
          console.error('[vv] auto unlock failed:', e);
        }
      }
      return;
    }

    // B) Emoji reply trigger
    const txt = normalizeEmoji(getText(m.message));
    if (!txt || !VV_EMOJIS.has(txt)) return;

    const key = `emoji:${m.key?.id}`;
    if (state.done.has(key)) return;
    state.done.add(key);
    trim(state.done, 600);

    try {
      await processQuoted(sock, m, from, settings);
    } catch (e) {
      console.error('[vv] emoji unlock failed:', e);
      sock.sendMessage(from, { react: { text: '❌', key: m.key } }).catch(() => {});
      sock.sendMessage(from, { text: `❌ VV Error: ${e?.message || e}` }, { quoted: m }).catch(() => {});
    }
  } catch (e) {
    console.error('[vv] handler error:', e);
  }
}

// Independent listener so caching works even if the loader never calls onRawMessage
function ensureHook(sock, inst) {
  if (inst) state.inst = inst;
  if (!sock?.ev?.on || sock.__vvHooked) return;
  sock.__vvHooked = true;
  sock.ev.on('messages.upsert', ({ messages }) => {
    for (const m of messages || []) handleIncoming(sock, m, null);
  });
  console.log('[vv] messages.upsert hook registered');
}

export default {
  name: 'vv',
  alias: ['viewonce', 'antivv'],
  desc: 'Unlock view-once media and control Auto Anti-View-Once',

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

  onRawMessage: async (sock, m, inst) => {
    state.rawCalls++;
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

    let args = ctx.args;
    if (!Array.isArray(args)) {
      const body = getText(m.message);
      args = body.trim().split(/\s+/).slice(1);
    }
    const [sub, val] = args.map((x) => String(x || '').toLowerCase());

    if (sub === 'debug') {
      const last = [...state.seen.entries()].slice(-5)
        .map(([id, k]) => `• ...${id.slice(-6)}: ${k}`).join('\n') || '• none';
      return reply(
        `*VV DEBUG*\n\n` +
        `• Hook: ${sock.__vvHooked ? 'ON' : 'OFF'}\n` +
        `• Loader onRawMessage calls: ${state.rawCalls}\n` +
        `• Messages seen: ${state.seen.size}\n` +
        `• Cached media: ${state.cache.size}\n\n` +
        `*Last seen messages:*\n${last}`
      );
    }

    if (sub === 'on' || sub === 'off') {
      if (!isOwner) return reply('❌ Only the owner can change this setting.');
      settings.antiViewOnce = sub === 'on';
      await persist();
      return reply(`✅ Auto Anti-View-Once → *${sub.toUpperCase()}* (Saved)`);
    }

    if (sub === 'target' && ['inbox', 'from'].includes(val)) {
      if (!isOwner) return reply('❌ Only the owner can change this setting.');
      settings.vvTarget = val;
      await persist();
      return reply(`✅ View-Once Destination → *${val.toUpperCase()}* (Saved)`);
    }

    if (sub === 'scope' && ['all', 'inbox', 'group'].includes(val)) {
      if (!isOwner) return reply('❌ Only the owner can change this setting.');
      settings.vvScope = val;
      await persist();
      return reply(`✅ View-Once Scope → *${val.toUpperCase()}* (Saved)`);
    }

    try {
      if (await processQuoted(sock, m, from, settings)) return;
    } catch (e) {
      console.error('[vv] run error:', e);
      sock.sendMessage(from, { react: { text: '❌', key: m.key } }).catch(() => {});
      return reply(`❌ VV Error: ${e?.message || e}`);
    }

    await reply(
      `*👁️ ANTI-VIEW-ONCE*\n\n` +
      `• Auto VV : ${settings.antiViewOnce !== false ? 'ON ✅' : 'OFF ❌'}\n` +
      `• Send To : ${(settings.vvTarget || 'inbox').toUpperCase()}\n` +
      `• Scope   : ${(settings.vvScope || 'all').toUpperCase()}\n\n` +
      `*Usage:*\n` +
      `• Reply to a view-once with ${prefix}vv or a trigger emoji\n` +
      `• ${prefix}vv on/off\n` +
      `• ${prefix}vv target inbox/from\n` +
      `• ${prefix}vv scope all/inbox/group\n` +
      `• ${prefix}vv debug`
    );
  }
};
