import googleTTS from 'google-tts-api';

export default {
  name: 'tts',
  desc: 'Text -> voice (.tts si ආයුබෝවන්)',
  run: async (sock, m, ctx) => {
    let [lang, ...rest] = ctx.args;
    if (!rest.length || !/^[a-z]{2}(-[A-Z]{2})?$/.test(lang)) { rest = ctx.args; lang = 'en'; }
    const text = rest.join(' ').slice(0, 200);
    if (!text) return ctx.reply(`උදා: ${ctx.prefix}tts si ආයුබෝවන්`);
    const url = googleTTS.getAudioUrl(text, { lang, slow: false, host: 'https://translate.google.com' });
    await sock.sendMessage(ctx.from, { audio: { url }, mimetype: 'audio/mpeg' }, { quoted: m });
  }
};
