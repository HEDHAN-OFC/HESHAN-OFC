// ============ COMMAND REGISTRY (multi-command files, hook indexes, atomic reload) ============
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

export function createRegistry(dir) {
  /** name/alias -> command (same Map object forever, so ctx.commands never goes stale) */
  const commands = new Map();
  /** unique command objects (menu, schemas, hooks) */
  const unique = [];
  const hooks = { onBoot: [], onStatus: [], onRawMessage: [], onMessage: [] };

  const normalize = (mod) => {
    const raw = mod?.default ?? mod?.commands ?? [];
    return (Array.isArray(raw) ? raw : [raw]).filter(Boolean);
  };

  async function load() {
    const nextMap = new Map();
    const nextUnique = [];
    const stats = { files: 0, commands: 0, errors: 0, conflicts: [] };

    if (!fs.existsSync(dir)) return stats;
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.js') && !f.startsWith('_'))
      .sort();

    for (const f of files) {
      stats.files++;
      try {
        const mod = await import(`${pathToFileURL(path.join(dir, f)).href}?v=${Date.now()}`);
        for (const c of normalize(mod)) {
          if (!c?.name || typeof c.run !== 'function') {
            console.warn(`⚠️ Skipping invalid command in ${f}`);
            continue;
          }
          const keys = [c.name, ...(Array.isArray(c.alias) ? c.alias : [])]
            .map((k) => String(k || '').toLowerCase())
            .filter(Boolean);
          for (const k of keys) {
            if (nextMap.has(k) && nextMap.get(k) !== c) {
              stats.conflicts.push(`${k} (${nextMap.get(k).name} ↔ ${c.name})`);
              continue; // first registration wins
            }
            nextMap.set(k, c);
          }
          c.file = f;
          nextUnique.push(c);
          stats.commands++;
        }
      } catch (e) {
        stats.errors++;
        console.error(`❌ ${f}:`, e?.message || e);
      }
    }

    // atomic swap: no await between clear() and refill
    commands.clear();
    for (const [k, v] of nextMap) commands.set(k, v);
    unique.length = 0;
    unique.push(...nextUnique);
    for (const k of Object.keys(hooks)) {
      hooks[k].length = 0;
      hooks[k].push(...unique.filter((c) => typeof c[k] === 'function'));
    }
    if (stats.conflicts.length) console.warn(`⚠️ Alias conflicts ignored: ${stats.conflicts.join(', ')}`);
    return stats;
  }

  const schemas = () =>
    unique.map((c) => c.settingsSchema).filter((s) => s?.section && Array.isArray(s.fields));

  const defaults = () => {
    const d = {};
    for (const s of schemas()) for (const f of s.fields) if (f?.key) d[f.key] = f.default;
    return d;
  };

  return { commands, unique, hooks, load, schemas, defaults };
}
