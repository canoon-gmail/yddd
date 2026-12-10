/**
 * main.ts's profile / path commands in the native doc kernel (kernel=native, step 3.5 main.ts batch 4): Sweep (every
 * option, joined to the profile's solid), Loft (wall / bulge / smooth, a solid's flat faces as outlines), Loft face,
 * Scrape, Split face — rows of rustocc crates/kernel-host/src/calls_main.rs (sweepBody, loftBody, scrapeCut,
 * splitFacesByPlane) and calls_agent.rs (loftFace, scrapeSurface), results body shapes straight from the doc kernel.
 * Paths stay replicad wires: read into the doc kernel on the way (mainNative refFor, kept per wire).
 *
 * Facts the panels read synchronously (Revolve's axis / straight edges / refusals, Sweep's profile-on-path, Loft's
 * outline boxes, text placement) are asked for before the panel opens (`*Async`) and read from the cache (`cached*`).
 * Callers check mainNativeOps `goesNative` first; kernel=wasm they run kernel.ts as before.
 */
import type { Frame, Shape, SketchLoop, SketchSeg, TextSource, V3, Wire } from "./kernel";
import { call } from "./kernelClient";
import { textFontReady } from "./kernelApi.gen";
import { bodyWant, idAt, nshape, placeOf, refFor } from "./mainNative";
import { asBody, fact, factOf, places, wantFor } from "./mainNativeEdit";
import { timed } from "./mainNativeOps";
import { sendFont } from "./toolsNative";
import type { ShapeRef } from "./shapeRef";

type Axis = { origin: V3; dir: V3 };

// ---------------------------------------------------------------- Sweep

export type SweepOptions = { toPath: boolean; round: boolean; turn: number; scale: number; twist: number; endScale: number; start: V3 | null };

/** main.ts Sweep's result: kernel.ts sweepFace with its options, joined to `shape` (union) when `join`. A preview unless `keep`. */
export const swept = (shape: Shape, faceId: number, path: Wire, o: SweepOptions, join: boolean, keep: boolean): Promise<Shape> =>
  timed(keep ? "sweep" : "sweep preview", async () => {
    const [src, p] = await Promise.all([refFor(shape), refFor(path as unknown as Shape)]);
    const r = await call<ShapeRef>("sweepBody", [src, places(shape, "face", [faceId])[0], p, o, join], wantFor((join ? src.info.counts.faces : 0) + 12, keep));
    return asBody(r, keep);
  });

type SweepFacts = { onPath: boolean | null; center: V3 | null };
/** A key per wire object (paths are replicad wires: new objects when changed). */
const wireKeys = new WeakMap<object, number>();
let wireNo = 0;
function wireKey(w: object): number {
  let k = wireKeys.get(w);
  if (k === undefined) wireKeys.set(w, (k = ++wireNo));
  return k;
}
const sweepKey = (faceId: number, path: Wire) => `sweep:${faceId}:${wireKey(path)}`;
/** main.ts openSweep's facts: profileOnPath (null: it failed) and the face's centre. */
export const sweepSetupAsync = (shape: Shape, faceId: number, path: Wire): Promise<SweepFacts | Error> =>
  fact(shape, sweepKey(faceId, path), async (ref) => call<SweepFacts>("sweepSetup", [ref, places(shape, "face", [faceId])[0], await refFor(path as unknown as Shape)]));
export const cachedSweepSetup = (shape: Shape, faceId: number, path: Wire): SweepFacts | Error | undefined =>
  factOf(shape, sweepKey(faceId, path)) as SweepFacts | Error | undefined;

// ---------------------------------------------------------------- Loft, Loft face

/** An outline: a path (a wire), a face object's face, or a solid's flat face (by id). */
export type Outline = { shape: Shape | Wire; faceId: number | null };

async function outlineArgs(os: Outline[]): Promise<[ShapeRef[], (number | null)[]]> {
  const refs = await Promise.all(os.map((o) => refFor(o.shape as Shape)));
  return [refs, os.map((o) => (o.faceId === null ? null : places(o.shape as Shape, "face", [o.faceId])[0]))];
}

/** kernel.ts loftPipe through the outlines (wall 0: a solid). A preview unless `keep`. */
export const lofted = (os: Outline[], wall: number, smooth: boolean, bulge: number, keep: boolean): Promise<Shape> =>
  timed(keep ? "loft" : "loft preview", async () => {
    const [refs, faces] = await outlineArgs(os);
    return asBody(await call<ShapeRef>("loftBody", [refs, faces, wall, smooth, bulge], wantFor(4 * os.length + 2, keep)), keep);
  });

/** main.ts opLoft's facts of each outline: its box and its edges' types (one call for all of them). */
export const outlineFacts = (os: Outline[]): Promise<{ box: [V3, V3]; types: string[] }[]> =>
  timed("outlineFacts", async () => {
    const [refs, faces] = await outlineArgs(os);
    return call("outlineFacts", [refs, faces]);
  });

/** kernel.ts loftFace through open paths. A preview unless `keep`. */
export const loftFaced = (paths: Wire[], smooth: boolean, keep: boolean): Promise<Shape> =>
  timed(keep ? "loftFace" : "loftFace preview", async () => {
    const refs = await Promise.all(paths.map((w) => refFor(w as unknown as Shape)));
    return asBody(await call<ShapeRef>("loftFace", [refs, smooth], wantFor(1, keep)), keep);
  });

// ---------------------------------------------------------------- Scrape

/** kernel.ts scrapeSurface (a draft: drawn only). */
export const scrapeSurfaced = (blade: Wire, route: Wire): Promise<Shape> =>
  timed("scrape draft", async () => {
    const [b, r] = await Promise.all([refFor(blade as unknown as Shape), refFor(route as unknown as Shape)]);
    return asBody(await call<ShapeRef>("scrapeSurface", [b, r], wantFor(1, false)), false);
  });

/** main.ts Scrape's cut (calls_main.rs scrapeCut): each solid cut (by index) — the piece it becomes, the smaller ones kept (`big`). */
export const scraped = (blade: Wire, route: Wire, solids: Shape[], big: boolean, keep: boolean): Promise<{ cuts: { i: number; first: Shape; more: Shape[] }[]; carried: boolean }> =>
  timed(keep ? "scrape" : "scrape preview", async () => {
    const [b, r, ...ss] = await Promise.all([refFor(blade as unknown as Shape), refFor(route as unknown as Shape), ...solids.map(refFor)]);
    const n = Math.max(1, ...ss.map((s) => s.info.counts.faces)) + 4;
    const got = await call<{ cuts: { i: number; first: ShapeRef; more: ShapeRef[] }[]; carried: boolean }>("scrapeCut", [b, r, ss, big], wantFor(n, keep));
    const cuts = await Promise.all(got.cuts.map(async (c) => ({ i: c.i, first: await asBody(c.first, keep), more: await Promise.all(c.more.map((m) => asBody(m, keep))) })));
    return { cuts, carried: got.carried };
  });

// ---------------------------------------------------------------- Revolve's panel facts

/** main.ts openRevolve's facts: the face's centre, its straight edges (ends, ids), the refusals for `axes` and for each straight edge. */
export type RevolveFacts = { center: V3; normal: V3; lines: { a: V3; b: V3; edge: number }[]; lineRefusals: (string | null)[]; refusals: (string | null)[] };
const revKey = (faceId: number, axes: Axis[]) => `revolve:${faceId}:${JSON.stringify(axes)}`;
export const revolveSetupAsync = (shape: Shape, faceId: number, axes: Axis[]): Promise<RevolveFacts | Error> =>
  fact(shape, revKey(faceId, axes), async (ref) => {
    const p = placeOf(shape, "face", faceId);
    if (p < 0) throw new Error("the face isn't there any more");
    const r = await call<RevolveFacts>("revolveSetup", [ref, p, axes]);
    return { ...r, lines: r.lines.map((l) => ({ ...l, edge: idAt(shape, "edge", l.edge) })) };
  });
export const cachedRevolveSetup = (shape: Shape, faceId: number, axes: Axis[]): RevolveFacts | Error | undefined =>
  factOf(shape, revKey(faceId, axes)) as RevolveFacts | Error | undefined;

// ---------------------------------------------------------------- text placement

type Placement = { frame: { origin: V3; x: V3; y: V3; z: V3 }; scale: number; push: number | null; flip: boolean };
/** kernel.ts textPlacement natively (the font sent first if the doc kernel hasn't it — a restart lost it). */
export const textPlacementNative = (src: TextSource, letters: Shape[]): Promise<Placement | null> =>
  timed("textPlacement", async () => {
    const font = src.font ?? "";
    if (font && !font.startsWith("builtin:") && !(await textFontReady(font))) await sendFont(font, true);
    const refs = await Promise.all(letters.map(refFor));
    return call<Placement | null>("textPlacement", [src, refs]);
  });

// ---------------------------------------------------------------- Split face

/** kernel.ts splitFacesByPlane: the solid (a body shape) and the pieces' ids in it. */
export const splitFaces = (shape: Shape, faceIds: number[], point: V3, normal: V3): Promise<{ shape: Shape; faces: number[] }> =>
  timed("splitFaces", async () => {
    const src = await refFor(shape);
    const r = await call<{ shape: ShapeRef; faces: number[] }>("splitFacesByPlane", [src, places(shape, "face", faceIds), point, normal], bodyWant(src.info.counts.faces + 2 * faceIds.length));
    const out = await nshape(r.shape);
    return { shape: out, faces: r.faces.map((p) => idAt(out, "face", p)) };
  });

/** A guide line's wire, one object per line (lineWire made again each time would be a new wire: asked for again). */
const guideWires = new Map<string, Wire>();
export function lineWireOf(a: V3, b: V3, make: (a: V3, b: V3) => Wire): Wire {
  const k = `${a}|${b}`;
  let w = guideWires.get(k);
  if (!w) {
    if (guideWires.size > 50) guideWires.clear();
    guideWires.set(k, (w = make(a, b)));
  }
  return w;
}

// ---------------------------------------------------------------- sketch editing (Edit in sketch, dragged into a sketch)

/** What Edit in sketch reads of a face object / path: points along every edge (at 0, ¼, ½, ¾, 1), its outlines back as
 * sketch outlines (kernel.ts sketchOfShape — an Error: its refusal), a face's frame (planarFaceFrame of its face). */
export type SketchFacts = { pts: V3[]; got: { loops: SketchLoop[]; opens: SketchSeg[][] } | Error; frame: Frame | null };
const sketchFacts = new WeakMap<object, SketchFacts>();
export const cachedSketchFacts = (shape: Shape | Wire): SketchFacts | undefined => sketchFacts.get(shape);
/** Ask the doc kernel for them (one shape: three calls at once), kept for cachedSketchFacts. */
export const sketchFactsAsync = (shape: Shape, name: string, face: boolean): Promise<SketchFacts> =>
  timed("sketchFacts", async () => {
    const had = sketchFacts.get(shape);
    if (had) return had;
    const ref = await refFor(shape);
    const [pts, got, frame] = await Promise.all([
      call<V3[][]>("edgePoints", [ref, 5]),
      call<{ loops: SketchLoop[]; opens: SketchSeg[][] }>("sketchOfShape", [ref, name]).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e)))),
      face ? call<Frame | null>("planarFaceFrame", [ref, 0]) : Promise.resolve(null),
    ]);
    const f: SketchFacts = { pts: pts.flat(), got, frame };
    sketchFacts.set(shape, f);
    return f;
  });
/** sketch.ts onPlane from the facts' points (the same test: its `p.sub(o)` makes the length the one from o). */
export const onPlaneOf = (f: SketchFacts, o: V3, z: V3): boolean =>
  f.pts.every((p) => {
    const d: V3 = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
    return Math.abs(d[0] * z[0] + d[1] * z[1] + d[2] * z[2]) < 1e-6 * Math.max(1, Math.hypot(...d));
  });

/** Sketch (K) on a native body's face: its frame (planarFaceFrame; null: curved), centre (faceAxis) and box. */
export type FaceSketchFacts = { frame: Frame | null; center: V3 | null; box: [V3, V3] | null };
export const faceSketchAsync = (shape: Shape, faceId: number): Promise<FaceSketchFacts | Error> =>
  fact(shape, `ksketch:${faceId}`, async (ref) => {
    const p = places(shape, "face", [faceId])[0];
    const [frame, axis, facts] = await Promise.all([
      call<Frame | null>("planarFaceFrame", [ref, p]),
      call<[V3, V3]>("faceAxis", [ref, p]),
      call<{ box: [V3, V3] }[]>("outlineFacts", [[ref], [p]]),
    ]);
    return { frame, center: axis?.[0] ?? null, box: facts[0]?.box ?? null };
  });
export const cachedFaceSketch = (shape: Shape, faceId: number): FaceSketchFacts | Error | undefined => factOf(shape, `ksketch:${faceId}`) as FaceSketchFacts | Error | undefined;
