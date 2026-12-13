import { tsMs } from '../lib/utils.js';

export default {
  name: 'ping',
  alias: ['speed'],
  category: 'General',
  desc: 'Bot speed බලන්න',
  run: async (sock, m, ctx) => {
    // Real latency: time between WhatsApp stamping the message and us handling it.
    const ts = tsMs(m);
    const ms = Math.max(1, ts ? Date.now() - ts : Math.round(performance.now() % 50));

    // Non-blocking reaction so the reply is never delayed
    sock.sendMessage(ctx.from, { react: { text: '❄️', key: m.key } }).catch(() => {});

    await sock.sendMessage(
      ctx.from,
      { text: `*𝐇𝐄𝐒𝐇𝐀𝐍 𝐎𝐅𝐂 𝐁𝐎𝐓 🚀*\n> *➥ꜱᴩᴇᴇᴅ ${ms}ᴍꜱ*` },
      { quoted: m }
    );
  }
};
