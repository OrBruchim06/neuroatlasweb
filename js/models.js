'use strict';
/* A small 3D viewer for low-power computers. It shades every pixel itself, so it needs
   no graphics card and no library. It draws only when something changes, lowers its
   detail when a drawing takes too long, and sharpens the picture once it is still. */
window.Viewer = class {
  constructor(fig, M) {
    this.fig = fig; this.canvas = fig.querySelector('canvas'); this.g = this.canvas.getContext('2d');
    this.M = M; this.yaw = M.yaw; this.pitch = M.pitch; this.vy = this.vp = 0; this.q = 1; this.cost = 0; this.raf = 0; this.turning = false;
    this.ss = 1.5;
    /* parts named ~like this only appear in a scene's story, so they are not built */
    this.proxies = M.parts.flatMap(p => p.m ? [p.n, p.n] : [p.n]).map((n, i) => {
      const el = document.createElement('i');
      el.className = n[0] === '~' ? '' : 'p3'; el.viewer = this; el.part = i;
      fig.append(el);
      return el;
    });
    if (!M.scene) this.input();
  }
  /* prepared the first time it is needed, so the page opens quickly */
  get parts() { return this.ready || (this.ready = this.set(this.M.parts)); }
  get floor() { return this.low ?? (this.low = Math.min(...this.parts.map(p => p.lo[2]))); }
  /* once built, the camera keeps circling, a little slower than during the build.
     Scenes with captions hold still, so their steps are easy to follow. */
  orbit(dt) {
    if (performance.now() < (this.busy || 0)) return;
    const { yaw, pitch } = this.M, near = Math.min(1, dt * 1.5);
    if (this.calm) { this.yaw += (yaw - this.yaw) * near; } else this.yaw = (this.yaw + 8 * dt) % 360;
    this.pitch += (pitch - this.pitch) * near;
  }
  set(list) {
    const r = [];
    for (const p of list) for (const m of p.m ? [1, -1] : [1]) r.push(this.load(p, m));
    this.smooth(r);
    return r;
  }
  load(p, m) {
    const s = 1 / this.M.s, n = p.v.length / 3, v = new Float32Array(p.v.length), lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (let i = 0; i < n; i++) for (let d = 0; d < 3; d++) {
      const q = v[i * 3 + d] = p.v[i * 3 + d] * s * (d === 1 ? m : 1);
      if (q < lo[d]) lo[d] = q; if (q > hi[d]) hi[d] = q;
    }
    const face = ([c, sh, ...ids]) => {
      if (m < 0) ids.reverse();
      let x = 0, y = 0, z = 0;
      for (let i = 0; i < ids.length; i++) {
        const a = ids[i] * 3, b = ids[(i + 1) % ids.length] * 3;
        x += (v[a + 1] - v[b + 1]) * (v[a + 2] + v[b + 2]); y += (v[a + 2] - v[b + 2]) * (v[a] + v[b]); z += (v[a] - v[b]) * (v[a + 1] + v[b + 1]);
      }
      const l = Math.hypot(x, y, z) || 1;
      return { c, sh: sh / 100, ids, x: x / l, y: y / l, z: z / l };
    };
    /* inner walls are only needed while a part is away from its place */
    const faces = p.f.map(face), walls = (p.g || []).map(face);
    /* every shade is prepared once, as a ready-made pixel */
    const tones = p.c.map(h => {
      const k = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
      return Uint32Array.from({ length: 256 }, (_, i) => { const [r, g, b] = k.map(q => Math.min(255, Math.round(q * i / 200))); return (255 << 24 | b << 16 | g << 8 | r) >>> 0; });
    });
    return { name: p.m ? (m > 0 ? 'Left ' : 'Right ') + p.n.toLowerCase() : p.n, v, n, faces, walls, tones, lo, hi, text: p.t || [],
      mid: lo.map((a, d) => (a + hi[d]) / 2), s: new Float32Array(n * 3), off: null, axis: 0, ang: 0, giz: null, glow: 0, hide: p.n[0] === '~' };
  }
  /* corners share their light with the faces around them, except across sharp edges */
  smooth(parts) {
    const at = new Map(), key = (p, i) => { const v = p.v, k = this.M.s; return Math.round(v[i * 3] * k) + ',' + Math.round(v[i * 3 + 1] * k) + ',' + Math.round(v[i * 3 + 2] * k); };
    const sharp = this.M.crease ?? .74;
    for (const p of parts) for (const f of p.faces) { f.k = f.ids.map(i => key(p, i)); for (const k of f.k) { const l = at.get(k); l ? l.push(f) : at.set(k, [f]); } }
    for (const p of parts) {
      let n = 0;
      for (const f of p.faces) n += f.ids.length - 2;
      p.outer = n;
      for (const f of p.walls) n += f.ids.length - 2;
      const T = p.tri = new Uint16Array(n * 3), N = p.nor = new Float32Array(n * 12), K = p.col = new Uint8Array(n);
      let t = 0;
      for (const f of [...p.faces, ...p.walls]) {
        const L = f.ids.map((_, i) => {
          if (!f.k) return [f.x, f.y, f.z, f.sh];
          let x = 0, y = 0, z = 0, h = 0, w = 0;
          for (const o of at.get(f.k[i])) if (o.x * f.x + o.y * f.y + o.z * f.z > sharp) { x += o.x; y += o.y; z += o.z; h += o.sh; w++; }
          if (!w) return [f.x, f.y, f.z, f.sh];
          const l = Math.hypot(x, y, z) || 1;
          return [x / l, y / l, z / l, h / w];
        });
        for (let i = 2; i < f.ids.length; i++, t++) {
          [0, i - 1, i].forEach((j, e) => { T[t * 3 + e] = f.ids[j]; N.set(L[j], t * 12 + e * 4); });
          K[t] = f.c;
        }
      }
      p.faces.forEach(f => { delete f.k; });
    }
  }
  fit() {
    const c = this.canvas, w = c.clientWidth, h = c.clientHeight, lite = document.documentElement.classList.contains('lite');
    const d = Math.min(window.devicePixelRatio || 1, lite ? 1 : 2, (lite ? 560 : 1100) / Math.max(1, w)) * this.q;
    const W = Math.round(w * d), H = Math.round(h * d);
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    this.d = d; this.w = w; this.h = h;
    /* on wide screens the picture fills its whole tile, with the model beside the text:
       share of the width and height it may use, then where its middle sits */
    const [fw, fh, x, y] = innerWidth >= 900 ? (this.place ||= (this.fig.dataset.at || (this.M.scene ? '.5 1 .75 .5' : '.56 1 .72 .5')).split(' ').map(Number)) : [1, 1, .5, .5];
    this.cx = w * x; this.cy = h * y; this.room = w * fw / 2; this.far = fw < 1 ? 14 : 5;
    this.k = Math.min(w * fw, h * fh * (this.M.wide || 1.15)) / this.M.size;
  }
  camera() {
    const a = this.yaw * Math.PI / 180, e = this.pitch * Math.PI / 180;
    this.ca = Math.cos(a); this.sa = Math.sin(a); this.ce = Math.cos(e); this.se = Math.sin(e);
  }
  /* a direction in the model as [right, down, toward the viewer] on screen, in CSS pixels */
  dir(x, y, z) {
    const f = x * this.ca + y * this.sa;
    return [(-x * this.sa + y * this.ca) * this.k, -(z * this.ce - f * this.se) * this.k, (f * this.ce + z * this.se) * this.k];
  }
  spot(x, y, z) {
    const a = this.M.at, [r, d, n] = this.dir(x - a[0], y - a[1], z - a[2]);
    return [this.cx + r, this.cy + d, n];
  }
  /* where a part is now, in page coordinates, optionally some way along an axis */
  page(i, axis, far = 0) {
    const p = this.parts[i], o = p.off || [0, 0, 0], r = this.canvas.getBoundingClientRect(), q = p.mid.map((m, d) => m + o[d] + (d === axis ? far : 0));
    const [x, y] = this.spot(...q);
    return [r.left + x * r.width / this.w, r.top + y * r.height / this.h];
  }
  get reach() { return this.M.size * .15; }

  /* steady: one of a run of frames, so the time between them shows how this computer copes
     still: nothing is moving, so take the time for a sharper picture */
  draw(steady, still) {
    cancelAnimationFrame(this.raf); this.raf = 0; clearTimeout(this.later);
    if (!this.canvas.clientWidth) return;
    this.parts; /* set up first, so it is not mistaken for slow drawing */
    const t0 = performance.now(), g = this.g, gap = t0 - this.was;
    this.was = steady ? t0 : 0;
    if (steady && gap < 250) this.pace = (this.pace || 16) * .9 + Math.min(90, gap) * .1;
    if (!still && (this.pace > 30 || (this.cost > 12 && !this.light) || document.documentElement.classList.contains('lite'))) { this.ss = 1; this.lighten(); this.pace = 16; }
    if (still) this.q = 1;
    this.fit(); this.camera();
    const { ca, sa, ce, se, k, M, cx, cy } = this;
    g.setTransform(this.d, 0, 0, this.d, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    const ink = this.ink || (this.ink = getComputedStyle(this.fig).color);
    this.grid(ink);
    /* the picture is made larger than shown, which smooths its edges */
    const R = Math.min(this.d * (still ? 2 : this.ss), Math.max(this.d, (still ? 1500 : 1000) / this.w)), W = Math.round(this.w * R), H = Math.round(this.h * R);
    if (!this.buf || this.buf.width !== W || this.buf.height !== H) {
      this.buf = this.buf || document.createElement('canvas'); this.buf.width = W; this.buf.height = H;
      this.bg = this.buf.getContext('2d'); this.img = this.bg.createImageData(W, H); this.px = new Uint32Array(this.img.data.buffer); this.zb = new Float32Array(W * H);
    }
    this.px.fill(0); this.zb.fill(-1e9); this.W = W; this.H = H;
    /* light from above the viewer's left shoulder, as a direction in the model */
    const lr = -.38, lu = .52, ld = .77, lf = ld * ce - lu * se;
    const L = [lf * ca - lr * sa, lf * sa + lr * ca, lu * ce + ld * se];
    const ghosts = [];
    for (let i = 0; i < this.parts.length; i++) {
      if (this.parts[i].hide) continue;
      const p = this.parts[i], v = p.v, s = p.s, o = p.off, wait = this.proxies[i].classList.contains('todo'), z1 = wait ? 1 : R;
      const c = Math.cos(p.ang), q = Math.sin(p.ang), A = p.axis, B = (A + 1) % 3, C = (A + 2) % 3, m = p.mid, r = [0, 0, 0];
      for (let j = 0; j < v.length; j += 3) {
        let x = v[j], y = v[j + 1], z = v[j + 2];
        if (o) {
          r[0] = x - m[0]; r[1] = y - m[1]; r[2] = z - m[2];
          const b = r[B], e = r[C];
          r[B] = b * c - e * q; r[C] = b * q + e * c;
          x = r[0] + m[0] + o[0]; y = r[1] + m[1] + o[1]; z = r[2] + m[2] + o[2];
        }
        x -= M.at[0]; y -= M.at[1]; z -= M.at[2];
        const f = x * ca + y * sa;
        s[j] = (cx + (y * ca - x * sa) * k) * z1; s[j + 1] = (cy - (z * ce - f * se) * k) * z1; s[j + 2] = f * ce + z * se;
      }
      if (wait) { ghosts.push(p); continue; }
      /* turn the light instead of every face of a turned part */
      const l = L.slice();
      if (o) { l[B] = L[B] * c + L[C] * q; l[C] = L[C] * c - L[B] * q; }
      this.fill(p, l, o ? p.col.length : p.outer);
    }
    g.globalAlpha = .1; g.fillStyle = ink;
    for (const p of ghosts) { g.beginPath(); this.trace(g, p); g.fill(); }
    g.globalAlpha = 1;
    this.bg.putImageData(this.img, 0, 0);
    g.imageSmoothingQuality = 'high'; g.drawImage(this.buf, 0, 0, this.w, this.h);
    for (const p of this.parts) if (!p.off && !ghosts.includes(p)) for (const t of p.text) this.paintText(t, R);
    for (let i = 0; i < this.parts.length; i++) if (this.parts[i].giz) this.gizmo(i);
    if (!M.scene) this.compass(ink);
    if (this.tags) this.names();
    this.reflect();
    if (still) return;
    /* drop detail if this computer finds it heavy */
    this.cost = this.cost * .9 + Math.min(40, performance.now() - t0) * .1;
    if (this.cost > 8 && this.ss > 1) { this.ss = 1; this.cost = 6; }
    else if (this.cost > 14 && this.q > .55) { this.q *= .8; this.cost = 6; }
    this.later = setTimeout(() => this.draw(false, true), 160);
  }
  /* fill a part's triangles row by row, nearest surface wins */
  fill(p, l, count) {
    const { tri: T, nor: N, col: K, s, tones, glow } = p, { px, zb, W, H } = this, lx = l[0], ly = l[1], lz = l[2];
    const light = j => { const d = N[j] * lx + N[j + 1] * ly + N[j + 2] * lz, t = 200 * (N[j + 3] * (.56 + .6 * (d > 0 ? d : 0)) + glow); return t > 255 ? 255 : t; };
    for (let t = 0; t < count; t++) {
      const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
      const ax = s[a], ay = s[a + 1], bx = s[b], by = s[b + 1], ex = s[c], ey = s[c + 1];
      const D = (bx - ax) * (ey - ay) - (ex - ax) * (by - ay);
      if (D >= 0) continue;
      const y0 = Math.max(0, Math.ceil(Math.min(ay, by, ey) - .5)), y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by, ey) - .5) - 1);
      if (y0 > y1) continue;
      const az = s[a + 2], u = s[b + 2] - az, w = s[c + 2] - az, ai = light(t * 12), m = light(t * 12 + 4) - ai, n = light(t * 12 + 8) - ai;
      const zx = (u * (ey - ay) - w * (by - ay)) / D, zy = (w * (bx - ax) - u * (ex - ax)) / D;
      const ix = (m * (ey - ay) - n * (by - ay)) / D, iy = (n * (bx - ax) - m * (ex - ax)) / D, tone = tones[K[t]];
      const ab = (bx - ax) / (by - ay), be = (ex - bx) / (ey - by), ea = (ax - ex) / (ay - ey);
      for (let y = y0; y <= y1; y++) {
        const q = y + .5;
        let l0 = 1e9, r0 = -1e9, x;
        if (ay <= q !== by <= q) { x = ax + (q - ay) * ab; if (x < l0) l0 = x; if (x > r0) r0 = x; }
        if (by <= q !== ey <= q) { x = bx + (q - by) * be; if (x < l0) l0 = x; if (x > r0) r0 = x; }
        if (ey <= q !== ay <= q) { x = ex + (q - ey) * ea; if (x < l0) l0 = x; if (x > r0) r0 = x; }
        const x0 = Math.max(0, Math.ceil(l0 - .5)), x1 = Math.min(W, Math.ceil(r0 - .5));
        let z = az + (x0 + .5 - ax) * zx + (q - ay) * zy, i = ai + (x0 + .5 - ax) * ix + (q - ay) * iy;
        for (let o = y * W + x0, e = y * W + x1; o < e; o++, z += zx, i += ix) if (z > zb[o]) { zb[o] = z; px[o] = tone[i < 0 ? 0 : i > 255 ? 255 : i | 0]; }
      }
    }
  }
  /* lettering on a side, unless it faces away or something is in front of it */
  paintText(t, R) {
    const g = this.g, u = this.dir(...t.u), e = this.dir(0, 0, 1), h = t.h / 20, n = Math.hypot(...t.u);
    if (u[0] <= 0) return;
    for (const a of [0, .5, 1]) {
      const q = t.p.map((v, d) => v + t.u[d] / n * a * t.h * 4.6 + (d === 2 ? t.h * .4 : 0)), [x, y, z] = this.spot(...q);
      const X = Math.round(x * R), Y = Math.round(y * R);
      if (X >= 0 && Y >= 0 && X < this.W && Y < this.H && this.zb[Y * this.W + X] > z / this.k + .45) return;
    }
    const at = this.spot(...t.p);
    g.save(); g.transform(u[0] * h, u[1] * h, -e[0] * h, -e[1] * h, at[0], at[1]);
    g.fillStyle = t.w; g.font = 'bold 27px Arial,sans-serif'; g.fillText(t.t, 0, 0); g.restore();
  }
  /* outline of a part still to come */
  trace(g, { tri: T, s, outer }) {
    for (let t = 0; t < outer * 3; t += 3) {
      const a = T[t] * 3, b = T[t + 1] * 3, c = T[t + 2] * 3;
      if ((s[b] - s[a]) * (s[c + 1] - s[a + 1]) - (s[c] - s[a]) * (s[b + 1] - s[a + 1]) >= 0) continue;
      g.moveTo(s[a], s[a + 1]); g.lineTo(s[b], s[b + 1]); g.lineTo(s[c], s[c + 1]); g.closePath();
    }
  }
  line(a, b, c, w, alpha = 1) {
    const g = this.g;
    g.globalAlpha = alpha; g.strokeStyle = c; g.lineWidth = w; g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); g.globalAlpha = 1;
  }
  grid(ink) {
    if (this.pitch < 3) return;
    const n = this.far, S = this.M.size * .12 * n, [x, y] = this.M.at, z = this.floor - this.M.size * .012;
    for (let i = -n; i <= n; i++) {
      const t = i * S / n;
      this.line(this.spot(x + t, y - S, z), this.spot(x + t, y + S, z), i ? ink : AX[1], i ? 1 : 1.5, i ? .13 : .6);
      this.line(this.spot(x - S, y + t, z), this.spot(x + S, y + t, z), i ? ink : AX[0], i ? 1 : 1.5, i ? .13 : .6);
    }
  }
  /* move arrows, or the turning ring, on a part being placed */
  gizmo(i) {
    const p = this.parts[i], { axis, ring } = p.giz, o = p.off || [0, 0, 0], m = p.mid.map((v, d) => v + o[d]), L = this.reach, g = this.g;
    const at = (d, t) => this.spot(...m.map((v, e) => v + (e === d ? t : 0))), c = at(0, 0);
    if (ring) {
      const B = (axis + 1) % 3, C = (axis + 2) % 3;
      g.strokeStyle = AX[axis]; g.lineWidth = 3; g.beginPath();
      for (let j = 0; j <= 28; j++) {
        const t = j / 28 * 6.283, q = m.slice(); q[B] += Math.cos(t) * L; q[C] += Math.sin(t) * L;
        const s = this.spot(...q); j ? g.lineTo(s[0], s[1]) : g.moveTo(s[0], s[1]);
      }
      g.stroke();
    } else this.line(at(axis, -L * 9), at(axis, L * 9), AX[axis], 1.2, .7);
    for (let d = 0; d < 3; d++) {
      const e = at(d, ring ? L * .6 : L), on = !ring && d === axis, l = Math.hypot(e[0] - c[0], e[1] - c[1]);
      this.line(c, e, AX[d], on ? 4 : 2.2);
      if (l > 8) {
        const u = (e[0] - c[0]) / l, v = (e[1] - c[1]) / l, h = on ? 13 : 9;
        g.fillStyle = AX[d]; g.beginPath(); g.moveTo(e[0] + u * h, e[1] + v * h); g.lineTo(e[0] - v * h * .45, e[1] + u * h * .45); g.lineTo(e[0] + v * h * .45, e[1] - u * h * .45); g.fill();
      }
    }
    g.fillStyle = '#fff'; g.beginPath(); g.arc(c[0], c[1], 3, 0, 7); g.fill();
  }
  /* corner view control: click an axis to look along it */
  compass(ink) {
    const g = this.g, r = 25, x = this.w - 42, y = 42, k = this.k;
    this.balls = [];
    for (let d = 0; d < 3; d++) for (const s of [1, -1]) {
      const v = [0, 0, 0]; v[d] = s;
      const [a, b, z] = this.dir(...v).map(q => q / k);
      this.balls.push({ d, s, z, x: x + a * r, y: y + b * r });
    }
    this.balls.sort((a, b) => a.z - b.z);
    for (const b of this.balls) {
      if (b.s > 0) this.line([x, y], [b.x, b.y], AX[b.d], 2);
      g.beginPath(); g.arc(b.x, b.y, b.s > 0 ? 8.5 : 6, 0, 7); g.fillStyle = AX[b.d];
      if (b.s > 0) { g.fill(); g.fillStyle = '#16101f'; g.font = 'bold 12px Arial,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('XYZ'[b.d], b.x, b.y + .5); g.textAlign = 'start'; g.textBaseline = 'alphabetic'; }
      else { g.globalAlpha = .35; g.fill(); g.globalAlpha = 1; }
    }
  }
  /* a computer that struggles gets the version with fewer polygons, for good */
  lighten() {
    if (!this.M.low || this.light) return;
    this.light = true; this.cost = 0;
    /* same objects, so a part being moved right now carries on */
    this.set(this.M.low).forEach((p, i) => { const { off, axis, ang, giz, glow, mid } = this.parts[i]; Object.assign(this.parts[i], p, { off, axis, ang, giz, glow, mid }); });
  }
  /* back to the finished model after a story */
  reset() {
    this.tags = null;
    if (this.ready) for (const p of this.ready) { p.off = null; p.glow = 0; p.hide = p.name[0] === '~'; }
  }
  /* names of parts, each tied to its part with a line */
  names() {
    const g = this.g, small = this.w < 420;
    g.font = `bold ${small ? 13 : 16}px "Times New Roman",Times,serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const t of this.tags) {
      if (!t) continue;
      const p = this.parts.find(p => p.name === t.p), o = p.off || [0, 0, 0], q = this.k / 29, [x, y] = this.spot(...(t.at || p.mid).map((m, d) => m + o[d]));
      const w = g.measureText(t.text).width + 18, h = small ? 20 : 26;
      const X = Math.max(Math.max(0, this.cx - this.room) + w / 2 + 4, Math.min(this.w - w / 2 - 8, x + t.x * q)), Y = Math.max(h / 2 + 2, Math.min(this.h - h / 2 - 2, y + t.y * q));
      this.line([x, y], [X, Y], '#fff', 1.5, .8);
      g.fillStyle = '#fff'; g.beginPath(); g.arc(x, y, 3, 0, 7); g.fill();
      g.fillStyle = '#f3eef9'; g.beginPath(); g.roundRect(X - w / 2, Y - h / 2, w, h, 8); g.fill();
      g.fillStyle = '#1f1430'; g.fillText(t.text, X, Y + .5);
    }
    g.textAlign = 'start'; g.textBaseline = 'alphabetic';
  }
  /* the tile's lower edge, upside down, on the surface it stands on */
  reflect() {
    const c = this.mirror;
    if (!c || !c.clientWidth || document.documentElement.classList.contains('lite')) return;
    const r = Math.min(1, 560 / this.w), W = Math.round(this.w * r), h = c.clientHeight, H = Math.round(h * r), g = c.getContext('2d');
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H);
    g.setTransform(1, 0, 0, -1, 0, H);
    g.drawImage(this.canvas, 0, (this.h - h) * this.d, this.w * this.d, h * this.d, 0, 0, W, H);
  }
  ask() { if (!this.raf) this.raf = requestAnimationFrame(() => this.draw()); }
  rest(i) { const p = this.parts[i]; p.off = p.giz = null; p.ang = p.glow = 0; this.ask(); }
  /* while being built, the model slowly turns toward its resting view */
  turn(share, dt) { if (!this.held) { this.yaw += (this.M.yaw - 50 * share - this.yaw) * Math.min(1, dt * 2.2); this.pitch += (this.M.pitch - this.pitch) * Math.min(1, dt * 3); } }

  input() {
    const c = this.canvas, calm = () => !document.documentElement.classList.contains('motion');
    let last = null, moved = 0;
    const glide = (yaw, pitch) => {
      const a = this.yaw, b = this.pitch, t0 = performance.now(), far = ((yaw - a) % 360 + 540) % 360 - 180, id = this.glideId = {};
      const go = t => {
        if (this.glideId !== id) return;
        const p = calm() ? 1 : Math.min(1, (t - t0) / 420), e = 1 - (1 - p) ** 3;
        this.yaw = a + far * e; this.pitch = b + (pitch - b) * e; this.draw(true);
        if (p < 1) requestAnimationFrame(go);
      };
      requestAnimationFrame(go);
    };
    c.addEventListener('pointerdown', e => {
      if (e.button) return;
      c.setPointerCapture?.(e.pointerId);
      last = [e.clientX, e.clientY, performance.now()]; moved = 0; this.held = true; this.glideId = null; this.vy = this.vp = 0; this.busy = Infinity;
    });
    c.addEventListener('pointermove', e => {
      if (!last) return;
      const t = performance.now(), dx = e.clientX - last[0], dy = e.clientY - last[1], dt = Math.max(8, t - last[2]) / 1000;
      moved += Math.abs(dx) + Math.abs(dy);
      this.yaw -= dx * .5; this.pitch = Math.max(-80, Math.min(88, this.pitch + dy * .4));
      this.vy = -dx * .5 / dt; last = [e.clientX, e.clientY, t];
      this.ask();
    });
    const up = e => {
      if (!last) return;
      const r = c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, still = performance.now() - last[2] > 80;
      last = null; this.busy = performance.now() + 2500;
      if (moved < 5) {
        const b = [...this.balls].reverse().find(b => Math.hypot(b.x - x, b.y - y) < 12);
        if (b) b.d === 2 ? glide(this.yaw, b.s > 0 ? 88 : -80) : glide((b.d ? 90 : 0) + (b.s > 0 ? 0 : 180), 0);
        return;
      }
      /* let go while moving and it keeps turning a little */
      if (still || calm()) return;
      const id = this.glideId = {}; let v = Math.max(-500, Math.min(500, this.vy)), t0 = performance.now();
      const go = t => {
        if (this.glideId !== id || Math.abs(v) < 4) return;
        const dt = Math.min(.1, (t - t0) / 1000); t0 = t;
        this.yaw += v * dt; v *= Math.exp(-3.2 * dt); this.draw(true); requestAnimationFrame(go);
      };
      requestAnimationFrame(go);
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', () => { last = null; this.busy = 0; });
    c.addEventListener('keydown', e => {
      const d = { ArrowLeft: [15, 0], ArrowRight: [-15, 0], ArrowUp: [0, 12], ArrowDown: [0, -12] }[e.key];
      if (!d || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault(); e.stopPropagation(); this.held = true; this.busy = performance.now() + 2500;
      glide(this.yaw + d[0], Math.max(-80, Math.min(88, this.pitch + d[1])));
    });
  }
};
const AX = ['#ff4d5e', '#8fce3c', '#4b9dff'];
