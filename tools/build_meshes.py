#!/usr/bin/env python3
"""
Offline mesh preprocessing for The Sectioned Brain.

Reads the BrainGlobe `allen_human_500um` atlas (marching-cubes meshes of a
500 um segmented volume, Ding et al. 2016) and produces a single compact
payload the web app can load without any decoder dependency.

Per structure:
    load OBJ  ->  reorient to the app frame  ->  split into hemispheres
    ->  Taubin smooth (volume-preserving; removes voxel stairstep)
    ->  quadric edge-collapse decimate (preserves silhouette)
    ->  bake ambient occlusion into a per-vertex byte
    ->  quantise and pack

Smoothing runs BEFORE decimation on purpose: decimating first bakes the
staircase into fewer, larger, more visible facets.

Normals are not stored — the app recomputes smooth vertex normals after load,
which is what keeps decimated geometry from reading as low-poly.

    python3 tools/build_meshes.py /path/to/allen_human_500um_v1.0
"""

import base64, json, os, sys, math
import numpy as np
import open3d as o3d

# ── which structures become geometry ──────────────────────────────────────
# Pure aggregates are left out: the app renders coarse levels by grouping a
# parent's children, so an "isocortex" mesh would only duplicate its parts.
SKIP = {
    'root', 'NT', 'Br', 'F', 'FGM', 'Tel', 'Cx', 'ACx', 'PACx', 'PPCx', 'PalCx',
    'CN', 'BN', 'STR', 'Die', 'FV', 'FSS', 'CeG',
    'FroL', 'ParL', 'TemL', 'OccL', 'LimL', 'InL',
    'M', 'MGM', 'MWM', 'MV', 'H', 'HGM', 'Met', 'CB', 'CBC', 'CBH', 'HWM', 'HV',
}

# structures whose children tile them but which are still wanted as an
# envelope at coarser detail levels
TAUBIN_ITERS = 18
AO_RAYS      = 24
AO_RADIUS    = 14.0     # mm — contact shadow reach
MIN_TRIS, MAX_TRIS = 1800, 6000
TRI_PER_MM2 = 0.62

QUANT = 16.0            # position units per mm  (0.0625 mm resolution)

# ── derived parcellations ─────────────────────────────────────────────────
# The 500 um segmentation resolves the thalamus, the hypothalamus, the
# amygdala and the deep cerebellar nuclei as single solids. Their internal
# nuclei are what a neurosurgical trainee actually needs, and drawing them as
# free-floating ellipsoids beside the parent — which is what this atlas did
# before — is both ugly and misleading: the parts did not add up to the whole,
# so raising the detail level replaced a real structure with a scattering of
# beans.
#
# Instead each parent's own measured volume is divided up. Seeds are placed in
# the parent's own normalised frame and the volume is split by a weighted
# (power) Voronoi diagram, so every voxel of the real structure belongs to
# exactly one nucleus and the pieces reassemble into the measured envelope.
# The boundaries are schematic — a power diagram is not a cytoarchitectonic
# border — but the envelope, the volume and the topological order of the
# nuclei are all real, and the app labels these as derived rather than
# measured.
#
# Seed coordinates are fractions of the parent's per-side bounding box:
#     u  0 = medial (third ventricle / midline)   1 = lateral
#     v  0 = inferior                             1 = superior
#     w  0 = posterior                            1 = anterior
# Topology after Netter's Atlas of Neuroscience 4e:
#   3.19 Thalamic nuclei · 16.2–16.3 Hypothalamus · 4.4 Cerebellum internal
#   features · 16.10 Amygdala.
PARCELS = {
    'THM': dict(voxel=0.30, seeds=[
        # key                 u     v     w    weight
        ('@th-anterior',    0.38, 0.78, 0.90, 1.05),   # anterior nuclear group
        ('@th-md',          0.20, 0.60, 0.55, 1.95),   # medial cell mass
        ('@th-va-vl',       0.63, 0.52, 0.76, 1.55),   # ventral tier, anterior
        ('@th-vpl',         0.68, 0.42, 0.44, 1.65),
        ('@th-vpm',         0.46, 0.40, 0.34, 1.05),
        ('@th-pulvinar',    0.52, 0.58, 0.13, 2.45),   # the big posterior mass
        ('@th-lgn',         0.86, 0.12, 0.22, 0.90),
        ('@th-mgn',         0.58, 0.13, 0.12, 0.80),
        ('@th-cm',          0.42, 0.50, 0.45, 0.70),   # intralaminar
    ], shell=('@th-reticular', 0.95, 0.60)),           # outer lateral lamina
    'HTH': dict(voxel=0.22, seeds=[
        ('@hy-preoptic',    0.30, 0.60, 0.92, 1.00),
        ('@hy-scn',         0.16, 0.16, 0.78, 0.45),
        ('@hy-pvn',         0.22, 0.82, 0.62, 0.70),
        ('@hy-son',         0.55, 0.20, 0.72, 0.55),
        ('@hy-vmh',         0.30, 0.42, 0.42, 0.80),
        ('@hy-lha',         0.84, 0.55, 0.50, 1.60),
        ('@hy-arcuate',     0.10, 0.06, 0.42, 0.75),
        ('@hy-mammillary',  0.28, 0.12, 0.05, 1.25),
        ('@hy-posterior',   0.34, 0.64, 0.20, 1.00),
    ]),
    'AMY': dict(voxel=0.26, seeds=[
        ('@amy-bl',         0.68, 0.42, 0.45, 1.70),   # basolateral group
        ('@amy-ce',         0.42, 0.78, 0.42, 0.85),   # central nucleus
        ('@amy-cm',         0.20, 0.40, 0.55, 1.10),   # corticomedial group
    ]),
    'CbDN': dict(voxel=0.24, seeds=[
        ('@cb-dentate',     0.80, 0.50, 0.45, 1.90),
        ('@cb-interposed',  0.42, 0.48, 0.55, 0.85),
        ('@cb-fastigial',   0.12, 0.55, 0.55, 0.75),
    ]),
}


def load_tree(root):
    st = json.load(open(os.path.join(root, 'structures.json')))
    by_id = {s['id']: s for s in st}
    for s in st:
        s['children'] = []
    for s in st:
        p = s['structure_id_path']
        if len(p) > 1 and p[-2] in by_id:
            by_id[p[-2]]['children'].append(s['id'])
    return st, by_id


def read_obj(path, x_mid):
    """Vertices in atlas 'asr' micrometres -> app frame millimetres.

    Atlas axis order is (Anterior->posterior, Superior->inferior,
    Right->left). The app frame is right-handed with +y superior and
    +z anterior, which places +x on the anatomical LEFT. x is centred on the
    midline here so the hemisphere split below can use the sign of x.
    """
    m = o3d.io.read_triangle_mesh(path)
    v = np.asarray(m.vertices)
    out = np.empty_like(v)
    out[:, 0] = v[:, 2] / 1000.0 - x_mid   # left
    out[:, 1] = -v[:, 1] / 1000.0          # superior
    out[:, 2] = -v[:, 0] / 1000.0          # anterior
    m.vertices = o3d.utility.Vector3dVector(out)
    return m


# Paired structures whose two halves touch across the midline in a 500 um
# segmentation, so connected-component clustering cannot separate them. These
# get cut on the x=0 plane instead. Genuinely unpaired midline structures
# (brainstem, vermis, third/fourth ventricle, hypothalamus, colliculi) are
# deliberately absent — splitting those would be anatomically false.
PAIRED = {'SFG', 'Cun', 'LiG', 'PrCun', 'ReG', 'RoG', 'PaCG', 'PCLr', 'PCLc',
          'FP', 'CgG', 'CgGr', 'CgGc', 'SCG', 'LV', 'aLV', 'FWM'}


def split_plane(mesh, axis=0, at=0.0):
    """Cut exactly on the plane, splitting the triangles that straddle it.

    Assigning whole triangles by the sign of their centroid is quicker but
    leaves a ragged, self-intersecting boundary that no planar triangulation
    can cap — which is what produced the starburst across the cut faces. Doing
    it properly puts every boundary vertex exactly on the plane, so the hole is
    the true cross-section outline and fills cleanly."""
    V = np.asarray(mesh.vertices)
    T = np.asarray(mesh.triangles)
    verts = [tuple(v) for v in V]
    out = {1: [], -1: []}
    cache = {}

    def crossing(i, j):
        key = (i, j) if i < j else (j, i)
        if key in cache:
            return cache[key]
        a, b = V[i], V[j]
        t = (at - a[axis]) / (b[axis] - a[axis])
        p = a + (b - a) * t
        p[axis] = at
        verts.append(tuple(p))
        cache[key] = len(verts) - 1
        return cache[key]

    for tri in T:
        d = [V[k][axis] - at for k in tri]
        if all(x >= 0 for x in d):
            out[1].append(list(tri)); continue
        if all(x <= 0 for x in d):
            out[-1].append(list(tri)); continue
        for side in (1, -1):
            poly = []
            for a, b in ((tri[0], tri[1]), (tri[1], tri[2]), (tri[2], tri[0])):
                da, db = V[a][axis] - at, V[b][axis] - at
                if da * side >= 0:
                    poly.append(a)
                if (da > 0) != (db > 0) and da != 0 and db != 0:
                    poly.append(crossing(a, b))
            for k in range(1, len(poly) - 1):        # fan; poly is convex here
                out[side].append([poly[0], poly[k], poly[k + 1]])

    if len(out[1]) < 8 or len(out[-1]) < 8:
        return [(0, mesh)]
    VV = o3d.utility.Vector3dVector(np.asarray(verts))
    res = []
    for side in (1, -1):
        sub = o3d.geometry.TriangleMesh(VV, o3d.utility.Vector3iVector(np.asarray(out[side], dtype=np.int32)))
        sub.remove_unreferenced_vertices()
        res.append((side, sub))
    return res


def split_sides(mesh):
    """Bilateral structures arrive as one mesh; separate them by connected
    component so hemisphere isolation and separation work per side."""
    labels, counts, _ = mesh.cluster_connected_triangles()
    labels = np.asarray(labels)
    counts = np.asarray(counts)
    tris = np.asarray(mesh.triangles)
    verts = np.asarray(mesh.vertices)
    if len(counts) < 2:
        return [(0, mesh)]

    # component centroid x decides the side; drop specks
    keep = np.where(counts > max(12, 0.004 * counts.sum()))[0]
    left, right, mid = [], [], []
    for c in keep:
        sel = tris[labels == c]
        cx = verts[sel.reshape(-1)][:, 0]
        span_lo, span_hi = cx.min(), cx.max()
        if span_lo < -1.5 and span_hi > 1.5:
            mid.append(c)                     # crosses the midline
        elif cx.mean() > 0:
            left.append(c)
        else:
            right.append(c)

    if mid or not left or not right:
        return [(0, mesh)]

    def build(comps):
        sel = np.isin(labels, comps)
        sub = o3d.geometry.TriangleMesh(
            o3d.utility.Vector3dVector(verts),
            o3d.utility.Vector3iVector(tris[sel]))
        sub.remove_unreferenced_vertices()
        return sub
    return [(1, build(left)), (-1, build(right))]


def _boundary_loops(tris):
    """Directed boundary loops, walked edge by edge.

    Tracking visited *vertices* rather than edges lets a walk wander from one
    loop into another wherever they touch, which merged every hole in a
    structure into a single enormous ring."""
    from collections import defaultdict
    cnt, directed = defaultdict(int), {}
    for t in tris:
        for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
            k = (a, b) if a < b else (b, a)
            cnt[k] += 1
            directed[k] = (a, b)

    out = defaultdict(list)
    for k, n in cnt.items():
        if n == 1:
            a, b = directed[k]
            out[a].append(b)

    loops, used = [], set()
    for start in list(out):
        for first in list(out[start]):
            if (start, first) in used:
                continue
            loop, cur, nxt, closed = [start], start, first, False
            while True:
                used.add((cur, nxt))
                if nxt == start:
                    closed = True
                    break
                loop.append(nxt)
                nxts = [v for v in out.get(nxt, []) if (nxt, v) not in used]
                if not nxts:
                    break
                cur, nxt = nxt, nxts[0]
                if len(loop) > 200000:
                    break
            if closed and len(loop) >= 3:
                loops.append(loop)
    return loops


def _ear_clip(pts):
    """Triangulate a simple polygon given as 2D points.

    A fan from the centroid is only correct for a star-shaped polygon; a cut
    face through a gyrus is a long, curved, non-convex ribbon, and the fan
    showed up as triangles radiating from one visible point."""
    n = len(pts)
    idx = list(range(n))
    area = sum(pts[i][0] * pts[(i + 1) % n][1] - pts[(i + 1) % n][0] * pts[i][1] for i in range(n))
    if area < 0:
        idx.reverse()

    def inside(p, a, b, c):
        # strictly inside: a point sitting on an edge must not veto the ear,
        # or a loop with collinear or repeated corners never yields one
        e = 1e-9
        d1 = (p[0] - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (p[1] - b[1])
        d2 = (p[0] - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (p[1] - c[1])
        d3 = (p[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (p[1] - a[1])
        return (d1 > e and d2 > e and d3 > e) or (d1 < -e and d2 < -e and d3 < -e)

    tris, guard = [], 0
    while len(idx) > 3 and guard <= 3 * n:
        guard += 1
        for k in range(len(idx)):
            i0, i1, i2 = idx[k - 1], idx[k], idx[(k + 1) % len(idx)]
            a, b, c = pts[i0], pts[i1], pts[i2]
            if (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) <= 0:
                continue                                  # reflex corner
            if any(inside(pts[j], a, b, c) for j in idx if j not in (i0, i1, i2)):
                continue                                  # not an ear
            tris.append((i0, i1, i2))
            idx.pop(k)
            guard = 0
            break
        else:
            break
    if len(idx) == 3:
        tris.append((idx[0], idx[1], idx[2]))
    return tris


def close_holes(mesh):
    """Fill every boundary loop so the mesh is closed.

    Stencil-buffer cross-section caps count front against back faces along the
    view ray, so an open mesh caps as a hollow shell. Plane-split structures
    arrive with a hole at x=0, and decimation occasionally opens others."""
    tris = np.asarray(mesh.triangles)
    if len(tris) == 0:
        return mesh
    verts = np.asarray(mesh.vertices)
    loops = _boundary_loops(tris)
    if not loops:
        return mesh

    centre = verts.mean(axis=0)
    new_t = list(tris)
    verts_ext = list(verts)
    for loop in loops:
        P = verts[loop]
        # best-fit plane by Newell's method, then triangulate in it
        nrm = np.zeros(3)
        for i in range(len(P)):
            a, b = P[i], P[(i + 1) % len(P)]
            nrm += np.cross(a, b)
        ln = np.linalg.norm(nrm)
        drop = int(np.argmax(np.abs(nrm))) if ln > 1e-9 else int(np.argmax(P.ptp(axis=0)))
        keep = [i for i in range(3) if i != drop]
        # clipping can leave coincident corners; they stall the ear search
        ring, pts2 = [], []
        for i, p in enumerate(P):
            q = (p[keep[0]], p[keep[1]])
            if pts2 and abs(q[0] - pts2[-1][0]) < 1e-7 and abs(q[1] - pts2[-1][1]) < 1e-7:
                continue
            ring.append(loop[i]); pts2.append(q)
        if len(ring) < 3:
            continue

        flat = _ear_clip(pts2)
        if len(flat) < len(ring) - 2:
            # incomplete: fall back to a fan, which is safe here because these
            # loops are small and exactly planar — it was only ever the huge
            # merged rings that fanned into a visible starburst
            if len(ring) > 80:
                continue
            ctr = P.mean(axis=0)
            ci = len(verts_ext)
            verts_ext.append(ctr)
            outward0 = ctr - centre
            for i in range(len(ring)):
                a, b = ring[i], ring[(i + 1) % len(ring)]
                fn = np.cross(verts[b] - verts[a], ctr - verts[a])
                new_t.append([a, b, ci] if fn.dot(outward0) >= 0 else [b, a, ci])
            continue
        loop = ring
        outward = P.mean(axis=0) - centre
        for (i0, i1, i2) in flat:
            a, b, c = loop[i0], loop[i1], loop[i2]
            fn = np.cross(verts[b] - verts[a], verts[c] - verts[a])
            new_t.append([a, b, c] if fn.dot(outward) >= 0 else [a, c, b])

    return o3d.geometry.TriangleMesh(
        o3d.utility.Vector3dVector(np.asarray(verts_ext)),
        o3d.utility.Vector3iVector(np.asarray(new_t, dtype=np.int32)))


def clean(mesh):
    mesh.remove_duplicated_vertices()
    mesh.remove_duplicated_triangles()
    mesh.remove_degenerate_triangles()
    mesh.remove_non_manifold_edges()
    mesh.remove_unreferenced_vertices()
    return mesh


def process(mesh, fill=True):
    clean(mesh)
    if len(mesh.triangles) < 8:
        return None
    mesh = mesh.filter_smooth_taubin(number_of_iterations=TAUBIN_ITERS)
    clean(mesh)
    area = mesh.get_surface_area()
    target = int(min(MAX_TRIS, max(MIN_TRIS, area * TRI_PER_MM2)))
    if len(mesh.triangles) > target:
        mesh = mesh.simplify_quadric_decimation(target_number_of_triangles=target)
    clean(mesh)
    # a light second pass takes the edge off decimation creases
    mesh = mesh.filter_smooth_taubin(number_of_iterations=9)
    clean(mesh)
    if fill:
        mesh = close_holes(mesh)
        clean(mesh)
    mesh.compute_vertex_normals()
    return mesh if len(mesh.triangles) >= 8 else None


def _signed_volume(V, T):
    a, b, c = V[T[:, 0]], V[T[:, 1]], V[T[:, 2]]
    return float(np.einsum('ij,ij->i', a, np.cross(b, c)).sum() / 6.0)


def parcellate(mesh, side, spec):
    """Divide one already-processed structure into its named nuclei.

    The parent is voxelised from its own signed distance field, every interior
    voxel is claimed by the nearest seed under a power metric (squared
    distance less the seed's weight, which is what lets a big nucleus such as
    the pulvinar hold a big share without being placed off-centre), and each
    claim is surfaced with marching cubes.

    Adjacent pieces share the boundary voxel and so interpenetrate by half a
    voxel after smoothing. That is deliberate: a gap between two nuclei would
    show as a black seam, an overlap shows as nothing at all.
    """
    from skimage.measure import marching_cubes
    from scipy.ndimage import distance_transform_edt, binary_closing, binary_opening

    V = np.asarray(mesh.vertices)
    b0, b1 = V.min(axis=0), V.max(axis=0)
    ext = np.maximum(b1 - b0, 1e-3)
    voxel = spec.get('voxel', 0.3)
    lo = b0 - voxel * 2
    dims = np.maximum(np.ceil((b1 + voxel * 2 - lo) / voxel).astype(int) + 1, 5)

    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(o3d.t.geometry.TriangleMesh.from_legacy(mesh))
    axes = [lo[i] + np.arange(dims[i]) * voxel for i in range(3)]
    P = np.stack(np.meshgrid(*axes, indexing='ij'), axis=-1).astype(np.float32)
    sd = scene.compute_signed_distance(
        o3d.core.Tensor(P.reshape(-1, 3), dtype=o3d.core.Dtype.Float32)).numpy().reshape(dims)
    inside = sd < 0
    if inside.sum() < 200:
        return {}

    # Medial edge of this side's box. +x is anatomical left, so a left-hand
    # piece runs medial->lateral with increasing x and a right-hand piece the
    # other way. A structure the 500 um segmentation could not separate across
    # the midline — the hypothalamus, and the two thalami where the
    # interthalamic adhesion joins them — arrives as one piece straddling x=0,
    # and its nuclei are paired: seed both sides and let them share a label.
    half = max(abs(float(b0[0])), abs(float(b1[0])), 1e-3)

    def seed_xyz(u, v, w):
        y, z = b0[1] + v * ext[1], b0[2] + w * ext[2]
        if side > 0:
            return [np.array([b0[0] + u * ext[0], y, z], np.float32)]
        if side < 0:
            return [np.array([b1[0] - u * ext[0], y, z], np.float32)]
        return [np.array([u * half, y, z], np.float32),
                np.array([-u * half, y, z], np.float32)]

    pts = P[inside]
    best = np.full(len(pts), 0, np.int16)
    bestd = np.full(len(pts), np.inf, np.float32)
    for i, (_key, u, v, w, wt) in enumerate(spec['seeds']):
        for s in seed_xyz(u, v, w):
            d = ((pts - s) ** 2).sum(axis=1) - wt * wt
            m = d < bestd
            bestd[m] = d[m]
            best[m] = i

    lab = np.full(dims, -1, np.int16)
    lab[inside] = best
    keys = [s[0] for s in spec['seeds']]

    # a shell nucleus is a rind, not a blob — no seed can describe it. The
    # thalamic reticular nucleus is exactly this: a thin lamina wrapped around
    # the lateral face, between the thalamus proper and the internal capsule.
    if spec.get('shell'):
        skey, thick, from_u = spec['shell']
        depth = distance_transform_edt(inside, sampling=voxel)
        if side > 0:   rel = (P[..., 0] - b0[0]) / ext[0]
        elif side < 0: rel = (b1[0] - P[..., 0]) / ext[0]
        else:          rel = np.abs(P[..., 0]) / half
        rind = inside & (depth < thick) & (rel > from_u)
        lab[rind] = len(keys)
        keys.append(skey)

    out = {}
    for i, key in enumerate(keys):
        vol = (lab == i)
        if vol.sum() < 25:
            continue
        # A power-diagram cell can end up with a one-voxel neck or a stray
        # corner-touching pair, and marching cubes turns those into
        # non-manifold edges that the manifold cleanup then deletes — leaving a
        # visible hole in the nucleus. Rounding the mask off first is cheaper
        # and more reliable than trying to repair the surface afterwards.
        ball = np.ones((3, 3, 3), bool)
        vol = binary_closing(vol, ball, iterations=1)
        vol = binary_opening(vol, ball, iterations=1)
        if vol.sum() < 25:
            continue
        try:
            verts, faces, _n, _v = marching_cubes(
                np.pad(vol.astype(np.float32), 1), level=0.5)
        except (ValueError, RuntimeError):
            continue
        verts = (verts - 1.0) * voxel + lo
        if _signed_volume(verts, faces) < 0:
            faces = faces[:, ::-1]
        m = o3d.geometry.TriangleMesh(o3d.utility.Vector3dVector(verts),
                                      o3d.utility.Vector3iVector(faces.astype(np.int32)))
        # marching cubes on a Voronoi cell can leave a few stray voxels behind
        idx, cnt, _ = m.cluster_connected_triangles()
        idx = np.asarray(idx); cnt = np.asarray(cnt)
        if len(cnt) > 1:
            m.remove_triangles_by_mask(cnt[idx] < cnt.max() * 0.15)
            m.remove_unreferenced_vertices()
        m = process(m)
        if m is not None:
            out[key] = m
    return out


def hemisphere_dirs(n):
    """Low-discrepancy directions on the +z hemisphere (cosine weighted)."""
    out = []
    ga = math.pi * (3 - math.sqrt(5))
    for i in range(n):
        z = math.sqrt((i + 0.5) / n)
        r = math.sqrt(max(0.0, 1 - z * z))
        a = i * ga
        out.append((r * math.cos(a), r * math.sin(a), z))
    return np.array(out, dtype=np.float32)


def bake_ao(meshes, scene):
    """Vertex ambient occlusion against every other structure as well as the
    structure itself, so sulci, fissures and contact seams all darken.
    Textbook plates lean on exactly this cue to read depth."""
    dirs = hemisphere_dirs(AO_RAYS)
    out = {}
    for key, m in meshes.items():
        P = np.asarray(m.vertices, dtype=np.float32)
        N = np.asarray(m.vertex_normals, dtype=np.float32)
        # orthonormal basis per vertex, z aligned to the normal
        up = np.tile(np.array([0, 0, 1], np.float32), (len(N), 1))
        flip = np.abs(N[:, 2]) > 0.9
        up[flip] = np.array([1, 0, 0], np.float32)
        t1 = np.cross(up, N); t1 /= (np.linalg.norm(t1, axis=1, keepdims=True) + 1e-9)
        t2 = np.cross(N, t1)

        origins = P + N * 0.18
        occl = np.zeros(len(P), dtype=np.float32)
        CHUNK = 60000
        for d in dirs:
            ray_d = t1 * d[0] + t2 * d[1] + N * d[2]
            rays = np.concatenate([origins, ray_d], axis=1).astype(np.float32)
            for a in range(0, len(rays), CHUNK):
                res = scene.cast_rays(o3d.core.Tensor(rays[a:a + CHUNK],
                                                      dtype=o3d.core.Dtype.Float32))
                t = res['t_hit'].numpy()
                occl[a:a + CHUNK] += np.where(t < AO_RADIUS, 1.0 - (t / AO_RADIUS), 0.0)
        ao = 1.0 - (occl / len(dirs))
        # widen the useful range: raw values cluster high
        ao = np.clip((ao - 0.35) / 0.65, 0.0, 1.0) ** 0.85
        out[key] = ao
    return out


def normalise_colour(rgb):
    """Ontology colours are tuned for flat 2D plates and read either muddy or
    blown out once lit. Keep the hue relationships, tighten saturation and
    remap luminance into a band that survives shading."""
    import colorsys
    r, g, b = [c / 255.0 for c in rgb]
    h, l, s = colorsys.rgb_to_hls(r, g, b)
    s = 0.30 + min(s, 0.85) * 0.34
    l = 0.40 + l * 0.28
    r, g, b = colorsys.hls_to_rgb(h, l, s)
    return '#%02X%02X%02X' % (round(r * 255), round(g * 255), round(b * 255))


def main():
    root = sys.argv[1]
    outdir = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'js')
    st, by_id = load_tree(root)
    md = json.load(open(os.path.join(root, 'metadata.json')))
    x_mid = md['shape'][2] * md['resolution'][2] / 2000.0
    print('midline at', x_mid, 'mm along the atlas R->L axis')

    wanted = [s for s in st
              if s['acronym'] not in SKIP
              and os.path.exists(os.path.join(root, 'meshes', f"{s['id']}.obj"))]
    print(f'{len(wanted)} structures selected of {len(st)}')

    # ── pass 1: load, reorient, split, smooth, decimate ───────────────────
    pieces = {}          # (acronym, side) -> mesh
    for i, s in enumerate(wanted):
        raw = read_obj(os.path.join(root, 'meshes', f"{s['id']}.obj"), x_mid)
        parts = split_sides(raw)
        if len(parts) == 1 and s['acronym'] in PAIRED:
            whole = process(raw, fill=False)
            parts = split_plane(whole) if whole is not None else [(0, raw)]
            for side, sub in parts:
                clean(sub)
                sub = close_holes(sub)
                clean(sub)
                sub.compute_vertex_normals()
                if len(sub.triangles) >= 8:
                    pieces[(s['acronym'], side)] = sub
        else:
            for side, sub in parts:
                m = process(sub)
                if m is not None:
                    pieces[(s['acronym'], side)] = m
        print(f"  [{i+1:>3}/{len(wanted)}] {s['acronym']:<7} {s['name'][:44]}", flush=True)

    # ── pass 1b: divide the deep grey masses into their nuclei ────────────
    derived, derived_of = set(), {}
    for acr, spec in PARCELS.items():
        got = 0
        for (a, side) in [k for k in pieces if k[0] == acr]:
            for key, m in parcellate(pieces[(a, side)], side, spec).items():
                derived.add(key)
                derived_of[key] = acr
                if side != 0:
                    pieces[(key, side)] = m
                    got += 1
                    continue
                # a paired nucleus cut out of a midline mass still has to
                # separate as a pair, so cut it on x=0 like any other
                for sd, sub in split_plane(m):
                    clean(sub)
                    sub = close_holes(sub)
                    clean(sub)
                    sub.compute_vertex_normals()
                    if len(sub.triangles) >= 8:
                        pieces[(key, sd)] = sub
                        got += 1
        n_want = len(spec['seeds']) + (1 if spec.get('shell') else 0)
        print(f"  parcellated {acr}: {got} pieces "
              f"({n_want} nuclei x sides)", flush=True)

    # ── recentre on the whole-brain bounding box ──────────────────────────
    allv = np.concatenate([np.asarray(m.vertices) for m in pieces.values()])
    lo, hi = allv.min(axis=0), allv.max(axis=0)
    origin = np.array([0.0, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2])  # keep x symmetric
    # nudge toward the anterior commissure: it sits above the brainstem and
    # a little forward of the bounding-box centre
    origin[1] -= 6.0
    origin[2] -= 4.0
    print('extent mm', np.round(hi - lo, 1), 'origin', np.round(origin, 1))
    for m in pieces.values():
        m.vertices = o3d.utility.Vector3dVector(np.asarray(m.vertices) - origin)
        m.compute_vertex_normals()

    # ── pass 2: bake AO against the assembled specimen ────────────────────
    # one combined occluder: feeding open3d a few hundred separate geometries
    # crashes its BVH builder, and a single buffer is faster to trace anyway
    def occluder(items):
        occ_v, occ_t, base = [], [], 0
        for m in items:
            V = np.asarray(m.vertices, dtype=np.float32)
            T = np.asarray(m.triangles, dtype=np.uint32) + base
            occ_v.append(V); occ_t.append(T); base += len(V)
        sc = o3d.t.geometry.RaycastingScene()
        sc.add_triangles(o3d.core.Tensor(np.concatenate(occ_v), dtype=o3d.core.Dtype.Float32),
                         o3d.core.Tensor(np.concatenate(occ_t), dtype=o3d.core.Dtype.UInt32))
        return sc, len(np.concatenate(occ_t))

    outer = {k: m for k, m in pieces.items() if k[0] not in derived}
    scene, ntri = occluder(outer.values())
    print(f'baking ambient occlusion over {ntri:,} occluder triangles...')
    ao = bake_ao(outer, scene)

    # Nuclei are shaded by each other, not by the structure they fill. Baked
    # against the whole specimen they sit inside the parent envelope and come
    # out uniformly black.
    for acr in PARCELS:
        kids = {k: m for k, m in pieces.items() if derived_of.get(k[0]) == acr}
        if not kids:
            continue
        sub, _ = occluder(kids.values())
        ao.update(bake_ao(kids, sub))

    # ── pack ──────────────────────────────────────────────────────────────
    pos_parts, ao_parts, idx_parts, index = [], [], [], []
    voff = aoff = ioff = 0
    for (acr, side), m in sorted(pieces.items()):
        V = np.asarray(m.vertices, dtype=np.float64)
        T = np.asarray(m.triangles, dtype=np.int64)
        if len(V) >= 65535:
            print(f'  !! {acr} has {len(V)} verts, skipping'); continue
        q = np.round(V * QUANT).astype(np.int16)
        a = np.round(np.clip(ao[(acr, side)], 0, 1) * 255).astype(np.uint8)
        t = T.astype(np.uint16)
        c = V.mean(axis=0)
        index.append({
            'k': acr, 's': side,
            'v': voff, 'n': len(V), 'i': ioff, 'f': len(T),
            'c': [round(float(x), 2) for x in c],
            'lo': [round(float(x), 2) for x in V.min(axis=0)],
            'hi': [round(float(x), 2) for x in V.max(axis=0)],
        })
        pos_parts.append(q.tobytes()); ao_parts.append(a.tobytes()); idx_parts.append(t.tobytes())
        voff += len(V); ioff += len(T) * 3

    pos_b = b''.join(pos_parts)
    ao_b = b''.join(ao_parts)
    ao_b += b'\x00' * (-len(ao_b) % 4)      # keep the index block aligned
    idx_b = b''.join(idx_parts)
    blob = pos_b + ao_b + idx_b
    header = {'quant': QUANT, 'verts': voff, 'tris': ioff // 3,
              'posBytes': len(pos_b), 'aoBytes': len(ao_b), 'idxBytes': len(idx_b)}

    # per-structure ontology metadata the app merges with its own text
    meta = {}
    for s in st:
        meta[s['acronym']] = {
            'name': s['name'],
            'parent': by_id[s['structure_id_path'][-2]]['acronym'] if len(s['structure_id_path']) > 1 else None,
            'color': normalise_colour(s['rgb_triplet']),
            'raw': '#%02X%02X%02X' % tuple(s['rgb_triplet']),
        }

    b64 = base64.b64encode(blob).decode('ascii')
    out = os.path.join(outdir, 'atlas-meshes.js')
    with open(out, 'w') as f:
        f.write('/* Generated by tools/build_meshes.py — do not edit.\n')
        f.write('   Source: BrainGlobe allen_human_500um v1.0 (Ding et al. 2016,\n')
        f.write('   Allen Human Reference Atlas 3D, doi:10.1002/cne.24080).\n')
        f.write(f"   {len(index)} meshes · {header['verts']} verts · {header['tris']} tris */\n")
        f.write('const ATLAS_HEADER = ' + json.dumps(header) + ';\n')
        f.write('const ATLAS_INDEX = ' + json.dumps(index, separators=(',', ':')) + ';\n')
        f.write('const ATLAS_META = ' + json.dumps(meta, separators=(',', ':')) + ';\n')
        f.write('const ATLAS_DERIVED = ' + json.dumps(
            {k: derived_of[k] for k in sorted(derived)}, separators=(',', ':')) + ';\n')
        f.write('const ATLAS_BLOB = "' + b64 + '";\n')

    # Boundary edges are what stencil capping actually cares about: a closed
    # surface gives every camera ray an equal front/back face count. open3d's
    # is_watertight() additionally rejects self-intersection, which Taubin
    # smoothing introduces in tight folds and which does not affect the caps.
    def open_edges(m):
        t = np.asarray(m.triangles)
        e = {}
        for tr in t:
            for a, b in ((tr[0], tr[1]), (tr[1], tr[2]), (tr[2], tr[0])):
                k = (a, b) if a < b else (b, a)
                e[k] = e.get(k, 0) + 1
        return sum(1 for v in e.values() if v == 1)

    leaky = {k: n for (k, sd), m in pieces.items() if (n := open_edges(m))}
    print(f"\nclosed: {len(pieces) - len(leaky)}/{len(pieces)} meshes have no boundary edges"
          + (f"  still open: {sorted(leaky)[:12]}" if leaky else ''))
    print(f"wrote {out}")
    print(f"  {len(index)} meshes · {header['verts']:,} verts · {header['tris']:,} tris")
    print(f"  binary {len(blob)/1e6:.2f} MB · base64 {len(b64)/1e6:.2f} MB")


if __name__ == '__main__':
    main()
