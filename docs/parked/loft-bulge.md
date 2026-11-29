# Parked: Bulge for a loft between two outlines

Parked on 2026-11-29 at the user's request: built and tested, then taken out of the code to keep for later.
The code is in `loft-bulge.patch` next to this note: `git apply docs/parked/loft-bulge.patch` puts it back (it applied
cleanly on top of 07ffcdb plus the field max / wheel-scrub limit, which stayed in).

## What it does

The Loft panel with two outlines gets a field "Bulge (%, − pinches in)", −50 to 50 %, 0 = straight as before. The sides
curve out (+) or in (−) between the two outlines instead of running straight. Not offered with 3 or more outlines
(Smooth is there).

How (`bulgedOutlines` in `src/renderer/kernel.ts`):

1. The centres of the two outlines, and the point halfway between them.
2. The straight loft cut by the plane through that point, square to the line between the centres
   (`splitByPlane`); the cut's flat cap is the exact in-between outline.
3. That outline scaled by 1 + bulge / 100 about its own centre.
4. A smooth loft through the three (first outline, scaled middle, second outline).

## Known limits

- **Order of the outlines:** OpenCascade's smooth loft through the middle failed one way round only (~/loft.yddd with
  Face 1 picked first, any bulge). `loftPipe` tries the given order, then the other one.
- **With a wall:** the middle cap's edges are B-spline curves and OpenCascade's 2D offset won't shrink them ("the face
  vanishes"), so the inside is bulged the same way from the two shrunk end outlines: the wall at the middle is about
  wall × (1 + bulge / 100) (1.3 mm instead of 1 at +30 %).
- Big bulge with a thin wall can fail (+50 % with 0.5 mm on ~/loft.yddd): "the wall came out broken (try a thinner
  wall or less bulge)" — OpenCascade's raw exceptions are turned into Loft messages.
- The bulge is always at the halfway point (no option to move it toward one end).

## Tested on ~/loft.yddd (Sketch 1: 5 lines with round corners; Face 1: a cone's section, hyperbola edges)

| Bulge | Wall | Volume |
|---|---|---|
| 0 % | — | 261 mm³ (straight) |
| +15 % | — | 316 mm³ |
| −15 % | — | 210 mm³ |
| +50 % | — | 480 mm³ |
| −50 % | — | 112 mm³ |
| +30 % | 1 mm | 175 mm³ |
| −20 % | 1 mm | 81 mm³ |

All valid, both orders of the outlines, in the panel (background kernel) too; 0.2–0.5 s without a wall, ~1.3–1.6 s
with one. The smoke tests weren't run with it.
