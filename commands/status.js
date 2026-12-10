import { downloadContentFromMessage } from 'baileys';
import { saveSettings } from '../auth.js';

const SAVE_WORDS = [
  'oni', 'one', 'onee', 'onii', 'owne',
  'ewanna', 'ewapan', 'ewapn', 'ewnn', 'ewnna', 'evanna', 'evapan',
  'denna', 'depan', 'depn', 'dnn', 'dnna',
  'danna', 'dapan', 'dapn', 'dannako', 'dapanko', 'ewannako', 'dennako',
  'send', 'save', 'status', 'give', 'fwd',
  'ඕනි', 'ඔනි', 'ඕනේ', 'ඔනේ', 'ඕන', 'ඔන',
  'එවන්න', 'එවපන්', 'එවපං', 'එවන්නකෝ', 'එවන්නකො',
  'දෙන්න', 'දෙපන්', 'දෙන්නකෝ', 'දෙන්නකො',
  'දාන්න', 'දාපන්', 'දාපං', 'දාන්නකෝ', 'දාන්නකො',
  'දන්න', 'දපන්'
];

function pickReactEmoji(raw) {
  const list = String(raw || '❄️')
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (!list.length) return '❄️';
  return list[Math.floor(Math.random() * list.length)];
}

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function sendSavedStatus(sock, m, quoted) {
  const from = m.key.remoteJid;
  let q = quoted;
  if (q?.ephemeralMessage) q = q.ephemeralMessage.message;
  if (q?.viewOnceMessageV2) q = q.viewOnceMessageV2.message;

  if (q?.imageMessage) {
    const stream = await downloadContentFromMessage(q.imageMessage, 'image');
    const buf = await streamToBuffer(stream);
    await sock.sendMessage(from, { image: buf, caption: q.imageMessage.caption || '' }, { quoted: m });
    return true;
  }

  if (q?.videoMessage) {
    const stream = await downloadContentFromMessage(q.videoMessage, 'video');
    const buf = await streamToBuffer(stream);
    await sock.sendMessage(from, { video: buf, caption: q.videoMessage.caption || '' }, { quoted: m });
    return true;
  }

  if (q?.audioMessage) {
    const stream = await downloadContentFromMessage(q.audioMessage, 'audio');
    const buf = await streamToBuffer(stream);
    await sock.sendMessage(
      from,
      { audio: buf, mimetype: q.audioMessage.mimetype || 'audio/mp4' },
      { quoted: m }
    );
    return true;
  }

  const txt = q?.extendedTextMessage?.text || q?.conversation || '';
  if (txt) {
    await sock.sendMessage(from, { text: txt }, { quoted: m });
    return true;
  }

  return false;
}

export default {
  name: 'st',
  alias: ['autostatus', 'save'],
  desc: 'Status Seen / React / Save පාලනය කරන්න',

  settingsSchema: {
    section: 'Status Automation',
    fields: [
      { key: 'statusSeen', label: 'Auto Status Seen', type: 'toggle', default: true },
      { key: 'statusReact', label: 'Auto Status React', type: 'toggle', default: true },
      { key: 'statusReactEmoji', label: 'Status React Emoji', type: 'text', default: '❄️,❤️,🔥', placeholder: 'e.g. ❄️ or ❤️,🔥' },
      { key: 'statusSave', label: 'Auto Status Save (Keyword Reply)', type: 'toggle', default: true }
    ]
  },

  onStatus: async (sock, m, inst) => {
    try {
      const s = inst.settings || {};
      if (!m?.key || m.key.fromMe) return;
      if (m.key.remoteJid !== 'status@broadcast') return;

      if (s.statusSeen !== false) {
        await sock.readMessages([m.key]).catch(() => {});
      }

      if (s.statusReact !== false && m.key.participant) {
        const emoji = pickReactEmoji(s.statusReactEmoji);
        await sock
          .sendMessage(
            'status@broadcast',
            { react: { key: m.key, text: emoji } },
            { statusJidList: [m.key.participant] }
          )
          .catch(() => {});
      }
    } catch {}
  },

  onMessage: async (sock, m, inst, text) => {
    try {
      const s = inst.settings || {};
      if (s.statusSave === false) return;

      const clean = String(text || '').trim().toLowerCase();
      if (!clean) return;

      const matched = SAVE_WORDS.some((w) => clean === w || clean.split(/\s+/).includes(w));
      if (!matched) return;

      let msg = m.message;
      if (msg?.ephemeralMessage) msg = msg.ephemeralMessage.message;
      const ctxInfo = msg?.extendedTextMessage?.contextInfo;
      const quoted = ctxInfo?.quotedMessage;
      if (!quoted || ctxInfo?.remoteJid !== 'status@broadcast') return;

      await sock.sendMessage(m.key.remoteJid, { react: { text: '⬇️', key: m.key } }).catch(() => {});
      const ok = await sendSavedStatus(sock, m, quoted);
      if (ok) {
        await sock.sendMessage(m.key.remoteJid, { react: { text: '✅', key: m.key } }).catch(() => {});
      }
    } catch {}
  },

  run: async (sock, m, ctx) => {
    const inst = ctx.inst;
    const s = inst.settings;
    const [sub, ...rest] = ctx.args;
    const subLow = String(sub || '').toLowerCase();
    const val = rest.join(' ').trim();
    const valLow = val.toLowerCase();

    if (['seen', 'react', 'save'].includes(subLow) && ['on', 'off'].includes(valLow)) {
      if (!ctx.isOwner) return ctx.reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      if (subLow === 'seen') s.statusSeen = valLow === 'on';
      if (subLow === 'react') s.statusReact = valLow === 'on';
      if (subLow === 'save') s.statusSave = valLow === 'on';
      await saveSettings(s, inst.sessionId);
      return ctx.reply(`✅ Status *${subLow.toUpperCase()}* → *${valLow.toUpperCase()}* (Saved)`);
    }

    if (subLow === 'emoji' && val) {
      if (!ctx.isOwner) return ctx.reply('❌ Owner විතරයි මේක වෙනස් කරන්න පුළුවන්.');
      s.statusReactEmoji = val.slice(0, 60);
      await saveSettings(s, inst.sessionId);
      return ctx.reply(`✅ Status React Emoji updated: ${s.statusReactEmoji}`);
    }

    let msg = m.message;
    if (msg?.ephemeralMessage) msg = msg.ephemeralMessage.message;
    const quoted = msg?.extendedTextMessage?.contextInfo?.quotedMessage;
    if (quoted) {
      const ok = await sendSavedStatus(sock, m, quoted);
      if (ok) return;
    }

    await ctx.reply(
      `*⚡ STATUS AUTOMATION*\n\n` +
      `👁️ Auto Seen  : ${s.statusSeen ? 'ON ✅' : 'OFF ❌'}\n` +
      `❤️ Auto React : ${s.statusReact ? 'ON ✅' : 'OFF ❌'}\n` +
      `❄️ React Emoji: ${s.statusReactEmoji || '❄️'}\n` +
      `💾 Auto Save  : ${s.statusSave ? 'ON ✅' : 'OFF ❌'}\n\n` +
      `*Commands:*\n` +
      `• ${ctx.prefix}st seen on/off\n` +
      `• ${ctx.prefix}st react on/off\n` +
      `• ${ctx.prefix}st emoji ❄️\n` +
      `• ${ctx.prefix}st save on/off`
    );
  }
};
