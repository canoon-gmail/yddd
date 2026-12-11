/**
 * main.ts's commands in the native doc kernel (kernel=native; mainNative.ts has the bodies): each takes body shapes
 * (native ones, or replicad ones read into the doc kernel on the way) and gives body shapes straight from the doc
 * kernel — ShapeRefs with their display meshes (a moved copy's moved from its source's in place, no meshing).
 * Callers check `goesNative` first; kernel=wasm they run kernel.ts as before.
 */
import { isMesh, isWire, type Geom, type Shape, type Tessellation, type Tip, type V3 } from "./kernel";
import { call, info } from "./kernelClient";
import * as kn from "./kernelApi.gen";
import { FULL_SOON_FACES, bodyWant, drop, idAt, isNShape, movedMesh, nativeBodies, nativeText, nativeView, nshape, nshapeOf, nshapes, placeOf, refFor, rotation } from "./mainNative";
import { read } from "./kernelClient";
import { meshTessellation, type ShapeRef } from "./shapeRef";
import { serializeShape } from "./kernel";

export { replicadOf } from "./mainNative";

/** A Move / Rotate step (viewport.ts TransformResult). */
export type Step = { type: "translate"; vector: V3 } | { type: "rotate"; angleDeg: number; axis: V3; center: V3 };

/**
 * This body shape is made natively (kernel=native: a solid / face, and a path — a Wire stand-in, mainNative pathShape;
 * a replicad wire read in on the way: Move / Rotate / Mirror / Scale / Duplicate / Array copies of paths are natively
 * made path bodies too). Callers meaning only solids / faces check the body's kind (`goesNativeSolid`).
 */
export const goesNative = (g: Geom | undefined | null): g is Shape => !!g && nativeBodies() && !isMesh(g);
/** goesNative, a solid / face (not a path). */
export const goesNativeSolid = (g: Geom | undefined | null): g is Shape => goesNative(g) && !isWire(g);

/** Timings of the native commands (ms; window.ydddNative.ops). */
export const opStats: Record<string, { n: number; ms: number }> = {};
let inFlight = 0;
/** A native command is waiting for the doc kernel (the busy dialog's Stop stops it there). */
export const nativeBusy = (): boolean => inFlight > 0;
export async function timed<T>(what: string, f: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  inFlight++;
  try {
    return await f();
  } finally {
    inFlight--;
    const s = (opStats[what] ??= { n: 0, ms: 0 });
    s.n++;
    s.ms += performance.now() - t0;
  }
}
(window as unknown as { ydddNative?: Record<string, unknown> }).ydddNative!.ops = opStats;

/** p ↦ R·p + t of a chain of steps. */
export function rigidOf(steps: Step[]): { R: number[]; t: V3 } {
  let R = [1, 0, 0, 0, 1, 0, 0, 0, 1], t: V3 = [0, 0, 0];
  const mul = (A: number[], B: number[]) => [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j]));
  const ap = (A: number[], v: V3): V3 => [A[0] * v[0] + A[1] * v[1] + A[2] * v[2], A[3] * v[0] + A[4] * v[1] + A[5] * v[2], A[6] * v[0] + A[7] * v[1] + A[8] * v[2]];
  for (const s of steps) {
    if (s.type === "translate") t = [t[0] + s.vector[0], t[1] + s.vector[1], t[2] + s.vector[2]];
    else {
      const Q = rotation(s.angleDeg, s.axis), c = s.center, qc = ap(Q, c), qt = ap(Q, t);
      R = mul(Q, R);
      t = [qt[0] + c[0] - qc[0], qt[1] + c[1] - qc[1], qt[2] + c[2] - qc[2]];
    }
  }
  return { R, t };
}

/** A body shape moved / turned by `steps` (kernel.ts translateShape / rotateShape in turn). */
export function transformed(shape: Shape, steps: Step[]): Promise<Shape> {
  return timed("transform", async () => {
    const src = await refFor(shape), m = src.mesh;
    const r = await call<ShapeRef>("transformShape", [src, steps], bodyWant(src.info.counts.faces, m ? "none" : "auto"));
    const { R, t } = rigidOf(steps);
    if (m) r.mesh = movedMesh(m, R, t);
    const out = await nshape(r);
    inheritTips(shape, out, R, t);
    // (only moved: its box is the source's moved, if known — as kernel.ts boundsOf's — for the gizmo put back on it)
    const box = knownBox(shape);
    if (box && !r.info.bbox && R.every((v, i) => v === (i % 4 === 0 ? 1 : 0))) boxes.set(out, [[box[0][0] + t[0], box[0][1] + t[1], box[0][2] + t[2]], [box[1][0] + t[0], box[1][1] + t[1], box[1][2] + t[2]]]);
    if (m?.standIn) lateFrom.set(out, { src: shape, R, t });
    return out;
  });
}

/**
 * Moved / copied shapes made while their source's display mesh was still a quick stand-in (a heavy one's real mesh
 * being made: mainNativeBg meshLaterNative): theirs is the source's real one moved, when it comes — not made again.
 */
const lateFrom = new WeakMap<object, { src: Shape; R: number[]; t: V3 }>();

/**
 * The display mesh of a native body shape shown as a stand-in (main.ts meshInBackground): a moved / copied one's from
 * its source's (lateFrom, through a chain of them), else `own` (the doc kernel's: meshLaterNative).
 */
export function lateMesh(shape: Shape, own: (s: Shape) => Promise<Tessellation | null>): Promise<Tessellation | null> {
  let p = lateDone.get(shape);
  if (p) return p;
  const from = lateFrom.get(shape);
  if (!from) return own(shape);
  p = (async () => {
    await lateMesh(from.src, own);
    lateFrom.delete(shape);
    const m = nativeView(from.src)?.root.mesh, v = nativeView(shape);
    if (!m || m.standIn || !v) return own(shape);
    const mm = movedMesh(m, from.R, from.t);
    v.root.mesh = mm;
    return meshTessellation(mm, (pl) => idAt(shape, "face", pl), (pl) => idAt(shape, "edge", pl)) as unknown as Tessellation;
  })();
  lateDone.set(shape, p);
  return p;
}
const lateDone = new WeakMap<object, Promise<Tessellation | null>>();

/** A moved / copied shape's tips (main.ts's dots) from its source's, moved — not asked for again (kernel.ts does the same). */
export function inheritTips(from: Shape, to: Shape, R: number[], t: V3): void {
  const c = dotCache.get(from);
  if (!c?.tips || dotCache.has(to)) return;
  const ap = (v: V3, shift: boolean): V3 => [0, 1, 2].map((i) => R[i * 3] * v[0] + R[i * 3 + 1] * v[1] + R[i * 3 + 2] * v[2] + (shift ? t[i] : 0)) as V3;
  dotCache.set(to, { centers: new Map(), tips: c.tips.map((tp) => ({ ...tp, at: ap(tp.at, true), axis: ap(tp.axis, false) })) });
}

/** A copy of a body shape (kernel.ts cloneShape): its text and mesh are its source's. */
export function cloned(shape: Shape): Promise<Shape> {
  return timed("clone", async () => {
    const src = await refFor(shape), m = src.mesh;
    const r = await call<ShapeRef>("cloneShape", [src], bodyWant(src.info.counts.faces, m ? "none" : "auto"));
    if (m) r.mesh = m;
    const out = nativeText(shape) !== undefined ? nshapeOf(r, nativeText(shape)!) : await nshape(r);
    inheritTips(shape, out, [1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0]);
    if (m?.standIn) lateFrom.set(out, { src: shape, R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] });
    return out;
  });
}

/** kernel.ts mirrorShape. */
export const mirrored = (shape: Shape, point: V3, normal: V3): Promise<Shape> =>
  timed("mirror", async () => {
    const src = await refFor(shape);
    return nshape(await call<ShapeRef>("mirrorShape", [src, point, normal], bodyWant(src.info.counts.faces)));
  });

/** kernel.ts scaleShape (f per axis). */
export const scaled = (shape: Shape, f: V3, center: V3): Promise<Shape> =>
  timed("scale", async () => {
    if (f.some((k) => !(k > 1e-6))) throw new Error("Scale must be greater than 0");
    const src = await refFor(shape);
    return nshape(await call<ShapeRef>("scaleShape", [src, f, center], bodyWant(src.info.counts.faces)));
  });

/**
 * main.ts applyBoolean's solid part (rustocc calls_main.rs booleanBody): the pieces' body shapes, largest first — or
 * why not: empty, broken, or a union's tools (indices) not touching.
 */
export function booleanBody(op: string, target: Shape, tools: Shape[]): Promise<{ parts: Shape[] } | { empty: true } | { broken: true } | { apart: number[] }> {
  return timed("boolean", async () => {
    const [t, ...ts] = await Promise.all([target, ...tools].map(refFor));
    const r = await call<Awaited<ReturnType<typeof kn.booleanBody>>>("booleanBody", [op, t, ts], bodyWant([t, ...ts].reduce((n, x) => n + x.info.counts.faces, 0)));
    if (r.empty) return { empty: true as const };
    if (r.valid === false) return { broken: true as const };
    if (r.apart) return { apart: r.apart };
    return { parts: await nshapes(r.parts!) };
  });
}

/** A replicad shape (made by code not migrated yet: a tool's primitive, a sketch's faces) as a native body shape. */
export function nativized(shape: Shape): Promise<Shape> {
  return timed("nativize", async () => {
    if (isNShape(shape)) return shape;
    const text = serializeShape(shape);
    const ref = await read(text, bodyWant(shape.faces.length));
    return nshapeOf(ref, text, shape);
  });
}

/** Several (read at once). */
export const nativizedAll = (shapes: Shape[]): Promise<Shape[]> => Promise.all(shapes.map(nativized));

/** Faces' / edges' ids of `from` → those of `to`, a moved / copied version of it (same places); null if they don't line up. */
export function movedIdsAny(from: Shape, to: Shape): { faces: Map<number, number>; edges: Map<number, number> } | null {
  const count = (s: Shape, k: "face" | "edge") => (nativeView(s) ?? null)?.info.counts[k === "face" ? "faces" : "edges"] ?? (k === "face" ? s.faces.length : s.edges.length);
  const out = { faces: new Map<number, number>(), edges: new Map<number, number>() };
  for (const k of ["face", "edge"] as const) {
    const n = count(from, k);
    if (n !== count(to, k)) return null;
    const m = k === "face" ? out.faces : out.edges;
    for (let p = 0; p < n; p++) m.set(idAt(from, k, p), idAt(to, k, p));
  }
  return out;
}

/** The face count of a body shape (no replicad lists made for a native one). */
export const faceCount = (s: Shape): number => nativeView(s)?.info.counts.faces ?? s.faces.length;

export { drop, placeOf, idAt, refFor };

/** A native body shape's box (kernel.ts shape.boundingBox.bounds: its full info's, else asked). */
export async function boundsAsync(shape: Shape): Promise<[V3, V3]> {
  const v = nativeView(shape);
  if (v?.info.bbox) return v.info.bbox;
  const known = boxes.get(shape);
  if (known) return known;
  if (!v) return shape.boundingBox.bounds as [V3, V3];
  const b = await kn.bounds(v);
  boxes.set(shape, b);
  return b;
}

/** A native body shape's box if it's here now (its full facts', or asked for by boundsAsync / nativeFacts); else null. */
export function knownBox(shape: unknown): [V3, V3] | null {
  const v = nativeView(shape);
  if (!v) return null;
  return v.info.bbox ?? boxes.get(shape as object) ?? null;
}

/** kernel.ts isPolyhedral (all faces planes, all edges lines) — a native body's from its facts. */
export function polyhedral(shape: Shape): boolean {
  const v = nativeView(shape);
  if (!v) return shape.faces.every((f) => f.geomType === "PLANE") && shape.edges.every((e) => e.geomType === "LINE");
  return v.info.faces.every((f) => f.type === "PLANE") && v.info.edges.every((e) => e.type === "LINE");
}

/** Selection dots of native bodies (main.ts updateDots): a face's centre (kernel.ts pointCenter) and the solid's tips (solidTips), by shape. */
type Dots = { center: { center: V3; normal: V3 } | null; tips: Tip[] };
type DotCache = { centers: Map<number, { center: V3; normal: V3 } | null>; tips?: Tip[] };
const dotCache = new WeakMap<object, DotCache>();

/** The dots if known (else null: dotsAsync). */
export function dotsOf(shape: Shape, faceId: number | undefined, tips: boolean): Dots | null {
  const c = dotCache.get(shape);
  if (!c) return null;
  if (faceId !== undefined && !c.centers.has(faceId)) return null;
  if (tips && !c.tips) return null;
  return { center: faceId !== undefined ? c.centers.get(faceId)! : null, tips: tips ? c.tips! : [] };
}

/** Ask the doc kernel for them (kept for dotsOf). */
export async function dotsAsync(shape: Shape, faceId: number | undefined, tips: boolean): Promise<void> {
  const v = nativeView(shape)!;
  const c: DotCache = dotCache.get(shape) ?? { centers: new Map() };
  dotCache.set(shape, c);
  const [pc, ts] = await Promise.all([faceId !== undefined && !c.centers.has(faceId) ? kn.pointCenter(v, placeOf(shape, "face", faceId)) : null, tips && !c.tips ? kn.solidTips(v) : null]);
  if (faceId !== undefined && !c.centers.has(faceId)) c.centers.set(faceId, pc);
  if (ts) c.tips = ts;
}

/**
 * What the Properties panel shows of a native body (main.ts renderProps): face types, face / edge counts (seams left
 * out), its box once its full facts are in (asked for then, `again` when they come); null for others.
 */
export function nativeFacts(shape: Shape, again: () => void, wantBox: (types: string[]) => boolean): { types: string[]; faces: number; edges: number; box: [V3, V3] | null } | null {
  const v = nativeView(shape);
  if (!v) return null;
  const types = v.info.faces.map((f) => f.type);
  if (!wantBox(types)) return { types, faces: v.info.counts.faces, edges: v.info.counts.edges - v.info.seamEdges.length, box: null };
  // (small: its full facts; big: only its box — full facts take seconds there, the doc kernel busy meanwhile)
  let box = v.full ? (v.info.bbox ?? null) : (boxes.get(shape) ?? null);
  if (!v.full && !box) {
    if (v.info.counts.faces <= FULL_SOON_FACES) void info(v).then(again, () => {});
    else if (!boxes.has(shape)) {
      boxes.set(shape, null);
      void kn.bounds(v).then((b) => (boxes.set(shape, b), again()), () => boxes.delete(shape));
    }
    box = null;
  }
  return { types, faces: v.info.counts.faces, edges: v.info.counts.edges - v.info.seamEdges.length, box };
}
const boxes = new WeakMap<object, [V3, V3] | null>();

/** A native body's face by id (the facade: geomType…). */
export const nativeFace = (shape: Shape, id: number) => nativeView(shape)?.face(id);

/** The doc kernel's id of a native body's shape (-1: not one). */
export const refId = (s: Shape): number => nativeView(s)?.root.id ?? -1;
