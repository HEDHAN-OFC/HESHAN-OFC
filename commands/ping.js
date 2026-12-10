export default {
  name: 'ping',
  alias: ['speed'],
  desc: 'Bot speed බලන්න',
  run: async (sock, m, ctx) => {
    const start = performance.now();

    const reactTask = sock
      .sendMessage(ctx.from, { react: { text: '❄️', key: m.key } })
      .catch(() => {});

    const replyTask = sock.sendMessage(
      ctx.from,
      {
        text:
          `*𝐇𝐄𝐒𝐇𝐀𝐍 𝐎𝐅𝐂 𝐁𝐎𝐓 🚀*\n` +
          `> *➥ꜱᴩᴇᴇᴅ ᴄᴀʟᴄᴜʟᴀᴛɪɴɢ...*`
      },
      { quoted: m }
    );

    const [, sentMsg] = await Promise.all([reactTask, replyTask]);
    const ms = Math.max(1, Math.round(performance.now() - start));

    const finalText =
      `*𝐇𝐄𝐒𝐇𝐀𝐍 𝐎𝐅𝐂 𝐁𝐎𝐓 🚀*\n` +
      `> *➥ꜱᴩᴇᴇᴅ ${ms}ᴍꜱ*`;

    if (sentMsg?.key) {
      await sock
        .sendMessage(ctx.from, { text: finalText, edit: sentMsg.key })
        .catch(() => {});
    }
  }
};
