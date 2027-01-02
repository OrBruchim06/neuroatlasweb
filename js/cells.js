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

  const cell = o => { const z = rnd(); return { x: rnd() * W, y: rnd() * H, z, r: 17 + z * 38, full: 17 + z * 38, a: rnd() * TAU, v: 5 + z * 13, n: [rnd() * TAU, rnd() * TAU], age: rnd() * 12, due: 4 + rnd() * 12, ...o }; };
  function size() {
    const w = W, h = H;
    W = canvas.width = innerWidth; H = canvas.height = innerHeight; tile = null;
    want = Math.round(Math.min(72, Math.max(18, W * H / 25000)) * share);
    for (const c of cells) { c.x *= W / w; c.y *= H / h; }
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
  /* a soft closed outline from a radius for each angle */
  function outline(c, radius, n) {
    const P = [];
    for (let i = 0; i < n; i++) { const a = i / n * TAU, r = radius(a); P.push([c.x + Math.cos(a + c.a) * r, c.y + Math.sin(a + c.a) * r]); }
    const o = P[n - 1];
    g.beginPath(); g.moveTo((o[0] + P[0][0]) / 2, (o[1] + P[0][1]) / 2);
    P.forEach((p, i) => { const q = P[(i + 1) % n]; g.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2); });
    g.closePath();
  }
  function draw(t, dt) {
    now = now.map((v, i) => v + (goal[i] - v) * Math.min(1, dt * 3.5));
    const hue = `rgb(${now.map(Math.round)})`, born = [], hidden = tile && card.style.transform === 'none' && tile;
    paint(hue); g.globalAlpha = 1; g.clearRect(0, 0, W, H);
    for (const c of cells) {
      c.x += dt * c.v; c.y += dt * (Math.sin(t * .2 + c.a) * 4 - c.v * .2); c.age += dt; c.r += (c.full - c.r) * dt * .35;
      if (c.push) { c.x += Math.cos(c.pa) * c.push * dt; c.y += Math.sin(c.pa) * c.push * dt; c.push *= 1 - dt * .9; }
      /* the nucleus splits first, then the cell stretches, pinches and parts */
      let u = lim((c.age - c.due) / 4.5);
      if (u >= 1) {
        if (cells.length + born.length < want * 1.4) {
          c.gone = true;
          for (const d of [0, Math.PI]) born.push(cell({ z: c.z, v: c.v, x: c.x + Math.cos(c.a + d) * c.r * .92, y: c.y + Math.sin(c.a + d) * c.r * .92, r: c.r * .7, full: 17 + c.z * 38, age: 0, due: 6 + rnd() * 13, a: c.a + d, pa: c.a + d, push: 16 }));
          continue;
        }
        c.age = 0; c.due = 8 + rnd() * 10; u = 0;
      } else if (c.age > c.due && !c.going) { if (cells.length >= want * 1.4) { c.age = 0; u = 0; } else c.going = true; }
      const R = c.r * 1.9;
      if (c.x < -R || c.y < -R || c.y > H + R || c.x > W + R) continue;
      if (hidden && c.x - R > hidden[0] && c.x + R < hidden[2] && c.y - R > hidden[1] && c.y + R < hidden[3]) continue;
      const e = ease(lim(u * 1.25 - .25)), s = ease(lim(u * 1.6)), q = e * e, off = c.r * .85 * s, nx = Math.cos(c.a) * off, ny = Math.sin(c.a) * off, z = c.z;
      g.globalAlpha = .55 + z * .45;
      for (const d of u ? [1, -1] : [0]) g.drawImage(halo, c.x + nx * d - R * .88, c.y + ny * d - R * .88, R * 1.76, R * 1.76);
      outline(c, a => {
        const k = Math.cos(2 * a), wob = .09 * Math.sin(a * 2 + t * .7 + c.n[0]) + .06 * Math.sin(a * 3 - t * .9 + c.n[1]);
        return c.r * (1 + .3 * e) * Math.sqrt(Math.max(.0004, q * k + Math.sqrt(Math.max(0, 1 - q * q * (1 - k * k))))) * (1 + wob * (1 - e));
      }, e ? 28 : 12);
      g.fillStyle = g.strokeStyle = hue; g.globalAlpha = .26 + z * .32; g.fill(); g.globalAlpha = .3 + z * .5; g.lineWidth = 1 + z * 1.6; g.stroke();
      g.fillStyle = '#fff'; g.globalAlpha = .3 + z * .22;
      for (const d of u ? [1, -1] : [0]) { g.beginPath(); g.ellipse(c.x + nx * d, c.y + ny * d, c.r * (.33 - .13 * Math.sin(s * Math.PI)), c.r * .29, c.a, 0, TAU); g.fill(); }
    }
    cells = cells.filter(c => !c.gone && c.x < W + 110 && c.y > -110 && c.y < H + 110).concat(born);
    while (cells.length < want) cells.push(cell({ x: -100 }));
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
