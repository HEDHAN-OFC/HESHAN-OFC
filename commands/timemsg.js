import { saveSettings } from '../auth.js';

const FOOTER = '> *ᴩᴏᴡᴇᴇʀᴇᴅ ʙʏ ʜᴇꜱʜᴀɴ ᴏꜰᴄ*';

const shared = (globalThis.__HESHAN_TIMEMSG__ ||= {
  started: false,
  instances: new Map(),
  sentTracker: new Map()
});

function getSLNow() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Colombo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(now);

  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const hh = Number(map.hour === '24' ? '0' : map.hour);
  const mm = Number(map.minute);
  return {
    hhmm: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
    totalMins: hh * 60 + mm,
    dateStr: `${map.year}-${map.month}-${map.day}`
  };
}

function format12Hour(hhmm) {
  const m = String(hhmm || '').match(/^(\d{2}):(\d{2})$/);
  if (!m) return hhmm;
  let h = Number(m[1]);
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${m[2]} ${ampm}`;
}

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
  const str = String(raw || '').trim().toUpperCase();
  const m = str.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/);
  if (!m) return '';
  let hh = Number(m[1]);
  const mm = Number(m[2]);
  const period = m[3];

  if (mm < 0 || mm > 59) return '';
  if (period) {
    if (hh < 1 || hh > 12) return '';
    if (period === 'PM' && hh !== 12) hh += 12;
    if (period === 'AM' && hh === 12) hh = 0;
  } else {
    if (hh < 0 || hh > 23) return '';
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function parseTimeToMins(hhmm) {
  const m = String(hhmm || '').match(/^(\d{2}):(\d{2})$/);
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}

function ensureList(settings) {
  if (!Array.isArray(settings.timeMessages)) {
    settings.timeMessages = [];
  }
  return settings.timeMessages;
}

export async function dispatchTimeMessage(inst, item) {
  const sock = getLiveSock(inst, null);
  if (!sock || inst?.connState !== 'connected') {
    throw new Error(`Bot is not connected (state: ${inst?.connState || 'offline'})`);
  }

  const num = normalizePhone(item?.number);
  const text = String(item?.message || '').trim();
  if (!num || !text) {
    throw new Error('Invalid phone number or empty message');
  }

  let targetJid = `${num}@s.whatsapp.net`;
  try {
    if (typeof sock.onWhatsApp === 'function') {
      const [info] = await sock.onWhatsApp(num);
      if (info?.exists && info?.jid) {
        targetJid = info.jid;
      }
    }
  } catch {}

  await sock.sendMessage(targetJid, { text });
  return targetJid;
}

async function runSchedulerTick() {
  const { totalMins, dateStr } = getSLNow();

  if (shared.sentTracker.size > 500) {
    for (const [k, ts] of shared.sentTracker.entries()) {
      if (Date.now() - ts > 48 * 3600 * 1000) shared.sentTracker.delete(k);
    }
  }

  for (const [sid, inst] of shared.instances.entries()) {
    try {
      const s = inst?.settings;
      if (!s || s.timeMsgEnabled === false) continue;

      const sock = getLiveSock(inst, null);
      if (!sock || inst.connState !== 'connected') continue;

      const list = Array.isArray(s.timeMessages) ? s.timeMessages : [];
      for (const item of list) {
        if (!item || item.enabled === false) continue;

        const targetMins = parseTimeToMins(item.time);
        if (targetMins < 0) continue;

        const diff = totalMins - targetMins;
        if (diff < 0 || diff > 2) continue;

        const num = normalizePhone(item.number);
        const text = String(item.message || '').trim();
        if (!num || !text) continue;

        const key = `${sid}:${item.id || `${num}_${item.time}`}:${dateStr}`;
        if (shared.sentTracker.has(key)) continue;
        shared.sentTracker.set(key, Date.now());

        try {
          await dispatchTimeMessage(inst, item);
          console.log(`✅ [${sid}] Daily TimeMsg sent to +${num} at ${item.time}`);
        } catch (err) {
          shared.sentTracker.delete(key);
          console.error(`❌ [${sid}] TimeMsg send failed (+${num}):`, err?.message || err);
        }
      }
    } catch (e) {
      console.error(`[${sid}] timemsg tick error:`, e?.message || e);
    }
  }
}

function startSchedulerLoop() {
  if (shared.started) return;
  shared.started = true;
  setInterval(() => {
    runSchedulerTick().catch(() => {});
  }, 5000);
}

export function registerTimeMsgInstance(inst) {
  if (!inst?.sessionId) return;
  shared.instances.set(inst.sessionId, inst);
  startSchedulerLoop();
}

startSchedulerLoop();

export default {
  name: 'timemsg',
  alias: ['automsg', 'schedule', 'dailymsg'],
  desc: 'Schedule daily automatic messages to specific numbers',

  onBoot: async (_sock, inst) => {
    registerTimeMsgInstance(inst);
  },

  onRawMessage: async (_sock, _m, inst) => {
    registerTimeMsgInstance(inst);
  },

  onStatus: async (_sock, _m, inst) => {
    registerTimeMsgInstance(inst);
  },

  sendNow: async (inst, item) => {
    registerTimeMsgInstance(inst);
    return await dispatchTimeMessage(inst, item);
  },

  run: async (sock, msg, ctx) => {
    const inst = ctx.inst;
    registerTimeMsgInstance(inst);

    const liveSock = getLiveSock(inst, sock);
    const s = inst.settings;
    const list = ensureList(s);
    const rawText = ctx.text.trim();
    const sub = String(ctx.args[0] || '').toLowerCase();

    if (!ctx.isOwner) {
      return ctx.reply('❌ Only the bot owner can manage Daily Time Messages.');
    }

    if (sub === 'on' || sub === 'off') {
      s.timeMsgEnabled = sub === 'on';
      await saveSettings(s, inst.sessionId);
      await liveSock.sendMessage(ctx.from, { react: { text: '⏰', key: msg.key } }).catch(() => {});
      return ctx.reply(
        `⏰ *DAILY TIME MESSAGES : ${s.timeMsgEnabled ? 'ON ✅' : 'OFF ❌'}*\n\n${FOOTER}`
      );
    }

    if (sub === 'list') {
      const { hhmm } = getSLNow();
      if (!list.length) {
        return ctx.reply(
          `📭 No daily scheduled messages yet.\n🕒 Current SL Time: *${format12Hour(hhmm)}*\n\n${FOOTER}`
        );
      }
      const rows = list
        .map(
          (x, i) =>
            `*${i + 1}.* ${x.enabled !== false ? '✅' : '⏸️'} *+${x.number}* at *${format12Hour(x.time)}*\n` +
            `   └ _${String(x.message).slice(0, 60)}${x.message.length > 60 ? '...' : ''}_`
        )
        .join('\n\n');

      return ctx.reply(
        `⏰ *SCHEDULED DAILY MESSAGES (${list.length})*\n` +
        `Status: ${s.timeMsgEnabled !== false ? 'ON ✅' : 'OFF ❌'} | SL Time: *${format12Hour(hhmm)}*\n` +
        `──────────────────\n` +
        `${rows}\n\n` +
        `_Delete: ${ctx.prefix}timemsg del <number>_\n\n` +
        `${FOOTER}`
      );
    }

    if (sub === 'del' || sub === 'delete' || sub === 'rm') {
      const idx = Number(ctx.args[1]) - 1;
      if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) {
        return ctx.reply(`⚠️ Invalid item number. Check *${ctx.prefix}timemsg list* first.`);
      }
      const removed = list.splice(idx, 1)[0];
      await saveSettings(s, inst.sessionId);
      return ctx.reply(
        `🗑️ *Deleted Schedule*\n• To: +${removed.number}\n• Time: ${format12Hour(removed.time)}\n\n${FOOTER}`
      );
    }

    if (rawText.includes('|')) {
      const parts = rawText.split('|').map((p) => p.trim());
      if (parts.length < 3) {
        return ctx.reply(
          `⚠️ *Invalid Format*\nUse:\n*${ctx.prefix}timemsg 94701234567 | 11:30 PM | Your message here*`
        );
      }

      const num = normalizePhone(parts[0]);
      const time = normalizeTime(parts[1]);
      const message = parts.slice(2).join(' | ').trim();

      if (!num) return ctx.reply('⚠️ Invalid phone number (e.g. 94701234567).');
      if (!time) return ctx.reply('⚠️ Invalid time format. Use *11:30 PM* or *23:30*.');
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
        `🕒 *Time   :* ${format12Hour(time)} (SL Time)\n` +
        `💬 *Message:* ${message}\n` +
        `──────────────────\n` +
        `${FOOTER}`
      );
    }

    const { hhmm } = getSLNow();
    return ctx.reply(
      `⏰ *DAILY TIME MESSAGE SCHEDULER*\n` +
      `──────────────────\n` +
      `• *Status:* ${s.timeMsgEnabled !== false ? 'ON ✅' : 'OFF ❌'}\n` +
      `• *Current SL Time:* ${format12Hour(hhmm)}\n` +
      `• *Active Schedules:* ${list.length}\n\n` +
      `*Add New Schedule:*\n` +
      `${ctx.prefix}timemsg 94701234567 | 11:30 PM | Good Night!\n\n` +
      `*Other Commands:*\n` +
      `• ${ctx.prefix}timemsg list\n` +
      `• ${ctx.prefix}timemsg del 1\n` +
      `• ${ctx.prefix}timemsg on / off\n\n` +
      `${FOOTER}`
    );
  }
};
