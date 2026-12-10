export default {
  name: 'ping',
  alias: ['speed'],
  desc: 'Bot speed බලන්න',
  run: async (sock, m, ctx) => {
    const start = performance.now();

    // Non-blocking reaction so reply is never delayed
    sock.sendMessage(ctx.from, { react: { text: '❄️', key: m.key } }).catch(() => {});

    const ms = Math.max(1, Math.round(performance.now() - start));
    const msgText =
      `*𝐇𝐄𝐒𝐇𝐀𝐍 𝐎𝐅𝐂 𝐁𝐎𝐓 🚀*\n` +
      `> *➥ꜱᴩᴇᴇᴅ ${ms}ᴍꜱ*`;

    await sock.sendMessage(ctx.from, { text: msgText }, { quoted: m });
  }
};
