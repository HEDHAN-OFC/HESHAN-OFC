const { Bot } = require('../lib/db');
const config = require('../config');
const { getBotSettings, updateBotSettingsCache } = require('../lib/messageHandler');

module.exports = [
  {
    pattern: 'setting',
    alias: ['settings', 'set'],
    ownerOnly: true,
    exec: async ({ botNumber, args, reply, prefix }) => {
      const current = { ...(await getBotSettings(botNumber)) };

      if (args.length === 0) {
        const msg =
          `⚙️ *${config.BOT_NAME} SETTINGS (+${botNumber})*\n\n` +
          `1️⃣ *mode:* ${current.mode} _(public / private)_\n` +
          `2️⃣ *prefix:* ${current.prefix}\n` +
          `3️⃣ *botName:* ${current.botName}\n` +
          `4️⃣ *antidelete:* ${current.antidelete ? 'ON ✅' : 'OFF ❌'}\n` +
          `5️⃣ *antideleteMode:* ${current.antideleteMode} _(inbox / chat)_\n` +
          `6️⃣ *antiviewonce:* ${current.antiviewonce ? 'ON ✅' : 'OFF ❌'}\n` +
          `7️⃣ *statusSeen:* ${current.statusSeen ? 'ON ✅' : 'OFF ❌'}\n` +
          `8️⃣ *statusReact:* ${current.statusReact ? 'ON ✅' : 'OFF ❌'}\n` +
          `9️⃣ *statusSave:* ${current.statusSave ? 'ON ✅' : 'OFF ❌'}\n` +
          `🔟 *autoRead:* ${current.autoRead ? 'ON ✅' : 'OFF ❌'}\n` +
          `1️⃣1️⃣ *autoTyping:* ${current.autoTyping ? 'ON ✅' : 'OFF ❌'}\n` +
          `1️⃣2️⃣ *alwaysOnline:* ${current.alwaysOnline ? 'ON ✅' : 'OFF ❌'}\n\n` +
          `📝 *උදාහරණ:*\n` +
          `• \`${prefix}setting mode public\`\n` +
          `• \`${prefix}setting antidelete on\`\n` +
          `• \`${prefix}setting statusreact off\``;
        return reply(msg);
      }

      const keyInput = args[0].toLowerCase();
      const valInput = args.slice(1).join(' ');

      if (!valInput) {
        return reply(`❌ අගයක් දාන්න. උදා: \`${prefix}setting ${keyInput} on\``);
      }

      const boolKeys = {
        antidelete: 'antidelete',
        antiviewonce: 'antiviewonce',
        statusseen: 'statusSeen',
        statusreact: 'statusReact',
        statussave: 'statusSave',
        autoread: 'autoRead',
        autotyping: 'autoTyping',
        alwaysonline: 'alwaysOnline'
      };

      if (boolKeys[keyInput]) {
        const realKey = boolKeys[keyInput];
        const lowerVal = valInput.toLowerCase();
        if (!['on', 'off', 'true', 'false'].includes(lowerVal)) {
          return reply('❌ `on` හෝ `off` ලෙස ඇතුළත් කරන්න.');
        }
        current[realKey] = lowerVal === 'on' || lowerVal === 'true';
      } else if (keyInput === 'mode') {
        const mVal = valInput.toLowerCase();
        if (!['public', 'private'].includes(mVal)) return reply('❌ `public` හෝ `private` දාන්න.');
        current.mode = mVal;
      } else if (keyInput === 'antideletemode') {
        const dVal = valInput.toLowerCase();
        if (!['inbox', 'chat'].includes(dVal)) return reply('❌ `inbox` හෝ `chat` දාන්න.');
        current.antideleteMode = dVal;
      } else if (keyInput === 'prefix') {
        current.prefix = valInput.trim();
      } else if (keyInput === 'botname') {
        current.botName = valInput.trim();
      } else {
        return reply('❌ නොදන්නා setting නාමයකි.');
      }

      updateBotSettingsCache(botNumber, current);
      await Bot.updateOne({ number: botNumber }, { $set: { settings: current } });
      return reply(`✅ *${keyInput}* සාර්ථකව *${valInput}* ලෙස update විය!`);
    }
  }
];
