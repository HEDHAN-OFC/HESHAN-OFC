const { genPassword } = require('../lib/utils');
module.exports = {
  name: 'resetpw', aliases: ['password', 'newpw'], desc: 'අලුත් dashboard password එකක්', cat: 'Settings', owner: true,
  async run(x) {
    const manager = require('../lib/botManager');
    const pw = genPassword();
    await manager.setPassword(x.entry.number, pw);
    await x.sock.sendMessage(x.entry.jid, {
      text: `🔑 *Dashboard Login*\n\n📱 Number: +${x.entry.number}\n🔑 Password: ${pw}\n\nමේක කාටවත් දෙන්න එපා.`
    });
    if (x.jid !== x.entry.jid) await x.reply('✅ අලුත් password එක ඔයාගේ own chat එකට යැව්වා.');
  }
};
