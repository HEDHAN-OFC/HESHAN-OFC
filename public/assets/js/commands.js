// Renders /api/commands (public, owner-only commands are never listed).
const $ = (id) => document.getElementById(id);
const ORDER = ['General', 'Group', 'Downloader', 'Media', 'Tools', 'Fun', 'Protection', 'Other'];
let all = [], prefix = '.', activeCat = 'All';

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

function render() {
  const q = $('q').value.trim().toLowerCase();
  const rows = all.filter((c) =>
    (activeCat === 'All' || c.category === activeCat) &&
    (!q || c.name.includes(q) || c.desc.toLowerCase().includes(q) || c.alias.some((a) => a.includes(q)))
  );
  const byCat = new Map();
  for (const c of rows) {
    if (!byCat.has(c.category)) byCat.set(c.category, []);
    byCat.get(c.category).push(c);
  }
  const cats = [...byCat.keys()].sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));

  const list = $('list');
  list.replaceChildren();
  for (const cat of cats) {
    list.append(el('div', 'cat-t', cat));
    const grid = el('div', 'grid');
    for (const c of byCat.get(cat).sort((a, b) => a.name.localeCompare(b.name))) {
      const b = el('button', 'cmd');
      b.type = 'button';
      b.title = 'Tap to copy';
      const n = el('div', 'cmd-n', prefix + c.name);
      n.append(el('small', '', ''));
      b.append(n, el('div', 'cmd-d', c.desc || '—'));
      if (c.alias.length) b.append(el('div', 'cmd-a', c.alias.map((a) => prefix + a).join('  ')));
      b.addEventListener('click', () => {
        navigator.clipboard?.writeText(prefix + c.name).then(() => {
          const s = n.querySelector('small');
          s.textContent = 'copied ✓';
          setTimeout(() => (s.textContent = ''), 1200);
        });
      });
      grid.append(b);
    }
    list.append(grid);
  }
  $('count').textContent = `${rows.length} of ${all.length} commands`;
  $('empty').classList.toggle('hide', rows.length > 0);
}

function buildChips() {
  const cats = ['All', ...new Set(all.map((c) => c.category))].sort((a, b) =>
    a === 'All' ? -1 : b === 'All' ? 1 : (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  const box = $('chips');
  box.replaceChildren();
  for (const cat of cats) {
    const b = el('button', 'chip' + (cat === activeCat ? ' on' : ''), cat);
    b.type = 'button';
    b.addEventListener('click', () => {
      activeCat = cat;
      for (const x of box.children) x.classList.toggle('on', x === b);
      render();
    });
    box.append(b);
  }
}

(async () => {
  try {
    const r = await fetch('/api/commands');
    if (!r.ok) throw new Error();
    const j = await r.json();
    prefix = j.prefix || '.';
    all = j.commands || [];
    $('pfx').textContent = prefix;
    buildChips();
    render();
  } catch {
    $('count').textContent = 'Could not load commands. Please refresh.';
  }
})();
$('q').addEventListener('input', render);
