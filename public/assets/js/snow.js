// Lightweight snowfall: skipped for reduced-motion users, paused when the tab is hidden.
(() => {
  const c = document.getElementById('snow');
  if (!c) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return c.remove();

  const x = c.getContext('2d');
  let w = 0, h = 0, flakes = [], raf = 0, timer = 0;

  const resize = () => {
    w = c.width = innerWidth;
    h = c.height = innerHeight;
    const n = Math.max(35, Math.min(90, Math.floor(w / 12)));
    flakes = Array.from({ length: n }, () => ({
      x: Math.random() * w, y: Math.random() * h,
      r: Math.random() * 2.3 + 0.9, vy: Math.random() + 0.4,
      vx: (Math.random() - 0.5) * 0.4, a: Math.random() * 0.5 + 0.3, ph: Math.random() * 6.28
    }));
  };

  const loop = () => {
    x.clearRect(0, 0, w, h);
    for (const p of flakes) {
      p.ph += 0.014;
      p.y += p.vy;
      p.x += p.vx + Math.sin(p.ph) * 0.3;
      if (p.y > h + 5) { p.y = -5; p.x = Math.random() * w; }
      if (p.x > w + 5) p.x = -5;
      if (p.x < -5) p.x = w + 5;
      x.beginPath();
      x.arc(p.x, p.y, p.r, 0, 6.28);
      x.fillStyle = `rgba(255,255,255,${p.a})`;
      x.fill();
    }
    raf = requestAnimationFrame(loop);
  };

  resize();
  addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(resize, 150); });
  document.addEventListener('visibilitychange', () => {
    cancelAnimationFrame(raf);
    if (!document.hidden) loop();
  });
  loop();
})();
