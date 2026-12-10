export default {
  name: 'ping',
  alias: ['speed'],
  desc: 'Bot speed බලන්න',
  run: async (sock, m, ctx) => {
    const ms = Math.max(0, Date.now() - Number(m.messageTimestamp) * 1000);
    await ctx.reply(`🏓 Pong! ${ms}ms`);
  }
};
