export default {
  name: 'ping',
  alias: ['speed'],
  desc: 'Bot speed බලන්න',
  run: async (sock, m, ctx) => {
    const start = Date.now();

    // Command message එකට ❄️ reaction එක දානවා
    await sock.sendMessage(ctx.from, {
      react: { text: '❄️', key: m.key }
    }).catch(() => {});

    const rawMs = Date.now() - Number(m.messageTimestamp || 0) * 1000;
    const ms = Math.max(0, rawMs > 0 && rawMs < 60000 ? rawMs : Date.now() - start);

    const msgText =
      `*𝐇𝐄𝐒𝐇𝐀𝐍 𝐎𝐅𝐂 𝐁𝐎𝐓 🚀*\n` +
      `> *➥ꜱᴩᴇᴇᴅ ${ms}ᴍꜱ*`;

    await ctx.reply(msgText);
  }
};
