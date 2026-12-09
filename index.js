const express = require('express');
const path = require('path');
const config = require('./config');
const { connect, Bot, verifyPassword } = require('./lib/db');
const { updateBotSettingsCache } = require('./lib/messageHandler');
const {
  activeBots,
  startBot,
  stopAndDeleteBot,
  restoreAllBots,
  cleanNumber
} = require('./lib/botManager');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.post('/api/pair', async (req, res) => {
  try {
    const number = cleanNumber(req.body.number);
    if (!number || number.length < 9) {
      return res.status(400).json({ error: 'නිවැරදි WhatsApp අංකයක් රටේ කේතය (94...) සමඟ දාන්න.' });
    }
    const result = await startBot(number, true);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const number = cleanNumber(req.body.number);
    const password = String(req.body.password || '').trim();
    const botDoc = await Bot.findOne({ number }).lean();

    if (!botDoc || !verifyPassword(password, botDoc.salt, botDoc.hash)) {
      return res.status(401).json({ error: 'අංකය හෝ Password එක වැරදියි!' });
    }

    const active = activeBots.get(number);
    res.json({
      number: botDoc.number,
      status: active ? active.status : 'offline',
      settings: { ...config.DEFAULT_SETTINGS, ...(botDoc.settings || {}) }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/settings', async (req, res) => {
  try {
    const number = cleanNumber(req.body.number);
    const password = String(req.body.password || '').trim();
    const newSettings = req.body.settings || {};

    const botDoc = await Bot.findOne({ number }).lean();
    if (!botDoc || !verifyPassword(password, botDoc.salt, botDoc.hash)) {
      return res.status(401).json({ error: 'Authentication failed!' });
    }

    const merged = { ...config.DEFAULT_SETTINGS, ...(botDoc.settings || {}), ...newSettings };
    await Bot.updateOne({ number }, { $set: { settings: merged } });
    updateBotSettingsCache(number, merged);

    res.json({ success: true, settings: merged });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/delete-bot', async (req, res) => {
  try {
    const number = cleanNumber(req.body.number);
    const password = String(req.body.password || '').trim();
    const botDoc = await Bot.findOne({ number }).lean();

    if (!botDoc || !verifyPassword(password, botDoc.salt, botDoc.hash)) {
      return res.status(401).json({ error: 'Authentication failed!' });
    }

    await stopAndDeleteBot(number);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/dev/bots', async (req, res) => {
  const adminKey = String(req.body.adminKey || '');
  if (adminKey !== config.ADMIN_KEY) {
    return res.status(403).json({ error: 'Invalid Developer Admin Key!' });
  }

  const allBots = await Bot.find({}, { number: 1, paired: 1, createdAt: 1, settings: 1 }).lean();
  const list = allBots.map((b) => ({
    number: b.number,
    paired: b.paired,
    botName: b.settings?.botName || config.BOT_NAME,
    status: activeBots.get(b.number)?.status || 'offline',
    createdAt: b.createdAt
  }));

  res.json({
    total: list.length,
    activeCount: activeBots.size,
    maxBots: config.MAX_BOTS,
    bots: list
  });
});

app.post('/api/dev/delete', async (req, res) => {
  const { adminKey, number } = req.body;
  if (adminKey !== config.ADMIN_KEY) {
    return res.status(403).json({ error: 'Invalid Developer Admin Key!' });
  }
  await stopAndDeleteBot(number);
  res.json({ success: true });
});

app.get('/api/stats', async (req, res) => {
  const total = await Bot.countDocuments({ paired: true });
  res.json({
    botName: config.BOT_NAME,
    active: activeBots.size,
    total,
    max: config.MAX_BOTS
  });
});

app.get('/pair', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'pair.html'));
});

(async () => {
  try {
    await connect();
    app.listen(config.PORT, () => {
      console.log(`⚡ ${config.BOT_NAME} Server running on port ${config.PORT}`);
    });
    await restoreAllBots();
  } catch (err) {
    console.error('Startup Error:', err.message);
    process.exit(1);
  }
})();
