// commands/ folder එකේ ඇති ෆයිල් ඔක්කොම auto load කරනවා (_ වලින් පටන් ගන්නා ඒවා හැර)
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', 'commands');
const list = [];

for (const f of fs.readdirSync(dir)) {
  if (!f.endsWith('.js') || f.startsWith('_')) continue;
  try {
    const c = require(path.join(dir, f));
    if (!c.name || typeof c.run !== 'function') continue;
    c.aliases = c.aliases || [];
    c.cat = c.cat || 'General';
    list.push(c);
  } catch (e) { console.log(`❌ command load error (${f}):`, e.message); }
}
list.sort((a, b) => a.cat.localeCompare(b.cat) || a.name.localeCompare(b.name));

const find = (n) => list.find((c) => c.name === n || c.aliases.includes(n));
console.log(`📦 ${list.length} commands loaded`);
module.exports = { list, find };
