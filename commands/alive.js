const fs = require('fs');
const path = require('path');
const config = require('../config');
const { fmtTime } = require('./_helpers');

// Logo: GitHub එකේ root එකේ තියෙන img.jpg (නැත්නම් public/img.jpg) පාවිච්චි කරනවා
const root = path.join(__dirname, '..');
const LOGO_FILE = ['img.jpg', 'public/img.jpg', 'img.png'].map((f) => path.join(root, f)).find((f) => fs.existsSync(f));

module.exports = {
  name: 'alive', aliases: ['bot', 'online'], desc: 'Bot status', cat: 'General',
  async run(x) {
    const s = x.s;
    const hour = new Date().getHours();
    const greet = hour < 12 ? 'සුභ උදෑසනක්' : hour < 17 ? 'සුභ දහවලක්' : 'සුභ සන්ධ්‍යාවක්';
    const ram = (process.memoryUsage().rss / 1024 / 1024).toFixed(0);
    const on = (v) => (v ? '🟢' : '🔴');
    const bots = require('../lib/botManager').all();

    // ලස්සන react එකක්
    const emojis = ['💚', '⚡', '🔥', '✨', '🚀'];
    await x.sock.sendMessage(x.jid, { react: { text: emojis[Math.floor(Math.random() * emojis.length)], key: x.m.key } }).catch(() => {});

    const caption =
`╭━━━━━━━━━━━━━━━━━╮
   🤖 *${s.botName.toUpperCase()}*
╰━━━━━━━━━━━━━━━━━╯

👋 ${greet}! මම *Online* ✅

┏━━━「 📊 *INFO* 」━━━
┃ 👑 *Owner* : +${x.entry.number}
┃ ⏱️ *Uptime* : ${fmtTime(process.uptime())}
┃ 💾 *RAM* : ${ram} MB
┃ ⚙️ *Mode* : ${s.mode}
┃ 🔰 *Prefix* : ${s.prefix}
┃ 🌐 *Bots* : ${bots.filter((b) => b.connected).length} online
┗━━━━━━━━━━━━━━━━━

┏━━━「 🛡️ *FEATURES* 」━━━
┃ ${on(s.antidelete)} Anti Delete
┃ ${on(s.antiviewonce)} Anti View Once
┃ ${on(s.statusSeen)} Status Seen
┃ ${on(s.statusReact)} Status React
┃ ${on(s.statusSave)} Status Save
┗━━━━━━━━━━━━━━━━━

📜 Commands බලන්න: *${s.prefix}menu*
⚙️ Settings: *${s.prefix}setting*
${config.PUBLIC_URL ? '🌐 ' + config.PUBLIC_URL + '\n' : ''}
> ✨ _Powered by ${s.botName}_`;

    try {
      if (!LOGO_FILE) throw new Error('img.jpg ෆයිල් එක හොයාගන්න බැරි වුණා (root folder එකේ දාන්න)');
      await x.sock.sendMessage(x.jid, { image: fs.readFileSync(LOGO_FILE), caption }, { quoted: x.m });
    } catch (e) {
      console.log('alive image error:', e.message);
      await x.reply(caption); // image යවන්න බැරි වුණොත් text විතරක්
    }
  }
};
