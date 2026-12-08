// API command එකක් හදන helper (config.js > APIS)
const config = require('../config');
const U = require('../lib/utils');
module.exports = (name, key, desc) => ({
  name, desc, cat: 'API',
  async run(x) {
    const url = config.APIS[key];
    if (!url) return x.reply(`⚠️ ${key} API එක config.js එකේ දාලා නෑ`);
    const q = x.args.join(' ');
    if (url.includes('{q}') && !q) return x.reply(`Use: ${x.s.prefix}${name} <text>`);
    const r = await U.fetchJson(url.replace('{q}', encodeURIComponent(q)));
    await x.reply(String(r.result || r.response || r.message || r.data || JSON.stringify(r, null, 2)).slice(0, 3500));
  }
});
