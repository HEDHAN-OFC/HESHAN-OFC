export default {
  name: 'menu',
  alias: ['help', 'list'],
  desc: 'Commands ලැයිස්තුව',
  run: async (sock, m, ctx) => {
    const uniq = [...new Set(ctx.commands.values())];
    const lines = uniq.map((c) => `• ${ctx.prefix}${c.name} - ${c.desc || ''}`).join('\n');
    await ctx.reply(`📜 *${ctx.settings.botName} Menu*\n\n${lines}`);
  }
};
