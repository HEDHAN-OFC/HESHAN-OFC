const { fmtTime } = require('./_helpers');
module.exports = { name: 'alive', desc: 'Bot status', cat: 'General',
  async run(x) { await x.reply(`✅ *${x.s.botName}* is alive!\n⏱️ ${fmtTime(process.uptime())}`); } };
