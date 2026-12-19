/**
 * main.ts on paths in the native doc kernel (kernel=native, step 3.5: "paths as doc-kernel shapes", agent PM): a path
 * body's shape is a native Wire stand-in (mainNative.ts pathShape — opened files' paths, Sketch Done's, Edge → Path's,
 * every op's on paths), its facts read from its ShapeRef (edges' types / ends / lengths, its box: the stand-in answers
 * them — mainNative subList / nshapeOf) and its ends from the doc kernel (pathFacts: pathEnds / extendEnds, asked for as
 * it's made). The rest here: what main.ts asks of a path that needs the doc kernel (rustocc calls_main.rs: extendPath,
 * edgePaths, walkPath, lineWire). Callers check mainNativeOps `goesNative` first; kernel=wasm they run kernel.ts as before.
 */
import { curveBounds, edgePaths, extendEnds, pathEnds, type Shape, type V3, type Wire } from "./kernel";
import { call, infoSoon } from "./kernelClient";
import { bodyWant, idAt, isNPath, isNShape, nativePath, nativeView, nshape, nshapes, PATH, pathFactsAsync, pathFactsNow, pathShape, pathView, placeOf, refFor } from "./mainNative";
import { timed } from "./mainNativeOps";
import type { ShapeRef } from "./shapeRef";

/** A path's ends (kernel.ts pathEnds): a native one's as asked for (null until then: factsFirst), else kernel.ts's. */
export function pathEndsNow(w: Wire): { point: V3; dir: V3 }[] | null {
  return isNShape(w) ? (pathFactsNow(w)?.ends ?? null) : pathEnds(w);
}

/** Scale's end grips (kernel.ts extendEnds): a native path's as asked for (undefined until then), else kernel.ts's. */
export function extendEndsNow(w: Wire): { point: V3; out: V3 }[] | null | undefined {
  if (!isNShape(w)) return extendEnds(w);
  const f = pathFactsNow(w);
  return f ? f.out : undefined;
}

/**
 * The native paths among `shapes` whose ends aren't here yet asked for — true: `again` runs when they come (the caller
 * returns, to run again then: what it reads of them is read synchronously).
 */
export function factsFirst(shapes: readonly unknown[], again: () => void, fail: (e: unknown) => void): boolean {
  const ask = shapes.filter((s) => isNPath(s) && !pathFactsNow(s));
  if (!ask.length) return false;
  void Promise.all(ask.map(pathFactsAsync)).then(again, fail);
  return true;
}

/** A path's box: a native one's full facts' (no replicad wire), else kernel.ts curveBounds. */
export function pathBox(w: Wire): [V3, V3] | null {
  return pathView(w)?.info.bbox ?? curveBounds(w);
}

/** Native bodies' edge boxes asked for (edgeBoxNow), by shape and edge id: the box (null: none), or on its way. */
const edgeBoxes = new WeakMap<object, Map<number, [V3, V3] | null | Promise<unknown>>>();

/**
 * kernel.ts curveBounds(shape, edgeId) of a native body's edge, from the doc kernel (the edgeBounds row — a replicad
 * copy of the body otherwise: Array copy's hover asked on every move). Known: the box (null: no such edge); else
 * undefined — asked for, `then` called once it has come (the hover / pick done again).
 */
export function edgeBoxNow(shape: Shape, edgeId: number, then?: () => void): [V3, V3] | null | undefined {
  let known = edgeBoxes.get(shape);
  if (!known) edgeBoxes.set(shape, (known = new Map()));
  const k = known.get(edgeId);
  if (k instanceof Promise) {
    if (then) void k.then(then);
    return undefined;
  }
  if (k !== undefined) return k;
  const p = placeOf(shape, "edge", edgeId);
  if (p < 0) return null;
  const m = known;
  const asked = refFor(shape)
    .then((r) => call<[V3, V3]>("edgeBounds", [r, p]))
    .then((b) => void m.set(edgeId, b), () => void m.set(edgeId, null));
  m.set(edgeId, asked);
  if (then) void asked.then(then);
  return undefined;
}

/**
 * kernel.ts smoothSurfaceFaces of a native body (by id), from its full facts (main.ts wholeSolidOf: no replicad copy);
 * undefined: not here yet — asked for (a click picks the face meanwhile).
 */
export function smoothFacesNow(shape: Shape): Set<number> | undefined {
  const v = nativeView(shape);
  if (!v) return undefined;
  if (!v.root.full) {
    infoSoon(v.root);
    return undefined;
  }
  return new Set((v.root.info.smoothFaces ?? []).map((p) => idAt(shape, "face", p)));
}

/** kernel.ts faceEdgeIds of a native body's face (by id), from its edges' facts (the faces each bounds); null: not native. */
export function faceEdgeIdsNow(shape: Shape, faceId: number): number[] | null {
  const v = nativeView(shape);
  if (!v) return null;
  const p = placeOf(shape, "face", faceId);
  return p < 0 ? [] : v.root.info.edges.flatMap((e, i) => (e.faces.includes(p) ? [idAt(shape, "edge", i)] : []));
}

/**
 * The faces a native body's edge bounds (by id), each with a centre and a normal, from the facts (main.ts outlineFaceAt:
 * no replicad copy) — the centre from the full facts (asked for if not here: the edge's middle meanwhile), the normal
 * at the face's middle (kernel.ts normalAt(centre): the same on a flat face). null: not native.
 */
export function edgeFacesNow(shape: Shape, edgeId: number): { id: number; center: V3; normal: V3 }[] | null {
  const v = nativeView(shape);
  if (!v) return null;
  const p = placeOf(shape, "edge", edgeId), e = p < 0 ? undefined : v.root.info.edges[p];
  if (!e) return [];
  if (!v.root.full) infoSoon(v.root);
  return e.faces.flatMap((fp) => {
    const f = v.root.info.faces[fp], center = f?.center ?? e.mid, normal = f?.axis?.[1] ?? f?.normal;
    return f && center && normal ? [{ id: idAt(shape, "face", fp), center, normal }] : [];
  });
}

/** main.ts selectedFaceMarks of one native body's item natively (the faceMarks row): its face (by id), or the whole (null). */
export const faceMarksOf = (shape: Shape, faceId: number | null): Promise<{ point: V3; kind: "vertex" | "center" }[]> =>
  timed("faceMarks", async () => call<{ point: V3; kind: "vertex" | "center" }[]>("faceMarks", [await refFor(shape), faceId === null ? null : placeOf(shape, "face", faceId)]));

/** Native bodies' edges' straightness asked for (edgeShapeNow: a B-spline / Bézier edge), by shape and edge id. */
const straight = new WeakMap<object, Map<number, boolean | Promise<unknown>>>();

/**
 * kernel.ts lineOfEdge / circleOfEdge of a native body's edge (by id), from its facts — no replicad copy (main.ts
 * slideEdgeAt: G's hover / click on an edge): a straight edge's ends, a circle's centre / axis / radius. A B-spline /
 * Bézier edge straight or not (kernel.ts isStraightEdge) is asked of the doc kernel (edgeInfo) the first time —
 * undefined till it has come. null: not native.
 */
export function edgeShapeNow(shape: Shape, edgeId: number): { line: [V3, V3] | null; circle: { center: V3; normal: V3; r: number } | null } | null | undefined {
  const v = nativeView(shape);
  if (!v) return null;
  const p = placeOf(shape, "edge", edgeId), e = p < 0 ? undefined : v.root.info.edges[p];
  if (!e) return { line: null, circle: null };
  const line = (): [V3, V3] | null => (e.start && e.end ? [e.start, e.end] : null);
  if (e.type === "LINE") return { line: line(), circle: null };
  if (e.type === "CIRCLE") return { line: null, circle: e.circle ? { center: e.circle.center, normal: e.circle.normal, r: e.circle.radius } : null };
  if (e.type !== "BSPLINE_CURVE" && e.type !== "BEZIER_CURVE") return { line: null, circle: null };
  let known = straight.get(shape);
  if (!known) straight.set(shape, (known = new Map()));
  const k = known.get(edgeId);
  if (typeof k === "boolean") return { line: k ? line() : null, circle: null };
  if (!k) {
    const m = known;
    m.set(edgeId, refFor(shape).then((r) => call<{ type: string }>("edgeInfo", [r, p])).then((i) => void m.set(edgeId, i.type === "line"), () => void m.set(edgeId, false)));
  }
  return undefined;
}

/** kernel.ts BOOLEAN_FUZZ: closer than this, two solids touch (shapesTouch). */
const BOOLEAN_FUZZ = 1e-5;

/** kernel.ts shapesTouch of two native bodies natively (the touches row: boxes, then their distance under the fuzz). */
export const touchesAsync = (a: Shape, b: Shape): Promise<boolean> =>
  timed("touches", async () => call<boolean>("touches", [await refFor(a), await refFor(b), BOOLEAN_FUZZ]));

/** Native bodies' non-circle curved edges asked whether they are circles (circleOfNow), by shape and edge id. */
const circles = new WeakMap<object, Map<number, { center: V3; normal: V3; radius: number } | null | Promise<unknown>>>();

/**
 * kernel.ts circleOf of a native body's edge (by id), no replicad copy (Circular copy's hover / pick of a circle edge):
 * a CIRCLE edge's from its facts; another curve (a circle too?) asked of the doc kernel (the circleOf row) the first
 * time — undefined till it has come. A line: null.
 */
export function circleOfNow(shape: Shape, edgeId: number): { center: V3; normal: V3; radius: number } | null | undefined {
  const v = nativeView(shape);
  const p = placeOf(shape, "edge", edgeId), e = v && p >= 0 ? v.root.info.edges[p] : undefined;
  if (!e || e.type === "LINE") return null;
  if (e.type === "CIRCLE") return e.circle ?? null;
  let known = circles.get(shape);
  if (!known) circles.set(shape, (known = new Map()));
  const k = known.get(edgeId);
  if (k !== undefined && !(k instanceof Promise)) return k;
  if (!k) {
    const m = known;
    m.set(edgeId, refFor(shape).then((r) => call<{ center: V3; normal: V3; radius: number } | null>("circleOf", [r, p])).then((c) => void m.set(edgeId, c), () => void m.set(edgeId, null)));
  }
  return undefined;
}

/** kernel.ts edgeChain natively (the edgeChain row): the edges running on smoothly from a native body's edge, by id. */
export const edgeChainIds = (shape: Shape, edgeId: number): Promise<number[]> =>
  timed("edgeChain", async () => (await call<number[]>("edgeChain", [await refFor(shape), placeOf(shape, "edge", edgeId)])).map((p) => idAt(shape, "edge", p)));

/** kernel.ts extendPath: a native path. */
export const extended = (w: Wire, d0: number, d1: number): Promise<Wire> =>
  timed("extendPath", async () => nativePath("extendPath", [await refFor(w as unknown as Shape), d0, d1]));

/** kernel.ts edgePaths (Edge → Path, Shift+D on edges) of a body's edges by id: native paths. */
export const edgePathsOf = (shape: Shape | Wire, edgeIds: number[]): Promise<Wire[]> =>
  timed("edgePaths", async () => {
    const places = [...new Set(edgeIds)].map((id) => placeOf(shape as Shape, "edge", id)).filter((p) => p >= 0);
    const refs = await call<ShapeRef[]>("edgePaths", [await refFor(shape as Shape), places], PATH);
    return (await nshapes(refs)) as unknown as Wire[];
  });

/** kernel.ts edgePaths: natively for a native body (or any, kernel=native), else kernel.ts's now. */
export const edgePathsAny = (shape: Shape | Wire, edgeIds: number[], native: boolean): Wire[] | Promise<Wire[]> =>
  native ? edgePathsOf(shape, edgeIds) : edgePaths(shape, edgeIds);

/** kernel.ts lineWire: a native path a–b. */
export const lineWireNative = (a: V3, b: V3): Promise<Wire> => nativePath("lineWire", [a, b]);

/** kernel.ts walkPath's answers (Array along a path): length, closed, normal, nearest(near), at(s) for each of `at`. */
export type Walked = { length: number; closed: boolean; normal: V3 | null; s0: number | null; at: { p: V3; t: V3 }[] };
export const walked = (w: Wire, near: V3 | null, at: number[]): Promise<Walked> =>
  timed("walkPath", async () => call<Walked>("walkPath", [await refFor(w as unknown as Shape), near, at]));

/** The native path body shape of a doc-kernel wire (re-exported for main.ts). */
export { pathShape };


/** kernel.ts isEdgeLoop (Duplicate: a closed loop of edges copied as a face) from a native body's edge facts; undefined: not native. */
export function isEdgeLoopNow(shape: Shape, edgeIds: number[]): boolean | undefined {
  const v = nativeView(shape);
  if (!v) return undefined;
  const ptKey = (p: V3 | null) => (p ?? [NaN, NaN, NaN]).map((x) => Math.round(x * 1e5)).join();
  const ids = new Set(edgeIds);
  const edges = v.edges.filter((e) => ids.has(e.hashCode)).map((e) => [ptKey(e.facts.start), ptKey(e.facts.end)]);
  if (!edges.length || edges.length !== ids.size) return false;
  const count = new Map<string, number>();
  for (const e of edges) for (const k of e) count.set(k, (count.get(k) ?? 0) + 1);
  if ([...count.values()].some((n) => n !== 2)) return false;
  // (kernel.ts chainEdges: one chain through them all — else two separate loops)
  const left = [...edges];
  let [head, tail] = left.shift()!;
  while (left.length) {
    const i = left.findIndex((e) => e.includes(tail));
    if (i >= 0) {
      const [a, b] = left.splice(i, 1)[0];
      tail = a === tail ? b : a;
      continue;
    }
    const j = left.findIndex((e) => e.includes(head));
    if (j < 0) return false;
    const [a, b] = left.splice(j, 1)[0];
    head = a === head ? b : a;
  }
  return true;
}

/**
 * Fit to paths (main.ts fitToPaths / followFits): kernel.ts fitCirclesToPaths of face bodies' shapes (their first
 * faces) between two paths — each one's kind as fitToPaths' isCircle reads it ("circle" / "belt"; null: neither, not
 * fitted) and its fitted face body shape (null: its plane misses a path, a belt too short there).
 */
export const fitted = (circles: Shape[], paths: [Wire, Wire]): Promise<{ kinds: ("circle" | "belt" | null)[]; made: (Shape | null)[] }> =>
  timed("fitCirclesToPaths", async () => {
    const refs = await Promise.all([...circles, ...(paths as unknown as Shape[])].map(refFor));
    const r = await call<{ kinds: ("circle" | "belt" | null)[]; made: (ShapeRef | null)[] }>("fitCirclesToPaths", [refs.slice(0, circles.length), refs.slice(circles.length)], bodyWant(1));
    return { kinds: r.kinds, made: await Promise.all(r.made.map((m) => (m ? nshape(m) : null))) };
  });

/** kernel.ts edgeLoopFace (Duplicate / Ctrl+C of a closed loop of a body's edges, by id): the flat face body shape. */
export const loopFace = (shape: Shape, edgeIds: number[]): Promise<Shape> =>
  timed("edgeLoopFace", async () => {
    const places = edgeIds.map((id) => placeOf(shape, "edge", id)).filter((p) => p >= 0);
    return nshape(await call<ShapeRef>("edgeLoopFace", [await refFor(shape), places], bodyWant(1)));
  });

/**
 * Duplicate / Ctrl+C of a body's face by id (kernel.ts cloneShape(findFace(…)); rustocc faceDuplicate: a flat one's heavy
 * B-spline edges fitted again within 0.001 mm — a Subtract's 632-pole hole edge: Offset 1.7 s → 28 ms): a face body
 * shape; null: no such face.
 */
export const faceCopied = (shape: Shape, faceId: number): Promise<Shape | null> =>
  timed("faceCopy", async () => {
    const p = placeOf(shape, "face", faceId);
    return p < 0 ? null : nshape(await call<ShapeRef>("faceDuplicate", [await refFor(shape), p], bodyWant(1)));
  });
