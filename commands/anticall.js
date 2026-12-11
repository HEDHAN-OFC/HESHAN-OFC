import axios from 'axios';
import { saveSettings } from '../auth.js';

const DEFAULT_VOICE_URL = 'https://files.catbox.moe/pf75kt.ogg';
const FOOTER = '> *ᴩᴏᴡᴇᴇʀᴇᴅ ʙʏ ʜᴇꜱʜᴀɴ ᴏꜰᴄ*';

const handledCalls = new Set();
const boundSockets = new WeakSet();
let cachedAudio = { url: '', buf: null, fetchedAt: 0 };

function getLiveSock(inst, fallbackSock) {
  return inst?.sock || fallbackSock;
}

async function getVoiceBuffer(url) {
  const targetUrl = String(url || DEFAULT_VOICE_URL).trim() || DEFAULT_VOICE_URL;
  if (
    cachedAudio.buf &&
    cachedAudio.url === targetUrl &&
    Date.now() - cachedAudio.fetchedAt < 60 * 60 * 1000
  ) {
    return cachedAudio.buf;
  }

  const res = await axios.get(targetUrl, {
    responseType: 'arraybuffer',
    timeout: 20000,
    headers: { 'User-Agent': 'Mozilla/5.0' }
  });

  const buf = Buffer.from(res.data);
  if (!buf || buf.length < 256) {
    throw new Error('Invalid voice file from URL');
  }

  cachedAudio = { url: targetUrl, buf, fetchedAt: Date.now() };
  return buf;
}

async function handleIncomingCall(inst, call) {
  try {
    if (!call || call.status !== 'offer') return;

    const s = inst?.settings || {};
    if (!s.antiCall) return;

    const callId = call.id;
    const callerJid = call.from;
    if (!callId || !callerJid) return;

    // Prevent duplicate processing for the same call ID
    const dedupKey = `${inst.sessionId}:${callId}`;
    if (handledCalls.has(dedupKey)) return;
    handledCalls.add(dedupKey);
    if (handledCalls.size > 300) {
      handledCalls.delete(handledCalls.keys().next().value);
    }

    const sock = getLiveSock(inst, null);
    if (!sock) return;

    // 1) Reject the incoming call immediately
    await sock.rejectCall(callId, callerJid).catch(() => {});

    // 2) Send the custom OGG voice note (PTT)
    const voiceUrl = String(s.antiCallVoiceUrl || DEFAULT_VOICE_URL).trim() || DEFAULT_VOICE_URL;
    try {
      const voiceBuf = await getVoiceBuffer(voiceUrl);
      await sock.sendMessage(callerJid, {
        audio: voiceBuf,
        mimetype: 'audio/ogg; codecs=opus',
        ptt: true
      });
    } catch {
      // Fallback to direct URL stream if buffer fetch fails
      await sock.sendMessage(callerJid, {
        audio: { url: voiceUrl },
        mimetype: 'audio/ogg; codecs=opus',
        ptt: true
      });
    }
  } catch (e) {
    console.error(`[${inst?.sessionId}] anticall error:`, e?.message || e);
  }
}

function bindCallListener(sock, inst) {
  if (!sock?.ev || !inst || boundSockets.has(sock)) return;
  boundSockets.add(sock);

  sock.ev.on('call', (calls) => {
    const list = Array.isArray(calls) ? calls : [calls];
    for (const c of list) {
      handleIncomingCall(inst, c).catch(() => {});
    }
  });
}

export default {
  name: 'anticall',
  alias: ['acall', 'callblock', 'rejectcall'],
  desc: 'Auto-reject incoming calls and send a voice note',

  // Auto-renders inside /setting web panel
  settingsSchema: {
    section: 'Anti-Call Protection',
    fields: [
      { key: 'antiCall', label: 'Anti-Call (Auto Reject + Voice Note)', type: 'toggle', default: true },
      {
        key: 'antiCallVoiceUrl',
        label: 'Anti-Call Voice Note URL (.ogg)',
        type: 'text',
        default: DEFAULT_VOICE_URL,
        placeholder: 'https://files.catbox.moe/pf75kt.ogg',
        max: 250
      }
    ]
  },

  // Binds the call listener automatically as soon as the instance receives any event
  onRawMessage: async (sock, _m, inst) => {
    bindCallListener(getLiveSock(inst, sock), inst);
  },

  onStatus: async (sock, _m, inst) => {
    bindCallListener(getLiveSock(inst, sock), inst);
  },

  run: async (sock, msg, ctx) => {
    const inst = ctx.inst;
    const liveSock = getLiveSock(inst, sock);
    bindCallListener(liveSock, inst);

    const s = inst.settings;
    const sub = String(ctx.args[0] || '').toLowerCase();

    if (sub === 'on' || sub === 'off') {
      if (!ctx.isOwner) {
        return ctx.reply('❌ Only the bot owner can change Anti-Call settings.');
      }
      s.antiCall = sub === 'on';
      if (!s.antiCallVoiceUrl) s.antiCallVoiceUrl = DEFAULT_VOICE_URL;
      await saveSettings(s, inst.sessionId);

      await liveSock.sendMessage(ctx.from, { react: { text: s.antiCall ? '📵' : '✅', key: msg.key } }).catch(() => {});
      return ctx.reply(
        `📵 *ANTI-CALL UPDATED*\n` +
        `──────────────────\n` +
        `• Status : *${s.antiCall ? 'ON ✅' : 'OFF ❌'}*\n` +
        `• Action : Reject Call + Voice Note\n\n` +
        `${FOOTER}`
      );
    }

    if (sub === 'url' && ctx.args[1]) {
      if (!ctx.isOwner) {
        return ctx.reply('❌ Only the bot owner can change Anti-Call settings.');
      }
      const newUrl = ctx.args[1].trim();
      if (!/^https?:\/\//i.test(newUrl)) {
        return ctx.reply('⚠️ Please provide a valid direct `.ogg` URL.');
      }
      s.antiCallVoiceUrl = newUrl;
      cachedAudio = { url: '', buf: null, fetchedAt: 0 };
      await saveSettings(s, inst.sessionId);
      return ctx.reply(`✅ Anti-Call Voice URL updated & saved!\n\n${FOOTER}`);
    }

    await ctx.reply(
      `📵 *ANTI-CALL SETTINGS*\n` +
      `──────────────────\n` +
      `• Status : ${s.antiCall !== false ? 'ON ✅' : 'OFF ❌'}\n` +
      `• Voice  : ${s.antiCallVoiceUrl || DEFAULT_VOICE_URL}\n` +
      `──────────────────\n` +
      `*Commands:*\n` +
      `• ${ctx.prefix}anticall on\n` +
      `• ${ctx.prefix}anticall off\n` +
      `• ${ctx.prefix}anticall url <ogg_link>\n\n` +
      `${FOOTER}`
    );
  }
};
