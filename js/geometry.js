/* ============================================================================
   Geometry assembly.

   Measured structures are unpacked from the preprocessed atlas payload:
   quantised positions, a baked ambient-occlusion byte per vertex, and 16-bit
   indices. Normals are recomputed here rather than shipped — decimated
   geometry with stored flat normals reads as low-poly no matter how good the
   shading is.

   Schematic structures (nuclei the 500 um segmentation cannot resolve) are
   built as deformed ellipsoids and swept tubes in a hand-built frame, then
   registered into the measured atlas: a per-axis similarity fitted from the
   enclosing structure's bounding box, or from a least-squares fit across all
   the landmark boxes for anything declared in the global frame.
   ========================================================================= */

const Geometry = (function () {

  /* ── value noise, for organic variation on the schematic solids ─────── */
  const P = new Uint8Array(512);
  (function seedPerm() {
    let s = 1337;
    const t = new Uint8Array(256);
    for (let i = 0; i < 256; i++) t[i] = i;
    for (let i = 255; i > 0; i--) {
      s = (s * 1664525 + 1013904223) >>> 0;
      const j = s % (i + 1);
      const tmp = t[i]; t[i] = t[j]; t[j] = tmp;
    }
    for (let i = 0; i < 512; i++) P[i] = t[i & 255];
  })();

  const fade = t => t * t * t * (t * (t * 6 - 15) + 10);
  const lerp = (a, b, t) => a + (b - a) * t;

  function grad(h, x, y, z) {
    switch (h & 15) {
      case 0: return x + y;  case 1: return -x + y;  case 2: return x - y;  case 3: return -x - y;
      case 4: return x + z;  case 5: return -x + z;  case 6: return x - z;  case 7: return -x - z;
      case 8: return y + z;  case 9: return -y + z;  case 10: return y - z; case 11: return -y - z;
      case 12: return x + y; case 13: return -y + z; case 14: return -x + y; default: return -y - z;
    }
  }
  function noise3(x, y, z) {
    const X = Math.floor(x) & 255, Y = Math.floor(y) & 255, Z = Math.floor(z) & 255;
    x -= Math.floor(x); y -= Math.floor(y); z -= Math.floor(z);
    const u = fade(x), v = fade(y), w = fade(z);
    const A = P[X] + Y, AA = P[A & 255] + Z, AB = P[(A + 1) & 255] + Z;
    const B = P[(X + 1) & 255] + Y, BA = P[B & 255] + Z, BB = P[(B + 1) & 255] + Z;
    return lerp(
      lerp(lerp(grad(P[AA & 255], x, y, z), grad(P[BA & 255], x - 1, y, z), u),
           lerp(grad(P[AB & 255], x, y - 1, z), grad(P[BB & 255], x - 1, y - 1, z), u), v),
      lerp(lerp(grad(P[(AA + 1) & 255], x, y, z - 1), grad(P[(BA + 1) & 255], x - 1, y, z - 1), u),
           lerp(grad(P[(AB + 1) & 255], x, y - 1, z - 1), grad(P[(BB + 1) & 255], x - 1, y - 1, z - 1), u), v),
      w);
  }
  function fbm(x, y, z, oct, lac, gain) {
    let f = 1, a = 1, sum = 0, norm = 0;
    for (let i = 0; i < oct; i++) { sum += a * noise3(x * f, y * f, z * f); norm += a; f *= lac; a *= gain; }
    return sum / norm;
  }
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  function nrm(v) { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }

  /* ── measured meshes ────────────────────────────────────────────────── */

  let BUF = null;             // decoded payload views
  const BOXES = new Map();    // 'ACR|side' -> {lo, hi}

  function decodePayload() {
    if (BUF) return BUF;
    const bin = atob(ATLAS_BLOB);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const h = ATLAS_HEADER;
    // sections are copied out rather than viewed in place: the AO block has a
    // byte length that need not be even, so the index block can start on an
    // odd offset and typed-array views require alignment
    const aoStart = h.posBytes, idxStart = h.posBytes + h.aoBytes;
    BUF = {
      pos: new Int16Array(bytes.buffer.slice(0, aoStart)),
      ao:  new Uint8Array(bytes.buffer.slice(aoStart, idxStart)),
      idx: new Uint16Array(bytes.buffer.slice(idxStart, idxStart + h.idxBytes)),
      q: h.quant
    };
    for (const r of ATLAS_INDEX) BOXES.set(r.k + '|' + r.s, { lo: r.lo, hi: r.hi });
    return BUF;
  }

  function meshGeometry(rec) {
    const b = decodePayload();
    const n = rec.n, tri = rec.f;
    const pos = new Float32Array(n * 3);
    const ao = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const s = (rec.v + i) * 3;
      pos[i * 3]     = b.pos[s] / b.q;
      pos[i * 3 + 1] = b.pos[s + 1] / b.q;
      pos[i * 3 + 2] = b.pos[s + 2] / b.q;
      ao[i] = b.ao[rec.v + i] / 255;
    }
    const idx = new Uint32Array(tri * 3);
    for (let i = 0; i < tri * 3; i++) idx[i] = b.idx[rec.i + i];

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('ao', new THREE.BufferAttribute(ao, 1));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }

  /* ── registering the schematic solids into the measured frame ───────── */

  // box for a frame reference: the +x side if the structure is paired,
  // otherwise the single midline mesh
  function frameBox(acr) {
    return BOXES.get(acr + '|1') || BOXES.get(acr + '|0') || BOXES.get(acr + '|-1') || null;
  }

  function fitGlobal() {
    // least squares over every landmark box we have in both frames
    const num = [0, 0, 0], den = [0, 0, 0], pairs = [];
    for (const key of Object.keys(FRAMES)) {
      const f = FRAMES[key];
      if (!f.mesh) continue;
      const box = frameBox(f.mesh);
      if (!box) continue;
      const ac = [0, 1, 2].map(i => (box.lo[i] + box.hi[i]) / 2);
      const ar = [0, 1, 2].map(i => (box.hi[i] - box.lo[i]) / 2);
      pairs.push({ oc: f.c, or: f.r, ac, ar });
      for (let i = 0; i < 3; i++) { num[i] += ar[i] * f.r[i]; den[i] += f.r[i] * f.r[i]; }
    }
    const scale = [0, 1, 2].map(i => den[i] > 1e-6 ? num[i] / den[i] : 1);
    const offset = [0, 0, 0];
    for (const p of pairs) for (let i = 0; i < 3; i++) offset[i] += p.ac[i] - scale[i] * p.oc[i];
    for (let i = 0; i < 3; i++) offset[i] = pairs.length ? offset[i] / pairs.length : 0;
    return { scale, offset };
  }

  let GLOBAL_FIT = null;

  function makeXform(frameKey) {
    const f = FRAMES[frameKey] || FRAMES.global;
    if (!f.mesh) {
      if (!GLOBAL_FIT) GLOBAL_FIT = fitGlobal();
      const { scale, offset } = GLOBAL_FIT;
      return { s: scale, o: offset };
    }
    const box = frameBox(f.mesh);
    if (!box) { if (!GLOBAL_FIT) GLOBAL_FIT = fitGlobal(); return { s: GLOBAL_FIT.scale, o: GLOBAL_FIT.offset }; }
    const s = [0, 1, 2].map(i => ((box.hi[i] - box.lo[i]) / 2) / f.r[i]);
    const o = [0, 1, 2].map(i => (box.lo[i] + box.hi[i]) / 2 - s[i] * f.c[i]);
    return { s, o };
  }

  const applyX = (x, t, i) => t.s[i] * x + t.o[i];

  /* ── schematic solids ───────────────────────────────────────────────── */

  function sphereGrid(nPolar, nAzim) {
    const dirs = [];
    for (let i = 0; i <= nPolar; i++) {
      const phi = Math.PI * i / nPolar, sp = Math.sin(phi), cp = Math.cos(phi);
      for (let j = 0; j <= nAzim; j++) {
        const th = 2 * Math.PI * j / nAzim;
        dirs.push([sp * Math.cos(th), sp * Math.sin(th), cp]);
      }
    }
    return dirs;
  }

  function finish(pos, ao, idx, flip) {
    if (flip) for (let i = 0; i < idx.length; i += 3) { const t = idx[i]; idx[i] = idx[i + 2]; idx[i + 2] = t; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('ao', new THREE.BufferAttribute(new Float32Array(ao), 1));
    g.setIndex(idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }

  function buildBlob(spec, side, t) {
    const flip = side === -1;
    const nP = 42, nA = 60, W = nA + 1;
    const dirs = sphereGrid(nP, nA);
    const c = spec.c, r = spec.r;
    const scale = (r[0] + r[1] + r[2]) / 3;
    const pos = new Float32Array(dirs.length * 3);
    const ao = new Float32Array(dirs.length);

    for (let i = 0; i < dirs.length; i++) {
      const d = dirs[i];
      let x = r[0] * d[0], y = r[1] * d[1], z = r[2] * d[2];
      const n = fbm((x + c[0]) * 0.085, (y + c[1]) * 0.085, (z + c[2]) * 0.085, 4, 2.15, 0.52);
      const fine = fbm((x + c[0]) * 0.26 + 11, (y + c[1]) * 0.26, (z + c[2]) * 0.26, 2, 2.0, 0.5);
      const disp = n * scale * 0.17 + fine * scale * 0.05;
      const l = Math.hypot(x, y, z) || 1;
      x += x / l * disp; y += y / l * disp; z += z / l * disp;
      const o = i * 3;
      const wx = applyX(c[0] + x, t, 0), wy = applyX(c[1] + y, t, 1), wz = applyX(c[2] + z, t, 2);
      pos[o] = flip ? -wx : wx; pos[o + 1] = wy; pos[o + 2] = wz;
      ao[i] = clamp(0.70 + n * 0.22, 0.25, 1);
    }
    const idx = [];
    for (let i = 0; i < nP; i++) for (let j = 0; j < nA; j++) {
      const a = i * W + j, b = i * W + j + 1, cc = (i + 1) * W + j + 1, dd = (i + 1) * W + j;
      idx.push(a, b, cc, a, cc, dd);
    }
    return finish(pos, ao, idx, flip);
  }

  function catmull(p0, p1, p2, p3, t) {
    const t2 = t * t, t3 = t2 * t, o = [];
    for (let k = 0; k < 3; k++) {
      o[k] = 0.5 * ((2 * p1[k]) + (-p0[k] + p2[k]) * t +
        (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 +
        (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3);
    }
    return o;
  }

  function resample(pts, rad, steps) {
    const ext = [pts[0], ...pts, pts[pts.length - 1]];
    const er = [rad[0], ...rad, rad[rad.length - 1]];
    const path = [], rr = [];
    const segs = pts.length - 1;
    for (let s = 0; s < segs; s++) {
      const per = Math.max(2, Math.round(steps / segs));
      for (let k = 0; k < per; k++) {
        const u = k / per;
        path.push(catmull(ext[s], ext[s + 1], ext[s + 2], ext[s + 3], u));
        rr.push(er[s + 1] + (er[s + 2] - er[s + 1]) * u);
      }
    }
    path.push(pts[pts.length - 1].slice());
    rr.push(rad[rad.length - 1]);
    return { path, rr };
  }

  function buildTube(spec, side, t) {
    const flip = side === -1;
    const rad = spec.rad || spec.pts.map(() => 2);
    const cross = spec.cross || [1, 1];
    const SIDES = 18;
    const { path, rr } = resample(spec.pts, rad, Math.max(22, spec.pts.length * 11));

    const tang = [];
    for (let i = 0; i < path.length; i++) {
      const a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)];
      tang.push(nrm([b[0] - a[0], b[1] - a[1], b[2] - a[2]]));
    }
    let ref = Math.abs(tang[0][1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let n0 = nrm([
      ref[1] * tang[0][2] - ref[2] * tang[0][1],
      ref[2] * tang[0][0] - ref[0] * tang[0][2],
      ref[0] * tang[0][1] - ref[1] * tang[0][0]
    ]);
    const nv = [], bv = [];
    for (let i = 0; i < path.length; i++) {
      const tg = tang[i];
      const d = n0[0] * tg[0] + n0[1] * tg[1] + n0[2] * tg[2];
      const n = nrm([n0[0] - d * tg[0], n0[1] - d * tg[1], n0[2] - d * tg[2]]);
      bv.push([tg[1] * n[2] - tg[2] * n[1], tg[2] * n[0] - tg[0] * n[2], tg[0] * n[1] - tg[1] * n[0]]);
      nv.push(n); n0 = n;
    }

    const pos = [], ao = [], idx = [];
    const put = (x, y, z, a) => {
      const wx = applyX(x, t, 0);
      pos.push(flip ? -wx : wx, applyX(y, t, 1), applyX(z, t, 2)); ao.push(a);
    };
    for (let i = 0; i < path.length; i++) {
      const c = path[i], n = nv[i], b = bv[i], r = rr[i];
      for (let j = 0; j <= SIDES; j++) {
        const th = 2 * Math.PI * j / SIDES;
        const ca = Math.cos(th) * r * cross[0], sa = Math.sin(th) * r * cross[1];
        put(c[0] + n[0] * ca + b[0] * sa, c[1] + n[1] * ca + b[1] * sa, c[2] + n[2] * ca + b[2] * sa,
            0.62 + 0.20 * Math.cos(th));
      }
    }
    const W = SIDES + 1;
    for (let i = 0; i < path.length - 1; i++) for (let j = 0; j < SIDES; j++) {
      const a = i * W + j, b = i * W + j + 1, c = (i + 1) * W + j + 1, d = (i + 1) * W + j;
      idx.push(a, b, c, a, c, d);
    }
    const capA = pos.length / 3; put(path[0][0], path[0][1], path[0][2], 0.5);
    const capB = pos.length / 3;
    const last = path[path.length - 1]; put(last[0], last[1], last[2], 0.5);
    for (let j = 0; j < SIDES; j++) {
      idx.push(capA, j + 1, j);
      const base = (path.length - 1) * W;
      idx.push(capB, base + j, base + j + 1);
    }
    return finish(pos, ao, idx, flip);
  }

  /* ── assembly ───────────────────────────────────────────────────────── */

  function build(nodes) {
    decodePayload();
    const parts = [];
    const byAcr = new Map();
    for (const r of ATLAS_INDEX) {
      if (!byAcr.has(r.k)) byAcr.set(r.k, []);
      byAcr.get(r.k).push(r);
    }

    for (const n of nodes) {
      if (n.mesh) {
        const recs = byAcr.get(n.mesh);
        if (!recs) { console.warn('no mesh for', n.id, n.mesh); continue; }
        for (const rec of recs) {
          parts.push({ id: n.id, side: rec.s, geometry: meshGeometry(rec), measured: true });
        }
      } else if (n.geo) {
        const t = makeXform(n.frame || 'global');
        const sides = n.geo.mirror ? [1, -1] : [0];
        for (const s of sides) {
          const g = n.geo.type === 'blob' ? buildBlob(n.geo, s, t) : buildTube(n.geo, s, t);
          parts.push({ id: n.id, side: s, geometry: g, measured: false });
        }
      }
    }
    return parts;
  }

  function stats() {
    let v = 0, t = 0;
    for (const r of ATLAS_INDEX) { v += r.n; t += r.f; }
    return { meshes: ATLAS_INDEX.length, verts: v, tris: t, fit: GLOBAL_FIT };
  }

  return { build, stats, frameBox };
})();
