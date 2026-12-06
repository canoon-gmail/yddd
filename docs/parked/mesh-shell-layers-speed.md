# Parked: speeding up the mesh Shell (layers) — bands in parallel workers

Parked on 2026-12-06 (user: "park the speed up later job"). Nothing of it is built; the mesh Shell itself
(`shellLayers` in `src/renderer/meshops.ts`, the slicer way, inside only) is in and the user likes its clean inside.

## Why

The first bottle run (~/test5.yddd, 240k triangles, 1.2 mm, 489 one-layer slabs) took 142 s and made 2.5 million
triangles. Merging nearly equal layers into one slab (0.1 % area both ways, outlines simplified 0.01 mm) came after
that; the bottle hasn't been timed since (heavy runs freeze the desktop — don't time it here). Thin walls are slowest:
the layer height is half the wall (at least 0.2 mm, capped at t / 2), so 0.4 mm walls give ~1450 layers on the bottle,
and thin insides follow every groove, so fewer layers merge.

## The idea (user's, 2026-12-06): split the job, run the pieces at once

1. Cut the mesh into N bands along Z (N = the workers), each band reaching one wall thickness t past its cuts.
2. Each band shelled in its own worker (`shellLayers`, its cut caps opened — a pipe; the bottom band keeps the floor,
   the top band its own openings).
3. Each result trimmed back to its band (the overlap cut off) and the bands joined (mesh union).

Exact at the seams, slopes too: a layer's inside depends only on the shape within ±t (its neighbours), and the plug that
carries a band on past an opened cut only reaches t into it — trimmed off.

## Shown already (by hand, 2026-12-06)

The bottle cut at z = 115 (upright wall), lower half shelled open at the cut, upper half open at the cut and the neck,
joined: one closed mesh (every edge used twice), walls 297.4–298.6 mm² across the seam (a 1.2 mm ring: 297), neck
101 mm² (π(14² − 12.8²)). Files: /tmp/meshchain/bottle-split-shelled.yddd, bottle-split-joined.yddd (may be gone).
That test cut at an upright wall without the overlap — on a slope the overlap + trim is what keeps the seam exact.

## What it needs

- Manifold in the background workers: `kernel.worker.ts` loads only OpenCascade; mesh ops run on the main thread
  (busy dialog). The manifold-3d build YDDD uses is single-threaded (no pthreads), so the threads must be ours.
- A pool of workers (navigator.hardwareConcurrency; like YDDD_THREADS for OCC), the band meshes sent as positions +
  faceIds (Float32Array / Uint32Array, transferable), results back the same way.
- Progress: a dialog with the bands done (feedback: slow jobs show a progress dialog).
- The final union of the bands + nothing else on the main thread; the subtract happens per band, in the workers.

## First, cheapest: a one-sweep slicer (as slicers do — asked about Bambu Studio's speed, 2026-12-06)

`sliced.slice(z)` per layer walks the whole mesh each time (the bottle: ~490 passes over 240k triangles). Instead:
triangles sorted by their lowest Z once, a list of those crossing the current height kept while going up; each crossing
triangle cut to a segment, the segments chained into closed outlines by the welded corners, handed to CrossSection
(fill rule Positive) — everything after unchanged. The same outlines exactly (a slice is a slice), only found faster.
Risks: corners exactly on the height (already sliced 1e-5 off), edges of 4 (surfaces touching, as Manifold leaves),
meshes with gaps — outlines that don't close. So: a layer whose outlines don't close sliced by Manifold as now (never
worse than today). Test: each layer's area against Manifold's slice on the box and the stadium. Gain unknown — how the
142 s split between slicing and the final 3D subtract was never measured (no timing on the bottle here); if the
subtract dominates, the parallel bands below matter more.

Why Bambu Studio is so fast, for the record: it stays 2D (walls / infill / top-bottom are outline offsets, the output
toolpaths, no 3D boolean), slices in one sweep, native C++ on all cores. For a hollow print alone the slicer needs no
model: 0 % infill, N walls, bottom layers on, top off (or vase mode).

## Other speed-ups to weigh at the same time

- Slice / offset once per Shell panel, reuse while only the thickness changes? (The slices don't depend on t; the
  offsets do.)
- Union of slabs: Manifold's batch union is fine for tens of slabs; if a band still has hundreds, stack them as one
  mesh by hand (each slab's top = the next one's bottom: the step ring between them) instead of a boolean.

## How to test

Small shapes in node only (box: exact 3392 mm³ open / 3904 sealed at 2 mm; stadium 892.5 at 1 mm) — scripts were in
/tmp/meshchain (l3.ts, band.ts, sec.ts: true cross-sections by Manifold slice — area and contour count per height; the
edge-crossing probes there undersample big triangles and gave false "missing inside" alarms). The user tries the bottle
in the app.
