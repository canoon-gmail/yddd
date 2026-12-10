/**
 * sketch.ts's kernel work through the native doc kernel (step 3.5; rustocc crates/kernel-host/src/calls_sketch.rs).
 *
 * Regions: what sketch.ts works out from its outlines without making a body — Join's belts, the Bridge, a joined
 * group's merged view — as one expression of outlines joined / cut (`SketchRegion`), evaluated by the native kernel in
 * one call (sketchRegionLoops / sketchRegionMesh: no faces left over to release), or here with kernel.ts (kernel=wasm,
 * and the Electron build: the same kernel.ts calls in the same order as before).
 *
 * onPlane: from a body's native twin's facts (straight edges: their points from the exact ends; circles: their whole
 * span from centre, normal and radius) — undefined if it has no twin or an edge is neither (read with replicad then).
 */
import { flatFaceBoolean, joinFlatFaces, sketchFaces, tessellate, type Shape, type SketchLoop, type V3 } from "./kernel";
import { call, isNative, nativeFunctions, twinView } from "./kernelClient";
import { bodyWant, nativeBodies, nshape } from "./mainNative";
import type { ShapeRef } from "./shapeRef";
import { sketchRegionLoops, sketchRegionMesh } from "./kernelApi.gen";
import { readMesh } from "./shapeRef";

/**
 * Outlines joined / cut: an outline → its face (`sketchFaces(l, [], n)[0]`); `{outer, holes}` → sketchFaces(outer, holes,
 * n); `{join}` → joinFlatFaces of all their faces; `{cut, by}` → each face of `cut` less all of `by`'s
 * (flatFaceBoolean "subtract"; `by` empty: `cut` as it is).
 */
export type SketchRegion = SketchLoop | { outer: SketchLoop; holes: SketchLoop[] } | { join: SketchRegion[] } | { cut: SketchRegion; by: SketchRegion[] };

/** Whether sketch.ts's regions go to the native kernel (kernel=native, running, with the rows). */
export const nativeRegions = (): boolean => isNative() && nativeFunctions.has("sketchRegionLoops") && nativeFunctions.has("sketchRegionMesh");

/** A region's faces with kernel.ts (the WASM kernel). */
export function regionFaces(r: SketchRegion, n: V3): Shape[] {
  if ("kind" in r) return [sketchFaces(r, [], n)[0] as unknown as Shape];
  if ("outer" in r) return sketchFaces(r.outer, r.holes, n) as unknown as Shape[];
  if ("join" in r) return joinFlatFaces(r.join.flatMap((x) => regionFaces(x, n)) as never, n) as unknown as Shape[];
  const faces = regionFaces(r.cut, n), by = r.by.flatMap((x) => regionFaces(x, n));
  return by.length ? faces.flatMap((f) => flatFaceBoolean("subtract", f, by) as unknown as Shape[]) : faces;
}

/** A region's faces' outlines (sketchOfShape's loops), natively. */
export function nativeRegionLoops(r: SketchRegion, n: V3, name: string): Promise<SketchLoop[]> {
  return sketchRegionLoops(r, n, name);
}

/** A merged view: triangles (positions, indices) and edge segments, as sketch.ts groupView builds from tessellate. */
export interface RegionMesh {
  pos: ArrayLike<number>;
  idx: ArrayLike<number>;
  seg: ArrayLike<number>;
}

/** A region's faces' display meshes joined into one (kernel.ts tessellate per face), with kernel.ts. */
export function regionMesh(faces: Shape[]): RegionMesh {
  const pos: number[] = [], idx: number[] = [], seg: number[] = [];
  for (const f of faces) {
    const t = tessellate(f);
    const o = pos.length / 3;
    pos.push(...t.faces.vertices);
    idx.push(...t.faces.triangles.map((k) => k + o));
    seg.push(...t.edges.lines);
  }
  return { pos, idx, seg };
}

/** The same natively (one YMS1 mesh per face, joined). */
export async function nativeRegionMesh(r: SketchRegion, n: V3): Promise<RegionMesh> {
  const ms = (await sketchRegionMesh(r, n)).map(readMesh);
  const nv = ms.reduce((t, m) => t + m.positions.length, 0), ni = ms.reduce((t, m) => t + m.indices.length, 0), ns = ms.reduce((t, m) => t + m.edgeLines.length, 0);
  const pos = new Float32Array(nv), idx = new Uint32Array(ni), seg = new Float32Array(ns);
  let v = 0, i = 0, s = 0;
  for (const m of ms) {
    pos.set(m.positions, v);
    for (let k = 0; k < m.indices.length; k++) idx[i + k] = m.indices[k] + v / 3;
    seg.set(m.edgeLines, s);
    v += m.positions.length;
    i += m.indices.length;
    s += m.edgeLines.length;
  }
  return { pos, idx, seg };
}

/**
 * sketch.ts onPlane from the twin's facts: every edge's points at t = 0, ¼, ½, ¾, 1 within 1e-6 · max(1, |p|) of the
 * plane through `o` with normal `z`. Straight edges: the points from the exact ends (replicad pointAt on a line made from
 * two points). Circles: true if the whole circle is that close (centre, radius, normal), false if its start / middle /
 * end isn't. Undefined: no twin, or not decided here (other curves, a tilt within the tolerance) — read with replicad.
 */
export function nativeOnPlane(shape: unknown, o: V3, z: V3): boolean | undefined {
  const t = twinView(shape);
  if (!t) return undefined;
  const dot = (p: V3, q: V3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const sub = (p: V3, q: V3): V3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
  const near = (p: V3) => Math.abs(dot(sub(p, o), z)) < 1e-6 * Math.max(1, Math.hypot(...p));
  let unsure = false;
  for (const e of t.edges) {
    const f = e.facts, a = f.start, b = f.end;
    if (!a || !b) return undefined;
    if (f.type === "LINE") {
      if (![0, 0.25, 0.5, 0.75, 1].every((k) => near([a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1]), a[2] + k * (b[2] - a[2])]))) return false;
      continue;
    }
    if (![a, f.mid, b].every((p) => p && near(p))) return false;
    const c = f.circle;
    if (f.type !== "CIRCLE" || !c) {
      unsure = true;
      continue;
    }
    // (the circle's farthest from the plane: |d(centre)| + r·|z × n|·…: r · sin of the tilt)
    const n = c.normal, zn = dot(z, n), tilt = Math.sqrt(Math.max(0, dot(z, z) - zn * zn / Math.max(dot(n, n), 1e-300)));
    const far = Math.abs(dot(sub(c.center, o), z)) + c.radius * tilt;
    if (far < 1e-6 * Math.max(1, Math.hypot(...c.center) - c.radius)) continue;
    unsure = true;
  }
  return unsure ? undefined : true;
}

/**
 * Sketch Done's faces made in the doc kernel (kernel=native): each outline with its holes (sketchFaces rows) and each
 * group of joined outlines (`groups`: their regions — sketchRegion) as native bodies' shapes, in the order kernel.ts
 * gives them. null: not natively (kernel=wasm, or a row missing) — sketchFaces / regionFaces as before.
 */
export function nativeSketchFaces(outlines: { outer: SketchLoop; holes: SketchLoop[] }[], groups: SketchRegion[], n: V3): Promise<Shape[]> | null {
  if (!nativeBodies() || !nativeFunctions.has("sketchFaces") || !nativeFunctions.has("sketchRegion")) return null;
  return (async () => {
    const lists = await Promise.all([
      ...outlines.map((o) => call<ShapeRef[]>("sketchFaces", [o.outer, o.holes, n], bodyWant(0))),
      ...groups.map((g) => call<ShapeRef[]>("sketchRegion", [g, n], bodyWant(0))),
    ]);
    return Promise.all(lists.flat().map((r) => nshape(r)));
  })();
}
