import { FOOTER } from '../lib/utils.js';

const ICON = {
  General: '🏠', Downloader: '📥', Media: '🎨', Protection: '🛡️',
  Group: '👥', Tools: '🧰', Fun: '🎮', Owner: '👑', Other: '📦'
};
const ORDER = Object.keys(ICON);

export default {
  name: 'menu',
  alias: ['help', 'list'],
  category: 'General',
  desc: 'Commands ලැයිස්තුව (.menu group  |  .menu kick)',
  run: async (sock, m, ctx) => {
    const all = [...new Set(ctx.commands.values())];
    const query = ctx.args[0]?.toLowerCase();

    // .menu <command>  -> details
    const one = query && ctx.commands.get(query);
    if (one) {
      const al = (one.alias || []).map((a) => `${ctx.prefix}${a}`).join(', ') || '—';
      return ctx.reply(
        `📖 *${ctx.prefix}${one.name}*\n${one.desc || ''}\n\n🏷️ Category: ${one.category || 'Other'}\n🔀 Aliases: ${al}${one.owner ? '\n👑 Owner only' : ''}\n\n${FOOTER}`
      );
    }

    const groups = new Map();
    for (const c of all) {
      if (c.owner && !ctx.isOwner) continue; // hide owner-only from others
      const cat = c.category || 'Other';
      if (query && cat.toLowerCase() !== query) continue;
      if (!groups.has(cat)) groups.set(cat, []);
      groups.get(cat).push(c);
    }
    if (!groups.size) return ctx.reply(`❌ No such category or command: *${query}*`);

    const cats = [...groups.keys()].sort((a, b) => {
      const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    const body = cats
      .map((cat) => {
        const rows = groups.get(cat).sort((a, b) => a.name.localeCompare(b.name))
          .map((c) => `  ◦ ${ctx.prefix}${c.name}${c.desc ? ` — ${c.desc}` : ''}`).join('\n');
        return `${ICON[cat] || '📦'} *${cat.toUpperCase()}*\n${rows}`;
      })
      .join('\n\n');

    await ctx.reply(
      `📜 *${ctx.settings.botName} Menu*  (${all.length} commands)\n\n${body}\n\n` +
      `ℹ️ *${ctx.prefix}menu <category>* · *${ctx.prefix}menu <command>*\n\n${FOOTER}`
    );
  }
};
