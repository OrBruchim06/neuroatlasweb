# The Sectioned Brain

An interactive 3D brain atlas. Resolve it from four gross divisions down to
130 named structures, pull the whole specimen apart, orbit any single region,
and read a plate for whatever you click — with the region's position measured
off the atlas rather than asserted.

## Running it

Open `atlas.html` directly — the mesh payload is embedded, so there is no
fetch and no server requirement. If you prefer a server:

```bash
python3 neuroatlas/serve.py 8777
```

then visit `http://localhost:8777`.

## Controls

| | |
|---|---|
| **Detail** I–IV | Divisions → lobes → gyri & nuclei → areas & subnuclei |
| **Separation** | Pulls every region off its neighbours; fly into the gap |
| **Zoom** (top right) | Same value the scroll wheel drives |
| **Search** | Finds a structure, flies to it, and isolates it |
| **Isolate** | Shows the selected region alone |
| Selecting | Lights the region with a gold edge and quiets the rest by half |
| **Cortex** | Solid → ghost → hidden, to see what is underneath |
| **Rulers** | The localization dimensions drawn into the plate |
| **Section** | Sagittal, coronal or axial cut, with a position slider and a flip |
| **Triangulation** | Draws the mesh tessellation over whatever the section crosses |
| **Label focus** | Reach inside which competing labels fade away (0 disables) |
| **Touch pads** | On-screen move and turn sticks, rise/descend and zoom |
| **Index / Controls** | Collapse either panel out of the way |

Navigation: drag to orbit around the specimen. **Hold Shift** and move the
mouse to *look* instead — the camera stays where it is and swings its gaze, the
way a head turns, which is what you want after flying somewhere. **WASD** flies
the view through the scene and **Q/E** take it up and down; speed scales with
zoom, so it stays usable inside a fissure. Scroll zooms, right- or middle-drag
pans.

Keys: `←→↑↓` orbit · `+ −` detail · `[ ]` separation · `l` labels · `c` cortex
· `i` isolate · `x` cycle section · `r` reset · `Esc` back out.

## Where the geometry comes from

Three sources, and the card tells you which you are looking at.

**Measured** — 108 structures, 199 meshes. The Allen Human Reference Atlas
(Ding et al. 2016, doi:10.1002/cne.24080), obtained through BrainGlobe's
`allen_human_500um` package. These are marching-cubes reconstructions of a
500 µm segmented volume, so they arrive stair-stepped and far too dense.
`tools/build_meshes.py` runs them through:

1. reorientation from the atlas `asr` frame into the app's `+x` left,
   `+y` superior, `+z` anterior millimetre frame, centred on the midline;
2. hemisphere separation — by connected component where the two halves are
   disjoint, and for paired structures that touch across the midline by an
   exact clip on `x = 0`, splitting the triangles that straddle it so every
   boundary vertex lands precisely on the plane. That clip happens *after*
   smoothing and decimation, since smoothing would otherwise drag the boundary
   off the plane again. Genuinely unpaired midline structures (brainstem,
   vermis, third and fourth ventricles, hypothalamus, colliculi) are
   deliberately left whole;
3. **Taubin** smoothing, which alternates shrink and inflate passes and so
   removes the voxel staircase without the volume loss a plain Laplacian
   causes;
4. **quadric edge-collapse** decimation to a per-structure triangle budget set
   from surface area. Smoothing runs first on purpose — decimating first bakes
   the staircase into fewer, larger, more visible facets;
5. **ambient occlusion baked per vertex**, ray-traced against the whole
   assembled specimen so sulci, fissures and the seams where structures touch
   all darken. Geometry never deforms here, so baking beats runtime SSAO
   outright;
6. quantisation to 16-bit positions and 8-bit occlusion, packed with 16-bit
   indices into one base64 blob (`js/atlas-meshes.js`, ~4.5 MB).

Normals are **not** stored — they are recomputed after load, because decimated
geometry carrying flat normals reads as low-poly however good the shading is.

**Schematic** — 53 structures the 500 µm segmentation cannot resolve:
thalamic and hypothalamic nuclei, the brainstem monoamine nuclei, the
commissures and long tracts, the amygdaloid and deep cerebellar subnuclei.
These are deformed ellipsoids and swept tubes declared in a hand-built frame,
then registered into the measured atlas — each is fitted into the bounding box
of the measured structure that encloses it, or, for the tracts, through a
least-squares similarity fitted across every landmark box in `FRAMES`. They are
approximations of position and extent, marked as such on every card. Do not
measure off them.

**Derived** — 23 nuclei, 43 meshes. The 500 µm segmentation resolves the thalamus, the
hypothalamus, the amygdala and the deep cerebellar nuclei as single solids,
but their internal nuclei are exactly what a trainee needs. Drawing those as
free-floating ellipsoids beside the parent, which is what this atlas did
before, was both ugly and wrong: the parts did not add up to the whole, so
raising the detail level replaced a real structure with a scattering of beans.

Instead each parent's own measured volume is divided up. `PARCELS` in
`tools/build_meshes.py` places seeds in the parent's normalised frame — `u`
medial to lateral, `v` inferior to superior, `w` posterior to anterior — and
the volume is split by a **weighted (power) Voronoi diagram**, so every voxel
of the real structure belongs to exactly one nucleus and the pieces reassemble
into the measured envelope. The weight is what lets a large nucleus such as
the pulvinar hold a large share without being placed off-centre. The thalamic
reticular nucleus is not a blob and cannot be seeded: it is taken as the rind
within 0.95 mm of the lateral surface, which is what it is.

Each cell is closed morphologically before surfacing — a one-voxel neck turns
into a non-manifold edge under marching cubes, the manifold cleanup then
deletes it, and the nucleus ends up with a hole — then marched, Taubin
smoothed, decimated and AO-baked like everything else. Ambient occlusion for
these is baked against their **siblings only**: against the whole specimen
they sit inside the parent envelope and come out uniformly black.

So the envelope, the volume and the topological order of the nuclei are
measured; the boundary between one nucleus and the next is schematic. A power
diagram is not a cytoarchitectonic border. The card says so.

Seed topology follows Netter's *Atlas of Neuroscience* 4e — 3.19 thalamic
nuclei, 16.2–16.3 hypothalamus, 4.4 cerebellum internal features.

## Vasculature

A third overlay root beside the ventricles, off by default, toggled by
**Vessels**. Both circulations of the circle of Willis (ICA, MCA with its
lenticulostriate perforators, ACA, ACoA, PCoA, anterior choroidal; vertebral,
PICA, basilar, AICA, SCA, PCA) and the dural sinuses and deep veins (superior
and inferior sagittal, straight, transverse, sigmoid, confluence, vein of
Galen, internal cerebral veins, basal vein of Rosenthal).

These are schematic solids, but they are not free-hand. Each centreline was
laid on a surface **measured off this specimen**: the basilar 2 mm proud of
the ventral pons at `x = 0` (whose surface runs `z = +1.3` at `y = -46` rising
to `z = +6.9` at `y = -28`), the middle cerebral over the insula (whose
lateral face reaches `x = 45` between `z = 10` and `z = 30`), the superior
sagittal sinus 3 mm above the superior midline envelope (`y = +79` at `z = 0`
falling to `y = +29` at `z = -78`), the transverse sinuses along the
cerebrum–cerebellum junction. Calibre follows adult means. Anatomy after
Netter 7.5–7.12 (arterial) and 7.27–7.29 (venous).

What it is not is anyone's angiogram. Branch points, calibre and the
completeness of the circle vary enormously between people, and roughly half of
circles of Willis are incomplete.

Vessels do **not** move with the separation slider. Their whole use is as a
fixed frame of reference: a nucleus 8 mm from the basilar is only 8 mm from
the basilar if the basilar has not moved too.

## How it is shaded

Not a render — a plate. Anatomical illustration gets its look from flat,
mostly-diffuse shading over saturated per-structure colour, heavy soft
occlusion in the crevices, and a darkened contour where a form turns away.
So the fragment shader has no specular term and no bright rim: a camera-locked
ramp on the view-space normal (a matcap evaluated arithmetically instead of
sampled from a texture), gently stepped the way flat colour separations step,
multiplied by the baked occlusion, with a Fresnel term that *darkens* toward
the silhouette to stand in for the ink line.

The forebrain white matter is deliberately a muted taupe rather than the
near-white of a fresh specimen. It is not a thin section here but a solid
volume filling almost the whole hemisphere — it sits only 5–9 mm inside the
cortical envelope, which is the thickness of the cortical ribbon — so a
near-white fill swallowed the plate. The named tracts inside it (corpus
callosum, fornix) stay pale, since those are the landmarks you look for.

Colour is a Netter-derived family palette rather than the Allen ontology's own
`rgb_triplet`: the ontology colours are tuned for flat 2D plates and read
cartoonish once lit, and the family relationships they encode are already
carried by this atlas's own hierarchy. Siblings are separated by a hue and
lightness shift derived from their position among their siblings.

## Level of detail

LOD follows the ontology, not the camera. A node draws its own geometry unless
the requested detail level is deeper than that node sits *and* there is
something below it to descend into — so the thalamus is one egg at levels I–II
and ten nuclei carved out of its own volume at III, while the cortex is grouped into lobes at II and
split into gyri at III without any geometry being rebuilt. Coarse levels are
just a regrouping of the same meshes, which is why the Detail slider is
instant.

## Cross-sections

Sagittal, coronal and axial cuts run through a single `THREE.Plane`, attached
to every material permanently — switching the section off parks the plane far
outside the specimen instead of emptying the array, so the shader never
recompiles mid-drag.

A clipped solid renders as a hollow shell unless the cut is capped. The caps
are drawn with the **stencil buffer** rather than generated as geometry: for
each structure the plane crosses, back faces increment the stencil and front
faces decrement it, so a non-zero count marks the pixels that are inside the
solid; a quad lying on the plane is then filled only where the stencil is
non-zero, in that structure's own colour, and clears the stencil on its way
out. The work is bounded to the structures whose bounding box actually
straddles the plane, which is a few dozen rather than all 199.

This is exact only for closed meshes, which is why `close_holes()` fills every
boundary loop in the preprocessing — the plane-split structures have a hole at
the midline, and decimation occasionally opens others. Two details there took
real care, and getting either wrong was plainly visible on the cut faces:

- **Loops are walked edge by edge, not vertex by vertex.** Marking visited
  vertices lets a walk wander from one hole into another wherever they touch,
  and it merged all 124 boundary vertices of the cingulate into a single ring
  100 mm across.
- **Loops are triangulated by ear clipping in their own plane, not fanned from
  a centroid.** A fan is only correct for a star-shaped polygon; a cut face
  through a gyrus is a long, curved, non-convex ribbon, and the fan showed as
  triangles radiating from one visible point across the section. Clipping can
  leave coincident corners that stall the ear search, so consecutive duplicates
  are dropped first; a small loop that still cannot be clipped falls back to a
  fan, which is harmless at that size.

The build reports how many meshes came out with no boundary edges — it should
say 199/199.

## Selecting

A region can be picked three ways, resolved in this order: the **dot at the end
of a leader**, which is a deliberate small target sitting on the structure; the
**structure itself**; and the **leader line**, so tracing a line back from its
label in the margin highlights what it points at. The leaders are hit-tested in
JavaScript against the segments drawn each frame rather than through SVG
`pointer-events`, because a leader that swallowed a pointerdown would stop a
drag across it from orbiting the view.

Label elements are pooled and outlive the unit objects, which are rebuilt on
every level change — so their handlers resolve the region by id at click time.
Holding a captured reference meant a label could select something no longer on
screen, which is why picking used to feel unreliable after changing levels.

## Separation

Three things keep the explosion even and stable.

**Per side, not per structure.** A bilateral structure's two halves average to
the midline, so a structure-level direction has no lateral component and the
brain would only ever open up, down, forward and back. Each side carries its
own vector with a guaranteed lateral floor, so the hemispheres part; genuinely
midline structures keep moving in the sagittal plane, which is correct.

**Parent-relative, in normalised extents.** The brain is about 170 mm front to
back, 140 across and 115 tall, so a raw outward vector parts it mostly along
its longest axis. Each component is divided by the half-extent of its own axis
first, and the direction is taken from the *parent group's* centre rather than
the brain's — measured from the brain's centre, every level of a
left-hemisphere chain repeats the same large lateral offset and the
displacements add into a fan that is almost purely sideways. Parent-relative,
the hemispheres part laterally once, and below that the frontal lobe goes
forward, the occipital back, the parietal up and the temporal down.

**A measured per-axis gain.** Parting the hemispheres is unavoidably sideways
and is the largest single displacement in the stack, so `balanceSpread()`
measures what the stacks actually produce along each axis at boot and scales
them to match. Driving the slider to 100 % now opens the specimen to
392 × 425 × 412 mm; before these three it was 697 × 564 × 447 mm, with a mean
displacement of 189 mm laterally against 60 and 47.

The gain is measured once, from the full hierarchy rather than from whatever
detail level happens to be showing — a gain that changed with the level would
shift an already separated brain every time the detail moved, which is exactly
what the cumulative stack exists to prevent.

## Labels

Labels sit **as near their own structure as the crowding allows**, in whatever
direction there is room, joined by a short hairline leader — the way a plate
sets them, rather than in strict columns.

Strict left/right margins read well on an outline but fall apart once the
specimen fills the frame: every name ends up ranged down two edges with rails
running the width of the plate, and anything in the middle of the view is
never named at all. Placement is a greedy solver over a coarse occupancy grid
instead. Furniture (panels, top bar, controls, the card, ruler annotations) is
marked hard-blocked; the specimen is marked as soft "ink" from one disc per
structure at its projected size, which is free because the numbers are already
computed for the size test. Each label then tries a fan of sixteen directions
across nine rings, cheapest first:

    cost = 0.85 · distance + 115 · fraction over anatomy + 900 · leader crossing text

Sitting on the specimen costs about a hundred pixels of leader. Any more and
deep structures go hunting for clear background right across the plate,
trailing a rail behind them; any less and the names pile onto the brightest
part of the figure. Holding last frame's position gets a 0.55 discount, which
is what stops the field twitching as the view turns. The first position that
collides with nothing already placed wins; a label with no free position is
dropped rather than stacked, and the plate holds at most one label per
34 000 px² however much empty background there is.

When the anatomy fills the frame every cell is inked, the ink term goes flat,
and placement falls back to shortest-leader — which is the right answer there
anyway.

**Which names get placed at all.** The plate holds only so many, so the order
matters: what sits in the middle of the frame is named first, and therefore
named at all. Size still counts but is capped — a structure can be enormous
and half off the edge, and a name at the edge of the plate is not what you
turned the view to read. Measured on a separated level-IV view, the structures
that got labelled averaged 0.38 of the way from frame centre to corner; the
ones that lost out averaged 0.57.

**Elbow room.** Collision-free is not the same as legible: a name can clear
every neighbour by a pixel and still be shoulder to shoulder with three of
them. Each trial position also scans a 22 px band around itself and counts how
much of it is already spoken for, which is what buys a label the trip across
to the open side of its own structure rather than wedging it into the busy
side. Every candidate's anchor is marked before anything is placed, so the
first label out already knows which side the other names are coming from.
On the same view the closest two label boxes sat 23 px apart, median 41 px.

## What gets a label at all

Nothing hidden behind something else is named. Three approaches were tried:

- **A ray per label.** Exact, and it costs a full triangle walk — three.js
  ships no BVH, so at half a million triangles that was **6 ms for one name**.
  A budget of sixteen rays a frame meant most verdicts were several frames
  stale, and the escape hatch covering the stale ones scaled with the
  structure's own radius, so a unit as large as the white matter was
  permanently exempt. That is what kept naming the limbic lobe and the
  commissures through the back of the occipital lobe.
- **Bounding spheres.** Fast, and useless on a gyrus: the sphere that covers
  its length is mostly air, and a chain of smaller ones sitting on its surface
  straddles the neighbours it touches, so every structure reported itself
  blocked by the one beside it.
- **A depth pre-pass**, which is what it does now. The scene renders once more
  at a sixth scale with depth packed into RGBA, and each anchor compares its
  own distance against what the buffer holds. Exact for concave and thin
  geometry alike, one small vertex-bound pass, and it scales with the number
  of labels rather than the number of triangles.

Three details the pass depends on. The target clears to **white**, the only
colour that unpacks to exactly 1 — the page's own clear is transparent black,
which unpacks to zero, the *nearest* possible depth, so every empty pixel
claimed something was pressed against the lens. Comparison is in linear
millimetres with a **slope-scaled bias**, the same trick a shadow map uses for
the same reason: a surface seen edge-on changes depth by centimetres across
one pixel, and a fixed tolerance either lets buried structures through or
culls the visible face of the cerebellum. And an **empty pixel counts as
hidden** — anything you can see drew itself into the buffer, so an anchor over
background missed the specimen rather than being at a silhouette.

Ventricles and a ghosted cortex are excluded from the pass. They are drawn
see-through precisely so you can read what is behind them, and a label for
what is behind them should survive.

Measured on a posterior-oblique view at level II: 14 of 22 units correctly
hidden — insula, limbic lobe, basal nuclei, amygdala, thalamus, hypothalamus,
epithalamus, subthalamus, pituitary, midbrain, pons, medulla, vermis and the
commissures — with the four lobes and the cerebellum correctly named. The
limit is the cortical ribbon: it is 2–4 mm thick and a sixth-scale pixel spans
more than that, so a structure whose nearest surface sits a millimetre or two
under a visible one may still be named. The deep cerebellar nuclei are the
standing example.

A leader ends **on the surface** of the structure, found by casting at its
centre and taking the near face. The centre is the *target*, not the endpoint:
because the target never moves, the hit slides across the surface as the view
turns rather than hopping the way an unconstrained search would. For a
bilateral structure the nearer side is chosen, which is a decision between two
or three stable options rather than between a hundred and fifty meshes — that
last part is what used to make big units like the cerebrum blink on and off.

three.js has no BVH, so a hit test walks every triangle in the mesh. Doing that
per label per frame cost more than the render did (13 fps against a 61 fps
baseline), so the point is kept in the mesh's own frame and re-cast a few
labels per frame in rotation; between casts it simply rides along with the
anatomy. With label metrics cached — reading `getBoundingClientRect` after
setting a font size forces a synchronous layout, forty-eight times a frame —
and leaders drawn into pooled SVG nodes instead of reparsed markup, the same
scene runs at 44 fps with 48 labels up.

A label is drawn only when its structure is genuinely on the plate: the anchor
must be in front of the camera, inside the viewport, large enough to be worth
naming, and not hidden behind something else. Visibility is answered by a ray
cast at the same centre, with hits on the discarded side of a section ignored —
`THREE.Raycaster` knows nothing about clipping planes, which is what used to
leave labels hanging over structures the section had already cut away. If the
section removes a structure's centre outright, the label falls back to the last
point actually seen on it, and if there is none it says nothing.

The verdict is debounced so a glancing edge cannot make a label blink, and
placement carries hysteresis: a label that was showing is placed first, packs
slightly tighter, keeps the side it is already on, and eases to its seat rather
than jumping, so a crowded field settles instead of flickering.

Only what you can actually see gets named. Two tests do it, cheap one first: a
dot product against the view direction drops everything on the far side of the
specimen — looking at the back of the brain should name the back of the brain —
and a ray cast at each remaining structure's centre drops anything hidden
behind something else. The cull is suspended when the cortex is ghosted or the
regions are pulled apart, because then the far side really is in view.

**Label focus** clears the immediate neighbourhood of whatever is being looked
at — the structure under the pointer, or the pointer itself if none: other
labels inside the radius fade right out, so a dense region can be read one
structure at a time. The falloff reaches zero well before the radius, since a
gentle ramp only halved the competition and was not enough to notice. The
default reach is 220 px because neighbouring structures project roughly
100–200 px apart at ordinary zoom; set it to zero to switch it off.

## Performance

`window.__atlas.COST` carries a rolling millisecond cost of the two halves of
each frame, kept separate from wall-clock frame rate: a tab that is not being
composited still runs the loop, just slowly, and the number worth tuning is
how long the work takes rather than how often it is asked for.

At level IV with the vessels on, 279 visible meshes and the view turning:
**render 3.2 ms, labels 8.7 ms**, the latter on alternate frames — about
7.5 ms of work per frame against a 16.7 ms budget. Before the depth pre-pass
replaced the raycasts the occlusion test alone cost **99 ms per layout** and
the page ran at 16 fps.

Three things buy that. Labels lay out on alternate frames and ease into
position in between. The depth buffer refreshes on every second layout rather
than every one, since occlusion changes slowly and the verdicts carry
hysteresis. And the leader's landing point comes from a fourteen-direction
extreme-point table built once at load, so finding the surface facing the
camera is fourteen dot products rather than a quarter of a million triangle
tests.

## Touch

Everything works under a finger, but flying and free-look need keys, so
**Touch pads** puts them on screen: an analogue stick for walking, another for
turning and tilting, and buttons to rise, descend and zoom. They feed the same
vectors the keyboard does. The pads default to on wherever the pointer is
coarse, and can be toggled anywhere — they are as usable with a mouse on a
kiosk display as with a finger on a tablet.

## Localization

Every plate carries two aids, both measured off the geometry at the moment you
select it, and both drawn into the figure as dimension lines:

- distance from the **midsagittal plane** (`x = 0` by construction);
- distance behind the **coronal plane of the frontal pole** (the most anterior
  vertex in the atlas).

Measurements are taken from a single instance, not from a mirrored pair —
averaging the two sides would put every bilateral structure on the midline and
double its width.

Selecting a region also lists its **nearest landmarks**: closest approach to
the named arteries and sinuses, the commissures a stereotactic frame is set
from, and the ventricles. Distance to the midline tells you where a structure
is on a diagram; it does not tell you what you would be working next to.
These are surface-to-surface distances measured off the built geometry,
nearest point to nearest point, in the assembled specimen — the separation
slider does not move the answer, because the answer is about the intact brain.
The direction is named from the dominant component, so the readout is "0.4 cm
below the posterior cerebral artery" rather than a bare number.

The uncus, for instance, comes out 0.1 cm from the internal carotid and 0.4 cm
below the posterior cerebral — which is the relationship that matters in uncal
herniation. Deep grey structures carry the 500 µm grain of the segmentation,
and the card says so.

## Reference text

Function, connections and clinical notes follow Netter's *Atlas of
Neuroanatomy and Neurophysiology* (Hansen & Koeppen); plate numbers cite that
volume. The **"How a lesion here declares itself"** notes follow Berkowitz,
*Clinical Neurology and Neuroanatomy: A Localization-Based Approach*
(McGraw Hill, 2022).

## Files

```
atlas.html            atlas page structure
index.html            resume landing page
css/atlas.css         the whole visual system
js/data.js            hierarchy, geometry bindings, reference text, pathways
js/atlas-meshes.js    generated — mesh payload, do not edit
js/geometry.js        payload unpacking, schematic solids, frame registration
js/app.js             scene, LOD resolution, separation, depth pre-pass,
                      labels, rulers, landmark distances, UI
tools/build_meshes.py offline preprocessing; re-run only on an atlas update
serve.py              optional static server
```

To regenerate the payload:

```bash
pip3 install open3d numpy
python3 tools/build_meshes.py /path/to/allen_human_500um_v1.0
```

`window.__atlas` exposes `state`, `units` and `allMeshes` in the console for
poking at.

## Licensing

The Allen Human Reference Atlas is © Allen Institute for Brain Science, under
their [Terms of Use](https://alleninstitute.org/terms-of-use/); BrainGlobe
redistributes it under those terms. Cite Ding et al. 2016 if you publish
anything derived from the geometry. The Netter and Berkowitz volumes are
copyrighted references — the text here is original prose written from them,
not reproduced from them.

## Known limits

- The 500 µm source resolution is the ceiling on measured detail. There is no
  measured Brodmann-level cortical parcellation, so functional areas (M1, V1,
  Broca's area, the fusiform face area) are described within the gyrus that
  carries them rather than drawn as separate regions.
- Schematic structures are positioned, not measured. They are expressed in
  true millimetres in the specimen's own frame and taken as they stand; there
  is no fitted global transform, because the fitted one was wrong (its
  landmark half-extents were hand estimates that disagreed with the measured
  boxes, so it came out at about 1.4× and pushed the genu of the corpus
  callosum 66 mm in front of the anterior commissure, nearly at the frontal
  pole). Anything out of place is now a wrong coordinate rather than a wrong
  fit, which is a fault you can see and correct.
- Derived nuclei have measured envelopes and schematic internal boundaries.
  A power diagram is not a cytoarchitectonic border.
- Vessel calibre and branch points are adult means, not a patient's anatomy.
- Two hypothalamic nuclei — arcuate and mammillary — remain schematic solids.
  The Allen `HTH` label is a 13 × 12 × 4 mm sliver that does not include the
  mammillary bodies at all, so carving them out of it would have been worse
  than placing them.
- The payload is base64 rather than Draco- or meshopt-compressed glTF. At 199
  meshes that trade buys freedom from a wasm decoder and from any fetch, which
  is what lets the page run straight off the filesystem; at a few thousand
  meshes it would not be the right call.
- Occlusion resolves to about 2 mm. A structure lying just under a visible
  surface can still be named; a quarter-scale depth pass would halve that and
  cost nearly twice as much, for detail the 500 µm source does not carry.
- The cerebral white matter is drawn as its tracts, not as an envelope. The
  Allen `FWM` label is the whole hemispheric white matter and renders as a
  featureless mass that hides whatever you were looking for the moment the
  regions are pulled apart.
- Cap geometry is drawn with the stencil buffer rather than generated as
  triangles, which is exact for closed meshes but shows nothing for any mesh
  the repair pass failed to close. The build reports its watertight count.
