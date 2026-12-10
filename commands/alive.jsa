export default {
  name: 'alive',
  alias: ['status'],
  desc: 'Bot online ද බලන්න',
  run: async (sock, m, ctx) => {
    const s = Math.floor((Date.now() - ctx.startedAt) / 1000);
    const up = `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s`;
    await ctx.reply(`✅ *${ctx.settings.botName}* is alive!\n⏱ Uptime: ${up}\n⚙️ Mode: ${ctx.settings.mode}`);
  }
};
