# Parked: Shell by sections on hard lofts and thick walls

Parked on 2026-12-01 (user: needs more solid shapes to test before it goes in). The code is in
`section-shell-thick-walls.patch` (on top of 7c6e843, `src/renderer/kernel.ts` + 2 test exports in `main.ts`):
`git apply docs/parked/section-shell-thick-walls.patch`.

## What it fixes (all on ~/test.yddd: a bottle — 8-sided body, a loft shoulder from 8 sides to a round 4-face neck)

Before: Shell refused at 1 mm (every way failed, ~3 min in the slabs at the end); at 4.5 / 4.7 mm too.
With the patch: 1 mm walls 0.993–1.002, ~8 s for the sections step; 4.5 mm 4.45 thinnest; 4.7 mm 4.62–4.70 on the
shoulder (1.6 % under at most), thicker only at sharp inside corners and the ledge under the neck.

In `sectionRuns` / `offsetRuns` / `wallLeanFactors` / `sectionShell`:

1. **Tips** — a loft's triangle faces shrink to points at the top of a stretch; sliced 0.01 mm under them each gives a
   ~0.003 mm run: such a run (both ends one point) may sit in its neighbours' corner (4 ends there), chained between them,
   its ends left as they are (made one point it had no direction); laid along the outline's way there, not its own noise.
2. **Folded runs** — a rounded corner tighter than the wall is thick folds when moved in: kept as a 0.01 mm run at the
   sharp inside corner (every slice keeps the same runs for the loft).
3. **"Short" capped at 0.5 mm** — at 4.5 mm, 3 mm corner faces counted as tips (0.5 × their distance in) and weren't
   moved in by their own distance.
4. **Ring between stretches** — the hole could come wound the same way as the outline (the two areas added): made again
   reversed. "Same outline" judged by distance (0.02 mm), not area; nearly the same (under a quarter of the thickness,
   same runs): one outline for both stretches. Sewn at 0.001 mm first (tip edges under 0.05 were taken for nothing),
   then 0.05.
5. **True 3D distance** — each point's distance in from the spot on the outer surface whose S − t·N lands at that height
   (Newton steps on the surface, numeric slopes); then its true distance to its face checked, moved in to 1 % short at
   most (a dead band: a switch made kinks the loft overshot). The lean limit (60°) judged by the wall's own lean.
6. **Corners cleared** by their true distance to the neighbouring faces (≥ the thickness), along the corner's bisector.
7. **Slices** at most 2 mm apart / middle within 0.1 mm whatever the thickness (by the thickness, 4.5 mm got 9 mm apart).

## Why parked

- Tested on one shape only (this bottle) at 1 / 4.5 / 4.7 mm, plus the quick suite before the last few changes
  (728 / 728 then). The last quick run after them was cut short by an unrelated crash in the groups scenario; not rerun.
- Slower: the distance checks doubled the sections step (~5 → ~8 s at 1 mm, ~14 s at 4.5 mm).
- At thick walls the inside under the neck shows four V notches (top view): the inside image of the outer shoulder's
  diagonal creases, not thin spots (walls measured right round them) — an option to round inside corners was offered,
  not wanted yet.

## Tried and dropped

- **Split into pieces** (Tube / Shell each, union back): body and neck shell exactly with OpenCascade, but its shell
  fails on the shoulder loft alone too — back to sections, same result.
- **Sewn faces → Thicken inward** (`MakeThickSolidBySimple`): perfect on smooth parts, but at sharp edges (floor to
  wall, shoulder to neck) the floor came out missing and the wall nearly gone above the floor and neck (cross-sections:
  0 / 2 / 62 mm² where 5762 / 293 / 171) — still "valid". Its direction must be picked by result (sewing can flip the
  faces); a boolean with the original can't tell (shared faces: 0).
- **Slicer-style mesh shell** (layers, 2D offset, joined): discussed; the 3D distance field on a mesh is the planned
  mesh-mode way instead (see the mesh edit mode note in memory).

## To pick it up

More test shapes first: bottles / vases with a shoulder into a round and a square neck, thin and thick walls, ~/bbb.yddd
(twisted loft), the belt loft as a Tube. Then the quick suite, then `half` (it touches the shell).
