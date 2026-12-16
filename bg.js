// Calendrie — décor de fond : une grande piste d'athlétisme et un coureur qui en fait le tour.
// La piste suit la taille de l'écran (couchée sur ordinateur, debout sur téléphone).
// Le coureur tourne dans le sens des courses (inverse des aiguilles d'une montre) et se retourne dans les virages.
(() => {
  const NS = 'http://www.w3.org/2000/svg', LAP = 48000, LANES = 6;
  const RM = matchMedia('(prefers-reduced-motion: reduce)');
  const box = document.createElement('div'); box.className = 'bgtrack'; box.setAttribute('aria-hidden', 'true');
  box.innerHTML = `<svg xmlns="${NS}"><g class="bgt-field"></g><g class="bgt-runner"><g class="bgt-body">
    <g class="leg l2"><line x1="0" y1="0" x2="0" y2="13"/><g class="shin"><line x1="0" y1="13" x2="0" y2="25"/></g></g>
    <g class="arm a2"><line x1="0" y1="0" x2="0" y2="10"/><line x1="0" y1="10" x2="6" y2="15"/></g>
    <line class="torso" x1="0" y1="-20" x2="0" y2="0"/><rect class="bib" x="-4" y="-16" width="8" height="8" rx="1.5"/>
    <circle class="head" cx="1" cy="-27" r="5.5"/>
    <g class="leg l1"><line x1="0" y1="0" x2="0" y2="13"/><g class="shin"><line x1="0" y1="13" x2="0" y2="25"/></g></g>
    <g class="arm a1"><line x1="0" y1="0" x2="0" y2="10"/><line x1="0" y1="10" x2="6" y2="15"/></g>
  </g><ellipse class="shadow" cx="0" cy="30" rx="11" ry="2.5"/></g></svg>`;
  const svg = box.firstChild, field = svg.querySelector('.bgt-field'), runner = svg.querySelector('.bgt-runner'), body = svg.querySelector('.bgt-body');
  let path = null, len = 1, t0 = performance.now(), raf = 0;

  // stade arrondi : droites le long du grand côté, virages en demi-cercle
  function stadium(x0, y0, x1, y1) {
    const w = x1 - x0, h = y1 - y0;
    if (w >= h) { const r = h / 2; return `M${x0 + r},${y1}H${x1 - r}A${r},${r} 0 0 0 ${x1 - r},${y0}H${x0 + r}A${r},${r} 0 0 0 ${x0 + r},${y1}Z`; }
    const r = w / 2; return `M${x1},${y1 - r}V${y0 + r}A${r},${r} 0 0 0 ${x0},${y0 + r}V${y1 - r}A${r},${r} 0 0 0 ${x1},${y1 - r}Z`;
  }
  const el = (n, a) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };

  function build() {
    const W = innerWidth, H = innerHeight, m = Math.min(W, H);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('width', W); svg.setAttribute('height', H);
    const lane = Math.max(14, Math.round(m * 0.028)), band = lane * LANES, pad = Math.round(m * 0.06) + band / 2;
    const x0 = pad, y0 = pad, x1 = W - pad, y1 = H - pad;
    field.replaceChildren();
    field.append(el('path', {class: 'bgt-tartan', d: stadium(x0, y0, x1, y1), 'stroke-width': band}));
    field.append(el('path', {class: 'bgt-grass', d: stadium(x0 + band / 2, y0 + band / 2, x1 - band / 2, y1 - band / 2)}));
    for (let i = 0; i <= LANES; i++) { const o = -band / 2 + i * lane; field.append(el('path', {class: 'bgt-lane', d: stadium(x0 - o, y0 - o, x1 + o, y1 + o)})); }
    // ligne d'arrivée sur la droite d'en bas (ou de droite sur téléphone)
    const fin = W >= H ? el('line', {class: 'bgt-finish', x1: W / 2 + (x1 - x0 - (y1 - y0)) / 4, y1: y1 - band / 2, x2: W / 2 + (x1 - x0 - (y1 - y0)) / 4, y2: y1 + band / 2})
      : el('line', {class: 'bgt-finish', x1: x1 - band / 2, y1: H / 2, x2: x1 + band / 2, y2: H / 2});
    field.append(fin);
    // couloir du coureur : le 3e en partant de l'intérieur
    const o = band / 2 - lane * 2.5; path = el('path', {d: stadium(x0 + o, y0 + o, x1 - o, y1 - o), fill: 'none', stroke: 'none'});
    field.append(path); len = path.getTotalLength();
    runner.setAttribute('transform', `scale(${Math.max(1, Math.min(1.5, lane / 18))})`);
    place(performance.now());
  }

  function place(now) {
    if (!path) return;
    const s = ((now - t0) % LAP) / LAP * len, p = path.getPointAtLength(s), q = path.getPointAtLength((s + 2) % len);
    const dx = q.x - p.x, dy = q.y - p.y, dir = dx < -0.05 ? -1 : 1;
    const k = Math.max(1, Math.min(1.5, (Math.min(innerWidth, innerHeight) * 0.028) / 18));
    // le coureur reste debout ; il penche un peu dans les virages et se retourne quand il repart dans l'autre sens
    const lean = Math.max(-14, Math.min(14, Math.atan2(dy, Math.abs(dx) + 1e-6) * 180 / Math.PI * 0.35));
    runner.setAttribute('transform', `translate(${p.x},${p.y - 18 * k}) scale(${dir * k},${k}) rotate(${lean * dir})`);
  }
  function loop(now) { place(now); raf = requestAnimationFrame(loop); }
  function start() { cancelAnimationFrame(raf); if (RM.matches || document.hidden) { box.classList.add('still'); place(t0 + LAP * 0.18); return; } box.classList.remove('still'); raf = requestAnimationFrame(loop); }

  function init() {
    document.body.prepend(box); build(); start();
    let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(build, 150); });
    document.addEventListener('visibilitychange', start); RM.addEventListener?.('change', start);
  }
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', init) : init();
})();
