/**
 * More of main.ts's editing commands in the native doc kernel (kernel=native, step 3.5 main.ts batch 3): Bump, Punch,
 * round holes / pins resized or filled (Scale / Delete with their rims selected), holes of any shape resized or filled,
 * Cut's plane through a guide — rows of rustocc crates/kernel-host/src/calls_main.rs (hostSolid, bumpBody, punchBody,
 * roundRim, holeAt, resizeRounds, fillRounds, resizeHoles, fillHoles, guidePlaneNormal), results body shapes straight
 * from the doc kernel (mainNative.ts stand-ins). Faces / edges travel as places; the app's ids (mainNative placeOf /
 * idAt) on this side. Callers check mainNativeOps `goesNative` first; kernel=wasm they run kernel.ts as before.
 */
import type { HoleLoop, RoundRim, Shape, V3 } from "./kernel";
import { call } from "./kernelClient";
import { bodyWant, idAt, nshapes, placeOf, refFor } from "./mainNative";
import { asBody, places, wantFor } from "./mainNativeEdit";
import { timed } from "./mainNativeOps";
import type { ShapeRef } from "./shapeRef";

// ---------------------------------------------------------------- Bump, Punch

/** The first of `solids` the flat face lies on (kernel.ts liesOnSolid), by index; null: none. */
export const hostOf = (flat: Shape, solids: Shape[]): Promise<number | null> =>
  timed("hostSolid", async () => call<number | null>("hostSolid", [await refFor(flat), await Promise.all(solids.map(refFor))]));

/** main.ts opBump's result: the flat face pushed out `d` (inward: in) and joined to (cut out of) the host. A preview unless `keep`. */
export const bumped = (flat: Shape, host: Shape, d: number, inward: boolean, keep: boolean): Promise<Shape> =>
  timed(keep ? "bump" : "bump preview", async () => {
    const h = await refFor(host);
    return asBody(await call<ShapeRef>("bumpBody", [await refFor(flat), h, d, inward], wantFor(h.info.counts.faces + 6, keep)), keep);
  });

/** main.ts opPunch's solid part: mended punchHoles — broken, or its pieces largest first. */
export const punched = (host: Shape, flats: Shape[]): Promise<{ broken: true } | { parts: Shape[] }> =>
  timed("punch", async () => {
    const h = await refFor(host);
    const r = await call<{ valid?: false; parts?: ShapeRef[] }>("punchBody", [h, await Promise.all(flats.map(refFor))], bodyWant(h.info.counts.faces + 4 * flats.length));
    if (r.valid === false || !r.parts) return { broken: true as const };
    return { parts: await nshapes(r.parts) };
  });

// ---------------------------------------------------------------- round holes / pins, holes

/** kernel.ts roundRim (the edge by id). */
export const rimAsync = (s: Shape, edgeId: number): Promise<RoundRim | null> =>
  timed("roundRim", async () => {
    const p = placeOf(s, "edge", edgeId);
    return p < 0 ? null : call<RoundRim | null>("roundRim", [await refFor(s), p]);
  });

type HolePlaces = { faces: number[]; walls: number[]; key: string; rim: number[] };
/** kernel.ts holeAt (the edge by id; faces / walls / rim as ids). */
export const holeAsync = (s: Shape, edgeId: number): Promise<HoleLoop | null> =>
  timed("holeAt", async () => {
    const p = placeOf(s, "edge", edgeId);
    if (p < 0) return null;
    const h = await call<HolePlaces | null>("holeAt", [await refFor(s), p]);
    if (!h) return null;
    const face = (q: number) => idAt(s, "face", q);
    return { faces: h.faces.map(face), walls: h.walls.map(face), key: h.key, rim: h.rim.map((q) => idAt(s, "edge", q)) };
  });
const holePlaces = (s: Shape, hs: HoleLoop[]): HolePlaces[] => hs.map((h) => ({ faces: places(s, "face", h.faces), walls: places(s, "face", h.walls), key: h.key, rim: places(s, "edge", h.rim) }));

/** kernel.ts resizeRounds (`preview`: asPreview, not kept). */
export const resizedRounds = (s: Shape, rims: RoundRim[], change: number, preview: boolean): Promise<Shape> =>
  timed(preview ? "resizeRounds preview" : "resizeRounds", async () => {
    const src = await refFor(s);
    return asBody(await call<ShapeRef>("resizeRounds", [src, rims, change, preview], wantFor(src.info.counts.faces + 2, !preview)), !preview);
  });

/** kernel.ts fillRounds. */
export const filledRounds = (s: Shape, rims: RoundRim[]): Promise<Shape> =>
  timed("fillRounds", async () => {
    const src = await refFor(s);
    return asBody(await call<ShapeRef>("fillRounds", [src, rims], wantFor(src.info.counts.faces, true)), true);
  });

/** kernel.ts resizeHoles (`preview`: asPreview, not kept). */
export const resizedHoles = (s: Shape, holes: HoleLoop[], change: number, preview: boolean): Promise<Shape> =>
  timed(preview ? "resizeHoles preview" : "resizeHoles", async () => {
    const src = await refFor(s);
    return asBody(await call<ShapeRef>("resizeHoles", [src, holePlaces(s, holes), change, preview], wantFor(src.info.counts.faces + 2, !preview)), !preview);
  });

/** kernel.ts fillHoles. */
export const filledHoles = (s: Shape, holes: HoleLoop[]): Promise<Shape> =>
  timed("fillHoles", async () => {
    const src = await refFor(s);
    return asBody(await call<ShapeRef>("fillHoles", [src, holePlaces(s, holes)], wantFor(src.info.counts.faces, true)), true);
  });

/** Delete on a solid's faces (kernel edit::remove_faces: a fillet / chamfer taken off, the sharp edge back). */
export const removedFaces = (s: Shape, faceIds: number[]): Promise<Shape> =>
  timed("removeFaces", async () => {
    const src = await refFor(s);
    return asBody(await call<ShapeRef>("removeFaces", [src, places(s, "face", faceIds)], wantFor(src.info.counts.faces, true)), true);
  });

// ---------------------------------------------------------------- Cut's plane

/** kernel.ts guidePlaneNormal (shapes: the solids near the guide). */
export const guideNormal = (shapes: Shape[], a: V3, b: V3, view: V3 | null, stored?: V3): Promise<V3> =>
  timed("guidePlaneNormal", async () => call<V3>("guidePlaneNormal", [await Promise.all(shapes.map(refFor)), a, b, view, stored ?? null]));
