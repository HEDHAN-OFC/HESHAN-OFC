import config from '../config.js';
import { FOOTER } from '../lib/utils.js';

export default {
  name: 'owner',
  alias: ['creator', 'dev'],
  category: 'General',
  desc: 'Send the bot owner contact card',
  run: async (sock, m, ctx) => {
    const num = config.OWNER[0];
    if (!num) return ctx.reply('ℹ️ Owner number is not configured.');
    const name = ctx.settings.botName || 'HESHAN OFC';
    const vcard =
      'BEGIN:VCARD\nVERSION:3.0\n' +
      `FN:${name} Owner\nORG:${name};\n` +
      `TEL;type=CELL;type=VOICE;waid=${num}:+${num}\nEND:VCARD`;
    await sock.sendMessage(ctx.from, { contacts: { displayName: `${name} Owner`, contacts: [{ vcard }] } }, { quoted: m });
    await ctx.reply(`👑 Owner: *+${num}*\n\n${FOOTER}`);
  }
};
