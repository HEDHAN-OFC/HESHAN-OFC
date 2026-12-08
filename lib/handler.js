const config = require('../config');
const U = require('./utils');
const AD = require('./antidelete');
const AV = require('./antiviewonce');
const ST = require('./status');
const { find } = require('./commands');

module.exports = async function handle(entry, m) {
  if (!m.message || !m.key) return;
  const s = entry.settings, sock = entry.sock, jid = m.key.remoteJid;

  if (jid === 'status@broadcast') return ST.onStatus(entry, m);

  const p = m.message.protocolMessage;
  if (p) { if ((p.type === 0 || p.type === 'REVOKE') && s.antidelete) await AD.onRevoke(entry, m); return; }

  if (s.antidelete) await entry.store.save(m);
  if (!m.key.fromMe && s.antiviewonce) await AV.auto(entry, m).catch(() => {});
  if (s.autoRead) sock.readMessages([m.key]).catch(() => {});

  const c = U.unwrapAll(m.message);
  if (!c) return;
  const body = U.getBody(c);

  if (m.key.fromMe && (await ST.saveFromReply(entry, m, c, body))) return;

  if (!body.startsWith(s.prefix)) return;
  const [cmdName, ...args] = body.slice(s.prefix.length).trim().split(/\s+/);
  const cmd = find((cmdName || '').toLowerCase());
  if (!cmd) return;

  const sender = m.key.fromMe ? entry.jid : (m.key.participant || jid);
  const num = sender.split('@')[0].split(':')[0];
  const isDev = config.DEVELOPERS.includes(num);
  const isOwner = m.key.fromMe || num === entry.number || isDev;
  if (s.mode === 'private' && !isOwner) return;
  if (cmd.dev && !isDev) return;
  if (cmd.owner && !isOwner) return;

  if (s.autoTyping) sock.sendPresenceUpdate('composing', jid).catch(() => {});
  const reply = (text) => sock.sendMessage(jid, { text }, { quoted: m });
  try {
    await cmd.run({ sock, entry, m, c, jid, args, s, isDev, isOwner, reply });
  } catch (e) {
    console.log(`cmd ${cmd.name} error:`, e.message);
    reply('❌ Error: ' + e.message).catch(() => {});
  }
};
