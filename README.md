# The Sectioned Brain

An interactive 3D brain atlas. Resolve it from four gross divisions down to
130 named structures, pull the whole specimen apart, orbit any single region,
and read a plate for whatever you click — with the region's position measured
off the atlas rather than asserted.

## Running it

Open `index.html` directly — the mesh payload is embedded, so there is no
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

Two sources, and the card tells you which you are looking at.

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
and eleven nuclei at III, while the cortex is grouped into lobes at II and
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

**Triangulation** overlays the mesh tessellation as hairlines. With a section
running it covers what the plane crosses; without one it covers the selected
region, so it never tries to wireframe a third of a million triangles at once.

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

The separation vector is resolved **per side**, not per structure. A bilateral
structure's two halves average to the midline, so a structure-level direction
has no lateral component and the brain only ever opened up, down, forward and
back. Each side now carries its own vector with a guaranteed lateral term, so
the hemispheres part; genuinely midline structures keep moving in the sagittal
plane, which is correct for them.

## Labels

Labels are **ranged down the two margins** of the plate and joined to the
anatomy by long hairline leaders, the way an anatomical figure sets them. Each
column runs only as far as the chrome allows — anything overlapping it
horizontally clips its top or bottom — and thins its ranks when the panels
squeeze the plate, since a column that fits vertically can still bury the
specimen if there is no width to spare. Overflow spills into the opposite
margin before anything is dropped.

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

## Reference text

Function, connections and clinical notes follow Netter's *Atlas of
Neuroanatomy and Neurophysiology* (Hansen & Koeppen); plate numbers cite that
volume. The **"How a lesion here declares itself"** notes follow Berkowitz,
*Clinical Neurology and Neuroanatomy: A Localization-Based Approach*
(McGraw Hill, 2022).

## Files

```
index.html            page structure
css/atlas.css         the whole visual system
js/data.js            hierarchy, geometry bindings, reference text, pathways
js/atlas-meshes.js    generated — mesh payload, do not edit
js/geometry.js        payload unpacking, schematic solids, frame registration
js/app.js             scene, LOD resolution, separation, labels, rulers, UI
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
- Schematic structures are positioned, not measured.
- The payload is base64 rather than Draco- or meshopt-compressed glTF. At 199
  meshes that trade buys freedom from a wasm decoder and from any fetch, which
  is what lets the page run straight off the filesystem; at a few thousand
  meshes it would not be the right call.
- Cap geometry is drawn with the stencil buffer rather than generated as
  triangles, which is exact for closed meshes but shows nothing for any mesh
  the repair pass failed to close. The build reports its watertight count.
