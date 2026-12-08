const config = require('../config');
const U = require('./utils');
const AV = require('./antiviewonce');

const TOGGLES = {
  antidelete: 'antidelete', antiviewonce: 'antiviewonce', statusseen: 'statusSeen',
  statusreact: 'statusReact', statussave: 'statusSave', alwaysonline: 'alwaysOnline',
  autoread: 'autoRead', autotyping: 'autoTyping'
};
const onOff = (v) => (v ? '✅ ON' : '❌ OFF');
const fmtTime = (s) => `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${Math.floor(s % 60)}s`;
const manager = () => require('./botManager'); // circular ආරක්ෂාවට

const list = [];
const add = (name, desc, opts, run) => list.push({ name, desc, aliases: opts.aliases || [], dev: !!opts.dev, owner: !!opts.owner, cat: opts.cat || 'General', run });

// ---------- General ----------
add('menu', 'Command list', { aliases: ['help'] }, async (x) => {
  const p = x.s.prefix, cats = {};
  list.forEach((c) => { if (!c.dev || x.isDev) (cats[c.cat] = cats[c.cat] || []).push(`${p}${c.name} - ${c.desc}`); });
  let t = `╭─「 *${x.s.botName}* 」\n│ 👤 +${x.entry.number}\n│ ⚙️ Mode: ${x.s.mode}\n╰───────────\n`;
  for (const k in cats) t += `\n*${k}*\n${cats[k].join('\n')}\n`;
  await x.reply(t);
});
add('ping', 'Speed test', {}, async (x) => { const t = Date.now(); await x.reply('🏓 Pong!'); await x.reply(`⚡ ${Date.now() - t} ms`); });
add('alive', 'Bot status', {}, async (x) => x.reply(`✅ *${x.s.botName}* is alive!\n⏱️ ${fmtTime(process.uptime())}`));
add('runtime', 'Uptime', {}, async (x) => x.reply(`⏱️ ${fmtTime(process.uptime())}`));
add('owner', 'Owner info', {}, async (x) => x.reply(`👑 Owner: wa.me/${x.entry.number}`));
add('jid', 'Chat JID', {}, async (x) => x.reply(x.jid));
add('web', 'Dashboard link', { owner: true }, async (x) => x.reply(`🌐 ${config.PUBLIC_URL || '(PUBLIC_URL config.js එකේ දාන්න)'}`));

// ---------- Settings (WhatsApp එකෙන්ම) ----------
add('setting', 'Show all settings', { aliases: ['settings'], owner: true, cat: 'Settings' }, async (x) => {
  const s = x.s, p = s.prefix;
  await x.reply(`⚙️ *SETTINGS*\n\n` +
    `${onOff(s.antidelete)} ${p}antidelete\n${onOff(s.antiviewonce)} ${p}antiviewonce\n` +
    `${onOff(s.statusSeen)} ${p}statusseen\n${onOff(s.statusReact)} ${p}statusreact\n` +
    `${onOff(s.statusSave)} ${p}statussave\n${onOff(s.alwaysOnline)} ${p}alwaysonline\n` +
    `${onOff(s.autoRead)} ${p}autoread\n${onOff(s.autoTyping)} ${p}autotyping\n\n` +
    `🔧 ${p}mode: ${s.mode}\n🔧 ${p}antideletemode: ${s.antideleteMode}\n🔧 ${p}prefix: ${s.prefix}\n` +
    `🔧 ${p}botname: ${s.botName}\n🔧 ${p}statusemoji: ${s.statusEmojis.join(' ')}\n\n` +
    `ex: ${p}antidelete off`);
});
Object.entries(TOGGLES).forEach(([cmd, key]) => add(cmd, 'on / off', { owner: true, cat: 'Settings' }, async (x) => {
  const v = (x.args[0] || '').toLowerCase();
  if (!['on', 'off'].includes(v)) return x.reply(`${onOff(x.s[key])}\nUse: ${x.s.prefix}${cmd} on/off`);
  await manager().updateSettings(x.entry.number, { [key]: v === 'on' });
  if (key === 'alwaysOnline') x.sock.sendPresenceUpdate(v === 'on' ? 'available' : 'unavailable').catch(() => {});
  await x.reply(`${cmd}: ${onOff(v === 'on')}`);
}));
add('mode', 'public / private', { owner: true, cat: 'Settings' }, async (x) => {
  const v = (x.args[0] || '').toLowerCase();
  if (!['public', 'private'].includes(v)) return x.reply('Use: mode public/private');
  await manager().updateSettings(x.entry.number, { mode: v }); await x.reply(`Mode: ${v}`);
});
add('antideletemode', 'inbox / chat', { owner: true, cat: 'Settings' }, async (x) => {
  const v = (x.args[0] || '').toLowerCase();
  if (!['inbox', 'chat'].includes(v)) return x.reply('Use: antideletemode inbox/chat');
  await manager().updateSettings(x.entry.number, { antideleteMode: v }); await x.reply(`Anti-delete mode: ${v}`);
});
add('prefix', 'Change prefix', { owner: true, cat: 'Settings' }, async (x) => {
  const v = x.args[0]; if (!v || v.length > 3) return x.reply('Use: prefix !');
  await manager().updateSettings(x.entry.number, { prefix: v }); await x.reply(`Prefix: ${v}`);
});
add('botname', 'Change bot name', { owner: true, cat: 'Settings' }, async (x) => {
  if (!x.args.length) return x.reply('Use: botname My Bot');
  await manager().updateSettings(x.entry.number, { botName: x.args.join(' ') }); await x.reply('✅ Done');
});
add('statusemoji', 'Status react emojis', { owner: true, cat: 'Settings' }, async (x) => {
  if (!x.args.length) return x.reply(x.s.statusEmojis.join(' '));
  await manager().updateSettings(x.entry.number, { statusEmojis: x.args }); await x.reply(`✅ ${x.args.join(' ')}`);
});
add('savekey', 'Status save words: add/del/list', { owner: true, cat: 'Settings' }, async (x) => {
  const act = (x.args[0] || 'list').toLowerCase(), w = x.args.slice(1).join(' ').toLowerCase();
  let cur = x.s.statusSaveKeywords?.length ? [...x.s.statusSaveKeywords] : [...config.STATUS_SAVE_KEYWORDS];
  if (act === 'add' && w) cur.push(w);
  else if (act === 'del' && w) cur = cur.filter((k) => k.toLowerCase() !== w);
  else return x.reply(`🔑 ${cur.join(', ')}\n\nsavekey add <word> | del <word>`);
  await manager().updateSettings(x.entry.number, { statusSaveKeywords: cur }); await x.reply('✅ Updated');
});

// ---------- Tools ----------
add('save', 'Reply to media/status → save to your chat', { owner: true, cat: 'Tools' }, async (x) => {
  const q = U.getContext(x.c)?.quotedMessage;
  const c = q && U.unwrapAll(q), media = U.findMedia(c);
  if (!media) return x.reply('Media එකකට reply කරන්න');
  const buf = await U.download(media.node, media.type);
  await x.sock.sendMessage(x.entry.jid, U.toSend(media, buf, U.getBody(c) || '📥 Saved'));
  await x.reply('✅ Saved');
});
add('vv', 'Reply to view-once → reveal', { aliases: ['readviewonce'], owner: true, cat: 'Tools' }, async (x) => {
  const q = U.getContext(x.c)?.quotedMessage;
  if (!q || !(await AV.reveal(x.entry, q, x.jid, '👁️ *View Once*', [], true))) return x.reply('View once මැසේජ් එකකට reply කරන්න');
});
add('tagall', 'Tag all members', { owner: true, cat: 'Tools' }, async (x) => {
  if (!x.jid.endsWith('@g.us')) return x.reply('Group එකක විතරයි');
  const meta = await x.sock.groupMetadata(x.jid), ids = meta.participants.map((p) => p.id);
  await x.sock.sendMessage(x.jid, { text: `📢 ${x.args.join(' ') || 'Attention!'}\n\n` + ids.map((i) => '@' + i.split('@')[0]).join('\n'), mentions: ids });
});

// ---------- API commands (config.js ඇතුලේ APIS දාපු ගමන් වැඩ) ----------
const apiCmd = (name, key, desc) => add(name, desc, { cat: 'API' }, async (x) => {
  const url = config.APIS[key];
  if (!url) return x.reply(`⚠️ ${key} API එක config.js එකේ දාලා නෑ`);
  const q = x.args.join(' ');
  if (url.includes('{q}') && !q) return x.reply(`Use: ${x.s.prefix}${name} <text>`);
  const r = await U.fetchJson(url.replace('{q}', encodeURIComponent(q)));
  await x.reply(String(r.result || r.response || r.message || r.data || JSON.stringify(r, null, 2)).slice(0, 3500));
});
apiCmd('ai', 'AI', 'Ask AI'); apiCmd('weather', 'WEATHER', 'Weather'); apiCmd('news', 'NEWS', 'Latest news');

// ---------- Developer ----------
add('bots', 'Bot stats', { dev: true, cat: 'Developer' }, async (x) => {
  const all = manager().all();
  await x.reply(`🤖 Total: ${all.length}\n🟢 Online: ${all.filter((b) => b.connected).length}\n📦 Max: ${config.MAX_BOTS}`);
});
add('broadcast', 'Message all bot owners', { dev: true, cat: 'Developer' }, async (x) => {
  const t = x.args.join(' '); if (!t) return x.reply('Use: broadcast <text>');
  let n = 0;
  for (const b of manager().all()) if (b.connected) { await b.sock.sendMessage(b.jid, { text: `📢 *Broadcast*\n\n${t}` }).catch(() => {}); n++; await U.sleep(500); }
  await x.reply(`✅ Sent to ${n}`);
});
add('delbot', 'Remove a bot', { dev: true, cat: 'Developer' }, async (x) => {
  const n = (x.args[0] || '').replace(/\D/g, ''); if (!n) return x.reply('Use: delbot 947xxxxxxxx');
  await manager().removeBot(n); await x.reply(`🗑️ Removed +${n}`);
});
add('restart', 'Restart server', { dev: true, cat: 'Developer' }, async (x) => { await x.reply('♻️ Restarting...'); setTimeout(() => process.exit(0), 1000); });

const find = (n) => list.find((c) => c.name === n || c.aliases.includes(n));
module.exports = { list, find };
