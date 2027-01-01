'use strict';
/* A small 3D viewer for low-power computers. It draws flat-shaded polygons on a 2D
   canvas, so it needs no graphics card and no library, draws only when something
   changes, and lowers its own resolution when a drawing takes too long. */
window.Viewer = class {
  constructor(fig, M) {
    this.fig = fig; this.canvas = fig.querySelector('canvas'); this.g = this.canvas.getContext('2d');
    this.M = M; this.yaw = M.yaw; this.pitch = M.pitch; this.vy = this.vp = 0; this.q = 1; this.cost = 0; this.raf = 0; this.turning = false;
    this.parts = [];
    for (const p of M.parts) for (const m of p.m ? [1, -1] : [1]) this.parts.push(this.load(p, m));
    this.n = this.parts.reduce((s, p) => s + p.faces.length, 0);
    this.floor = Math.min(...this.parts.map(p => p.lo[2]));
    this.proxies = this.parts.map((p, i) => {
      const el = document.createElement('i');
      el.className = 'p3'; el.viewer = this; el.part = i;
      fig.append(el);
      return el;
    });
    this.input();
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
      return { c, sh: sh / 100, ids, x: x / l, y: y / l, z3: z / l, z: 0, s: null, t: '' };
    };
    /* inner walls are only needed while a part is away from its place */
    const faces = p.f.map(face), walls = faces.concat((p.g || []).map(face));
    /* every shade is prepared once, so drawing makes no strings */
    const tones = p.c.map(h => {
      const k = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
      return Array.from({ length: 41 }, (_, i) => `rgb(${k.map(q => Math.min(255, Math.round(q * i / 32))).join()})`);
    });
    return { name: p.m ? (m > 0 ? 'Left ' : 'Right ') + p.n.toLowerCase() : p.n, v, n, faces, walls, tones, lo, hi, text: p.t || [], bias: p.n === 'Windows' ? .5 : 0,
      mid: lo.map((a, d) => (a + hi[d]) / 2), s: new Float32Array(n * 3), off: null, axis: 0, ang: 0, giz: null, glow: 0 };
  }
  fit() {
    const c = this.canvas, w = c.clientWidth, h = c.clientHeight, lite = document.documentElement.classList.contains('lite');
    const d = Math.min(window.devicePixelRatio || 1, lite ? 1 : 2, (lite ? 560 : 1100) / Math.max(1, w)) * this.q;
    const W = Math.round(w * d), H = Math.round(h * d);
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    this.d = d; this.w = w; this.h = h;
    this.k = Math.min(w, h * (this.M.wide || 1.15)) / this.M.size;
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
    return [this.w / 2 + r, this.h / 2 + d, n];
  }
  /* where a part is now, in page coordinates, optionally some way along an axis */
  page(i, axis, far = 0) {
    const p = this.parts[i], o = p.off || [0, 0, 0], r = this.canvas.getBoundingClientRect(), q = p.mid.map((m, d) => m + o[d] + (d === axis ? far : 0));
    const [x, y] = this.spot(...q);
    return [r.left + x * r.width / this.w, r.top + y * r.height / this.h];
  }
  get reach() { return this.M.size * .15; }

  /* steady: one of a run of frames, so the time between them shows how this computer copes */
  draw(steady) {
    cancelAnimationFrame(this.raf); this.raf = 0;
    if (!this.canvas.clientWidth) return;
    const t0 = performance.now(), g = this.g, gap = t0 - this.was;
    this.was = steady ? t0 : 0;
    if (steady && gap < 250) this.pace = (this.pace || 16) * .9 + Math.min(90, gap) * .1;
    if (this.pace > 30 || (this.cost > 12 && !this.light) || document.documentElement.classList.contains('lite')) { this.heavy = true; this.use(true); this.pace = 16; }
    this.fit(); this.camera();
    const { ca, sa, ce, se, k, M } = this, cx = this.w / 2, cy = this.h / 2, list = this.list || (this.list = []);
    g.setTransform(this.d, 0, 0, this.d, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    const ink = this.ink || (this.ink = getComputedStyle(this.fig).color);
    this.grid(ink);
    let n = 0;
    /* light from above the viewer's left shoulder, as a direction in the model */
    const lr = -.38, lu = .52, ld = .77, lf = ld * ce - lu * se;
    const lx = lf * ca - lr * sa, ly = lf * sa + lr * ca, lz = lu * ce + ld * se;
    /* layered models (the icon) have one true order, front to back */
    const layer = M.stack ? (ca * ce > 0 ? 50 : -50) : 0;
    for (let i = 0; i < this.parts.length; i++) {
      const p = this.parts[i], v = p.v, s = p.s, o = p.off, wait = this.proxies[i].classList.contains('todo');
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
        s[j] = cx + (y * ca - x * sa) * k; s[j + 1] = cy - (z * ce - f * se) * k; s[j + 2] = f * ce + z * se;
      }
      if (wait) { g.globalAlpha = .1; g.fillStyle = ink; g.beginPath(); }
      for (const f of o ? p.walls : p.faces) {
        const I = f.ids, a = I[0] * 3, b = I[1] * 3;
        let area = 0;
        if (I.length === 3) { const e = I[2] * 3; area = (s[b] - s[a]) * (s[e + 1] - s[a + 1]) - (s[e] - s[a]) * (s[b + 1] - s[a + 1]); }
        else for (let j = 0, l = I.length; j < l; j++) { const u = I[j] * 3, w = I[(j + 1) % l] * 3; area += s[u] * s[w + 1] - s[w] * s[u + 1]; }
        if (area >= 0) continue;
        if (wait) { this.trace(g, s, I); continue; }
        let z = 0;
        for (const j of I) z += s[j * 3 + 2];
        f.z = z / I.length + p.bias + layer * i; f.s = s;
        const li = f.x * lx + f.y * ly + f.z3 * lz;
        f.t = p.tones[f.c][Math.min(40, Math.round(32 * (f.sh * (.6 + .56 * (li > 0 ? li : 0)) + p.glow)))];
        list[n++] = f;
      }
      if (wait) { g.fill(); g.globalAlpha = 1; continue; }
      for (const t of p.text) if (!o) {
        const u = this.dir(...t.u), e = this.dir(0, 0, 1);
        if (u[0] > 0) list[n++] = { text: t, u, e, at: this.spot(...t.p), z: this.spot(...t.p)[2] / k + 1.2 };
      }
    }
    list.length = n;
    list.sort((a, b) => a.z - b.z);
    g.lineWidth = .8; g.lineJoin = 'round';
    let tone = '';
    for (const f of list) {
      if (f.text) {
        const h = f.text.h / 20;
        g.save(); g.transform(f.u[0] * h, f.u[1] * h, -f.e[0] * h, -f.e[1] * h, f.at[0], f.at[1]);
        g.fillStyle = f.text.w; g.font = 'bold 27px Arial,sans-serif'; g.fillText(f.text.t, 0, 0); g.restore(); tone = '';
        continue;
      }
      if (f.t !== tone) { tone = f.t; g.fillStyle = tone; g.strokeStyle = tone; }
      /* the thin outline closes hairline gaps between neighbours */
      g.beginPath(); this.trace(g, f.s, f.ids); g.fill(); g.stroke();
    }
    for (let i = 0; i < this.parts.length; i++) if (this.parts[i].giz) this.gizmo(i);
    this.compass(ink);
    /* drop resolution if this computer finds it heavy */
    this.cost = this.cost * .9 + Math.min(40, performance.now() - t0) * .1;
    if (this.cost > 14 && this.q > .55) { this.q *= .8; this.cost = 6; }
  }
  trace(g, s, I) {
    g.moveTo(s[I[0] * 3], s[I[0] * 3 + 1]);
    for (let j = 1; j < I.length; j++) g.lineTo(s[I[j] * 3], s[I[j] * 3 + 1]);
    g.closePath();
  }
  line(a, b, c, w, alpha = 1) {
    const g = this.g;
    g.globalAlpha = alpha; g.strokeStyle = c; g.lineWidth = w; g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); g.globalAlpha = 1;
  }
  grid(ink) {
    if (this.pitch < 3) return;
    const S = this.M.size * .6, [x, y] = this.M.at, z = this.floor - S * .02;
    for (let i = -5; i <= 5; i++) {
      const t = i * S / 5;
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
  /* the version with fewer polygons is used while building, and for good on a computer that needs it */
  use(light) {
    light = !!this.M.low && (light || !!this.heavy);
    if (!this.M.low || light === !!this.light) return;
    const sets = this.sets || (this.sets = { full: this.parts }), key = light ? 'low' : 'full';
    if (!sets[key]) { sets[key] = []; for (const p of this.M.low) for (const m of p.m ? [1, -1] : [1]) sets[key].push(this.load(p, m)); }
    this.light = light; this.parts = sets[key]; this.cost = 0; this.pace = 16;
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
      last = [e.clientX, e.clientY, performance.now()]; moved = 0; this.held = true; this.glideId = null; this.vy = this.vp = 0;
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
      last = null;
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
    c.addEventListener('pointercancel', () => { last = null; });
    c.addEventListener('keydown', e => {
      const d = { ArrowLeft: [15, 0], ArrowRight: [-15, 0], ArrowUp: [0, 12], ArrowDown: [0, -12] }[e.key];
      if (!d || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault(); e.stopPropagation(); this.held = true;
      glide(this.yaw + d[0], Math.max(-80, Math.min(88, this.pitch + d[1])));
    });
  }
};
const AX = ['#ff4d5e', '#8fce3c', '#4b9dff'];
