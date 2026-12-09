// on/off command එකක් හදන helper
const { onOff } = require('./_helpers');
module.exports = (name, key, desc) => ({
  name, desc: desc || 'on / off', cat: 'Settings', owner: true,
  async run(x) {
    const manager = require('../lib/botManager');
    const v = (x.args[0] || '').toLowerCase();
    if (!['on', 'off'].includes(v)) return x.reply(`${onOff(x.s[key])}\nUse: ${x.s.prefix}${name} on/off`);
    await manager.updateSettings(x.entry.number, { [key]: v === 'on' });
    if (key === 'alwaysOnline') x.sock.sendPresenceUpdate(v === 'on' ? 'available' : 'unavailable').catch(() => {});
    await x.reply(`${name}: ${onOff(v === 'on')}`);
  }
});
