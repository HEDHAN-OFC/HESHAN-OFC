const fs = require('fs');
const path = require('path');
const NodeCache = require('node-cache');
const { downloadContentFromMessage, getContentType } = require('@whiskeysockets/baileys');
const config = require('../config');
const { Bot } = require('./db');

// සෑම message එකකටම DB query නොකර තත්පර ගණනින් response දෙන්න settings cache
const settingsCache = new NodeCache({ stdTTL: 300, checkperiod: 120 });

async function getBotSettings(botNumber) {
  const cacheKey = `settings:${botNumber}`;
  const cached = settingsCache.get(cacheKey);
  if (cached) return cached;

  const doc = await Bot.findOne({ number: botNumber }, { settings: 1 }).lean();
  const merged = { ...config.DEFAULT_SETTINGS, ...(doc?.settings || {}) };
  settingsCache.set(cacheKey, merged);
  return merged;
}

function updateBotSettingsCache(botNumber, newSettings) {
  const merged = { ...config.DEFAULT_SETTINGS, ...newSettings };
  settingsCache.set(`settings:${botNumber}`, merged);
  return merged;
}

// Plugins Load කිරීම
const commands = new Map();
function loadPlugins() {
  commands.clear();
  const pluginDir = path.join(__dirname, '..', 'plugins');
  if (!fs.existsSync(pluginDir)) return;
  for (const file of fs.readdirSync(pluginDir)) {
    if (!file.endsWith('.js')) continue;
    const fullPath = path.join(pluginDir, file);
    delete require.cache[require.resolve(fullPath)];
    const mod = require(fullPath);
    if (Array.isArray(mod)) {
      for (const cmd of mod) {
        commands.set(cmd.pattern.toLowerCase(), cmd);
        if (cmd.alias) {
          cmd.alias.forEach((a) => commands.set(a.toLowerCase(), cmd));
        }
      }
    }
  }
}
loadPlugins();

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function extractText(msg) {
  if (!msg) return '';
  return (
    msg.conversation ||
    msg.extendedTextMessage?.text ||
    msg.imageMessage?.caption ||
    msg.videoMessage?.caption ||
    msg.documentMessage?.caption ||
    ''
  );
}

async function handleMessage(sock, botNumber, m, msgStore) {
  const remoteJid = m.key.remoteJid;
  if (!remoteJid) return;

  const settings = await getBotSettings(botNumber);
  const ownerJid = `${botNumber}@s.whatsapp.net`;
  const isGroup = remoteJid.endsWith('@g.us');
  const senderJid = m.key.fromMe ? ownerJid : (isGroup ? m.key.participant : remoteJid);
  const senderNumber = (senderJid || '').split('@')[0].split(':')[0];
  const isOwner = m.key.fromMe || senderNumber === botNumber;
  const isDeveloper = config.DEVELOPERS.includes(senderNumber);

  // 1. STATUS HANDLING (Auto Seen, Auto React, Status Save)
  if (remoteJid === 'status@broadcast') {
    if (m.key.fromMe) return;

    if (settings.statusSeen) {
      sock.readMessages([m.key]).catch(() => {});
    }

    if (settings.statusReact && Array.isArray(settings.statusEmojis) && settings.statusEmojis.length > 0) {
      const emoji = settings.statusEmojis[Math.floor(Math.random() * settings.statusEmojis.length)];
      sock.sendMessage(
        'status@broadcast',
        { react: { text: emoji, key: m.key } },
        { statusJidList: [m.key.participant] }
      ).catch(() => {});
    }

    if (settings.statusSave) {
      forwardStatusToOwner(sock, ownerJid, m, 'Auto Status Save').catch(() => {});
    }
    return;
  }

  // Auto Read & Typing
  if (settings.autoRead && !m.key.fromMe) {
    sock.readMessages([m.key]).catch(() => {});
  }
  if (settings.autoTyping && !m.key.fromMe) {
    sock.sendPresenceUpdate('composing', remoteJid).catch(() => {});
  }

  // 2. ANTI-DELETE Detection
  const contentType = getContentType(m.message);
  if (contentType === 'protocolMessage' && m.message.protocolMessage?.type === 0) {
    const deletedKey = m.message.protocolMessage.key;
    await handleMessageRevoke(sock, botNumber, deletedKey, msgStore);
    return;
  }

  const body = extractText(m.message).trim();
  const quoted = m.message?.extendedTextMessage?.contextInfo;

  // 3. STATUS SAVE ON REPLY
  if (quoted?.remoteJid === 'status@broadcast' && body) {
    const keywords = (settings.statusSaveKeywords && settings.statusSaveKeywords.length > 0)
      ? settings.statusSaveKeywords
      : config.STATUS_SAVE_KEYWORDS;

    const lowerBody = body.toLowerCase();
    const matched = keywords.some((kw) => lowerBody.includes(kw.toLowerCase()));

    if (matched) {
      const statusMsg = msgStore.get(`${botNumber}:${quoted.stanzaId}`) || {
        key: { remoteJid: 'status@broadcast', id: quoted.stanzaId, participant: quoted.participant },
        message: quoted.quotedMessage
      };
      if (statusMsg?.message) {
        await forwardStatusToOwner(sock, remoteJid, statusMsg, `${config.BOT_NAME} Status Saved`);
      }
    }
  }

  // 4. ANTI-VIEWONCE
  const viewOnceMsg =
    m.message?.viewOnceMessageV2?.message ||
    m.message?.viewOnceMessage?.message ||
    m.message?.viewOnceMessageV2Extension?.message;

  if (settings.antiviewonce && viewOnceMsg && !m.key.fromMe) {
    await forwardMediaMessage(
      sock,
      ownerJid,
      viewOnceMsg,
      `👁️ *${config.BOT_NAME} Anti-ViewOnce*\n👤 *From:* @${senderNumber}`,
      [senderJid]
    );
  }

  const quotedViewOnce =
    quoted?.quotedMessage?.viewOnceMessageV2?.message ||
    quoted?.quotedMessage?.viewOnceMessage?.message ||
    quoted?.quotedMessage?.viewOnceMessageV2Extension?.message;

  // 5. COMMAND EXECUTION
  const prefix = settings.prefix || '.';
  if (!body.startsWith(prefix)) return;

  if (settings.mode === 'private' && !isOwner && !isDeveloper) return;

  const args = body.slice(prefix.length).trim().split(/\s+/);
  const cmdName = (args.shift() || '').toLowerCase();
  const text = args.join(' ');

  const cmd = commands.get(cmdName);
  if (!cmd) return;

  if (cmd.ownerOnly && !isOwner && !isDeveloper) {
    return sock.sendMessage(remoteJid, { text: '⛔ මෙම command එක Bot Owner ට පමණයි.' }, { quoted: m });
  }

  if (cmd.devOnly && !isDeveloper) {
    return sock.sendMessage(remoteJid, { text: '⛔ මෙම command එක Developer ට පමණයි.' }, { quoted: m });
  }

  const reply = (msgText) => sock.sendMessage(remoteJid, { text: msgText }, { quoted: m });

  await cmd.exec({
    sock,
    m,
    from: remoteJid,
    sender: senderJid,
    senderNumber,
    botNumber,
    isOwner,
    isDeveloper,
    isGroup,
    args,
    text,
    prefix,
    settings,
    quoted,
    quotedViewOnce,
    reply,
    forwardMediaMessage
  });
}

async function handleMessageRevoke(sock, botNumber, deletedKey, msgStore) {
  if (!deletedKey?.id) return;
  const settings = await getBotSettings(botNumber);
  if (!settings.antidelete) return;

  const cached = msgStore.get(`${botNumber}:${deletedKey.id}`);
  if (!cached || !cached.message) return;

  const ownerJid = `${botNumber}@s.whatsapp.net`;
  const targetJid = settings.antideleteMode === 'chat' ? deletedKey.remoteJid : ownerJid;
  const sender = deletedKey.participant || deletedKey.remoteJid;
  const senderNum = (sender || '').split('@')[0];

  const text = extractText(cached.message);
  const header = `🗑️ *${config.BOT_NAME} Anti-Delete*\n👤 *From:* @${senderNum}\n💬 *Chat:* ${deletedKey.remoteJid}\n\n`;

  if (text) {
    await sock.sendMessage(targetJid, {
      text: header + text,
      mentions: [sender]
    });
  } else {
    await forwardMediaMessage(sock, targetJid, cached.message, header.trim(), [sender]);
  }
}

async function forwardStatusToOwner(sock, targetJid, statusMsg, label) {
  const inner = statusMsg.message?.ephemeralMessage?.message || statusMsg.message;
  const participant = statusMsg.key?.participant || '';
  const num = participant.split('@')[0];
  const caption = `📥 *${label}*\n👤 *User:* @${num}\n${extractText(inner)}`;
  await forwardMediaMessage(sock, targetJid, inner, caption.trim(), participant ? [participant] : []);
}

async function forwardMediaMessage(sock, targetJid, msgContent, caption, mentions = []) {
  const inner = msgContent?.ephemeralMessage?.message || msgContent;
  const type = getContentType(inner);
  if (!type) return;

  if (type === 'imageMessage') {
    const stream = await downloadContentFromMessage(inner.imageMessage, 'image');
    const buffer = await streamToBuffer(stream);
    await sock.sendMessage(targetJid, { image: buffer, caption, mentions });
  } else if (type === 'videoMessage') {
    const stream = await downloadContentFromMessage(inner.videoMessage, 'video');
    const buffer = await streamToBuffer(stream);
    await sock.sendMessage(targetJid, { video: buffer, caption, mentions });
  } else if (type === 'audioMessage') {
    const stream = await downloadContentFromMessage(inner.audioMessage, 'audio');
    const buffer = await streamToBuffer(stream);
    await sock.sendMessage(targetJid, { audio: buffer, mimetype: 'audio/mp4', ptt: inner.audioMessage.ptt || false });
  } else if (type === 'stickerMessage') {
    const stream = await downloadContentFromMessage(inner.stickerMessage, 'sticker');
    const buffer = await streamToBuffer(stream);
    await sock.sendMessage(targetJid, { sticker: buffer });
  } else {
    const txt = extractText(inner);
    if (txt) {
      await sock.sendMessage(targetJid, { text: `${caption}\n\n${txt}`.trim(), mentions });
    }
  }
}

module.exports = {
  handleMessage,
  handleMessageRevoke,
  loadPlugins,
  settingsCache,
  getBotSettings,
  updateBotSettingsCache
};
