/**
 * main.ts's copying commands in the native doc kernel (kernel=native, step 3.5 main.ts batch 3): Array copy, Circular
 * copy, Array along a path, a cut copy's pieces put in its place (cutLikeSource), linked copies made again
 * (linkCopies) — each copy one chain of Move / Rotate steps (main.ts arrayPlacement's `steps`), all copies of a shape
 * in one doc-kernel call (rustocc calls_main.rs transformCopies), their display meshes moved from their source's in
 * place (no meshing). Callers check mainNativeOps `goesNative` first; kernel=wasm they run kernel.ts as before.
 *
 * Boxes: the panels read the objects' boxes synchronously (the centre a circular copy goes round from, a row's size):
 * `boxesAsync` asks the doc kernel for the native ones before the panel opens, `boxNow` reads them then (a native
 * body's full facts' box, else the one asked for; a replicad shape's kernel.ts boundsOf).
 */
import { boundsOf, frameOnPlane, probePoints, type Geom, type Shape, type V3 } from "./kernel";
import { call, info as kinfo, type Want } from "./kernelClient";
import { FULL_SOON_FACES, bodyWant, isNShape, movedMesh, nativeView, nshape, refFor } from "./mainNative";
import { boundsAsync, inheritTips, rigidOf, timed, type Step } from "./mainNativeOps";
import type { EdgeFacts, FaceFacts, ShapeInfo, ShapeRef } from "./shapeRef";

// ---------------------------------------------------------------- boxes

const known = new WeakMap<object, [V3, V3]>();

/** A body shape's box now: a native one's (its full facts', else asked for by boxesAsync), else kernel.ts boundsOf. */
export function boxNow(s: Geom): [V3, V3] {
  if (isNShape(s)) {
    const b = nativeView(s)?.info.bbox ?? known.get(s);
    if (b) return b;
  }
  return boundsOf(s);
}

/** The native ones' boxes asked for (at once) so boxNow has them. */
export async function boxesAsync(shapes: Geom[]): Promise<void> {
  await Promise.all(shapes.map(async (s) => {
    if (!isNShape(s) || nativeView(s)?.info.bbox || known.has(s)) return;
    known.set(s, await boundsAsync(s as Shape));
  }));
}

// ---------------------------------------------------------------- probe points

/** kernel.ts probePoints' 8 first points of native shapes (main.ts: an array's copies still where it put them?). */
const probes = new WeakMap<object, V3[]>();
const PROBES = 8;

/** kernel.ts probePoints (max ≤ 8): a native shape's as asked for by probesAsync (or moved from its source's), else kernel.ts's. */
export function probesNow(s: Geom, max = PROBES): V3[] {
  const p = isNShape(s) ? probes.get(s) : undefined;
  return p ? p.slice(0, max) : probePoints(s, max);
}

/** The native ones' probe points asked for (at once) so probesNow has them. */
export async function probesAsync(shapes: Geom[]): Promise<void> {
  await Promise.all(shapes.map(async (s) => {
    const v = isNShape(s) ? nativeView(s) : null;
    if (!v || probes.has(s)) return;
    probes.set(s, await probePoints_(v));
  }));
}
const probePoints_ = (v: ShapeRef): Promise<V3[]> => call<V3[]>("probePoints", [v, PROBES]);

/** Boxes and probe points of the native ones (a copying panel reads both). */
export const prepAsync = (shapes: Geom[]): Promise<unknown> => Promise.all([boxesAsync(shapes), probesAsync(shapes)]);

/**
 * Whether boxNow / probesNow have the native ones' box and probe points (prepAsync done): else reading them now would
 * make their replicad shapes (main.ts waits for prepAsync instead: an opened file's arrays, the Bodies panel).
 */
export const factsReady = (shapes: (Geom | undefined)[]): boolean =>
  shapes.every((s) => !s || !isNShape(s) || (probes.has(s) && !!(nativeView(s)?.info.bbox ?? known.get(s))));

// ---------------------------------------------------------------- copies

/** Stats: the transformCopies calls' time (ms). */
export const copyStats = { callMs: 0, fullMoved: 0 };
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/**
 * Copies of a body shape, copy i moved by `chains[i]` ([]: a copy in place) — kernel.ts cloneShape then
 * translateShape / rotateShape in turn, for each.
 */
export function copiesOf(shape: Shape, chains: Step[][]): Promise<Shape[]> {
  return timed("copies", async () => {
    if (!chains.length) return [];
    const src = await refFor(shape), m = src.mesh;
    // (the source's probe points too, if not known: the copies' are theirs moved — the Bodies panel checks them at once)
    const t0 = performance.now();
    // (their fast facts are their source's moved — not worked out again: ~75 ms each for 428 faces)
    const want: Want = { ...bodyWant(src.info.counts.faces, m ? "none" : "auto"), info: null };
    // (and the source's full facts — centres, areas, box, volume —: the copies' are theirs moved, not each worked out
    // again in the background; asked for now if they're on their way, as a new shape's are — FULL_SOON_FACES)
    const fullP = src.full ? Promise.resolve(src.info) : src.info.counts.faces <= FULL_SOON_FACES ? kinfo(src).catch(() => null) : Promise.resolve(null);
    const [refs, , srcFull] = await Promise.all([call<ShapeRef[]>("transformCopies", [src, chains], want), probesAsync([shape]), fullP]);
    copyStats.callMs += performance.now() - t0;
    const box = isNShape(shape) ? (nativeView(shape)?.info.bbox ?? known.get(shape)) : undefined;
    const pts = isNShape(shape) ? probes.get(shape) : undefined;
    return Promise.all(refs.map(async (r, i) => {
      const { R, t } = rigidOf(chains[i]);
      const moved = R.every((v, k) => Math.abs(v - IDENTITY[k]) < 1e-15);
      // (full: its box moved too — turned, its own box asked for: a quick read, beside other reads)
      r.info = srcFull?.level === "full" ? movedFullInfo(srcFull, R, t, moved ? null : await call<[V3, V3]>("bounds", [r]).catch(() => undefined)) : movedInfo(src.info, R, t);
      if (r.info.level === "full") copyStats.fullMoved++;
      if (m) r.mesh = movedMesh(m, R, t);
      const out = await nshape(r);
      inheritTips(shape, out, R, t);
      // (moved only: its box is its source's moved — no asking)
      if (box && !r.info.bbox && moved) known.set(out, [[box[0][0] + t[0], box[0][1] + t[1], box[0][2] + t[2]], [box[1][0] + t[0], box[1][1] + t[1], box[1][2] + t[2]]]);
      // (its probe points: its source's moved — the same vertices in the same order)
      if (pts) probes.set(out, pts.map((p) => [0, 1, 2].map((k) => R[k * 3] * p[0] + R[k * 3 + 1] * p[1] + R[k * 3 + 2] * p[2] + t[k]) as V3));
      return out;
    }));
  });
}

/** Several shapes' copies (one call each, at once): out[i] = shapes[i]'s copies by chains[i]. */
export const copiesOfAll = (items: { shape: Shape; chains: Step[][] }[]): Promise<Shape[][]> => Promise.all(items.map((x) => copiesOf(x.shape, x.chains)));

/** One body shape moved by `steps` ([]: itself). */
export async function placed(shape: Shape, steps: Step[]): Promise<Shape> {
  return steps.length ? (await copiesOf(shape, [steps]))[0] : shape;
}

/**
 * A shape's full facts moved rigidly (p ↦ R·p + t): a moved copy's — movedInfo's, + each face's centre / area / axis /
 * centre of curvature / sketch frame (kernel.ts frameOnPlane of the moved centre and normal) / outline / pointCenter,
 * volume and area as they are; the box moved (`box` null: only moved — R the identity), else `box` (asked for; undefined:
 * not known — then the fast facts only).
 */
export function movedFullInfo(i: ShapeInfo, R: number[], t: V3, box: [V3, V3] | null | undefined): ShapeInfo {
  const fast = movedInfo(i, R, t);
  if (box === undefined) return fast;
  const way = (v: V3): V3 => [0, 1, 2].map((k) => R[k * 3] * v[0] + R[k * 3 + 1] * v[1] + R[k * 3 + 2] * v[2]) as V3;
  const at = (v: V3): V3 => way(v).map((x, k) => x + t[k]) as V3;
  const faces = i.faces.map((f, k): FaceFacts => {
    const out: FaceFacts = { ...fast.faces[k] };
    if (f.center !== undefined) out.center = f.center && at(f.center);
    if (f.area !== undefined) out.area = f.area;
    if (f.axis) out.axis = [at(f.axis[0]), way(f.axis[1])];
    if (f.curvedCenter) out.curvedCenter = at(f.curvedCenter);
    if (f.frame) out.frame = frameOnPlane(f.center ? at(f.center) : at(f.frame.origin), way(f.frame.z));
    if (f.outer) out.outer = f.outer;
    if (f.inner) out.inner = f.inner;
    if (f.pointCenter) {
      const p = f.pointCenter;
      out.pointCenter = { center: at(p.center), normal: way(p.normal), ...(p.circle !== undefined ? { circle: p.circle } : {}), ...(p.corners ? { corners: p.corners.map(at) } : {}) };
    }
    return out;
  });
  const bbox: [V3, V3] | null = box ?? (i.bbox ? [at(i.bbox[0]), at(i.bbox[1])] : null);
  return { ...fast, level: "full", faces, bbox, ...(i.volume !== undefined ? { volume: i.volume } : {}), ...(i.area !== undefined ? { area: i.area } : {}) };
}

/** A shape's fast facts moved rigidly (p ↦ R·p + t): a moved copy's (types, counts, lengths, faces kept; points and ways moved). */
export function movedInfo(i: ShapeInfo, R: number[], t: V3): ShapeInfo {
  const way = (v: V3): V3 => [0, 1, 2].map((k) => R[k * 3] * v[0] + R[k * 3 + 1] * v[1] + R[k * 3 + 2] * v[2]) as V3;
  const at = (v: V3): V3 => way(v).map((x, k) => x + t[k]) as V3;
  const opt = (v: V3 | null | undefined, f: (x: V3) => V3): V3 | null => (v ? f(v) : null);
  const faces = i.faces.map((f): FaceFacts => ({ type: f.type, normal: opt(f.normal, way) }));
  const edges = i.edges.map((e): EdgeFacts => {
    const { circle, loopCenter } = e;
    return {
      type: e.type,
      length: e.length,
      closed: e.closed,
      faces: e.faces,
      start: opt(e.start, at),
      end: opt(e.end, at),
      mid: opt(e.mid, at),
      ...(circle ? { circle: { center: at(circle.center), normal: way(circle.normal), radius: circle.radius } } : {}),
      ...(loopCenter ? { loopCenter: at(loopCenter) } : {}),
      // (info.rs: a cone's tip / a sphere's pole)
      ...((e as { degenerated?: boolean }).degenerated ? { degenerated: true } : {}),
    };
  });
  return { level: "fast", kind: i.kind, type: i.type, counts: i.counts, heavy: i.heavy, faces, edges, seamEdges: i.seamEdges, nearSmoothEdges: i.nearSmoothEdges };
}
