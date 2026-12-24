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
(function setDepth(n, d) { n.depth = d; n.children.forEach(c => setDepth(c, d + 1)); })(byId.get('vasculature'), 0);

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
function isVascular(node) { return ancestry(node).some(a => a.id === 'vasculature'); }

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

/* Separation direction, resolved in the specimen's own normalised extents
   rather than in millimetres. The brain is about 170 mm front to back, 140
   across and 115 tall, so a raw outward vector parts it mostly along its
   longest axis and hardly at all vertically — and an earlier lateral
   multiplier, added to stop bilateral pairs separating through each other,
   pushed it the rest of the way into a purely sideways fan. Dividing each
   component by the half-extent of its own axis first makes a structure at the
   vertex travel as far up as one at the frontal pole travels forward.

   The lateral term is a floor rather than a multiplier: a paired structure on
   the midline has almost no outward vector of its own, so it needs a nudge to
   pick a side, but it should not dominate one that does.

   The direction is taken from the *parent group's* centre, not the brain's.
   Measured from the brain's centre, every level of a left-hemisphere chain
   repeats the same large lateral offset — hemisphere, lobe, gyrus all point
   sideways — and the displacements add up into a fan that is almost purely
   left-and-right. Parent-relative, the hemispheres part laterally once, and
   below that the frontal lobe goes forward, the occipital back, the parietal
   up and the temporal down, as they should. */
const SPREAD_LATERAL = 0.17;
const _half = new THREE.Vector3();
const _rel = new THREE.Vector3();
function spreadVector(c, from, side) {
  sceneBox.getSize(_half).multiplyScalar(0.5);
  const v = new THREE.Vector3(
    (c.x - from.x) / Math.max(_half.x, 1) + side * SPREAD_LATERAL,
    (c.y - from.y) / Math.max(_half.y, 1),
    (c.z - from.z) / Math.max(_half.z, 1));
  if (v.lengthSq() < 1e-6) v.set(0.14, 0.26, 0.08);
  // how far out the group sits overall — this sets the distance travelled
  _rel.set((c.x - brainCenter.x) / Math.max(_half.x, 1),
           (c.y - brainCenter.y) / Math.max(_half.y, 1),
           (c.z - brainCenter.z) / Math.max(_half.z, 1));
  return { dir: v.normalize(), reach: Math.min(1, _rel.length()) };
}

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
  const gc = new Map();
  for (const [k, g] of acc2) gc.set(k, g.c.clone().multiplyScalar(1 / Math.max(g.w, 1e-6)));
  for (const [k, c] of gc) {
    const cut = k.lastIndexOf('|');
    const node = byId.get(k.slice(0, cut));
    const side = +k.slice(cut + 1);
    const pid = node && node.parentNode ? node.parentNode.id : null;
    const from = (pid && (gc.get(pid + '|' + side) || gc.get(pid + '|0'))) || brainCenter;
    /* Only the hemisphere-level split needs the lateral floor; adding it again
       further down just re-flattens the fan. */
    const sv = spreadVector(c, from, node && node.depth <= 1 ? side : side * 0.3);
    groupInfo.set(k, { c, dir: sv.dir, reach: sv.reach });
  }

  // cortical labels sit on the surface, not at the centre of the slab
  for (const m of allMeshes) {
    if (!isCortical(m.userData.node)) continue;
    tmp.copy(m.userData.centroid).sub(brainCenter).normalize();
    m.userData.anchor.addScaledVector(tmp, m.userData.radius * 0.55);
  }

  balanceSpread();
  buildLandmarks();
  buildSurfacePoints();
}

/* ── where a leader lands ──────────────────────────────────────────────
   A leader has to end on the surface facing you. Finding that by casting a
   ray costs a full triangle walk — three.js ships no BVH — and at 500 000
   triangles that was six milliseconds per label, which is most of a frame for
   one name.

   The answer does not need a ray. For each mesh, take the vertex farthest
   along each of fourteen fixed directions once at load; at draw time pick the
   entry whose direction best matches the line of sight. Fourteen dot products
   instead of a quarter of a million triangle tests, and because the table is
   fixed the point slides across the surface as the view turns rather than
   hopping between whatever the ray happened to hit. */
const SURF_DIRS = (() => {
  const d = [];
  for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) for (const c of [-1, 0, 1]) {
    if (!a && !b && !c) continue;
    if (Math.abs(a) + Math.abs(b) + Math.abs(c) === 2) continue;   // keep faces + corners
    d.push(new THREE.Vector3(a, b, c).normalize());
  }
  return d;
})();

function buildSurfacePoints() {
  for (const m of allMeshes) {
    const a = m.geometry.attributes.position.array;
    const n = a.length / 3;
    const bestD = new Float32Array(SURF_DIRS.length).fill(-Infinity);
    const pts = new Float32Array(SURF_DIRS.length * 3);
    // one pass over the vertices, all directions at once
    for (let i = 0; i < n; i++) {
      const x = a[i * 3], y = a[i * 3 + 1], z = a[i * 3 + 2];
      for (let k = 0; k < SURF_DIRS.length; k++) {
        const d = SURF_DIRS[k];
        const t = x * d.x + y * d.y + z * d.z;
        if (t > bestD[k]) { bestD[k] = t; pts[k * 3] = x; pts[k * 3 + 1] = y; pts[k * 3 + 2] = z; }
      }
    }
    m.userData.surfPts = pts;

  }
}

/* ── depth pre-pass ────────────────────────────────────────────────────
   An eighth-scale render of the opaque specimen with depth packed into RGBA,
   read back once per label layout. Small enough that the readback stall does
   not show, detailed enough that a gyrus is several pixels across. */
const depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
let depthRT = null, depthBuf = null, depthW = 0, depthH = 0;
const _clearWas = new THREE.Color();
const _opaqueSet = new Set();
/* Only a cleared pixel reaches 1.0 exactly. Everything the specimen draws
   lands around 0.9966 with this camera, which is why the threshold sits just
   under 1 rather than at some round number below it. */
const BG_DEPTH = 0.99995;

function readDepth(w, h, opaque) {
  /* A sixth of the canvas. An eighth could not tell a structure lying just
     under the cortex from the cortex itself — the ribbon is two to four
     millimetres and one pixel spanned more than that — and a quarter costs
     nearly twice as much for detail the 500 um source does not carry. */
  const dw = Math.max(48, Math.round(w / 6)), dh = Math.max(36, Math.round(h / 6));
  if (!depthRT || dw !== depthW || dh !== depthH) {
    if (depthRT) depthRT.dispose();
    depthRT = new THREE.WebGLRenderTarget(dw, dh, { depthBuffer: true, stencilBuffer: false });
    depthBuf = new Uint8Array(dw * dh * 4);
    depthW = dw; depthH = dh;
  }
  /* Only what is actually solid writes depth. Ventricles and a ghosted cortex
     are drawn see-through precisely so you can read what is behind them, and
     a label for what is behind them should survive. */
  const hidden = [];
  _opaqueSet.clear();
  for (const m of opaque) _opaqueSet.add(m);
  for (const m of allMeshes) {
    if (m.visible && !_opaqueSet.has(m)) { m.visible = false; hidden.push(m); }
  }
  depthMat.clippingPlanes = state.section.axis !== 'off' ? [SECTION] : null;
  scene.overrideMaterial = depthMat;
  const prevTarget = renderer.getRenderTarget();
  const prevClear = renderer.getClearColor(_clearWas);
  const prevAlpha = renderer.getClearAlpha();
  /* White is the only clear colour that unpacks to exactly 1. The page's own
     clear is transparent black, which unpacks to zero — the *nearest*
     possible depth, so every empty pixel claimed something was pressed
     against the lens. Opaque black is no better: it unpacks to 0.99609, and
     with this camera's near and far planes the whole specimen sits at about
     0.9966, so background would read as nearer than the brain. */
  renderer.setClearColor(0xffffff, 1);
  renderer.setRenderTarget(depthRT);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.readRenderTargetPixels(depthRT, 0, 0, dw, dh, depthBuf);
  renderer.setRenderTarget(prevTarget);
  renderer.setClearColor(prevClear, prevAlpha);
  scene.overrideMaterial = null;
  for (const m of hidden) m.visible = true;
  return depthBuf;
}

/* three.js packs depth with the coarsest byte in alpha and the finest in red,
   which is the reverse of the obvious reading — getting it backwards makes
   every sample come out at the near plane, and every label reads as buried. */
const UNPACK_DOWN = 255 / 256;
function unpack(buf, i) {
  return UNPACK_DOWN * (
      buf[i]     / 255 / 16777216
    + buf[i + 1] / 255 / 65536
    + buf[i + 2] / 255 / 256
    + buf[i + 3] / 255);
}
// non-linear buffer depth (0..1) to view-space millimetres
function linearise(d) {
  const n = camera.near, f = camera.far;
  return (2 * n * f) / (f + n - (d * 2 - 1) * (f - n));
}

const _op = new THREE.Vector3();
function occludedAt(world, buf) {
  _op.copy(world).project(camera);
  if (_op.z <= -1 || _op.z >= 1) return true;
  const px = Math.round((_op.x * 0.5 + 0.5) * (depthW - 1));
  // the render target's rows run bottom-up, unlike screen coordinates
  const py = Math.round((_op.y * 0.5 + 0.5) * (depthH - 1));
  if (px < 0 || py < 0 || px >= depthW || py >= depthH) return true;
  const mine = linearise(_op.z * 0.5 + 0.5);
  /* An empty pixel is not evidence of visibility, it is the absence of
     evidence. Anything you can actually see drew itself into this buffer, so
     a visible structure's own anchor pixel always holds something at roughly
     its own depth. An empty one means the anchor missed the specimen — which
     is what happens to a buried structure whose fourteen-direction extreme
     point projects just past the silhouette of whatever encloses it, and is
     how the white matter and the deep cerebellar nuclei kept claiming to be
     in view from outside the brain. No evidence is treated as hidden. */
  const at = (x, y) => {
    if (x < 0 || y < 0 || x >= depthW || y >= depthH) return -1;
    const d = unpack(buf, (y * depthW + x) * 4);
    return d >= BG_DEPTH ? -1 : linearise(d);
  };
  const here = at(px, py);
  /* An empty pixel is not evidence of visibility, it is the absence of
     evidence. Anything you can see drew itself into this buffer, so a visible
     structure's own anchor pixel always holds something at roughly its own
     depth. An empty one means the anchor missed the specimen — which happens
     to a buried structure whose fourteen-direction extreme point projects
     just past the silhouette of whatever encloses it. No evidence is hidden. */
  if (here < 0) return true;

  /* Slope-scaled bias, the same trick a shadow map uses for the same reason.
     A flat surface facing the camera needs almost no tolerance; one seen
     edge-on changes depth by centimetres across a single pixel of a
     sixth-scale buffer, and a fixed millimetre figure either lets buried
     structures through or culls the visible face of the cerebellum. The
     gradient is clamped so a silhouette or the wall of a sulcus cannot buy an
     unlimited reprieve. */
  const l = at(px - 1, py), r = at(px + 1, py);
  const d0 = at(px, py - 1), u = at(px, py + 1);
  const gx = l >= 0 && r >= 0 ? Math.abs(r - l) / 2 : 0;
  const gy = d0 >= 0 && u >= 0 ? Math.abs(u - d0) / 2 : 0;
  const tol = 1.5 + Math.min(9, Math.max(gx, gy) * 1.4);
  return here < mine - tol;
}

const _sv = new THREE.Vector3();
const _toCam = new THREE.Vector3();
const _probe = new THREE.Vector3();
function surfacePoint(mesh, toward, out) {
  const pts = mesh.userData.surfPts;
  if (!pts) return out.copy(mesh.userData.centroid).add(mesh.position);
  _sv.copy(toward).normalize();
  let best = -Infinity, bi = 0;
  for (let k = 0; k < SURF_DIRS.length; k++) {
    const t = SURF_DIRS[k].dot(_sv);
    if (t > best) { best = t; bi = k; }
  }
  return out.set(pts[bi * 3], pts[bi * 3 + 1], pts[bi * 3 + 2]).add(mesh.position);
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
  vessels: false,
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
  if (state.vessels) collectActive(byId.get('vasculature'), 9, activeNodes);

  const groups = new Map();
  for (const g of activeNodes) {
    const u = g.overlay || (g.parentNode && (isVentricular(g) || isVascular(g)))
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
    const pnode = grp.node.parentNode;
    const parentC = s => (pnode && ((groupInfo.get(pnode.id + '|' + s) || groupInfo.get(pnode.id + '|0') || {}).c))
                      || brainCenter;
    const uv = spreadVector(centroid, parentC(0), 0);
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
      const sv = spreadVector(sub.c, parentC(sub.side),
                              grp.node.depth <= 1 ? sub.side : sub.side * 0.3);
      for (const m of sub.meshes) { m.userData.spreadDir = sv.dir; m.userData.spreadReach = sv.reach; }
    }

    const bb = new THREE.Box3();
    for (const m of grp.meshes) bb.expandByObject(m);
    const rep = grp.meshes.find(m => m.userData.side === 1) || grp.meshes[0];
    const unit = {
      node: grp.node, meshes: grp.meshes, centroid, sideGroups,
      radius: rad,
      frameRadius: bb.isEmpty() ? rad : bb.getSize(new THREE.Vector3()).length() / 2,
      rep,
      dir: uv.dir, reach: uv.reach,
      color: resolveColor(grp.node)
    };
    units.push(unit);
    for (const m of grp.meshes) m.userData.unit = unit;
  }

  for (const u of units) {
    u._occScore = 0; u._occluded = undefined; u._box = null;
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

/* Parting the hemispheres is unavoidably a sideways move, and it is the
   largest single displacement in the stack, so even with parent-relative
   directions the assembly opens up half again as wide as it does tall. This
   measures what the stacks actually produce along each axis and scales them
   to match, so driving the slider up opens the specimen roughly equally in
   all three — which is what makes it possible to fly in from any side.

   Measured once, from the full hierarchy rather than from whatever detail
   level happens to be showing: a gain that changed with the level would shift
   an already separated brain every time the detail moved, which is exactly
   what the cumulative stack exists to prevent. */
const SPREAD_AXIS = new THREE.Vector3(1, 1, 1);
function balanceSpread() {
  const t = new THREE.Vector3();
  let ax = 0, ay = 0, az = 0, n = 0;
  for (const m of allMeshes) {
    t.set(0, 0, 0);
    ancestry(m.userData.node).filter(nd => nd.depth >= 1).forEach((node, i) => {
      const g = groupInfo.get(node.id + '|' + m.userData.side) || groupInfo.get(node.id + '|0');
      if (g) t.addScaledVector(g.dir, (SPREAD_BASE + SPREAD_GAIN * g.reach) * Math.pow(SPREAD_FALLOFF, i));
    });
    ax += Math.abs(t.x); ay += Math.abs(t.y); az += Math.abs(t.z); n++;
  }
  if (n < 8 || ax < 1 || ay < 1 || az < 1) return;
  const mean = (ax + ay + az) / (3 * n);
  const clamp = v => Math.max(0.5, Math.min(2.4, v));
  SPREAD_AXIS.set(clamp(mean / (ax / n)), clamp(mean / (ay / n)), clamp(mean / (az / n)));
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
    off.multiply(SPREAD_AXIS);
    /* The vessels stay where they are. Their entire use is as a fixed frame
       of reference — a nucleus 8 mm from the basilar is only 8 mm from the
       basilar if the basilar has not moved too. */
    if (isVascular(m.userData.node)) off.set(0, 0, 0);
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
  const near = unitNow ? relations(unitNow, 4) : [];
  const derivedFrom = node.mesh && typeof ATLAS_DERIVED !== 'undefined' ? ATLAS_DERIVED[node.mesh] : null;
  const source = measured === null
    ? { cls: 'grouped', text: 'Drawn as its parts' }
    : derivedFrom
      ? { cls: 'derived', text: 'Derived · a division of the measured ' +
          ((ATLAS_META[derivedFrom] || {}).name || derivedFrom) +
          '. The envelope and volume are measured; the internal boundary is schematic.' }
      : measured
        ? { cls: 'measured', text: 'Measured · Allen Human Reference Atlas' }
        : { cls: 'schematic', text: 'Schematic · placed in the measured frame' };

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
    ${near.length ? `<div class="card-near"><span class="card-clabel">Nearest landmarks</span><ul>${
      near.map(r => `<li><b>${r.cm.toFixed(1)} cm</b> ${r.word} ${r.as}</li>`).join('')
    }</ul><em>Closest approach of one surface to the other, measured in the assembled specimen. Deep grey structures carry the 500 &micro;m grain of the segmentation.</em></div>` : ''}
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

/* ── where it sits relative to the vessels ─────────────────────────────
   Distance to the midline and to the frontal pole tells you where a
   structure is on a diagram. It does not tell you what you would be working
   next to. These are surface-to-surface distances from the structure to the
   landmarks an approach is planned around — the named arteries and sinuses,
   the commissures a stereotactic frame is set from, the ventricles.

   Measured off the built geometry, nearest point to nearest point, in the
   assembled specimen: the separation slider does not move the answer,
   because the answer is about the intact brain. */
const LANDMARKS = [
  { id: 'basilar',            as: 'the basilar artery' },
  { id: 'ica',                as: 'the internal carotid' },
  { id: 'mca',                as: 'the middle cerebral artery' },
  { id: 'aca',                as: 'the anterior cerebral artery' },
  { id: 'pca',                as: 'the posterior cerebral artery' },
  { id: 'acoa',               as: 'the anterior communicating artery' },
  { id: 'achoroidal',         as: 'the anterior choroidal artery' },
  { id: 'lenticulostriate',   as: 'the lenticulostriate perforators' },
  { id: 'vertebral',          as: 'the vertebral artery' },
  { id: 'sss',                as: 'the superior sagittal sinus' },
  { id: 'transverse-sinus',   as: 'the transverse sinus' },
  { id: 'sigmoid-sinus',      as: 'the sigmoid sinus' },
  { id: 'galen',              as: 'the vein of Galen' },
  { id: 'icv',                as: 'the internal cerebral veins' },
  { id: 'anterior-commissure', as: 'the anterior commissure' },
  { id: 'cc-genu',            as: 'the genu of the corpus callosum' },
  { id: 'cc-splenium',        as: 'the splenium' },
  { id: 'third-ventricle',    as: 'the third ventricle' },
  { id: 'fourth-ventricle',   as: 'the fourth ventricle' },
  { id: 'lateral-ventricle',  as: 'the lateral ventricle' },
  { id: 'thalamus',           as: 'the thalamus' },
  { id: 'pineal',             as: 'the pineal' }
];

/* Vertices are sampled rather than used whole: a few hundred points on each
   side of a pair put the nearest-approach distance within a few tenths of a
   millimetre, which is finer than the 500 um segmentation underneath. */
function samplePoints(meshes, budget) {
  const out = [];
  for (const m of meshes) {
    const a = m.geometry.attributes.position.array;
    const n = a.length / 3;
    const step = Math.max(1, Math.floor(n / budget)) * 3;
    for (let i = 0; i < a.length - 2; i += step) out.push(a[i], a[i + 1], a[i + 2]);
  }
  return out;
}

const landmarkPts = new Map();
function buildLandmarks() {
  landmarkPts.clear();
  for (const L of LANDMARKS) {
    const pts = samplePoints(meshesOf.get(L.id) || [], 130);
    if (pts.length) landmarkPts.set(L.id, pts);
  }
}

const AXIS_WORDS = [['lateral to', 'medial to'], ['above', 'below'], ['in front of', 'behind']];

function relations(unit, want) {
  const self = samplePoints(unit.meshes, 100);
  if (!self.length) return [];
  const kin = new Set(ancestry(unit.node).map(n => n.id));
  (function down(n) { kin.add(n.id); n.children.forEach(down); })(unit.node);

  const out = [];
  for (const L of LANDMARKS) {
    if (kin.has(L.id)) continue;
    const P = landmarkPts.get(L.id);
    if (!P) continue;
    let best = Infinity, bi = 0, bj = 0;
    for (let i = 0; i < self.length; i += 3) {
      const ax = self[i], ay = self[i + 1], az = self[i + 2];
      for (let j = 0; j < P.length; j += 3) {
        const dx = ax - P[j], dy = ay - P[j + 1], dz = az - P[j + 2];
        const d = dx * dx + dy * dy + dz * dz;
        if (d < best) { best = d; bi = i; bj = j; }
      }
    }
    if (!isFinite(best)) continue;
    const v = [self[bi] - P[bj], self[bi + 1] - P[bj + 1], self[bi + 2] - P[bj + 2]];
    // name the dominant direction — "2 cm from the basilar" is less use than
    // "2 cm above the basilar"
    let k = 0;
    for (let i = 1; i < 3; i++) if (Math.abs(v[i]) > Math.abs(v[k])) k = i;
    let word = AXIS_WORDS[k][v[k] >= 0 ? 0 : 1];
    if (k === 0 && Math.abs(v[0]) < 4) word = 'alongside';
    out.push({ cm: Math.sqrt(best) / 10, word, as: L.as });
  }
  out.sort((a, b) => a.cm - b.cm);
  return out.slice(0, want || 3);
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

const leaderHits = [];        // {unit, tx,ty, sx, ax,ay} in screen pixels
const labelEls = new Map();
const proj = new THREE.Vector3();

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
    /* Which member of the unit the leader points at. Taking the first mesh in
       the group was arbitrary and often wrong: "Commissures & tracts" holds
       the whole cerebral white matter plus six tracts, and anchoring on
       whichever happened to be first put the dot on a structure buried behind
       the occipital lobe while some other member was in plain view — or the
       reverse, which is what kept naming it from behind. The frontmost member
       is the one you would actually be looking at. */
    let sub = null, bestD = Infinity;
    for (const sg of u.sideGroups || []) {
      for (const m of sg.meshes) {
        if (!m.visible) continue;
        const p = surfacePoint(m, _toCam.copy(camPos).sub(m.userData.centroid).sub(m.position), _probe);
        if (!kept(p)) continue;
        const d = p.distanceTo(camPos);
        if (d < bestD) { bestD = d; sub = { p: sg.c.clone().add(m.position), m0: m, surf: p.clone() }; }
      }
    }

    // centre cut away by the section: fall back to the last point actually
    // seen on this structure, and if there is none, say nothing
    if (sub && cullFar && sub.p.distanceTo(camPos) > brainRadius * 0.55) {
      relV.copy(sub.p).sub(brainCenter);
      const len = relV.length();
      if (len > brainRadius * 0.22 && relV.dot(viewDir) / len > 0.26) continue;
    }

    if (!sub) {
      /* Every side group's centre is on the cut-away side: fall back to the
         nearest surface point that survives the section, and if there is none
         then this structure really has been sectioned out of view. */
      if (secOn) {
        const m0 = u.meshes.find(m => m.visible);
        if (!m0) continue;
        const p = surfacePoint(m0, _toCam.copy(camPos).sub(m0.userData.centroid), new THREE.Vector3());
        if (!kept(p)) continue;
        sub = { p, m0, surf: p.clone() };
        bestD = p.distanceTo(camPos);
      } else continue;
    }

    /* The leader lands on the surface facing the camera, not in the middle of
       the solid — a point floating inside the form reads as ambiguous. */
    const centre = sub.p;
    const world = sub.surf || centre;

    proj.copy(world).project(camera);
    if (proj.z >= 1 || proj.z <= -1) continue;
    let sx = (proj.x * 0.5 + 0.5) * w, sy = (-proj.y * 0.5 + 0.5) * h;

    const fov = camera.fov * Math.PI / 180;
    const px = (u.radius / Math.max(1, bestD)) * (h / (2 * Math.tan(fov / 2)));
    if (px < 7) continue;

    /* On screen means the structure is on screen, not its centre point. Fly in
       among the separated regions and the thing filling your view has its
       middle off to one side — testing the point alone silenced every label
       exactly where they were most wanted. The leader then ends at the plate
       edge nearest the structure. */
    const reach = Math.min(px, 320);
    if (sx < -reach || sx > w + reach || sy < -reach || sy > h + reach) continue;
    sx = Math.max(10, Math.min(w - 10, sx));
    sy = Math.max(10, Math.min(h - 10, sy));

    /* One escape hatch, and a tight one: a structure you have flown right up
       against still gets named even if something clips the line of sight.
       It used to scale with the structure's own radius, which meant a unit as
       large as the white matter was permanently "near" and could never be
       culled — that is what kept labelling the limbic lobe and the
       commissures through the back of the occipital lobe. */
    const near = bestD < 62;
    cands.push({ unit: u, mesh: sub.m0, world, centre, sx, sy, px, dist: bestD, near });
  }

  /* Occlusion from a depth pre-pass.

     Three approaches were tried here. Casting a ray per label is exact and
     costs a full triangle walk — three.js ships no BVH, so at half a million
     triangles that was six milliseconds for one name, and the budget of
     sixteen rays a frame meant most verdicts were several frames stale. Then
     bounding spheres, which are fast but cannot describe a gyrus: the sphere
     that covers its length is mostly air, and a chain of smaller ones sitting
     on its surface straddles the neighbours it touches, so every structure
     reported itself blocked by the one beside it.

     A depth buffer has neither problem. The scene renders once more at an
     eighth scale into a packed-depth target, and each anchor compares its own
     distance against what the buffer holds. It is exact for concave and thin
     geometry alike, it costs one small vertex-bound pass, and it scales with
     the number of labels rather than with the number of triangles.

     The comparison is in linear millimetres rather than in the buffer's own
     non-linear units, and the 3x3 neighbourhood takes the *farthest* sample:
     an eighth-scale pixel covers a lot of specimen, and at a silhouette one
     sub-pixel of visible surface is enough to justify a name. */
  const dpx = readDepth(w, h, visibleMeshes);
  if (dpx) {
    for (const c of cands) {
      const u = c.unit;
      const blocked = occludedAt(c.world, dpx);
      /* Hysteresis still earns its place: a structure can flicker as a
         silhouette edge sweeps past it, and a name that blinks is worse than
         one that lags by a frame. */
      u._occScore = Math.max(-2, Math.min(2, (u._occScore || 0) + (blocked ? -1 : 1)));
      if (u._occScore >= 1) u._occluded = false;
      else if (u._occScore <= -1) u._occluded = true;
    }
  }

  /* Anything hidden behind something else does not get named — except what
     you have flown right up to. Inside a separated brain almost everything has
     something between it and the camera, so a strict occlusion test silences
     the whole scene exactly when the labels are most wanted. */
  const drawable = cands.filter(c => !c.unit._occluded
    || c.near
    || state.selected === c.unit || state.hovered === c.unit);

  /* What you are looking at is what is in the middle of the frame, so that is
     what gets named first — and, since placement is greedy and the plate holds
     only so many names, what gets named at all. Size still counts but is
     capped: a structure can be enormous and half off the edge, and a name at
     the edge of the plate is not what you turned the view to read.

     Labels that were on screen last pass keep a small bonus so a crowded
     field settles rather than reshuffling every frame. */
  const midX = w / 2, midY = h / 2, midR = Math.hypot(midX, midY);
  const prio = c => (state.selected === c.unit ? 1e6 : 0)
                  + (state.hovered === c.unit ? 5e5 : 0)
                  + (c.unit._placed ? 1.2e5 : 0)
                  + 1400 * (1 - Math.min(1, Math.hypot(c.sx - midX, c.sy - midY) / midR))
                  + Math.min(c.px, 260);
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

  /* Labels are set the way a plate sets them: as near their own structure as
     the crowding allows, in whatever direction there is room, joined by a
     short hairline leader.

     Strict left/right columns read well on an outline but fell apart once the
     specimen filled the frame — every name ended up ranged down two edges with
     rails running the width of the plate, and anything in the middle of the
     view was never named at all. This is a greedy solver over a coarse
     occupancy grid instead. Each label tries a fan of positions around its own
     anchor, cheapest first: near beats far, clear background beats sitting on
     the specimen, and holding last frame's position beats moving. The first
     candidate that collides with nothing already placed wins; a label with no
     free position anywhere is dropped rather than stacked. */
  const CELL = 14;
  const gw = Math.max(1, Math.ceil(w / CELL)), gh = Math.max(1, Math.ceil(h / CELL));
  const grid = labelGrid(gw * gh);
  const TAKEN = 1, INK = 2, ANCHOR = 4;

  const markRect = (x0, y0, x1, y1, bit) => {
    const a = Math.max(0, (x0 / CELL) | 0), b = Math.min(gw - 1, (x1 / CELL) | 0);
    const c0 = Math.max(0, (y0 / CELL) | 0), c1 = Math.min(gh - 1, (y1 / CELL) | 0);
    for (let y = c0; y <= c1; y++) { const row = y * gw; for (let x = a; x <= b; x++) grid[row + x] |= bit; }
  };
  /* Cost of putting a box here. Impossible if it lands on anything already
     placed. Otherwise two numbers come back: how much of it sits over the
     specimen, and — scanning a band around it rather than the box alone — how
     close it would be to its neighbours. A name that merely avoids collision
     can still be shoulder to shoulder with three others, which is the thing
     that actually makes a plate hard to read. */
  const ROOM = 22;                       // px of elbow room a label wants
  const scanRect = (x0, y0, x1, y1) => {
    const a = Math.max(0, (x0 / CELL) | 0), b = Math.min(gw - 1, (x1 / CELL) | 0);
    const c0 = Math.max(0, (y0 / CELL) | 0), c1 = Math.min(gh - 1, (y1 / CELL) | 0);
    let ink = 0, n = 0;
    for (let y = c0; y <= c1; y++) {
      const row = y * gw;
      for (let x = a; x <= b; x++) { const v = grid[row + x]; if (v & TAKEN) return -1; if (v & INK) ink++; n++; }
    }
    const ea = Math.max(0, ((x0 - ROOM) / CELL) | 0), eb = Math.min(gw - 1, ((x1 + ROOM) / CELL) | 0);
    const ec = Math.max(0, ((y0 - ROOM) / CELL) | 0), ed = Math.min(gh - 1, ((y1 + ROOM) / CELL) | 0);
    let busy = 0, m = 0;
    for (let y = ec; y <= ed; y++) {
      const row = y * gw;
      for (let x = ea; x <= eb; x++) { const v = grid[row + x]; if (v & (TAKEN | ANCHOR)) busy++; m++; }
    }
    _ink = n ? ink / n : 0;
    return m ? busy / m : 0;
  };
  let _ink = 0;
  // how much of a leader's run would cross text already set
  const scanLine = (x0, y0, x1, y1) => {
    const steps = Math.min(40, 1 + (Math.hypot(x1 - x0, y1 - y0) / CELL) | 0);
    let hit = 0;
    for (let i = 1; i <= steps; i++) {
      const t = i / (steps + 1);
      const gx = ((x0 + (x1 - x0) * t) / CELL) | 0, gy = ((y0 + (y1 - y0) * t) / CELL) | 0;
      if (gx < 0 || gy < 0 || gx >= gw || gy >= gh) continue;
      if (grid[gy * gw + gx] & TAKEN) hit++;
    }
    return hit / steps;
  };

  for (const f of furniture) markRect(f.x, f.y, f.x + f.w, f.y + f.h, TAKEN);

  /* Where the specimen is. A disc per structure at its projected size is a
     crude silhouette, but it is free — the numbers are already computed for
     the size test — and all the solver needs is somewhere emptier to aim at.
     When the anatomy fills the frame every cell is inked, the term goes flat
     and placement falls back to shortest-leader, which is the right answer
     there anyway. */
  const inkCap = Math.max(w, h) * 0.42;
  for (const c of cands) {
    const rr = Math.min(c.px, inkCap) / CELL;
    const cx = c.sx / CELL, cy = c.sy / CELL, r2 = rr * rr;
    const a = Math.max(0, Math.floor(cx - rr)), b = Math.min(gw - 1, Math.ceil(cx + rr));
    const d0 = Math.max(0, Math.floor(cy - rr)), d1 = Math.min(gh - 1, Math.ceil(cy + rr));
    for (let y = d0; y <= d1; y++) {
      const dy = y - cy, row = y * gw;
      for (let x = a; x <= b; x++) { const dx = x - cx; if (dx * dx + dy * dy <= r2) grid[row + x] |= INK; }
    }
  }

  /* Every anchor is marked before anything is placed, so the very first label
     already knows which side of its structure the other names are coming
     from. Without this the first few get the pick of the plate and everything
     after them has to squeeze in around choices made blind. */
  for (const c of cands) {
    const r = 30 / CELL, ax = c.sx / CELL, ay = c.sy / CELL, r2 = r * r;
    const a = Math.max(0, Math.floor(ax - r)), b = Math.min(gw - 1, Math.ceil(ax + r));
    const d0 = Math.max(0, Math.floor(ay - r)), d1 = Math.min(gh - 1, Math.ceil(ay + r));
    for (let y = d0; y <= d1; y++) {
      const dy = y - ay, row = y * gw;
      for (let x = a; x <= b; x++) { const dx = x - ax; if (dx * dx + dy * dy <= r2) grid[row + x] |= ANCHOR; }
    }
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

  // measure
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
  }

  /* A plate only holds so many names before it stops being readable, however
     much empty background there is. */
  const cap = Math.max(8, Math.min(46, Math.round(w * h / 34000)));

  const PAD = 3;
  const placed = [];
  let used = 0;
  for (const c of drawable) {
    if (used >= cap) break;
    const forced = state.selected === c.unit || state.hovered === c.unit;
    const lw = c.lw, lh = c.lh;
    const halfH = lh / 2;
    let best = null, bestCost = Infinity;

    const tryAt = (bx, by, dist, discount) => {
      bx = Math.max(4, Math.min(w - lw - 4, bx));
      by = Math.max(34, Math.min(h - lh - 4, by));
      const busy = scanRect(bx - PAD, by - PAD, bx + lw + PAD, by + lh + PAD);
      if (busy < 0) return;
      const ink = _ink;
      // leader leaves the text edge nearest the structure
      const ex = c.sx < bx + lw / 2 ? bx - 2 : bx + lw + 2;
      const ey = by + lh - 4;
      const cross = scanLine(ex, ey, c.sx, c.sy);
      /* Sitting on the specimen costs about a hundred pixels of leader. Any
         more and deep structures went hunting for clear background right
         across the plate, trailing a rail behind them; any less and the names
         pile onto the brightest part of the figure. A crowded neighbourhood
         costs about twice that again, which is what buys a name the trip
         across to the open side of its own structure rather than wedging it
         into the busy side. */
      const cost = (dist * 0.85 + ink * 115 + busy * 260 + cross * 900) * discount;
      if (cost < bestCost) { bestCost = cost; best = { bx, by, ex, ey }; }
    };

    /* Holding still is worth a lot: a solver that re-derives the best answer
       every frame produces a field of names that twitch as the view turns. */
    if (c.unit._box) {
      const b = c.unit._box;
      const d = Math.hypot(b.bx + lw / 2 - c.sx, b.by + halfH - c.sy);
      if (d < 460) tryAt(b.bx, b.by, d, 0.45);
    }

    const DIRS = [0, -22, 22, -45, 45, -70, 70, -100, 100, -135, 135, 180];
    const RINGS = [22, 40, 64, 96, 140, 200, 280, 380];
    for (const ring of RINGS) {
      for (const deg of DIRS) {
        const a = deg * Math.PI / 180;
        const cs = Math.cos(a), sn = Math.sin(a);
        const px2 = c.sx + ring * cs, py2 = c.sy + ring * sn;
        const bias = Math.max(-1, Math.min(1, cs * 1.7));
        tryAt(px2 - lw * (0.5 - 0.5 * bias), py2 - halfH, ring, 1);
      }
      // a close ring that already reads clearly is not worth beating
      if (best && bestCost < ring * 0.8) break;
    }
    if (!best) continue;

    markRect(best.bx - PAD, best.by - PAD, best.bx + lw + PAD, best.by + lh + PAD, TAKEN);
    c.unit._box = { bx: best.bx, by: best.by };
    c.place = best; c.forced = forced;
    placed.push(c);
    used++;
  }

  for (const c of placed) {
    const el = c.el, p = c.place;
    c.unit._placedNow = true;
    seen.add(c.unit.node.id);

    let op = c.forced ? 1 : Math.max(0.5, Math.min(0.95, 0.42 + c.px / 120));
    /* Clear the neighbourhood of whatever is being looked at. The falloff
       reaches zero well before the radius — a gentle ramp only dimmed the
       competition to about half, which was not enough to notice. */
    if (focus && !c.forced) {
      const R = state.labelFocus;
      const d = Math.hypot(c.sx - focus.x, c.sy - focus.y);
      if (d < R) {
        const t = Math.max(0, (d - R * 0.32)) / (R * 0.68);
        op *= t * t * (3 - 2 * t);
      }
    }

    const fresh = el._sx === undefined || el.style.display === 'none';
    const ease = fresh ? 1 : (Math.hypot(p.bx - el._sx, p.by - el._sy) > 140 ? 1 : 0.45);
    el._sx = fresh ? p.bx : el._sx + (p.bx - el._sx) * ease;
    el._sy = fresh ? p.by : el._sy + (p.by - el._sy) * ease;

    el.style.display = op < 0.04 ? 'none' : 'block';
    el.style.textAlign = 'left';
    el.style.width = 'auto';
    el.style.transform = `translate(${el._sx.toFixed(1)}px, ${el._sy.toFixed(1)}px)`;
    el.style.opacity = op.toFixed(2);
    el.classList.toggle('is-sel', state.selected === c.unit);
    if (op < 0.04) continue;

    /* Leader: out of the edge of the text facing the structure, a short
       shoulder, then a straight run to the surface point. Close enough and it
       is left off entirely — a name sitting on its own structure needs no
       line, only the dot that makes it clickable. */
    const left = c.sx < el._sx + c.lw / 2;
    const ex = left ? el._sx - 2 : el._sx + c.lw + 2;
    const ey = el._sy + c.lh - 4;
    const gap = Math.hypot(c.sx - ex, c.sy - ey);
    const shoulder = gap < 26 ? ex : ex + Math.sign(c.sx - ex) * Math.min(12, Math.abs(c.sx - ex));
    leadPool.leader(gap < 16 ? shoulder : ex, ey, shoulder, c.sx, c.sy, c.forced, op);
    leaderHits.push({ unit: c.unit, tx: ex, ty: ey, sx: shoulder, ax: c.sx, ay: c.sy });
  }
  leadPool.flush();

  for (const [id, el] of labelEls) if (!seen.has(id)) el.style.display = 'none';
  for (const c of cands) c.unit._placed = c.unit._placedNow;
  rulerLayer.innerHTML = rulers.svg;

}

/* One scratch grid, reused. Allocating a fresh typed array per frame at this
   size is the kind of garbage that shows up as a stutter every few seconds. */
let GRIDBUF = null;
function labelGrid(n) {
  if (!GRIDBUF || GRIDBUF.length < n) GRIDBUF = new Uint8Array(n);
  else GRIDBUF.fill(0, 0, n);
  return GRIDBUF;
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
    if (i >= 0) { hits.push({ n, score: i + (n.name.toLowerCase().startsWith(q) ? -20 : 0) + n.depth * 0.4 }); continue; }
    /* Eponyms and lay names (Broca, Wernicke, blue spot) live in the plate text
       rather than the structure's own name. Rank them after every name match. */
    const j = q.length > 2 ? [n.fn, n.loc, n.clin].findIndex(t => t && t.toLowerCase().includes(q)) : -1;
    if (j >= 0) hits.push({ n, score: 1000 + j * 100 + n.depth * 0.4 });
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
    state.ventricles = false; state.vessels = false; state.rulers = true;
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
  $('#vessel-btn').onclick = () => { state.vessels = !state.vessels; syncToggles(); recomputeUnits(); applySpread(true); };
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
    if (!hidden) {
      renderIndex();
      if (matchMedia('(max-width:820px)').matches) document.body.classList.add('is-controls-hidden');
    }
    $('#panel-toggle').setAttribute('aria-label', hidden ? 'Show index and pathways' : 'Hide index and pathways');
  };
  /* On a phone the rail would cover the specimen, so start with it folded away. */
  if (matchMedia('(max-width:820px)').matches) {
    document.body.classList.add('is-controls-hidden');
    $('#controls-toggle').setAttribute('aria-label', 'Show controls');
  }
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
  $('#vessel-btn').classList.toggle('is-on', state.vessels);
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
/* Rolling cost of the work this frame actually does, in milliseconds, kept
   separate from wall-clock frame rate — a browser tab that is not being
   composited still runs the loop, just slowly, and the number that matters
   when tuning is how long the work takes, not how often it is asked for. */
const COST = { render: 0, labels: 0 };
function tick() {
  requestAnimationFrame(tick);
  frame++;
  const _a = performance.now();
  const now = _a;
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
  const _b = performance.now();
  // labels ease into place, so they can be laid out on alternate frames
  if (frame % 2 === 0) updateLabels(W, H);
  const _c = performance.now();
  COST.render += (_b - _a - COST.render) * 0.1;
  COST.labels += (_c - _b - COST.labels) * 0.1;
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
  window.__atlas = { state, get units(){return units;}, allMeshes, byId, refreshHighlights, camera, cam, pointerPx, leaderHits, relations, COST };
  const st = Geometry.stats();
  console.log(`atlas built in ${(performance.now() - t0).toFixed(0)} ms · ${allMeshes.length} meshes · ` +
              `${st.tris.toLocaleString()} tris`, `${st.derived} derived meshes`);
}

if (document.readyState === 'complete') setTimeout(boot, 20);
else addEventListener('load', () => setTimeout(boot, 20));

})();
