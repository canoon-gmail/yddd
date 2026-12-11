/**
 * main.ts on paths in the native doc kernel (kernel=native, step 3.5: "paths as doc-kernel shapes", agent PM): a path
 * body's shape is a native Wire stand-in (mainNative.ts pathShape — opened files' paths, Sketch Done's, Edge → Path's,
 * every op's on paths), its facts read from its ShapeRef (edges' types / ends / lengths, its box: the stand-in answers
 * them — mainNative subList / nshapeOf) and its ends from the doc kernel (pathFacts: pathEnds / extendEnds, asked for as
 * it's made). The rest here: what main.ts asks of a path that needs the doc kernel (rustocc calls_main.rs: extendPath,
 * edgePaths, walkPath, lineWire). Callers check mainNativeOps `goesNative` first; kernel=wasm they run kernel.ts as before.
 */
import { curveBounds, edgePaths, extendEnds, pathEnds, type Shape, type V3, type Wire } from "./kernel";
import { call } from "./kernelClient";
import { isNPath, isNShape, nativePath, nativeView, nshapes, PATH, pathFactsAsync, pathFactsNow, pathShape, pathView, placeOf, refFor } from "./mainNative";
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
