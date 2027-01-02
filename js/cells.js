'use strict';
/* The moving background: glowing cells that drift past and divide, in the open tile's colour.
   30 pictures a second at most, nothing is drawn where the open tile covers it, and a
   computer that struggles gets fewer cells. */
if (document.documentElement.classList.contains('deck')) {
  const root = document.documentElement, canvas = document.createElement('canvas'), g = canvas.getContext('2d');
  const halo = document.createElement('canvas'), hg = halo.getContext('2d'), TAU = Math.PI * 2, rnd = Math.random;
  canvas.id = 'cells'; canvas.setAttribute('aria-hidden', 'true'); document.getElementById('light').after(canvas);
  halo.width = halo.height = 128;
  const lim = v => Math.max(0, Math.min(1, v)), ease = k => k * k * (3 - 2 * k);
  let W = 0, H = 0, want = 0, cells = [], last = 0, looked = 0, cost = 0, share = 1, tile = null, card = null;
  let now = [181, 146, 234], goal = now, dye = '', shown = '';

  /* the emptiest of a few random places, so the cells stay spread over the whole screen */
  const EDGE = 90;
  function spot() {
    let best = null, far = -1;
    for (let i = 0; i < 14; i++) {
      const x = rnd() * (W + 2 * EDGE) - EDGE, y = rnd() * (H + 2 * EDGE) - EDGE;
      let d = 1e12;
      for (const c of cells) if (!c.out) d = Math.min(d, (c.x - x) ** 2 + (c.y - y) ** 2);
      if (d > far) { far = d; best = { x, y }; }
    }
    return best;
  }
  /* cells drift both ways and gently keep their distance; the most crowded one fades when there are too many */
  function spread(dt) {
    const gap = Math.sqrt((W + 2 * EDGE) * (H + 2 * EDGE) / Math.max(1, cells.length)) * 1.15;
    let worst = null, most = 0, count = 0;
    for (const c of cells) { c.fx = c.fy = c.near = 0; if (!c.out) count++; }
    for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++) {
      const a = cells[i], b = cells[j], x = b.x - a.x, y = b.y - a.y, d = Math.hypot(x, y) || 1;
      if (d >= gap) continue;
      const k = 1 - d / gap, u = x / d * k, v = y / d * k;
      a.fx -= u; a.fy -= v; b.fx += u; b.fy += v; a.near += k; b.near += k;
    }
    for (const c of cells) {
      const k = 16 * dt * (c.half ? ease(lim(c.age / 2.5)) : 1);
      c.x += Math.max(-1.5, Math.min(1.5, c.fx)) * k; c.y += Math.max(-1.5, Math.min(1.5, c.fy)) * k;
      c.f = lim(c.f + (c.out ? -dt : dt) / 2.5);
      if (!c.out && !c.going && c.near > most) { most = c.near; worst = c; }
    }
    if (count > want && worst) worst.out = true;
    for (; count < want; count++) cells.push(cell({ ...spot(), f: 0 }));
  }
  const cell = o => { const z = rnd(); return { ...(o ? null : spot()), z, f: 1, way: rnd() < .5 ? -1 : 1, ph: rnd() * TAU, r: 17 + z * 38, full: 17 + z * 38, a: rnd() * TAU, v: 5 + z * 13, n: [rnd() * TAU, rnd() * TAU], age: rnd() * 12, due: 4 + rnd() * 12, ...o }; };
  function size() {
    const w = W, h = H;
    W = canvas.width = innerWidth; H = canvas.height = innerHeight; tile = null;
    want = Math.round(Math.min(72, Math.max(18, W * H / 25000)) * share);
    if (w) for (const c of cells) { c.x *= W / w; c.y *= H / h; }
    while (cells.length < want) cells.push(cell());
  }
  /* follow the open tile: its colour, and the area it hides */
  function look() {
    const lamp = document.querySelector('#light i.on'), c = lamp && getComputedStyle(lamp).getPropertyValue('--l').trim();
    if (c && c !== dye) { dye = c; hg.fillStyle = c; const h = hg.fillStyle; if (h[0] === '#') goal = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)); }
    card = document.querySelector('.card.now-on');
    if (card && card.style.transform === 'none') { const r = card.getBoundingClientRect(); tile = [r.left + 12, r.top + 12, r.right - 12, r.bottom - 12]; } else tile = null;
  }
  function paint(hue) {
    if (hue === shown) return;
    shown = hue; hg.clearRect(0, 0, 128, 128);
    const m = hg.createRadialGradient(64, 64, 20, 64, 64, 64), c = now.map(Math.round).join();
    m.addColorStop(0, `rgba(${c},.34)`); m.addColorStop(.5, `rgba(${c},.14)`); m.addColorStop(1, `rgba(${c},0)`);
    hg.fillStyle = m; hg.fillRect(0, 0, 128, 128);
  }
  /* one half of a cell at the moment it parts: a drop with its tip at the pinch, as a radius
     for each angle round the half's own middle, for a cell of radius 1 */
  const HALF = .919, drop = (() => {
    const A = [];
    for (let i = 0; i <= 240; i++) { const b = (i / 240 - .5) * TAU / 4, r = 2 * HALF * Math.sqrt(Math.max(0, Math.cos(2 * b))), x = r * Math.cos(b) - HALF, y = r * Math.sin(b); A.push([(Math.atan2(y, x) + TAU) % TAU, Math.hypot(x, y)]); }
    A.sort((p, q) => p[0] - q[0]);
    return a => { a = (a % TAU + TAU) % TAU; let i = A.findIndex(p => p[0] >= a); if (i < 0) i = 0; const q = A[i], p = A[(i || A.length) - 1], w = (q[0] - p[0] + TAU) % TAU; return w < 1e-6 ? q[1] : p[1] + (q[1] - p[1]) * ((a - p[0] + TAU) % TAU) / w; };
  })();
  const DROP = Array.from({ length: 36 }, (_, i) => drop(i / 36 * TAU));
  /* a soft closed outline from a radius for each angle */
  function outline(c, radius, n) {
    const P = [];
    for (let i = 0; i < n; i++) { const a = i / n * TAU, r = radius(a, i); P.push([c.x + Math.cos(a + c.a) * r, c.y + Math.sin(a + c.a) * r]); }
    const o = P[n - 1];
    g.beginPath(); g.moveTo((o[0] + P[0][0]) / 2, (o[1] + P[0][1]) / 2);
    P.forEach((p, i) => { const q = P[(i + 1) % n]; g.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2); });
    g.closePath();
  }
  function draw(t, dt) {
    now = now.map((v, i) => v + (goal[i] - v) * Math.min(1, dt * 3.5));
    const hue = `rgb(${now.map(Math.round)})`, hidden = tile && card.style.transform === 'none' && tile;
    paint(hue); g.globalAlpha = 1; g.clearRect(0, 0, W, H);
    spread(dt);
    for (const c of cells) {
      c.x += dt * c.v * c.way; c.y += dt * (Math.sin(t * .2 + c.ph) * 4 - c.v * .2); c.age += dt; c.r += (c.full - c.r) * dt * .35;
      if (c.push) { const k = c.push * ease(lim(c.age / 1.2)) * dt; c.x += Math.cos(c.pa) * k; c.y += Math.sin(c.pa) * k; if (c.age > 1.2) c.push *= 1 - dt * .9; }
      /* the nucleus splits first, then the cell stretches, pinches and parts */
      let u = lim((c.age - c.due) / 4.5);
      if (u >= 1) {
        if (!c.out && cells.length < want * 1.4) {
          /* the halves join the end of this same round, so there is no moment without them */
          c.gone = true;
          for (const d of [0, Math.PI]) cells.push(cell({ z: c.z, v: c.v, way: c.way, ph: c.ph, half: c.r, x: c.x + Math.cos(c.a + d) * c.r * HALF, y: c.y + Math.sin(c.a + d) * c.r * HALF, r: c.r * .7, full: 17 + c.z * 38, age: 0, due: 6 + rnd() * 13, a: c.a + d, pa: c.a + d, push: 16 }));
          continue;
        }
        c.age = 0; c.due = 8 + rnd() * 10; u = 0;
      } else if (c.age > c.due && !c.going) { if (cells.length >= want * 1.4) { c.age = 0; u = 0; } else c.going = true; }
      /* a new half starts exactly as it parted and eases into a round cell */
      const m = c.half ? ease(lim(c.age / 2.4)) : 1, body = m < 1 ? c.half + (c.r - c.half) * m : c.r;
      const R = body * 1.9;
      if (c.x < -R || c.y < -R || c.y > H + R || c.x > W + R) continue;
      if (hidden && c.x - R > hidden[0] && c.x + R < hidden[2] && c.y - R > hidden[1] && c.y + R < hidden[3]) continue;
      const e = ease(lim(u * 1.25 - .25)), s = ease(lim(u * 1.6)), q = e * e, off = m < 1 ? c.half * (.85 - HALF) * (1 - m) : c.r * .85 * s, nx = Math.cos(c.a) * off, ny = Math.sin(c.a) * off, z = c.z;
      g.globalAlpha = (.55 + z * .45) * c.f;
      for (const d of u ? [1, -1] : [1]) g.drawImage(halo, c.x + nx * d - R * .88, c.y + ny * d - R * .88, R * 1.76, R * 1.76);
      outline(c, (a, i) => {
        const k = Math.cos(2 * a), wob = .09 * Math.sin(a * 2 + t * .7 + c.n[0]) + .06 * Math.sin(a * 3 - t * .9 + c.n[1]);
        if (m < 1) return c.half * DROP[i] * (1 - m) + c.r * (1 + wob) * m;
        return c.r * (1 + .3 * e) * Math.sqrt(Math.max(.0004, q * k + Math.sqrt(Math.max(0, 1 - q * q * (1 - k * k))))) * (1 + wob * (1 - e));
      }, m < 1 ? 36 : e ? 72 : 16);
      g.fillStyle = g.strokeStyle = hue; g.globalAlpha = (.26 + z * .32) * c.f; g.fill(); g.globalAlpha = (.3 + z * .5) * c.f; g.lineWidth = 1 + z * 1.6; g.stroke();
      g.fillStyle = '#fff'; g.globalAlpha = (.3 + z * .22) * c.f;
      for (const d of u ? [1, -1] : [1]) { g.beginPath(); g.ellipse(c.x + nx * d, c.y + ny * d, body * (.33 - .13 * Math.sin(s * Math.PI)), body * .29, c.a, 0, TAU); g.fill(); }
    }
    cells = cells.filter(c => !c.gone && !(c.out && c.f <= 0));
    /* out on one side, back in on the other */
    for (const c of cells) {
      if (c.x > W + EDGE) c.x = -EDGE; else if (c.x < -EDGE) c.x = W + EDGE;
      if (c.y > H + EDGE) c.y = -EDGE; else if (c.y < -EDGE) c.y = H + EDGE;
    }
  }
  function frame(at) {
    requestAnimationFrame(frame);
    const lite = root.classList.contains('lite');
    if (at - last < (lite ? 95 : 31)) return;
    const dt = Math.min(.1, (at - last) / 1000), t0 = performance.now(); last = at;
    if (at - looked > 250) { looked = at; look(); }
    draw(at / 1000, dt);
    cost = cost * .95 + Math.min(40, performance.now() - t0) * .05;
    if (share > .4 && (cost > 5 || lite && share > .5)) { share = Math.max(.4, share * .6); cost = 2; size(); cells.length = Math.min(cells.length, want); }
  }
  size(); requestAnimationFrame(frame);
  addEventListener('resize', size);
}
