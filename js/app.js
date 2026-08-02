/* ============================================================================
   Atlas viewer — scene, level-of-detail resolution, separation, labels, UI.
   ========================================================================= */

(function () {
'use strict';

THREE.ColorManagement.enabled = false;

const STAGE = new THREE.Color('#1B1512');
const LEVELS = ['Divisions', 'Lobes & major structures', 'Gyri & nuclei', 'Areas & subnuclei'];
const ROMAN  = ['I', 'II', 'III', 'IV'];

/* ── hierarchy ────────────────────────────────────────────────────────── */

const byId = new Map();
for (const raw of NODES) byId.set(raw.id, Object.assign({}, raw, { children: [], depth: 0, parentNode: null }));
for (const n of byId.values()) {
  if (n.parent) {
    const p = byId.get(n.parent);
    if (p) { p.children.push(n); n.parentNode = p; }
  }
}
(function setDepth(n, d) { n.depth = d; n.children.forEach(c => setDepth(c, d + 1)); })(byId.get('brain'), 0);
(function setDepth(n, d) { n.depth = d; n.children.forEach(c => setDepth(c, d + 1)); })(byId.get('ventricles'), 0);

const hasShape = n => !!(n.mesh || n.geo);
function hasGeoBelow(n) {
  if (hasShape(n)) return true;
  return n.children.some(hasGeoBelow);
}

/* Level of detail follows the ontology, not camera distance: a node draws its
   own geometry unless the requested level is deeper than that node sits and
   there is something below to descend into. */
function collectActive(node, level, out) {
  if (hasShape(node)) {
    const deeper = node.children.some(hasGeoBelow);
    if (deeper && level > node.depth) node.children.forEach(c => collectActive(c, level, out));
    else out.push(node);
    return;
  }
  node.children.forEach(c => collectActive(c, level, out));
}
function unitFor(node, level) {
  let n = node;
  const target = Math.min(level, node.depth);
  while (n.depth > target && n.parentNode) n = n.parentNode;
  return n;
}
function ancestry(node) { const a = []; let n = node; while (n) { a.unshift(n); n = n.parentNode; } return a; }

const CORTICAL_ROOTS = new Set(['frontal','parietal','temporal','occipital','insula','limbic','olfactory-cortex']);
function isCortical(node) { return ancestry(node).some(a => CORTICAL_ROOTS.has(a.id)); }
function isVentricular(node) { return ancestry(node).some(a => a.id === 'ventricles'); }

/* colour: inherited from the nearest ancestor that declares one, shifted a
   little per sibling so neighbouring parcels stay distinguishable */
function resolveColor(n) {
  if (n._col) return n._col;
  let base = null, chain = [];
  let c = n;
  while (c) { if (c.color) { base = c.color; break; } chain.push(c); c = c.parentNode; }
  if (!base) base = '#B0846A';
  const col = new THREE.Color(base);
  const hsl = {}; col.getHSL(hsl);
  let h = hsl.h, s = hsl.s, l = hsl.l;
  for (let i = chain.length - 1; i >= 0; i--) {
    const node = chain[i];
    const sibs = node.parentNode ? node.parentNode.children : [node];
    const k = sibs.indexOf(node);
    const span = Math.max(1, sibs.length - 1);
    const t = sibs.length === 1 ? 0 : (k / span) - 0.5;
    const depthFade = 1 / (1 + i * 0.55);
    h = (h + t * 0.070 * depthFade + 1) % 1;
    l = Math.min(0.78, Math.max(0.24, l + t * 0.135 * depthFade));
    s = Math.min(0.85, Math.max(0.16, s - Math.abs(t) * 0.06));
  }
  n._col = new THREE.Color().setHSL(h, s, l);
  return n._col;
}

/* ── scene ────────────────────────────────────────────────────────────── */

const canvas   = document.getElementById('stage');
const overlay  = document.getElementById('overlay');
const svg      = document.getElementById('leaders');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setClearColor(0x000000, 0);
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.localClippingEnabled = true;

/* One plane, always attached. Switching the section off parks it far outside
   the specimen rather than emptying the array, so the shader never recompiles
   mid-interaction. */
const SECTION = new THREE.Plane(new THREE.Vector3(1, 0, 0), 1e6);

const scene  = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(38, 1, 1, 3000);
const root   = new THREE.Group();
scene.add(root);

const VERT = `
#include <clipping_planes_pars_vertex>
attribute float ao;
varying vec3 vN; varying vec3 vW; varying float vAO;
void main(){
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vW = wp.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  vAO = ao;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <clipping_planes_vertex>
}`;

/* A printed plate, not a render. Anatomical illustration gets its look from
   flat mostly-diffuse shading over saturated per-structure colour, heavy soft
   occlusion in the crevices, and a darkened contour where a form turns away —
   the ink line. So: no specular, no bright fresnel rim; a camera-locked ramp
   on the view-space normal (a matcap evaluated arithmetically rather than
   sampled), gently stepped the way flat colour separations step, multiplied
   by ambient occlusion baked offline into the geometry. */
const FRAG = `
uniform vec3  uColor;
uniform float uOpacity, uSel, uHover, uDim, uCircuit;
uniform vec3  uAccent, uStage;
varying vec3 vN; varying vec3 vW; varying float vAO;
#include <clipping_planes_pars_fragment>

void main(){
  #include <clipping_planes_fragment>
  vec3 N = normalize(vN);
  if(!gl_FrontFacing) N = -N;
  vec3 V = normalize(cameraPosition - vW);
  vec3 Nv = normalize(mat3(viewMatrix) * N);

  // key from upper left, a low fill from lower right; both view-locked
  float key  = clamp(0.60 + Nv.y * 0.52 - Nv.x * 0.40, 0.0, 1.0);
  float fill = clamp(0.50 - Nv.y * 0.42 + Nv.x * 0.34, 0.0, 1.0);
  float lum  = smoothstep(0.02, 0.98, key) + 0.20 * fill;

  // step it, then blend back — plates read as flat washes, not gradients
  float stepped = floor(lum * 4.0 + 0.5) / 4.0;
  lum = mix(lum, stepped, 0.42);

  float occ = mix(0.44, 1.06, pow(clamp(vAO, 0.0, 1.0), 0.78));
  vec3  c   = uColor * (0.44 + 0.88 * lum) * occ;

  // warm bounce so the shadow side stays tinted rather than grey
  c += uColor * vec3(0.34, 0.24, 0.18) * (1.0 - lum) * 0.42;

  // the ink contour: darken where the surface turns away. A selected
  // structure inverts it — a lit gold edge instead of an inked one, which is
  // what makes it read as picked out rather than merely brighter.
  float turn = pow(1.0 - max(dot(N, V), 0.0), 2.4);
  vec3 edge = mix(uColor * 0.18, vec3(1.00, 0.84, 0.46), uSel);
  c = mix(c, edge, turn * mix(0.52, 0.80, uSel));

  c = mix(c, uAccent, uCircuit * 0.55);
  c += uHover * 0.10;
  c = mix(c, mix(vec3(1.0, 0.90, 0.62), c, 0.42), uSel * 0.50);
  c *= mix(1.0, 1.30, uSel);
  c = mix(uStage * 1.15, c, 1.0 - uDim * 0.82);

  float haze = smoothstep(300.0, 820.0, length(cameraPosition - vW));
  c = mix(c, uStage, haze * 0.5);

  gl_FragColor = vec4(c, uOpacity);
}`;

function makeMaterial(color) {
  return new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG,
    uniforms: {
      uColor:   { value: color.clone() },
      uOpacity: { value: 1 },
      uSel:     { value: 0 },
      uHover:   { value: 0 },
      uDim:     { value: 0 },
      uCircuit: { value: 0 },
      uAccent:  { value: new THREE.Color('#C4453B') },
      uStage:   { value: STAGE.clone() }
    },
    side: THREE.DoubleSide,
    transparent: false,
    clipping: true,
    clippingPlanes: [SECTION]
  });
}

/* ── build ────────────────────────────────────────────────────────────── */

/* Group centroids for every node in the tree, per side, independent of the
   detail level. Separation is then cumulative down the hierarchy rather than
   recomputed at each level: a lobe moves out from the brain, its gyri move a
   little further out from the lobe, and so on. Recomputing from scratch at
   each level made an already-separated brain scatter to entirely new
   positions the moment the detail changed. */
const groupInfo = new Map();   // 'nodeId|side' -> {c, dir, reach}

const meshesOf = new Map();     // geo-node id -> [mesh]
const allMeshes = [];
const brainCenter = new THREE.Vector3(0, 0, 0);
const sceneBox = new THREE.Box3(new THREE.Vector3(-80, -80, -100), new THREE.Vector3(80, 80, 90));
let brainRadius = 90;

function buildScene() {
  const parts = Geometry.build(NODES);
  const tmp = new THREE.Vector3();

  for (const part of parts) {
    const node = byId.get(part.id);
    if (!node) continue;
    const mesh = new THREE.Mesh(part.geometry, makeMaterial(resolveColor(node)));
    mesh.frustumCulled = false;

    // vertex centroid, and a surface-biased anchor for cortical shells
    const pos = part.geometry.attributes.position.array;
    let sx = 0, sy = 0, sz = 0;
    const n = pos.length / 3;
    for (let i = 0; i < pos.length; i += 3) { sx += pos[i]; sy += pos[i + 1]; sz += pos[i + 2]; }
    const centroid = new THREE.Vector3(sx / n, sy / n, sz / n);
    const radius = part.geometry.boundingSphere.radius;
    const anchor = centroid.clone();

    mesh.userData = { node, side: part.side, centroid, anchor, radius,
                      measured: !!part.measured, home: new THREE.Vector3() };
    root.add(mesh);
    allMeshes.push(mesh);
    if (!meshesOf.has(part.id)) meshesOf.set(part.id, []);
    meshesOf.get(part.id).push(mesh);
  }

  // centre and frame on what actually got built
  const box = new THREE.Box3();
  for (const m of allMeshes) box.expandByObject(m);
  box.getCenter(brainCenter);
  sceneBox.copy(box);
  brainRadius = box.getSize(new THREE.Vector3()).length() / 2;
  REF.frontalPole = box.max.z;
  REF.occipitalPole = box.min.z;
  REF.vertex = box.max.y;

  // per-node, per-side group centroids for the separation stack
  const acc2 = new Map();
  for (const m of allMeshes) {
    const w = Math.pow(m.userData.radius, 3);
    for (const a of ancestry(m.userData.node)) {
      const k = a.id + '|' + m.userData.side;
      let g = acc2.get(k);
      if (!g) { g = { c: new THREE.Vector3(), w: 0 }; acc2.set(k, g); }
      g.c.addScaledVector(m.userData.centroid, w); g.w += w;
    }
  }
  for (const [k, g] of acc2) {
    const c = g.c.clone().multiplyScalar(1 / Math.max(g.w, 1e-6));
    const side = +k.split('|')[1];
    const v = c.clone().sub(brainCenter);
    v.x = v.x * 2.1 + side * 14;
    if (v.lengthSq() < 1e-4) v.set(0.2, 0.4, 0.1);
    groupInfo.set(k, { c, dir: v.clone().normalize(), reach: Math.min(1, v.length() / 92) });
  }

  // cortical labels sit on the surface, not at the centre of the slab
  for (const m of allMeshes) {
    if (!isCortical(m.userData.node)) continue;
    tmp.copy(m.userData.centroid).sub(brainCenter).normalize();
    m.userData.anchor.addScaledVector(tmp, m.userData.radius * 0.55);
  }
}

/* ── cross-section caps ────────────────────────────────────────────────
   A clipped solid renders as a hollow shell unless the cut is capped. The cap
   is drawn with the stencil buffer rather than generated as geometry: for each
   structure crossing the plane, back faces increment the stencil and front
   faces decrement it, so a non-zero count marks screen pixels that are inside
   the solid; a quad lying on the plane is then filled only where the stencil
   is non-zero, and clears it again on the way out. This needs the meshes to be
   closed, which is why the preprocessing fills every boundary loop.        */

const capGroup = new THREE.Group();
capGroup.renderOrder = 0;
scene.add(capGroup);
const capPlaneGeom = new THREE.PlaneGeometry(520, 520);
let capSlot = 0;

function buildCap(mesh) {
  const base = {
    depthWrite: false, depthTest: false, colorWrite: false,
    stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc
  };
  const backMat = new THREE.MeshBasicMaterial(Object.assign({}, base, {
    side: THREE.BackSide, clippingPlanes: [SECTION],
    stencilFail: THREE.IncrementWrapStencilOp,
    stencilZFail: THREE.IncrementWrapStencilOp,
    stencilZPass: THREE.IncrementWrapStencilOp
  }));
  const frontMat = new THREE.MeshBasicMaterial(Object.assign({}, base, {
    side: THREE.FrontSide, clippingPlanes: [SECTION],
    stencilFail: THREE.DecrementWrapStencilOp,
    stencilZFail: THREE.DecrementWrapStencilOp,
    stencilZPass: THREE.DecrementWrapStencilOp
  }));
  const back = new THREE.Mesh(mesh.geometry, backMat);
  const front = new THREE.Mesh(mesh.geometry, frontMat);
  back.frustumCulled = front.frustumCulled = false;

  // the cut face itself: a flat wash of the structure's colour, the way a
  // printed section shows it — no shading, because there is no form to shade
  const quadMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(), side: THREE.DoubleSide,
    stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
    stencilFail: THREE.ReplaceStencilOp,
    stencilZFail: THREE.ReplaceStencilOp,
    stencilZPass: THREE.ReplaceStencilOp
  });
  const quad = new THREE.Mesh(capPlaneGeom, quadMat);
  quad.frustumCulled = false;
  quad.onAfterRender = r => r.clearStencil();

  const rec = { back, front, quad, mat: quadMat };
  capGroup.add(back, front, quad);
  mesh.userData.cap = rec;
  return rec;
}

/* Triangulation overlay: the mesh's own tessellation drawn as hairlines.
   Bounded on purpose — with a section running it covers the structures the
   plane actually crosses, and without one it covers just the selected region,
   so it never tries to wireframe a third of a million triangles at once. */
const TRI_COLOR = new THREE.Color('#EFE7D6');
function triFor(mesh) {
  if (mesh.userData.tri) return mesh.userData.tri;
  const mat = new THREE.MeshBasicMaterial({
    color: TRI_COLOR, wireframe: true, transparent: true, opacity: 0.34,
    depthWrite: false, depthTest: true, clippingPlanes: [SECTION]
  });
  const wire = new THREE.Mesh(mesh.geometry, mat);
  wire.frustumCulled = false;
  wire.renderOrder = 2000;
  capGroup.add(wire);
  mesh.userData.tri = wire;
  return wire;
}

const capBox = new THREE.Box3();
const capTint = new THREE.Color();

function updateCaps() {
  capSlot = 0;
  const on = state.section.axis !== 'off';
  for (const m of allMeshes) {
    const rec = m.userData.cap;
    let want = false;
    if (on && m.visible && m.material.uniforms.uOpacity.value > 0.5) {
      capBox.copy(m.geometry.boundingBox || capBox.setFromBufferAttribute(m.geometry.attributes.position))
            .translate(m.position);
      // does the plane pass through this structure at all?
      const c = capBox.getCenter(new THREE.Vector3());
      const e = capBox.getSize(new THREE.Vector3()).multiplyScalar(0.5);
      const r = Math.abs(SECTION.normal.x) * e.x + Math.abs(SECTION.normal.y) * e.y + Math.abs(SECTION.normal.z) * e.z;
      want = Math.abs(SECTION.distanceToPoint(c)) <= r;
    }
    const wantTri = state.triangulation &&
      (state.section.axis !== 'off'
        ? want
        : !!(m.visible && state.selected && m.userData.unit === state.selected));
    if (wantTri) { const w = triFor(m); w.visible = true; w.position.copy(m.position); }
    else if (m.userData.tri) m.userData.tri.visible = false;

    if (!want) { if (rec) rec.back.visible = rec.front.visible = rec.quad.visible = false; continue; }

    const cap = rec || buildCap(m);
    cap.back.visible = cap.front.visible = cap.quad.visible = true;
    cap.back.position.copy(m.position);
    cap.front.position.copy(m.position);

    const u = m.material.uniforms;
    capTint.copy(u.uColor.value).multiplyScalar(0.86);
    if (u.uSel.value > 0.5) capTint.lerp(new THREE.Color('#FF9A78'), 0.4);
    if (u.uCircuit.value > 0.5) capTint.lerp(u.uAccent.value, 0.5);
    if (u.uDim.value > 0.1) capTint.lerp(STAGE, 0.7);
    cap.mat.color.copy(capTint);

    const k = ++capSlot;
    cap.back.renderOrder = cap.front.renderOrder = k;
    cap.quad.renderOrder = k + 0.5;
    SECTION.coplanarPoint(cap.quad.position);
    cap.quad.lookAt(
      cap.quad.position.x - SECTION.normal.x,
      cap.quad.position.y - SECTION.normal.y,
      cap.quad.position.z - SECTION.normal.z);
  }
}

/* ── state ────────────────────────────────────────────────────────────── */

const state = {
  level: 2,
  spread: 0,
  cortex: 'solid',        // solid | ghost | hidden
  hemi: 'both',           // both | left | right
  ventricles: false,
  labels: true,
  selected: null,
  hovered: null,
  circuit: null,
  focus: null,
  isolateId: null,
  rulers: true,
  section: { axis: 'off', pos: 0.5, flip: false },
  triangulation: false,
  labelFocus: 220,
  pads: matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0,
  spin: false
};

/* Reference planes for the localization rulers, measured off the assembled
   specimen: the midsagittal plane is x = 0 by construction, and the frontal
   pole is simply the most anterior vertex in the atlas. */
const REF = { frontalPole: 0, occipitalPole: 0, vertex: 0 };

let activeNodes = [];                 // geo-bearing nodes currently drawn
let units = [];                       // {node, meshes, centroid, radius, dir}
const unitOf = new Map();             // geo node id -> unit

function recomputeUnits() {
  activeNodes = [];
  collectActive(byId.get('brain'), state.level, activeNodes);
  if (state.ventricles) collectActive(byId.get('ventricles'), 9, activeNodes);

  const groups = new Map();
  for (const g of activeNodes) {
    const u = g.overlay || (g.parentNode && ancestry(g).some(a => a.id === 'ventricles'))
      ? (g.depth <= state.level ? g : unitFor(g, Math.max(state.level, 1)))
      : unitFor(g, state.level);
    if (!groups.has(u.id)) groups.set(u.id, { node: u, meshes: [] });
    const grp = groups.get(u.id);
    for (const m of (meshesOf.get(g.id) || [])) grp.meshes.push(m);
    unitOf.set(g.id, u);
  }

  units = [];
  const acc = new THREE.Vector3();
  for (const grp of groups.values()) {
    if (!grp.meshes.length) continue;
    acc.set(0, 0, 0);
    let wsum = 0, rad = 0;
    for (const m of grp.meshes) {
      const w = Math.pow(m.userData.radius, 3);
      acc.addScaledVector(m.userData.centroid, w); wsum += w;
      rad = Math.max(rad, m.userData.radius);
    }
    acc.multiplyScalar(1 / Math.max(wsum, 1e-6));
    const centroid = acc.clone();
    const v = centroid.clone().sub(brainCenter);
    v.x *= 1.75;
    if (v.lengthSq() < 1e-4) v.set(0.2, 0.4, 0.1);
    /* Separation direction is resolved per side, not per unit: a bilateral
       structure's two halves average to the midline, so a unit-level direction
       has no lateral component at all and the brain only ever opened up, down,
       forward and back. Each side now carries its own vector, so the
       hemispheres part as well. */
    const subs = new Map();
    for (const m of grp.meshes) {
      const k = m.userData.side;
      if (!subs.has(k)) subs.set(k, { side: k, meshes: [], c: new THREE.Vector3(), w: 0 });
      const sub = subs.get(k);
      const wt = Math.pow(m.userData.radius, 3);
      sub.meshes.push(m); sub.c.addScaledVector(m.userData.centroid, wt); sub.w += wt;
    }
    const sideGroups = [];
    for (const sub of subs.values()) {
      sub.c.multiplyScalar(1 / Math.max(sub.w, 1e-6));
      sideGroups.push(sub);
      const sv = sub.c.clone().sub(brainCenter);
      sv.x = sv.x * 2.1 + sub.side * 14;      // a guaranteed lateral component
      if (sv.lengthSq() < 1e-4) sv.set(0.2, 0.4, 0.1);
      const dir = sv.clone().normalize();
      const reach = Math.min(1, sv.length() / 92);
      for (const m of sub.meshes) { m.userData.spreadDir = dir; m.userData.spreadReach = reach; }
    }

    const bb = new THREE.Box3();
    for (const m of grp.meshes) bb.expandByObject(m);
    const rep = grp.meshes.find(m => m.userData.side === 1) || grp.meshes[0];
    const unit = {
      node: grp.node, meshes: grp.meshes, centroid, sideGroups,
      radius: rad,
      frameRadius: bb.isEmpty() ? rad : bb.getSize(new THREE.Vector3()).length() / 2,
      rep,
      dir: v.clone().normalize(), reach: Math.min(1, v.length() / 88),
      color: resolveColor(grp.node)
    };
    units.push(unit);
    for (const m of grp.meshes) m.userData.unit = unit;
  }

  for (const u of units) {
    u._surfMesh = null; u._surfLocal = null; u._visPoint = null; u._occScore = 0; u._occluded = undefined;
    for (const m of u.meshes) m.material.uniforms.uColor.value.copy(u.color);
  }
  buildSpreadStacks();
  applyVisibility();
  renderIndex();
}

const SPREAD_BASE = 38, SPREAD_GAIN = 250, SPREAD_FALLOFF = 0.42;

/* Each mesh carries the chain of displacements from the top of the hierarchy
   down to whatever group currently represents it. Deeper levels contribute
   less, so raising the detail adds a small local parting on top of the large
   one already there instead of relocating everything. */
function buildSpreadStacks() {
  for (const m of allMeshes) {
    const u = m.userData.unit;
    if (!u) { m.userData.stack = null; continue; }
    const chain = ancestry(u.node).filter(n => n.depth >= 1);
    const stack = [];
    chain.forEach((node, i) => {
      const g = groupInfo.get(node.id + '|' + m.userData.side)
             || groupInfo.get(node.id + '|0');
      if (!g) return;
      stack.push({ dir: g.dir, base: (SPREAD_BASE + SPREAD_GAIN * g.reach) * Math.pow(SPREAD_FALLOFF, i) });
    });
    m.userData.stack = stack.length ? stack : null;
  }
}

function applyVisibility() {
  const active = new Set(activeNodes.map(n => n.id));
  for (const m of allMeshes) {
    const node = m.userData.node;
    let vis = active.has(node.id);
    if (vis && state.isolateId) vis = !!(m.userData.unit && m.userData.unit.node.id === state.isolateId);
    if (vis && state.hemi !== 'both') {
      const want = state.hemi === 'left' ? 1 : -1;
      if (m.userData.side !== 0 && m.userData.side !== want) vis = false;
    }
    const isCortex = isCortical(node);
    if (vis && isCortex && state.cortex === 'hidden') vis = false;
    m.visible = vis;
    if (!vis) continue;

    const u = m.material.uniforms;
    const isVent = isVentricular(node);
    let op = 1;
    if (isVent) op = 0.30;
    else if (isCortex && state.cortex === 'ghost') op = 0.15;
    m.material.transparent = op < 1;
    m.material.depthWrite = op >= 0.9;
    u.uOpacity.value = op;
  }
}

function applySpread(instant) {
  const off = new THREE.Vector3();
  for (const m of allMeshes) {
    if (!m.visible) continue;
    const u = m.userData.unit;
    if (!u) continue;
    off.set(0, 0, 0);
    const stack = m.userData.stack;
    if (stack) {
      for (const s of stack) off.addScaledVector(s.dir, state.spread * s.base);
    } else {
      const dir = m.userData.spreadDir || u.dir;
      const reach = m.userData.spreadReach !== undefined ? m.userData.spreadReach : u.reach;
      off.copy(dir).multiplyScalar(state.spread * (SPREAD_BASE + SPREAD_GAIN * reach));
    }
    if (instant) m.position.copy(off);
    else m.position.lerp(off, 0.18);
  }
}

/* The plane is placed from the specimen's own bounding box, so the slider
   sweeps exactly the extent of the brain on whichever axis is chosen. */
const SECTION_AXES = {
  sagittal: { n: new THREE.Vector3(1, 0, 0), name: 'Sagittal' },
  coronal:  { n: new THREE.Vector3(0, 0, 1), name: 'Coronal' },
  axial:    { n: new THREE.Vector3(0, 1, 0), name: 'Axial' }
};

function applySection() {
  const sec = state.section;
  const posEl = $('#section-pos');
  document.querySelectorAll('[data-axis]').forEach(b => b.classList.toggle('is-on', b.dataset.axis === sec.axis));
  posEl.disabled = sec.axis === 'off';

  if (sec.axis === 'off') {
    SECTION.normal.set(1, 0, 0);
    SECTION.constant = 1e6;
    $('#sec-read').textContent = 'Off';
  } else {
    const ax = SECTION_AXES[sec.axis];
    const sign = sec.flip ? -1 : 1;
    SECTION.normal.copy(ax.n).multiplyScalar(sign);
    const lo = sceneBox.min.dot(ax.n), hi = sceneBox.max.dot(ax.n);
    const at = lo + (hi - lo) * sec.pos;
    SECTION.constant = -sign * at;
    const mm = Math.abs(at) < 0.5 ? 'midline' : `${(at / 10).toFixed(1)} cm`;
    $('#sec-read').textContent = `${ax.name} · ${mm}`;
    posEl.value = sec.pos * 100;
  }
  $('#section-flip').classList.toggle('is-on', sec.flip && sec.axis !== 'off');
  $('#tri-btn').classList.toggle('is-on', state.triangulation);
}

/* ── camera controls ──────────────────────────────────────────────────── */

const cam = {
  target: new THREE.Vector3(),
  goalTarget: new THREE.Vector3(),
  theta: 1.14, phi: 1.30, radius: 350,
  goalTheta: 1.14, goalPhi: 1.30, goalRadius: 350
};
const HOME = { theta: 1.14, phi: 1.30, radius: 350 };

function setView(theta, phi, radius) {
  cam.goalTheta = theta; cam.goalPhi = phi;
  if (radius) { cam.goalRadius = radius; syncZoomFromCamera(); }
}
let camMoving = true;
function updateCamera() {
  camMoving = Math.abs(cam.goalTheta - cam.theta) > 1e-4
           || Math.abs(cam.goalPhi - cam.phi) > 1e-4
           || Math.abs(cam.goalRadius - cam.radius) > 0.05
           || cam.target.distanceToSquared(cam.goalTarget) > 1e-3;
  cam.theta += (cam.goalTheta - cam.theta) * 0.14;
  cam.phi   += (cam.goalPhi   - cam.phi)   * 0.14;
  cam.radius += (cam.goalRadius - cam.radius) * 0.12;
  cam.target.lerp(cam.goalTarget, 0.14);
  const sp = Math.sin(cam.phi), cp = Math.cos(cam.phi);
  camera.position.set(
    cam.target.x + cam.radius * sp * Math.sin(cam.theta),
    cam.target.y + cam.radius * cp,
    cam.target.z + cam.radius * sp * Math.cos(cam.theta)
  );
  camera.lookAt(cam.target);
}

let drag = null;
canvas.addEventListener('pointerdown', e => {
  // capture keeps a drag alive past the canvas edge, but losing it must never
  // stop the drag from starting at all
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  drag = { x: e.clientX, y: e.clientY, pan: e.button === 1 || e.button === 2, moved: 0 };
});
/* Holding shift turns the mouse into a look control — but a look, not an
   orbit: the camera stays exactly where it is and swings its gaze, the way a
   head turns. Dragging still orbits around the specimen; this is for standing
   somewhere (having flown there with WASD) and looking about from that spot.

   The rig is an orbit rig, so "stay put and turn" means moving the target
   around the camera and then re-deriving the spherical angles that put the
   camera back at the same point. Both the live and goal values are written,
   because a look wants to be exactly 1:1 with the hand, not damped. */
let shiftLook = false;
addEventListener('keydown', e => {
  if (e.key === 'Shift' && !typing()) { shiftLook = true; document.body.classList.add('is-looking'); }
});
addEventListener('keyup', e => {
  if (e.key === 'Shift') { shiftLook = false; document.body.classList.remove('is-looking'); }
});
addEventListener('blur', () => { shiftLook = false; document.body.classList.remove('is-looking'); });

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const lookRight = new THREE.Vector3();

function lookAround(dx, dy) {
  const P = camera.position.clone();
  const dir = cam.goalTarget.clone().sub(P);
  const rad = dir.length();
  if (rad < 1e-3) return;

  lookRight.setFromMatrixColumn(camera.matrix, 0);
  dir.applyAxisAngle(WORLD_UP, -dx * 0.0042);
  const pitched = dir.clone().applyAxisAngle(lookRight, -dy * 0.0042);
  if (Math.abs(pitched.y / rad) < 0.985) dir.copy(pitched);   // do not tip over the pole

  const T = P.clone().add(dir);
  const off = P.clone().sub(T);
  cam.radius = cam.goalRadius = rad;
  cam.phi = cam.goalPhi = Math.acos(Math.max(-1, Math.min(1, off.y / rad)));
  cam.theta = cam.goalTheta = Math.atan2(off.x, off.z);
  cam.target.copy(T); cam.goalTarget.copy(T);
  state.spin = false;
  if (state.focus) { state.focus = null; document.body.classList.remove('is-focused'); }
}

const pointerPx = { x: -1e4, y: -1e4, seen: false };
let lookLast = null;
canvas.addEventListener('pointermove', e => {
  const r = canvas.getBoundingClientRect();
  const px = e.clientX - r.left, py = e.clientY - r.top;

  if (shiftLook && !drag) {
    if (lookLast) lookAround(px - lookLast.x, py - lookLast.y);
    lookLast = { x: px, y: py };
    pointerPx.x = px; pointerPx.y = py; pointerPx.seen = true;
    return;
  }
  lookLast = null;

  pointerPx.x = px; pointerPx.y = py; pointerPx.seen = true;
  if (!drag) { hoverTest(e); return; }
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.x = e.clientX; drag.y = e.clientY;
  drag.moved += Math.abs(dx) + Math.abs(dy);
  if (drag.pan) {
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1);
    const k = cam.radius * 0.0016;
    cam.goalTarget.addScaledVector(right, -dx * k).addScaledVector(up, dy * k);
  } else {
    cam.goalTheta -= dx * 0.0062;
    cam.goalPhi = Math.max(0.06, Math.min(Math.PI - 0.06, cam.goalPhi - dy * 0.0062));
  }
  state.spin = false;
});
canvas.addEventListener('pointerup', e => {
  if (drag && drag.moved < 5) clickTest(e);
  drag = null;
});
canvas.addEventListener('pointerleave', () => { pointerPx.seen = false; });
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  cam.goalRadius = Math.max(20, Math.min(2200, cam.goalRadius * Math.pow(1.0016, e.deltaY)));
  syncZoomFromCamera();
}, { passive: false });
canvas.addEventListener('dblclick', e => { const h = pick(e); if (h) focusUnit(h.userData.unit); });

let pinch = null;
canvas.addEventListener('touchstart', e => {
  if (e.touches.length === 2) {
    pinch = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
  }
}, { passive: true });
canvas.addEventListener('touchmove', e => {
  if (e.touches.length === 2 && pinch) {
    const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    cam.goalRadius = Math.max(20, Math.min(2200, cam.goalRadius * (pinch / d)));
    pinch = d;
    syncZoomFromCamera();
  }
}, { passive: true });
canvas.addEventListener('touchend', () => { pinch = null; });

/* ── free flight ───────────────────────────────────────────────────────
   WASD walks the point the camera is looking at through the scene, so the
   orbit rig doubles as a fly-through: W/S along the view axis, A/D across it,
   Q/E vertically. Speed scales with the current zoom so it feels the same
   whether you are outside the brain or inside a fissure. */
const held = new Set();
const FLY_KEYS = new Set(['w', 'a', 's', 'd', 'q', 'e']);
const flyFwd = new THREE.Vector3(), flyRight = new THREE.Vector3(), flyUp = new THREE.Vector3(0, 1, 0);

function typing() {
  const el = document.activeElement;
  return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
}
addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if (FLY_KEYS.has(k) && !typing() && !e.metaKey && !e.ctrlKey && !e.altKey) { held.add(k); e.preventDefault(); }
});
addEventListener('keyup', e => held.delete(e.key.toLowerCase()));
addEventListener('blur', () => held.clear());

function flyStep(dt) {
  if (!held.size || typing()) return;
  let f = 0, r = 0, u = 0;
  if (held.has('w')) f += 1;
  if (held.has('s')) f -= 1;
  if (held.has('d')) r += 1;
  if (held.has('a')) r -= 1;
  if (held.has('e')) u += 1;
  if (held.has('q')) u -= 1;
  if (!f && !r && !u) return;

  camera.getWorldDirection(flyFwd);
  flyRight.setFromMatrixColumn(camera.matrix, 0);
  const speed = Math.max(8, cam.radius * 1.1) * Math.min(dt, 0.05);
  cam.goalTarget
    .addScaledVector(flyFwd, f * speed)
    .addScaledVector(flyRight, r * speed)
    .addScaledVector(flyUp, u * speed);
  state.spin = false;
  if (state.focus) { state.focus = null; document.body.classList.remove('is-focused'); }
}

/* ── on-screen navigation ──────────────────────────────────────────────
   Two analogue pads and four buttons, driven by pointer events so they work
   the same under a finger, a stylus or a mouse. They feed the same vectors
   the keyboard does, so a tablet has the whole of the navigation without a
   keyboard: left pad walks, right pad turns and tilts, the columns rise,
   descend and zoom. */
const pad = { move: { x: 0, y: 0 }, look: { x: 0, y: 0 }, up: 0, zoom: 0 };

function wirePad(el, out) {
  const thumb = el.querySelector('.pad-thumb');
  let id = null;
  const set = (dx, dy) => {
    const r = Math.min(1, Math.hypot(dx, dy) / 40);
    const a = Math.atan2(dy, dx);
    out.x = Math.cos(a) * r; out.y = Math.sin(a) * r;
    if (Math.abs(out.x) < 0.12) out.x = 0;      // dead zone
    if (Math.abs(out.y) < 0.12) out.y = 0;
    thumb.style.transform = `translate(${(Math.cos(a) * r * 34).toFixed(1)}px, ${(Math.sin(a) * r * 34).toFixed(1)}px)`;
  };
  const release = () => {
    id = null; out.x = out.y = 0;
    thumb.style.transform = 'translate(0,0)';
    el.classList.remove('is-active');
  };
  el.addEventListener('pointerdown', e => {
    id = e.pointerId;
    // capture keeps the stick tracking if the finger slides off the pad, but
    // it is not essential — never let a failure here kill the control
    try { el.setPointerCapture(id); } catch (_) {}
    el.classList.add('is-active');
    const r = el.getBoundingClientRect();
    set(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
    e.preventDefault();
  });
  el.addEventListener('pointermove', e => {
    if (e.pointerId !== id) return;
    const r = el.getBoundingClientRect();
    set(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
  });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(ev, e => {
    if (e.pointerId === id) release();
  });
}

function wirePadButtons() {
  document.querySelectorAll('[data-pad]').forEach(b => {
    const k = b.dataset.pad;
    const on = () => {
      b.classList.add('is-down');
      if (k === 'up') pad.up = 1; else if (k === 'down') pad.up = -1;
      else if (k === 'zin') pad.zoom = 1; else if (k === 'zout') pad.zoom = -1;
    };
    const off = () => {
      b.classList.remove('is-down');
      if (k === 'up' || k === 'down') pad.up = 0; else pad.zoom = 0;
    };
    b.addEventListener('pointerdown', e => { e.preventDefault(); on(); });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(ev, off);
  });
}

function padStep(dt) {
  const d = Math.min(dt, 0.05);
  if (pad.look.x || pad.look.y) {
    cam.goalTheta -= pad.look.x * 2.4 * d;
    cam.goalPhi = Math.max(0.05, Math.min(Math.PI - 0.05, cam.goalPhi + pad.look.y * 2.4 * d));
    state.spin = false;
  }
  if (pad.zoom) {
    cam.goalRadius = Math.max(20, Math.min(2200, cam.goalRadius * Math.pow(pad.zoom > 0 ? 0.35 : 2.9, d)));
    syncZoomFromCamera();
  }
  if (pad.move.x || pad.move.y || pad.up) {
    camera.getWorldDirection(flyFwd);
    flyRight.setFromMatrixColumn(camera.matrix, 0);
    const speed = Math.max(8, cam.radius * 1.1) * d;
    cam.goalTarget
      .addScaledVector(flyFwd, -pad.move.y * speed)
      .addScaledVector(flyRight, pad.move.x * speed)
      .addScaledVector(flyUp, pad.up * speed);
    state.spin = false;
  }
}

/* ── picking ──────────────────────────────────────────────────────────── */

const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();

function pick(e) {
  const r = canvas.getBoundingClientRect();
  ndc.x = ((e.clientX - r.left) / r.width) * 2 - 1;
  ndc.y = -((e.clientY - r.top) / r.height) * 2 + 1;
  ray.setFromCamera(ndc, camera);
  const targets = allMeshes.filter(m => m.visible && m.material.uniforms.uOpacity.value > 0.35);
  const hits = ray.intersectObjects(targets, false);
  return hits.length ? hits[0].object : null;
}

// distance from a point to a line segment, in pixels
function segDist(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 1e-6 ? ((px - x0) * dx + (py - y0) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (x0 + dx * t), py - (y0 + dy * t));
}

/* What is under the cursor: the dot at the end of a leader first, since it is
   a deliberate small target aimed at the structure; then the structure itself;
   then the leader line, so tracing a line back from its label highlights what
   it points at. Hit-tested in JS rather than through SVG pointer-events so
   that dragging across a leader still orbits the view. */
function resolveAt(e) {
  const r = canvas.getBoundingClientRect();
  const px = e.clientX - r.left, py = e.clientY - r.top;

  let best = null, bestD = 11;
  for (const L of leaderHits) {
    const d = Math.hypot(px - L.ax, py - L.ay);
    if (d < bestD) { bestD = d; best = L.unit; }
  }
  if (best) return { unit: best, on: 'dot' };

  const m = pick(e);
  if (m) return { unit: m.userData.unit, on: 'mesh' };

  best = null; bestD = 7;
  for (const L of leaderHits) {
    const d = Math.min(segDist(px, py, L.tx, L.ty, L.sx, L.ty),
                       segDist(px, py, L.sx, L.ty, L.ax, L.ay));
    if (d < bestD) { bestD = d; best = L.unit; }
  }
  return best ? { unit: best, on: 'leader' } : null;
}

function hoverTest(e) {
  const hit = resolveAt(e);
  const u = hit ? hit.unit : null;
  if (u === state.hovered) return;
  state.hovered = u;
  canvas.style.cursor = u ? 'pointer' : 'grab';
  refreshHighlights();
}
function clickTest(e) {
  const hit = resolveAt(e);
  if (hit) select(hit.unit);        // empty space leaves the selection alone
}

function refreshHighlights() {
  const circuitSet = state.circuit ? new Set(state.circuit.units) : null;
  for (const u of units) {
    const sel = state.selected === u ? 1 : 0;
    const hov = state.hovered === u ? 1 : 0;
    const inCircuit = circuitSet ? (circuitSet.has(u.node.id) ? 1 : 0) : 0;
    let dim = 0;
    if (state.focus && state.focus !== u) dim = 0.78;
    else if (circuitSet && !inCircuit) dim = 0.72;
    else if (state.selected && state.selected !== u) dim = 0.5;
    for (const m of u.meshes) {
      m.material.uniforms.uSel.value = sel;
      m.material.uniforms.uHover.value = hov;
      m.material.uniforms.uCircuit.value = inCircuit;
      m.material.uniforms.uDim.value = dim;
      if (state.circuit) m.material.uniforms.uAccent.value.set(state.circuit.accent);
    }
  }
  document.querySelectorAll('.idx-row').forEach(el => {
    el.classList.toggle('is-sel', state.selected && el.dataset.id === state.selected.node.id);
  });
}

/* ── selection & info card ────────────────────────────────────────────── */

const card = document.getElementById('card');

/* Selection persists until it is explicitly dismissed. Closing the plate,
   isolating, un-isolating and orbiting all leave the region highlighted; only
   the cross on the selection bar clears it. */
function select(unit, openCard) {
  state.selected = unit;
  document.body.classList.toggle('is-selected', !!unit);
  if (!unit) {
    card.classList.remove('is-open');
    refreshHighlights();
    return;
  }
  if (openCard !== false) { renderCard(unit.node); card.classList.add('is-open'); }
  $('#focus-name').textContent = unit.node.name;
  syncSelectionBar();
  refreshHighlights();
}

function syncSelectionBar() {
  $('#focus-mode').textContent = state.isolateId ? 'Isolated' : (state.focus ? 'Orbiting' : 'Selected');
  $('#focus-exit').textContent = state.focus ? 'Whole brain' : 'Orbit';
  $('#isolate-btn').classList.toggle('is-on', !!state.isolateId);
}

function clearSelection() {
  setIsolate(null);
  if (state.focus) clearFocus();
  select(null);
}

function renderCard(node) {
  const path = ancestry(node).slice(1, -1).map(n => n.name);
  const circuits = CIRCUITS.filter(c => c.steps.includes(node.id));
  const kids = node.children.filter(hasGeoBelow);
  const swatch = '#' + resolveColor(node).getHexString();
  const meshes = meshesOf.get(node.id) || [];
  const measured = meshes.length ? meshes[0].userData.measured : null;
  const unitNow = units.find(x => x.node.id === node.id);
  const loc = unitNow ? localization(unitNow) : null;
  const source = measured === null
    ? { cls: 'grouped', text: 'Drawn as its parts' }
    : measured
      ? { cls: 'measured', text: 'Measured · Allen Human Reference Atlas' }
      : { cls: 'schematic', text: 'Schematic · placed by enclosing structure' };

  card.innerHTML = `
    <header class="card-head">
      <button class="card-close" aria-label="Close">×</button>
      <div class="card-eyebrow"><span class="card-dot" style="background:${swatch}"></span>${node.plate || 'Netter · Neuroanatomy'}</div>
    </header>
    <div class="card-scroll">
    <h2 class="card-title">${node.name}</h2>
    ${node.latin ? `<p class="card-latin">${node.latin}</p>` : ''}
    ${path.length ? `<p class="card-path">${path.join(' <span>›</span> ')}</p>` : ''}
    <dl class="card-body">
      ${node.fn   ? `<dt>What it does</dt><dd>${node.fn}</dd>` : ''}
      ${node.conn ? `<dt>Connections</dt><dd>${node.conn}</dd>` : ''}
      ${node.clin ? `<dt>Of note</dt><dd>${node.clin}</dd>` : ''}
    </dl>
    ${node.loc ? `<p class="card-loc"><b>How a lesion here declares itself</b>${node.loc}</p>` : ''}
    ${loc ? `<div class="card-metrics">
      <span>${loc.midline}</span><span>${loc.pole}</span><span>w×d×h <b>${loc.extent}</b></span>
    </div>` : ''}
    ${circuits.length ? `<div class="card-circuits"><span class="card-clabel">On these pathways</span>${
      circuits.map(c => `<button class="chip" data-circuit="${c.id}"><i style="background:${c.accent}"></i>${c.name}</button>`).join('')
    }</div>` : ''}
    <p class="card-source is-${source.cls}">${source.text}</p>
    <div class="card-actions">
      <button class="btn" data-act="focus">Orbit this region</button>
      ${kids.length && node.depth < 4 ? `<button class="btn btn-ghost" data-act="deeper">Open ${kids.length} inside</button>` : ''}
    </div>
    </div>`;

  card.querySelector('.card-close').onclick = () => card.classList.remove('is-open');
  const focusBtn = card.querySelector('[data-act="focus"]');
  if (focusBtn) focusBtn.onclick = () => focusUnit(state.selected);
  const deepBtn = card.querySelector('[data-act="deeper"]');
  if (deepBtn) deepBtn.onclick = () => {
    setLevel(Math.min(4, node.depth + 1));
    const kid = kids[0];
    const u = unitOf.get(kid.geo ? kid.id : (findGeoLeaf(kid) || {}).id);
    if (u) select(units.find(x => x.node.id === u.id) || null);
  };
  card.querySelectorAll('[data-circuit]').forEach(b => {
    b.onclick = () => setCircuit(CIRCUITS.find(c => c.id === b.dataset.circuit));
  });
}
function findGeoLeaf(n) {
  if (hasShape(n)) return n;
  for (const c of n.children) { const r = findGeoLeaf(c); if (r) return r; }
  return null;
}

/* ── focus / 360 orbit ────────────────────────────────────────────────── */

function focusUnit(unit) {
  if (!unit) return;
  state.focus = unit;
  state.spin = true;
  const rp0 = unit.rep || unit.meshes[0];
  cam.goalTarget.copy(unit.centroid).add(rp0.position);
  cam.goalRadius = Math.max(26, (unit.frameRadius || unit.radius) * 3.6);
  syncZoomFromCamera();
  select(unit);
  document.body.classList.add('is-focused');
  select(unit, false);
  syncSelectionBar();
  refreshHighlights();
}
function setIsolate(unit) {
  state.isolateId = unit ? unit.node.id : null;
  syncSelectionBar();
  applyVisibility();
  applySpread(true);
  refreshHighlights();
}

function clearFocus() {
  state.focus = null; state.spin = false;
  cam.goalTarget.copy(HOME.target || brainCenter);
  cam.goalRadius = HOME.radius;
  document.body.classList.remove('is-focused');
  syncSelectionBar();
  refreshHighlights();
}

/* Whatever is on screen standing in for this node right now: the node itself
   if the level reaches it, otherwise the nearest ancestor that is drawn. */
function representingUnit(node) {
  let n = node;
  while (n) {
    const leaf = hasShape(n) ? n : findGeoLeaf(n);
    if (leaf && unitOf.has(leaf.id)) return unitOf.get(leaf.id);
    n = n.parentNode;
  }
  return null;
}

/* ── circuits ─────────────────────────────────────────────────────────── */

const circuitGroup = new THREE.Group();
scene.add(circuitGroup);

function setCircuit(c) {
  if (state.circuit && c && state.circuit.id === c.id) c = null;
  state.circuit = null;
  circuitGroup.clear();
  document.querySelectorAll('[data-circ-row]').forEach(el => el.classList.remove('is-on'));
  if (!c) { refreshHighlights(); return; }

  const stops = [];
  for (const id of c.steps) {
    const u = representingUnit(byId.get(id));
    if (u && !stops.includes(u.id)) stops.push(u.id);
  }
  state.circuit = { id: c.id, accent: c.accent, units: stops, def: c };
  drawCircuitPath(c, stops);
  const row = document.querySelector(`[data-circ-row="${c.id}"]`);
  if (row) row.classList.add('is-on');
  refreshHighlights();
}

function drawCircuitPath(c, stopIds) {
  const pts = [];
  for (const id of stopIds) {
    const u = units.find(x => x.node.id === id);
    if (!u) continue;
    const rp0 = u.rep || u.meshes[0];
    const p = u.centroid.clone().add(rp0.position);
    if (!pts.length || p.distanceTo(pts[pts.length - 1]) > 1) pts.push(p);
  }
  if (pts.length < 2) return;
  const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.4);
  const geo = new THREE.TubeGeometry(curve, pts.length * 22, 1.15, 8, false);
  const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(c.accent), transparent: true, opacity: 0.85 });
  circuitGroup.add(new THREE.Mesh(geo, mat));
  for (const p of pts) {
    const n = new THREE.Mesh(new THREE.SphereGeometry(2.6, 12, 10), mat);
    n.position.copy(p);
    circuitGroup.add(n);
  }
}

/* ── localization ──────────────────────────────────────────────────────
   Two aids, both measured off the atlas rather than asserted: how far the
   structure sits from the midsagittal plane, and how far behind the frontal
   pole. Drawn into the plate as dimension lines the way an anatomical figure
   carries them, and repeated as figures on the card.                     */

function unitPoint(u) {
  const rep = u.rep || u.meshes[0];
  return rep.userData.centroid.clone().add(rep.position);
}

/* Measured on a single instance: averaging a mirrored pair would put every
   bilateral structure on the midline and double its width. */
function localization(u) {
  const rep = u.rep || u.meshes[0];
  const p = rep.userData.centroid;
  const lateral = Math.abs(p.x) / 10;
  const behind = (REF.frontalPole - p.z) / 10;
  const side = p.x >= 0 ? 'left' : 'right';
  const box = new THREE.Box3().setFromBufferAttribute(rep.geometry.attributes.position);
  const size = box.getSize(new THREE.Vector3());
  return {
    lateral, behind, side,
    midline: Math.abs(p.x) < 3
      ? 'on the midline'
      : `${lateral.toFixed(1)} cm ${side} of the midline`,
    pole: `${behind.toFixed(1)} cm behind the frontal pole`,
    extent: `${size.x.toFixed(0)} × ${size.z.toFixed(0)} × ${size.y.toFixed(0)} mm`
  };
}

const rp = new THREE.Vector3();
function toScreen(v, w, h) {
  rp.copy(v).project(camera);
  return { x: (rp.x * 0.5 + 0.5) * w, y: (-rp.y * 0.5 + 0.5) * h, z: rp.z };
}

function drawRulers(w, h) {
  const rects = [];
  if (!state.rulers || !state.selected) return { svg: '', rects };
  const u = state.selected;
  if (!u.meshes.some(m => m.visible)) return { svg: '', rects };
  const P = unitPoint(u);
  const L = localization(u);
  let out = '';

  const seg = (a, b, cls) =>
    `<path d="M${a.x.toFixed(1)} ${a.y.toFixed(1)} L${b.x.toFixed(1)} ${b.y.toFixed(1)}" class="${cls}"/>`;
  const tick = (p, dx, dy) =>
    `<path d="M${(p.x - dx).toFixed(1)} ${(p.y - dy).toFixed(1)} L${(p.x + dx).toFixed(1)} ${(p.y + dy).toFixed(1)}" class="rule-tick"/>`;
  const text = (p, t, anchor, dy) => {
    const wpx = t.length * 5.3, y = p.y + (dy || 0);
    rects.push({ x: p.x - wpx / 2 - 3, y: y - 12, w: wpx + 6, h: 16 });
    return `<text x="${p.x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}" class="rule-text">${t}</text>`;
  };

  const sP = toScreen(P, w, h);
  if (sP.z > 1) return { svg: '', rects };

  // aid 1 — distance from the midsagittal plane
  if (L.lateral >= 0.3) {
    const M = new THREE.Vector3(0, P.y, P.z);
    const sM = toScreen(M, w, h);
    // a short trace of the midsagittal plane itself, for the eye to read against
    const a = toScreen(new THREE.Vector3(0, P.y - 26, P.z), w, h);
    const b = toScreen(new THREE.Vector3(0, P.y + 26, P.z), w, h);
    out += seg(a, b, 'rule-plane');
    out += seg(sP, sM, 'rule-line') + tick(sP, 0, 4) + tick(sM, 0, 4);
    const mid = { x: (sP.x + sM.x) / 2, y: (sP.y + sM.y) / 2 };
    out += text(mid, `${L.lateral.toFixed(1)} cm ${L.side} of midline`, 'middle', -6);
  }

  // aid 2 — distance behind the coronal plane of the frontal pole
  const F = new THREE.Vector3(P.x, P.y, REF.frontalPole);
  const sF = toScreen(F, w, h);
  const fa = toScreen(new THREE.Vector3(P.x - 24, P.y, REF.frontalPole), w, h);
  const fb = toScreen(new THREE.Vector3(P.x + 24, P.y, REF.frontalPole), w, h);
  out += seg(fa, fb, 'rule-plane');
  out += seg(sP, sF, 'rule-line') + tick(sF, 4, 0);
  const fmid = { x: (sP.x + sF.x) / 2, y: (sP.y + sF.y) / 2 };
  out += text(fmid, `${L.behind.toFixed(1)} cm behind frontal pole`, 'middle', -6);

  return { svg: out, rects };
}

/* ── labels ───────────────────────────────────────────────────────────── */

/* Leaders are pooled SVG nodes whose attributes are rewritten in place.
   Rebuilding them through innerHTML meant reparsing a few kilobytes of markup
   on every single frame. */
const NS = 'http://www.w3.org/2000/svg';
const leadLayer = document.createElementNS(NS, 'g');
const rulerLayer = document.createElementNS(NS, 'g');
svg.appendChild(leadLayer); svg.appendChild(rulerLayer);

const leadPool = (() => {
  const paths = [], dots = [];
  let n = 0;
  return {
    reset() { n = 0; },
    // text edge -> a short shoulder along the margin -> the surface point
    leader(tx, ty, sx, ax, ay, forced, op) {
      let p = paths[n], d = dots[n];
      if (!p) {
        p = paths[n] = document.createElementNS(NS, 'path');
        d = dots[n] = document.createElementNS(NS, 'circle');
        leadLayer.appendChild(p); leadLayer.appendChild(d);
      }
      p.setAttribute('d', `M${tx.toFixed(1)} ${ty.toFixed(1)} L${sx.toFixed(1)} ${ty.toFixed(1)} L${ax.toFixed(1)} ${ay.toFixed(1)}`);
      p.setAttribute('class', forced ? 'ld ld-sel' : 'ld');
      const o = op < 0.92 ? op.toFixed(2) : '';
      p.style.opacity = o;
      d.setAttribute('cx', ax.toFixed(1));
      d.setAttribute('cy', ay.toFixed(1));
      d.setAttribute('r', forced ? 3 : 1.9);
      d.setAttribute('class', forced ? 'ldot ld-sel' : 'ldot');
      d.style.opacity = o;
      p.style.display = d.style.display = '';
      n++;
    },
    flush() {
      for (let i = n; i < paths.length; i++) { paths[i].style.display = 'none'; dots[i].style.display = 'none'; }
    }
  };
})();

const DBG = { cands: 0, drawable: 0, reasons: {} };
const leaderHits = [];        // {unit, tx,ty, sx, ax,ay} in screen pixels
const labelEls = new Map();
const proj = new THREE.Vector3();
const occRay = new THREE.Raycaster();
let occCursor = 0, surfCursor = 0, newCursor = 0;

function updateLabels(w, h) {
  const rulers = drawRulers(w, h);
  if (!state.labels) {
    for (const el of labelEls.values()) el.style.display = 'none';
    leaderHits.length = 0;
    leadPool.reset(); leadPool.flush();
    rulerLayer.innerHTML = rulers.svg;
    return;
  }
  const cands = [];
  const camPos = camera.position;
  const visibleMeshes = allMeshes.filter(m => m.visible && m.material.uniforms.uOpacity.value > 0.5);

  const secOn = state.section.axis !== 'off';
  const kept = p => !secOn || SECTION.distanceToPoint(p) >= -0.5;

  /* Nothing on the far side of the specimen gets a label. Looking at the back
     of the brain should name the back of the brain; the frontal structures are
     behind everything and their labels were only ever clutter. This is a dot
     product against the view direction, so it costs nothing and settles
     instantly — the ray test below refines it but no longer has to carry it.
     Suspended when the cortex is opened up or the regions are pulled apart,
     because then the far side really is in view. */
  const R = DBG.reasons = { behind: 0, offplate: 0, tiny: 0, nosub: 0, farcull: 0 };
  const viewDir = new THREE.Vector3();
  camera.getWorldDirection(viewDir);
  const cullFar = state.cortex === 'solid' && state.spread < 0.04 && !state.isolateId;
  const relV = new THREE.Vector3();

  for (const u of units) {
    if (!u.meshes.some(m => m.visible)) continue;
    if (state.focus && state.focus !== u && !state.circuit) continue;

    /* The leader points at the middle of the structure, not at a surface hit.
       A centre is a fixed property of the anatomy, so it cannot crawl or
       re-latch; picking the nearer side of a bilateral pair is a choice
       between two or three stable options rather than between 150 meshes,
       which is what used to make big units flicker. */
    let sub = null, bestD = Infinity;
    for (const sg of u.sideGroups || []) {
      const m0 = sg.meshes.find(m => m.visible);
      if (!m0) continue;
      const p = sg.c.clone().add(m0.position);
      if (!kept(p)) continue;
      const d = p.distanceTo(camPos);
      if (d < bestD) { bestD = d; sub = { p, m0 }; }
    }

    // centre cut away by the section: fall back to the last point actually
    // seen on this structure, and if there is none, say nothing
    if (sub && cullFar && sub.p.distanceTo(camPos) > brainRadius * 0.55) {
      relV.copy(sub.p).sub(brainCenter);
      const len = relV.length();
      if (len > brainRadius * 0.22 && relV.dot(viewDir) / len > 0.26) { R.farcull++; continue; }
    }

    if (!sub) {
      if (secOn && u._visPoint && kept(u._visPoint)) {
        sub = { p: u._visPoint.clone(), m0: u.meshes.find(m => m.visible) };
        bestD = sub.p.distanceTo(camPos);
      } else { R.nosub++; continue; }
    }

    /* The leader lands on the surface, not in the middle of the solid — a
       point floating inside the form reads as ambiguous. It is found by
       casting at the centre and taking the near face: the target never moves,
       so the hit slides across the surface as the view turns rather than
       hopping the way an unconstrained search would.

       three.js has no BVH, so a hit test walks every triangle of the mesh.
       Doing that for every label every frame costs more than the render does,
       so the point is kept in the mesh's own frame and only re-cast a few
       labels per frame in rotation — in between it rides along with the
       anatomy, which is exactly where it should be anyway. */
    const centre = sub.p;
    let world = centre;
    if (u._surfMesh && u._surfMesh.visible && u._surfLocal) {
      const p = u._surfLocal.clone().add(u._surfMesh.position);
      if (kept(p)) world = p;
    } else if (u._visPoint && kept(u._visPoint)) {
      world = u._visPoint;
    }

    proj.copy(world).project(camera);
    if (proj.z >= 1 || proj.z <= -1) { R.behind++; continue; }
    let sx = (proj.x * 0.5 + 0.5) * w, sy = (-proj.y * 0.5 + 0.5) * h;

    const fov = camera.fov * Math.PI / 180;
    const px = (u.radius / Math.max(1, bestD)) * (h / (2 * Math.tan(fov / 2)));
    if (px < 7) { R.tiny++; continue; }

    /* On screen means the structure is on screen, not its centre point. Fly in
       among the separated regions and the thing filling your view has its
       middle off to one side — testing the point alone silenced every label
       exactly where they were most wanted. The leader then ends at the plate
       edge nearest the structure. */
    const reach = Math.min(px, 320);
    if (sx < -reach || sx > w + reach || sy < -reach || sy > h + reach) { R.offplate++; continue; }
    sx = Math.max(10, Math.min(w - 10, sx));
    sy = Math.max(10, Math.min(h - 10, sy));

    const near = bestD < Math.max(70, u.radius * 4.5) || px > 150;
    cands.push({ unit: u, mesh: sub.m0, world, centre, sx, sy, px, dist: bestD, near, needSurf: !u._surfMesh });
  }

  /* One ray settles both questions at once: cast at the centre, take the first
     surface on the kept side of any section, and if it belongs to this
     structure then it is visible *and* that is where the leader should land.
     Doing them separately meant two full triangle walks per label and the two
     answers could disagree. The budget rises while the view is moving, since
     that is when a stale verdict shows, and drops to almost nothing when it
     settles. */
  const probe = c => {
    const u = c.unit;
    occRay.far = Infinity;
    occRay.set(camPos, c.centre.clone().sub(camPos).normalize());
    const hits = occRay.intersectObjects(visibleMeshes, false);
    let mine = false;
    for (const hi of hits) {
      if (!kept(hi.point)) continue;
      if (hi.object.userData.unit === u) {
        mine = true;
        u._surfMesh = hi.object;
        u._surfLocal = hi.point.clone().sub(hi.object.position);
        u._visPoint = hi.point.clone();
      }
      break;
    }
    u._occScore = Math.max(-2, Math.min(2, (u._occScore || 0) + (mine ? 1 : -1)));
    if (u._occScore >= 1) u._occluded = false;
    else if (u._occScore <= -1) u._occluded = true;
    if (!mine) { u._surfMesh = null; u._surfLocal = null; }
  };

  if (visibleMeshes.length && cands.length) {
    const n = cands.length;
    let budget = camMoving ? 16 : 4;
    // unknowns first, scanned from a rotating start — always beginning at
    // index 0 meant the same few were re-tested forever and the rest never were
    for (let i = 0; i < n && budget > 0; i++) {
      const c = cands[(newCursor + i) % n];
      if (c.unit._occluded === undefined) { probe(c); budget--; }
    }
    newCursor = (newCursor + 5) % n;
    for (let k = 0; k < budget; k++) probe(cands[occCursor++ % n]);
  }

  /* Anything hidden behind something else does not get named — except what
     you have flown right up to. Inside a separated brain almost everything has
     something between it and the camera, so a strict occlusion test silences
     the whole scene exactly when the labels are most wanted. */
  const drawable = cands.filter(c => !c.unit._occluded
    || c.near
    || state.selected === c.unit || state.hovered === c.unit);

  /* Labels that were on screen last pass are placed first and judged more
     leniently, so a crowded field settles instead of flickering. */
  DBG.cands = cands.length; DBG.drawable = drawable.length;
  const prio = c => (state.selected === c.unit ? 1e6 : 0)
                  + (state.hovered === c.unit ? 5e5 : 0)
                  + (c.unit._placed ? 2e5 : 0) + c.px;
  drawable.sort((a, b) => prio(b) - prio(a));
  for (const c of cands) c.unit._placedNow = false;

  // panels and ruler annotations are furniture: labels route around them
  const furniture = rulers.rects.slice();
  for (const sel of ['.topbar', '.panel', '.controls', '#focus-bar', '#card.is-open',
                     '#panel-toggle', '#controls-toggle', '.usage']) {
    const el = document.querySelector(sel);
    if (!el) continue;
    const cs = getComputedStyle(el);
    if (cs.opacity === '0' || cs.display === 'none' || cs.visibility === 'hidden') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    furniture.push({ x: r.left, y: r.top, w: r.width, h: r.height });
  }
  const seen = new Set();
  leaderHits.length = 0;
  leadPool.reset();

  /* Labels are ranged down the two margins of the plate and joined to the
     anatomy by long hairline leaders, the way an anatomical figure sets them.
     The columns sit inside whatever the panels leave free, so text never runs
     under the index or the caption card. */
  const gutter = 10, rowGap = 5;
  let colL = 6, colR = w - 6;
  for (const sel of ['.panel', '#card.is-open']) {
    const el = document.querySelector(sel);
    if (!el) continue;
    const cs = getComputedStyle(el);
    if (cs.opacity === '0' || cs.display === 'none') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4) continue;
    if (r.left < w * 0.5) colL = Math.max(colL, r.right + gutter);
    else colR = Math.min(colR, r.left - gutter);
  }

  /* Each column runs only as far as the chrome lets it: anything that
     overlaps the column horizontally clips its top or its bottom. */
  const COLW = Math.min(220, w * 0.22);
  const bandOf = k => k === 'left'
    ? { a: colL, b: colL + COLW }
    : { a: colR - COLW, b: colR };
  const lim = {};
  for (const k of ['left', 'right']) {
    const band = bandOf(k);
    let top = 40, bot = h - 12;
    for (const f of furniture) {
      if (f.x > band.b || f.x + f.w < band.a) continue;      // no horizontal overlap
      const mid = f.y + f.h / 2;
      if (mid < h * 0.5) top = Math.max(top, f.y + f.h + gutter);
      else bot = Math.min(bot, f.y - gutter);
    }
    lim[k] = { top, bot: Math.max(top + 20, bot) };
  }

  // where the eye is: the leader's end on the anatomy, not the text box
  let focus = null;
  if (state.labelFocus > 0) {
    if (state.hovered) {
      const c = cands.find(x => x.unit === state.hovered);
      if (c) focus = { x: c.sx, y: c.sy };
    }
    if (!focus && pointerPx.seen) focus = { x: pointerPx.x, y: pointerPx.y };
  }

  // measure, and choose a margin — sticky, so a label does not swap sides
  for (const c of drawable) {
    let el = labelEls.get(c.unit.node.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'lbl';
      overlay.appendChild(el);
      labelEls.set(c.unit.node.id, el);
      /* Resolve by id, not by closure: these elements outlive the unit
         objects, which are rebuilt from scratch on every level change, and a
         captured reference then selects something no longer on screen. */
      const idOf = () => el.dataset.unitId;
      el.addEventListener('pointerdown', ev => {
        ev.stopPropagation();
        const u = units.find(x => x.node.id === idOf());
        if (u) select(u);
      });
      el.addEventListener('pointerenter', () => {
        const u = units.find(x => x.node.id === idOf());
        if (u) { state.hovered = u; refreshHighlights(); }
      });
      el.addEventListener('pointerleave', () => {
        if (state.hovered && state.hovered.node.id === idOf()) { state.hovered = null; refreshHighlights(); }
      });
    }
    el.dataset.unitId = c.unit.node.id;
    if (el.dataset.name !== c.unit.node.name) {
      el.textContent = c.unit.node.name;
      el.dataset.name = c.unit.node.name;
      el._mw = null;
    }
    c.el = el;
    // quantised so the measurement below almost never has to be redone
    const size = Math.round(Math.max(11, Math.min(15.5, 10.2 + Math.log2(1 + c.px) * 0.9)) * 2) / 2;
    if (el._msize !== size) {
      el.style.fontSize = size + 'px';
      el._msize = size;
      el._mw = null;
    }
    if (el._mw == null) {
      const box = el.getBoundingClientRect();
      el._mw = Math.max(30, box.width || c.unit.node.name.length * size * 0.48);
      el._mh = Math.max(13, box.height || size * 1.3);
    }
    c.lw = el._mw; c.lh = el._mh;
    c.side = c.unit._align || (c.sx < w * 0.5 ? 'left' : 'right');
    if (!c.unit._align) c.unit._align = c.side;
  }

  const rowH = Math.max(14, drawable.length ? Math.max(...drawable.map(c => c.lh)) : 15);
  /* Thin the ranks when the panels squeeze the plate: a column that fits
     vertically can still bury the specimen if there is no width to spare. */
  const room = Math.max(0.42, Math.min(1, (colR - colL) / 720));
  const capOf = k =>
    Math.max(1, Math.floor(((lim[k].bot - lim[k].top + rowGap) / (rowH + rowGap)) * room));

  const cols = { left: [], right: [] };
  for (const c of drawable) cols[c.side].push(c);
  // spill from an overloaded margin into the other one before dropping any
  for (const [from, to] of [['left', 'right'], ['right', 'left']]) {
    while (cols[from].length > capOf(from) && cols[to].length < capOf(to)) {
      const moved = cols[from].pop();
      moved.side = moved.unit._align = to;
      cols[to].push(moved);
    }
  }
  for (const k of ['left', 'right']) if (cols[k].length > capOf(k)) cols[k].length = capOf(k);

  /* Stack a column: every label wants to sit level with its own structure, so
     start there and only push neighbours apart where they collide. */
  for (const k of ['left', 'right']) {
    const col = cols[k];
    const { top, bot } = lim[k];
    col.sort((a, b) => a.sy - b.sy);
    let y = top;
    for (const c of col) { c.ly = Math.max(y, Math.min(c.sy - rowH / 2, bot - rowH)); y = c.ly + rowH + rowGap; }
    if ((y - rowGap) > bot) {
      let yy = bot;
      for (let i = col.length - 1; i >= 0; i--) { col[i].ly = Math.min(col[i].ly, yy - rowH); yy = col[i].ly - rowGap; }
      for (const c of col) c.ly = Math.max(top, c.ly);
    }
  }

  for (const k of ['left', 'right']) for (const c of cols[k]) {
    const forced = state.selected === c.unit || state.hovered === c.unit;
    const el = c.el;
    c.unit._placedNow = true;
    seen.add(c.unit.node.id);

    const tx = k === 'left' ? Math.max(4, colL) : Math.max(colL, colR - c.lw);
    const ty = c.ly;

    let op = forced ? 1 : Math.max(0.5, Math.min(0.95, 0.42 + c.px / 120));
    /* Clear the neighbourhood of whatever is being looked at. The falloff
       reaches zero well before the radius — a gentle ramp only dimmed the
       competition to about half, which was not enough to notice. */
    if (focus && !forced) {
      const R = state.labelFocus;
      const d = Math.hypot(c.sx - focus.x, c.sy - focus.y);
      if (d < R) {
        const t = Math.max(0, (d - R * 0.32)) / (R * 0.68);
        op *= t * t * (3 - 2 * t);
      }
    }

    const fresh = el._sx === undefined || el.style.display === 'none';
    const ease = fresh ? 1 : (Math.hypot(tx - el._sx, ty - el._sy) > 140 ? 1 : 0.45);
    el._sx = fresh ? tx : el._sx + (tx - el._sx) * ease;
    el._sy = fresh ? ty : el._sy + (ty - el._sy) * ease;

    el.style.display = op < 0.04 ? 'none' : 'block';
    el.style.textAlign = k === 'left' ? 'right' : 'left';
    el.style.width = 'auto';
    el.style.transform = `translate(${el._sx.toFixed(1)}px, ${el._sy.toFixed(1)}px)`;
    el.style.opacity = op.toFixed(2);
    el.classList.toggle('is-sel', state.selected === c.unit);
    if (op < 0.04) continue;

    // leader: out of the text, a short shoulder along the margin, then a long
    // run to the structure
    const ex = k === 'left' ? el._sx + c.lw + 3 : el._sx - 3;
    const ey = el._sy + c.lh - 4;
    const shoulder = k === 'left' ? Math.min(ex + 16, c.sx) : Math.max(ex - 16, c.sx);
    leadPool.leader(ex, ey, shoulder, c.sx, c.sy, forced, op);
    leaderHits.push({ unit: c.unit, tx: ex, ty: ey, sx: shoulder, ax: c.sx, ay: c.sy });
  }
  leadPool.flush();

  for (const [id, el] of labelEls) if (!seen.has(id)) el.style.display = 'none';
  for (const c of cands) c.unit._placed = c.unit._placedNow;
  rulerLayer.innerHTML = rulers.svg;

  function hide(u) { const el = labelEls.get(u.node.id); if (el) el.style.display = 'none'; }
}

/* ── UI ───────────────────────────────────────────────────────────────── */

const $ = s => document.querySelector(s);

function setLevel(l) {
  state.level = Math.max(1, Math.min(4, l));
  $('#lv-num').textContent = ROMAN[state.level - 1];
  $('#lv-name').textContent = LEVELS[state.level - 1];
  $('#detail').value = state.level;
  document.querySelectorAll('#lv-ticks button').forEach((b, i) => b.classList.toggle('is-on', i + 1 === state.level));
  recomputeUnits();
  applySpread(true);
  if (state.circuit) setCircuit(state.circuit.def);
  if (state.selected) {
    const still = units.find(u => u.node.id === state.selected.node.id);
    if (still) { state.selected = still; }
    else {
      const anc = ancestry(state.selected.node);
      const found = units.find(u => anc.some(a => a.id === u.node.id)) ||
                    units.find(u => ancestry(u.node).some(a => a.id === state.selected.node.id));
      if (found) { state.selected = found; renderCard(found.node); } else select(null);
    }
  }
  if (state.focus) {
    const f = units.find(u => u.node.id === state.focus.node.id);
    if (f) state.focus = f; else clearFocus();
  }
  refreshHighlights();
}

/* Zoom is expressed as a factor either side of the framed default; the wheel
   and the slider drive the same value so they never disagree. */
function applyZoom(v, fromSlider) {
  const factor = Math.pow(2, (v - 50) / 25);          // 0.25x .. 4x
  if (fromSlider) cam.goalRadius = HOME.radius / factor;
  $('#zoom').value = v;
  $('#zoom-val').textContent = factor.toFixed(factor < 1 ? 2 : 1) + '×';
}
function syncZoomFromCamera() {
  const factor = HOME.radius / Math.max(1e-3, cam.goalRadius);
  const v = Math.max(0, Math.min(100, 50 + 25 * Math.log2(factor)));
  applyZoom(v, false);
}

function setSpread(v) {
  state.spread = v;
  $('#spread').value = Math.round(v * 100);
  $('#spread-val').textContent = Math.round(v * 100) + '%';
  document.body.classList.toggle('is-spread', v > 0.02);
  if (state.circuit) { circuitGroup.clear(); drawCircuitPath(state.circuit.def, state.circuit.units); }
}

function renderIndex() {
  const box = $('#index-list');
  const groups = new Map();
  for (const u of units) {
    const top = ancestry(u.node)[1] || u.node;
    if (!groups.has(top.id)) groups.set(top.id, { node: top, items: [] });
    groups.get(top.id).items.push(u);
  }
  let html = '';
  for (const g of groups.values()) {
    html += `<div class="idx-group"><h4>${g.node.name}</h4>`;
    for (const u of g.items) {
      html += `<button class="idx-row" data-id="${u.node.id}">
        <i style="background:#${u.color.getHexString()}"></i><span>${u.node.name}</span></button>`;
    }
    html += '</div>';
  }
  box.innerHTML = html;
  box.querySelectorAll('.idx-row').forEach(b => {
    const u = units.find(x => x.node.id === b.dataset.id);
    b.onclick = () => { select(u); if (state.focus) focusUnit(u); };
    b.onpointerenter = () => { state.hovered = u; refreshHighlights(); };
    b.onpointerleave = () => { if (state.hovered === u) { state.hovered = null; refreshHighlights(); } };
  });
  $('#index-count').textContent = units.length;
}

function renderCircuitList() {
  $('#circuit-list').innerHTML = CIRCUITS.map(c => {
    const stations = c.steps.map(id => byId.get(id)).filter(Boolean);
    const chain = stations.map((n, i) =>
      `${i ? '<i>›</i>' : ''}<button data-goto-region="${n.id}">${n.name}</button>`).join('');
    return `<div class="circ-row" data-circ-row="${c.id}">
      <i style="background:${c.accent}"></i>
      <span>
        <b data-circ-hit="${c.id}">${c.name}</b>
        <em>${c.note}</em>
        <span class="circ-stations">${chain}</span>
      </span></div>`;
  }).join('');

  document.querySelectorAll('[data-circ-hit]').forEach(b => {
    b.onclick = () => setCircuit(CIRCUITS.find(c => c.id === b.dataset.circHit));
  });
  document.querySelectorAll('[data-goto-region]').forEach(b => {
    b.onclick = ev => { ev.stopPropagation(); gotoRegion(b.dataset.gotoRegion, false); };
  });
}

/* Resolve any node — however deep — to whatever unit currently represents it,
   opening the detail level far enough to reach it. */
function gotoRegion(id, isolate) {
  const node = byId.get(id);
  if (!node) return null;
  if (node.depth > state.level) setLevel(Math.min(4, node.depth));
  const u = representingUnit(node);
  const unit = u ? units.find(x => x.node.id === u.id) : null;
  if (!unit) return null;
  select(unit);
  focusUnit(unit);
  if (isolate) setIsolate(unit);
  return unit;
}

/* search */
function runSearch(q) {
  const res = $('#search-results');
  q = q.trim().toLowerCase();
  if (q.length < 2) { res.innerHTML = ''; res.classList.remove('is-open'); return; }
  const hits = [];
  for (const n of byId.values()) {
    if (!hasGeoBelow(n)) continue;
    const hay = (n.name + ' ' + (n.latin || '')).toLowerCase();
    const i = hay.indexOf(q);
    if (i >= 0) hits.push({ n, score: i + (n.name.toLowerCase().startsWith(q) ? -20 : 0) + n.depth * 0.4 });
  }
  hits.sort((a, b) => a.score - b.score);
  res.innerHTML = hits.slice(0, 9).map(h =>
    `<button data-goto="${h.n.id}"><span>${h.n.name}</span><em>${h.n.latin || ''}</em></button>`).join('')
    || '<p class="no-hit">Nothing by that name.</p>';
  res.classList.add('is-open');
  res.querySelectorAll('[data-goto]').forEach(b => {
    b.onclick = () => {
      gotoRegion(b.dataset.goto, true);
      res.classList.remove('is-open');
      $('#search').value = '';
      $('#search').blur();
    };
  });
}

/* ── wiring ───────────────────────────────────────────────────────────── */

/* Browsers restore range-input values across a reload and fire input events
   for them afterwards, which would silently override the app's own defaults.
   A slider only counts as live once the user has actually touched it — a
   restored value arrives with no preceding pointer or key event on the
   element, so it is ignored. */
function armRange(sel, fn) {
  const el = $(sel);
  const arm = () => { el._live = true; };
  el.addEventListener('pointerdown', arm);
  el.addEventListener('touchstart', arm, { passive: true });
  el.addEventListener('keydown', arm);
  el.addEventListener('input', e => { if (el._live) fn(+e.target.value); });
  return el;
}

function wire() {
  armRange('#detail', v => setLevel(v));
  document.querySelectorAll('#lv-ticks button').forEach((b, i) => b.onclick = () => setLevel(i + 1));
  armRange('#spread', v => setSpread(v / 100));

  document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => {
    const v = b.dataset.view;
    const P = Math.PI;
    // +x is the anatomical left, so viewing the left side means sitting at +x
    if (v === 'left')      setView(P / 2, P / 2);
    if (v === 'right')     setView(-P / 2, P / 2);
    if (v === 'anterior')  setView(0, P / 2);
    if (v === 'posterior') setView(P, P / 2);
    if (v === 'superior')  setView(cam.goalTheta, 0.08);
    if (v === 'inferior')  setView(cam.goalTheta, P - 0.08);
    state.spin = false;
  });

  $('#reset').onclick = () => {
    clearFocus(); setView(HOME.theta, HOME.phi, HOME.radius); setSpread(0); setLevel(2);
    cam.goalTarget.copy(HOME.target || brainCenter);
    setCircuit(null); select(null); state.cortex = 'solid'; state.hemi = 'both';
    state.ventricles = false; state.rulers = true;
    state.section = { axis: 'off', pos: 0.5, flip: false };
    state.triangulation = false;
    applySection();
    setIsolate(null); clearSelection(); applyZoom(50, true); syncToggles(); applyVisibility();
  };

  $('#cortex-btn').onclick = () => {
    state.cortex = state.cortex === 'solid' ? 'ghost' : state.cortex === 'ghost' ? 'hidden' : 'solid';
    syncToggles(); applyVisibility();
  };
  $('#hemi-btn').onclick = () => {
    state.hemi = state.hemi === 'both' ? 'left' : state.hemi === 'left' ? 'right' : 'both';
    syncToggles(); applyVisibility();
  };
  $('#vent-btn').onclick = () => { state.ventricles = !state.ventricles; syncToggles(); recomputeUnits(); applySpread(true); };
  $('#labels-btn').onclick = () => { state.labels = !state.labels; syncToggles(); };
  const spinBtn = $('#spin-btn');
  if (spinBtn) spinBtn.onclick = () => { state.spin = !state.spin; syncToggles(); };
  $('#focus-exit').onclick = () => {
    if (state.focus) clearFocus();
    else if (state.selected) focusUnit(state.selected);
  };
  $('#focus-clear').onclick = clearSelection;
  $('#details-btn').onclick = () => {
    if (!state.selected) return;
    renderCard(state.selected.node);
    card.classList.add('is-open');
  };

  armRange('#zoom', v => applyZoom(v, true));

  document.querySelectorAll('[data-axis]').forEach(b => b.onclick = () => {
    state.section.axis = b.dataset.axis;
    applySection();
  });
  armRange('#section-pos', v => { state.section.pos = v / 100; applySection(); });
  $('#section-flip').onclick = () => { state.section.flip = !state.section.flip; applySection(); };
  $('#tri-btn').onclick = () => { state.triangulation = !state.triangulation; applySection(); };
  armRange('#label-focus', v => {
    state.labelFocus = v;
    $('#focus-val').textContent = v ? v + ' px' : 'off';
  });

  $('#isolate-btn').onclick = () => setIsolate(state.isolateId ? null : (state.focus || state.selected));
  $('#rulers-btn').onclick = () => { state.rulers = !state.rulers; syncToggles(); };
  $('#pads-btn').onclick = () => { state.pads = !state.pads; syncToggles(); measureRail(); };
  wirePad($('#pad-move'), pad.move);
  wirePad($('#pad-look'), pad.look);
  wirePadButtons();
  $('#panel-toggle').onclick = () => {
    const hidden = document.body.classList.toggle('is-panel-hidden');
    if (!hidden) renderIndex();
    $('#panel-toggle').setAttribute('aria-label', hidden ? 'Show index and pathways' : 'Hide index and pathways');
  };
  $('#controls-toggle').onclick = () => {
    const hidden = document.body.classList.toggle('is-controls-hidden');
    $('#controls-toggle').setAttribute('aria-label', hidden ? 'Show controls' : 'Hide controls');
    setTimeout(measureRail, 360);
  };

  $('#search').addEventListener('input', e => runSearch(e.target.value));
  $('#search').addEventListener('blur', () => setTimeout(() => $('#search-results').classList.remove('is-open'), 180));

  document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => {
    document.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('is-on', x === b));
    document.querySelectorAll('[data-pane]').forEach(p => p.classList.toggle('is-on', p.dataset.pane === b.dataset.tab));
  });

  addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT') { if (e.key === 'Escape') e.target.blur(); return; }
    const k = e.key;
    if (k === 'Escape') {
      if (card.classList.contains('is-open')) card.classList.remove('is-open');
      else if (state.isolateId) setIsolate(null);
      else if (state.focus) clearFocus();
      else clearSelection();
    }
    else if (k === 'ArrowRight') cam.goalTheta += 0.16;
    else if (k === 'ArrowLeft') cam.goalTheta -= 0.16;
    else if (k === 'ArrowUp') cam.goalPhi = Math.max(0.06, cam.goalPhi - 0.12);
    else if (k === 'ArrowDown') cam.goalPhi = Math.min(Math.PI - 0.06, cam.goalPhi + 0.12);
    else if (k === '+' || k === '=') setLevel(state.level + 1);
    else if (k === '-' || k === '_') setLevel(state.level - 1);
    else if (k === ']') setSpread(Math.min(1, state.spread + 0.08));
    else if (k === '[') setSpread(Math.max(0, state.spread - 0.08));
    else if (k === 'l' || k === 'L') { state.labels = !state.labels; syncToggles(); }
    else if (k === 'c' || k === 'C') $('#cortex-btn').click();
    else if (k === 'r' || k === 'R') $('#reset').click();
    else if (k === 'i' || k === 'I') $('#isolate-btn').click();
    else if (k === 'x' || k === 'X') {
      const order = ['off', 'sagittal', 'coronal', 'axial'];
      state.section.axis = order[(order.indexOf(state.section.axis) + 1) % 4];
      applySection();
    }
    else return;
    if (k.startsWith('Arrow')) state.spin = false;
  });
}

function syncToggles() {
  const cortexLabel = { solid: 'Cortex · solid', ghost: 'Cortex · ghost', hidden: 'Cortex · off' };
  $('#cortex-btn').textContent = cortexLabel[state.cortex];
  $('#cortex-btn').classList.toggle('is-on', state.cortex !== 'solid');
  const hemiLabel = { both: 'Both sides', left: 'Left only', right: 'Right only' };
  $('#hemi-btn').textContent = hemiLabel[state.hemi];
  $('#hemi-btn').classList.toggle('is-on', state.hemi !== 'both');
  $('#vent-btn').classList.toggle('is-on', state.ventricles);
  $('#labels-btn').classList.toggle('is-on', state.labels);
  $('#labels-btn').textContent = state.labels ? 'Labels on' : 'Labels off';
  $('#rulers-btn').classList.toggle('is-on', state.rulers);
  $('#rulers-btn').textContent = state.rulers ? 'Rulers on' : 'Rulers off';
  $('#pads-btn').classList.toggle('is-on', state.pads);
  document.body.classList.toggle('is-pads', state.pads);
  syncSelectionBar();
  $('#isolate-btn').classList.toggle('is-on', !!state.isolateId);
  const sb = $('#spin-btn'); if (sb) sb.classList.toggle('is-on', state.spin);
  $('#label-focus').value = state.labelFocus;
  $('#focus-val').textContent = state.labelFocus ? state.labelFocus + ' px' : 'off';
}

/* ── loop ─────────────────────────────────────────────────────────────── */

let W = 0, H = 0;
function measureRail() {
  const rail = $('#controls');
  const h = document.body.classList.contains('is-controls-hidden')
    ? 0 : Math.round(rail.getBoundingClientRect().height);
  document.body.style.setProperty('--rail-h', h + 'px');
}

function resize() {
  measureRail();
  const r = canvas.parentElement.getBoundingClientRect();
  W = Math.max(1, r.width); H = Math.max(1, r.height);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(W, H, false);
  camera.aspect = W / H;
  camera.updateProjectionMatrix();
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
}
addEventListener('resize', resize);

let frame = 0, lastT = performance.now();
function tick() {
  requestAnimationFrame(tick);
  frame++;
  const now = performance.now();
  const dt = Math.min(0.1, (now - lastT) / 1000);
  lastT = now;
  flyStep(dt);
  padStep(dt);
  if (state.spin) cam.goalTheta += 0.0035;
  updateCamera();
  applySpread(false);
  if (state.circuit && frame % 6 === 0) { circuitGroup.clear(); drawCircuitPath(state.circuit.def, state.circuit.units); }
  updateCaps();
  renderer.render(scene, camera);
  // labels ease into place, so they can be laid out on alternate frames
  if (frame % 2 === 0) updateLabels(W, H);
}

/* ── boot ─────────────────────────────────────────────────────────────── */

function frameAll() {
  HOME.radius = brainRadius * 3.15;
  // aim a little below centre so the specimen sits above the control rail
  HOME.target = brainCenter.clone().add(new THREE.Vector3(0, -brainRadius * 0.30, 0));
  cam.radius = cam.goalRadius = HOME.radius;
  cam.target.copy(HOME.target); cam.goalTarget.copy(HOME.target);
}

function boot() {
  try { bootInner(); }
  catch (err) {
    console.error(err);
    const l = document.getElementById('loading');
    if (l) l.querySelector('.load-sub').textContent = 'Could not start: ' + err.message;
  }
}

function bootInner() {
  const t0 = performance.now();
  buildScene();
  frameAll();
  resize();
  wire();
  renderCircuitList();
  syncToggles();
  applyZoom(50, false);
  applySection();
  setLevel(2);
  setSpread(0);
  applySpread(true);
  document.body.classList.add('is-ready');
  const load = document.getElementById('loading');
  load.classList.add('is-done');
  setTimeout(() => load.remove(), 900);
  tick();
  window.__atlas = { state, get units(){return units;}, allMeshes, byId, refreshHighlights, camera, cam, pointerPx, leaderHits, DBG };
  const st = Geometry.stats();
  console.log(`atlas built in ${(performance.now() - t0).toFixed(0)} ms · ${allMeshes.length} meshes · ` +
              `${st.tris.toLocaleString()} measured tris`, st.fit);
}

if (document.readyState === 'complete') setTimeout(boot, 20);
else addEventListener('load', () => setTimeout(boot, 20));

})();
