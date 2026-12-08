const config = require('../config');
const U = require('./utils');
const AD = require('./antidelete');
const AV = require('./antiviewonce');
const ST = require('./status');
const { find } = require('./commands');

module.exports = async function handle(entry, m) {
  if (!m?.message || !m?.key || !entry?.sock) return;

  const s = entry.settings || config.DEFAULT_SETTINGS || {};
  const sock = entry.sock;
  const jid = m.key.remoteJid;
  if (!jid) return;

  try {
    if (jid === 'status@broadcast') {
      if (typeof ST.onStatus === 'function') {
        await ST.onStatus(entry, m);
      }
      return;
    }

    const p = m.message.protocolMessage;
    if (p) {
      if ((p.type === 0 || p.type === 'REVOKE') && s.antidelete && typeof AD.onRevoke === 'function') {
        await AD.onRevoke(entry, m);
      }
      return;
    }

    if (s.antidelete && entry.store && typeof entry.store.save === 'function') {
      await entry.store.save(m);
    }

    if (!m.key.fromMe && s.antiviewonce && typeof AV.auto === 'function') {
      await AV.auto(entry, m).catch(() => {});
    }

    if (s.autoRead) {
      sock.readMessages([m.key]).catch(() => {});
    }

    const c = U.unwrapAll ? U.unwrapAll(m.message) : m.message;
    if (!c) return;

    const body = String((U.getBody ? U.getBody(c) : '') || '');

    if (m.key.fromMe && typeof ST.saveFromReply === 'function') {
      if (await ST.saveFromReply(entry, m, c, body)) return;
    }

    const prefix = s.prefix || '.';
    if (!body.startsWith(prefix)) return;

    const [cmdName, ...args] = body.slice(prefix.length).trim().split(/\s+/);
    const cmd = find((cmdName || '').toLowerCase());
    if (!cmd) return;

    const sender = m.key.fromMe ? entry.jid : m.key.participant || jid;
    const num = String(sender || '').split('@')[0].split(':')[0];
    const devs = Array.isArray(config.DEVELOPERS) ? config.DEVELOPERS : [];
    const isDev = devs.includes(num);
    const isOwner = Boolean(m.key.fromMe) || num === String(entry.number || '') || isDev;

    if (s.mode === 'private' && !isOwner) return;
    if (cmd.dev && !isDev) return;
    if (cmd.owner && !isOwner) return;

    if (s.autoTyping) {
      sock.sendPresenceUpdate('composing', jid).catch(() => {});
    }

    const reply = (text) => sock.sendMessage(jid, { text: String(text) }, { quoted: m });

    try {
      await cmd.run({ sock, entry, m, c, jid, args, s, isDev, isOwner, reply });
    } catch (e) {
      console.log(`cmd ${cmd.name || cmdName} error:`, e.message);
      await reply('❌ Error: ' + e.message).catch(() => {});
    }
  } catch (e) {
    console.log('handle error:', e?.message || e);
  }
};
