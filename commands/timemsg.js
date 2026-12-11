import moment from 'moment-timezone';
import { saveSettings } from '../auth.js';

const TZ = 'Asia/Colombo';
const FOOTER = '> *ᴩᴏᴡᴇᴇʀᴇᴅ ʙʏ ʜᴇꜱʜᴀɴ ᴏꜰᴄ*';

let schedulerStarted = false;
const activeInstances = new Map(); // sessionId -> inst
const sentTracker = new Map(); // `${sessionId}:${itemId}:${YYYY-MM-DD}` -> timestamp

function getLiveSock(inst, fallbackSock) {
  return inst?.sock || fallbackSock;
}

function normalizePhone(raw) {
  let num = String(raw || '').replace(/\D/g, '');
  if (!num) return '';
  if (num.startsWith('0') && num.length === 10) {
    num = `94${num.slice(1)}`;
  }
  return num.length >= 9 && num.length <= 15 ? num : '';
}

function normalizeTime(raw) {
  const m = String(raw || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return '';
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return '';
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function ensureList(settings) {
  if (!Array.isArray(settings.timeMessages)) {
    settings.timeMessages = [];
  }
  return settings.timeMessages;
}

async function runSchedulerTick() {
  const now = moment().tz(TZ);
  const currentHHMM = now.format('HH:mm');
  const todayStr = now.format('YYYY-MM-DD');

  // Cleanup old sent keys older than 2 days
  if (sentTracker.size > 500) {
    for (const [k, ts] of sentTracker.entries()) {
      if (Date.now() - ts > 48 * 3600 * 1000) sentTracker.delete(k);
    }
  }

  for (const [sid, inst] of activeInstances.entries()) {
    try {
      const s = inst?.settings;
      if (!s || s.timeMsgEnabled === false) continue;

      const sock = getLiveSock(inst, null);
      if (!sock || inst.connState !== 'connected') continue;

      const list = Array.isArray(s.timeMessages) ? s.timeMessages : [];
      for (const item of list) {
        if (!item || item.enabled === false) continue;
        if (item.time !== currentHHMM) continue;

        const num = normalizePhone(item.number);
        const text = String(item.message || '').trim();
        if (!num || !text) continue;

        const key = `${sid}:${item.id || `${num}_${item.time}`}:${todayStr}`;
        if (sentTracker.has(key)) continue;
        sentTracker.set(key, Date.now());

        const jid = `${num}@s.whatsapp.net`;
        await sock.sendMessage(jid, { text }).catch((err) => {
          console.error(`[${sid}] timemsg send error (${num}):`, err?.message || err);
        });
      }
    } catch (e) {
      console.error(`[${sid}] timemsg tick error:`, e?.message || e);
    }
  }
}

function registerInstance(inst) {
  if (!inst?.sessionId) return;
  activeInstances.set(inst.sessionId, inst);

  if (!schedulerStarted) {
    schedulerStarted = true;
    setInterval(() => {
      runSchedulerTick().catch(() => {});
    }, 20000); // Check every 20 seconds
  }
}

export default {
  name: 'timemsg',
  alias: ['automsg', 'schedule', 'dailymsg'],
  desc: 'Schedule daily automatic messages to specific numbers',

  // Registered when bot boots or receives any event
  onBoot: async (_sock, inst) => {
    registerInstance(inst);
  },

  onRawMessage: async (_sock, _m, inst) => {
    registerInstance(inst);
  },

  onStatus: async (_sock, _m, inst) => {
    registerInstance(inst);
  },

  run: async (sock, msg, ctx) => {
    const inst = ctx.inst;
    registerInstance(inst);

    const liveSock = getLiveSock(inst, sock);
    const s = inst.settings;
    const list = ensureList(s);
    const rawText = ctx.text.trim();
    const sub = String(ctx.args[0] || '').toLowerCase();

    if (!ctx.isOwner) {
      return ctx.reply('❌ Only the bot owner can manage Daily Time Messages.');
    }

    // 1) Toggle ON / OFF
    if (sub === 'on' || sub === 'off') {
      s.timeMsgEnabled = sub === 'on';
      await saveSettings(s, inst.sessionId);
      await liveSock.sendMessage(ctx.from, { react: { text: '⏰', key: msg.key } }).catch(() => {});
      return ctx.reply(
        `⏰ *DAILY TIME MESSAGES : ${s.timeMsgEnabled ? 'ON ✅' : 'OFF ❌'}*\n\n${FOOTER}`
      );
    }

    // 2) List all scheduled messages
    if (sub === 'list') {
      if (!list.length) {
        return ctx.reply(`📭 No daily scheduled messages yet.\n\n${FOOTER}`);
      }
      const rows = list
        .map(
          (x, i) =>
            `*${i + 1}.* ${x.enabled !== false ? '✅' : '⏸️'} *+${x.number}* at *${x.time}*\n` +
            `   └ _${String(x.message).slice(0, 60)}${x.message.length > 60 ? '...' : ''}_`
        )
        .join('\n\n');

      return ctx.reply(
        `⏰ *SCHEDULED DAILY MESSAGES (${list.length})*\n` +
        `Status: ${s.timeMsgEnabled !== false ? 'ON ✅' : 'OFF ❌'} (SL Time)\n` +
        `──────────────────\n` +
        `${rows}\n\n` +
        `_Delete: ${ctx.prefix}timemsg del <number>_\n\n` +
        `${FOOTER}`
      );
    }

    // 3) Delete by index: .timemsg del 1
    if (sub === 'del' || sub === 'delete' || sub === 'rm') {
      const idx = Number(ctx.args[1]) - 1;
      if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) {
        return ctx.reply(`⚠️ Invalid item number. Check *${ctx.prefix}timemsg list* first.`);
      }
      const removed = list.splice(idx, 1)[0];
      await saveSettings(s, inst.sessionId);
      return ctx.reply(
        `🗑️ *Deleted Schedule*\n• To: +${removed.number}\n• Time: ${removed.time}\n\n${FOOTER}`
      );
    }

    // 4) Add new schedule: .timemsg 94701234567 | 08:30 | Good Morning!
    if (rawText.includes('|')) {
      const parts = rawText.split('|').map((p) => p.trim());
      if (parts.length < 3) {
        return ctx.reply(
          `⚠️ *Invalid Format*\nUse:\n*${ctx.prefix}timemsg 94701234567 | 08:30 | Your message here*`
        );
      }

      const num = normalizePhone(parts[0]);
      const time = normalizeTime(parts[1]);
      const message = parts.slice(2).join(' | ').trim();

      if (!num) return ctx.reply('⚠️ Invalid phone number (e.g. 94701234567).');
      if (!time) return ctx.reply('⚠️ Invalid time format. Use 24-hour *HH:MM* (e.g. 08:30 or 21:15).');
      if (!message) return ctx.reply('⚠️ Message text cannot be empty.');

      if (s.timeMsgEnabled === undefined) s.timeMsgEnabled = true;
      list.push({
        id: `tm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        number: num,
        time,
        message,
        enabled: true
      });

      await saveSettings(s, inst.sessionId);
      await liveSock.sendMessage(ctx.from, { react: { text: '✅', key: msg.key } }).catch(() => {});

      return ctx.reply(
        `⏰ *DAILY MESSAGE SCHEDULED*\n` +
        `──────────────────\n` +
        `📱 *Number :* +${num}\n` +
        `🕒 *Time   :* ${time} (SL Time)\n` +
        `💬 *Message:* ${message}\n` +
        `──────────────────\n` +
        `${FOOTER}`
      );
    }

    // Help / Usage
    return ctx.reply(
      `⏰ *DAILY TIME MESSAGE SCHEDULER*\n` +
      `──────────────────\n` +
      `• *Status:* ${s.timeMsgEnabled !== false ? 'ON ✅' : 'OFF ❌'}\n` +
      `• *Active Schedules:* ${list.length}\n\n` +
      `*Add New Schedule:*\n` +
      `${ctx.prefix}timemsg 94701234567 | 08:30 | Good Morning!\n\n` +
      `*Other Commands:*\n` +
      `• ${ctx.prefix}timemsg list\n` +
      `• ${ctx.prefix}timemsg del 1\n` +
      `• ${ctx.prefix}timemsg on / off\n\n` +
      `${FOOTER}`
    );
  }
};
