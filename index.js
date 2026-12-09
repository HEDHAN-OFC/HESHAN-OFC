const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const config = require('./config');
const db = require('./lib/db');
const manager = require('./lib/botManager');
const { genPassword, hashPw, safeEqual } = require('./lib/utils');

const app = express();
app.set('trust proxy', 1);
app.use(express.json());

// public folder එක නැත්නම් root එකේ ඇති ෆයිල් පාවිච්චි කරනවා
const pub = fs.existsSync(path.join(__dirname, 'public', 'index.html'))
  ? path.join(__dirname, 'public')
  : __dirname;
console.log('📁 Web files from:', pub);
app.use(express.static(pub));

app.get('/', (req, res) => {
  const f = path.join(pub, 'index.html');
  fs.existsSync(f)
    ? res.sendFile(f)
    : res.status(404).send('index.html නෑ! public folder එක GitHub එකට upload කරලා නෑ.');
});

const tokens = new Map();
const hits = new Map();

const limit = (max) => (req, res, next) => {
  const k = req.ip + req.path;
  const now = Date.now();
  const a = (hits.get(k) || []).filter((t) => now - t < 60000);
  if (a.length >= max) return res.status(429).json({ error: 'ටිකක් ඉඳලා නැවත උත්සාහ කරන්න' });
  a.push(now);
  hits.set(k, a);
  next();
};

const auth = (req, res, next) => {
  const s = tokens.get((req.headers.authorization || '').replace('Bearer ', ''));
  if (!s || s.exp < Date.now()) return res.status(401).json({ error: 'නැවත login වෙන්න' });
  req.number = s.number;
  next();
};

const admin = (req, res, next) => {
  if (!config.ADMIN_KEY || !safeEqual(req.headers['x-admin-key'] || '', config.ADMIN_KEY)) {
    return res.status(403).json({ error: 'Admin key වැරදියි' });
  }
  next();
};

const wrap = (fn) => (req, res) => fn(req, res).catch((e) => res.status(500).json({ error: e.message }));

app.get('/api/stats', (req, res) => {
  const a = manager.all();
  res.json({ total: a.length, online: a.filter((b) => b.connected).length, max: config.MAX_BOTS });
});

app.post('/api/pair', limit(5), wrap(async (req, res) => {
  const number = String(req.body.number || '').replace(/\D/g, '');
  if (number.length < 9 || number.length > 15) {
    return res.status(400).json({ error: 'නම්බර් එක වැරදියි (උදා: 94771234567)' });
  }
  if (manager.get(number)?.connected) {
    return res.status(409).json({ error: 'මේ නම්බර් එකට bot කෙනෙක් දැනටමත් connect වෙලා. Dashboard එකෙන් login වෙන්න.' });
  }
  if (!manager.get(number) && manager.count() >= config.MAX_BOTS) {
    return res.status(429).json({ error: 'Bot limit එක පිරිලා' });
  }
  const password = genPassword();
  const code = await manager.pair(number, password);
  if (!code) return res.status(500).json({ error: 'Pairing code එක ගන්න බැරි වුණා, නැවත try කරන්න' });
  res.json({ code, password });
}));

app.get('/api/status/:number', (req, res) => {
  const b = manager.get(String(req.params.number).replace(/\D/g, ''));
  res.json({ connected: !!b?.connected });
});

app.post('/api/login', limit(10), wrap(async (req, res) => {
  const number = String(req.body.number || '').replace(/\D/g, '');
  const doc = await db.Bot.findOne({ number });
  if (!doc || !doc.hash || !safeEqual(hashPw(String(req.body.password || ''), doc.salt), doc.hash)) {
    return res.status(401).json({ error: 'Number හෝ password වැරදියි' });
  }
  const token = crypto.randomBytes(24).toString('hex');
  tokens.set(token, { number, exp: Date.now() + 6 * 3600 * 1000 });
  res.json({ token, number });
}));

app.get('/api/settings', auth, wrap(async (req, res) => {
  const doc = await db.Bot.findOne({ number: req.number });
  res.json({
    settings: { ...config.DEFAULT_SETTINGS, ...(doc?.settings || {}) },
    online: !!manager.get(req.number)?.connected
  });
}));

app.post('/api/settings', auth, wrap(async (req, res) => {
  res.json({ settings: await manager.updateSettings(req.number, req.body || {}) });
}));

app.post('/api/delete-bot', auth, wrap(async (req, res) => {
  await manager.removeBot(req.number);
  res.json({ ok: true });
}));

// Developer endpoints
app.get('/api/admin/bots', admin, (req, res) =>
  res.json(manager.all().map((b) => ({ number: b.number, connected: !!b.connected, mode: b.settings?.mode })))
);

app.post('/api/admin/remove', admin, wrap(async (req, res) => {
  await manager.removeBot(String(req.body.number || '').replace(/\D/g, ''));
  res.json({ ok: true });
}));

async function startServer() {
  app.listen(config.PORT, () => console.log(`🌐 Server on :${config.PORT}`));
  try {
    await db.connect();
    await manager.restoreAll();
  } catch (e) {
    console.error('❌ DB/Restore error:', e.message);
  }
}

startServer();

process.on('unhandledRejection', (e) => console.log('unhandled', e?.message || e));
process.on('uncaughtException', (e) => console.log('uncaught', e?.message || e));
