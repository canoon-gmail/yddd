/**
 * Faces and edges picked by name, not by number — for macros and, later, the headless CLI / MCP: "round the top rim
 * 2 mm" is `selectEdges(shape, "top_rim")`, and it still means the top rim after a hole is cut (edge numbers move).
 * Each name is a plain test of the shape as it is now (Z up, as it prints: the bed at the bottom):
 *   top / bottom   the flat faces facing straight up / down at the shape's highest / lowest such height
 *   sides          faces whose normal is level everywhere (a box's 4 walls, an upright cylinder or hole's wall)
 *   top_rim        the outer outline of the top faces (not the rims of holes in them)
 *   bottom_rim     the same of the bottom faces
 *   vertical       straight edges along Z
 *   holes          the rims of holes in flat faces (their inner outlines)
 *   sharp          edges where two faces meet at over 30° (not where they run on smoothly, e.g. a fillet's sides)
 * Seams (hidden, not pickable) are never given. Ids are hashCodes, as a click picks them.
 * With the native kernel (setting kernel=native) the `…Async` ones run in it (rustocc kernel::select, the same rules) for
 * a ShapeRef or a replicad shape with a native twin — ids still the shape's hashCodes; else these here.
 */
import type { Face } from "replicad";
import { edgesAlong, isFaceShape, normalAtUV, seamEdgeIds, shellSharpEdges, type Shape, type V3 } from "./kernel";
import { twinView } from "./kernelClient";
import * as kn from "./kernelApi.gen";
import type { ShapeRef } from "./shapeRef";

export const FACE_NAMES = ["top", "bottom", "sides"] as const;
export const EDGE_NAMES = ["top_rim", "bottom_rim", "vertical", "holes", "sharp"] as const;
export type FaceName = (typeof FACE_NAMES)[number];
export type EdgeName = (typeof EDGE_NAMES)[number];

/** Over this many degrees between two faces an edge is `sharp`. */
const SHARP_ANGLE = 30;

const sizeTol = (shape: Shape) => {
  const [lo, hi] = shape.boundingBox.bounds;
  return 1e-6 * Math.max(1, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
};

/** Flat faces facing straight up (`dir` 1) or down (−1) at the highest / lowest height any such face is. */
function capFaces(shape: Shape, dir: 1 | -1): Face[] {
  const flat = shape.faces.filter((f) => f.geomType === "PLANE" && dir * (f.normalAt().normalized().toTuple() as V3)[2] > 1 - 1e-6);
  if (!flat.length) return [];
  const z = (f: Face) => f.center.z, best = dir > 0 ? Math.max(...flat.map(z)) : Math.min(...flat.map(z)), tol = sizeTol(shape);
  return flat.filter((f) => Math.abs(z(f) - best) < tol);
}

function isSide(f: Face): boolean {
  if (f.geomType === "PLANE") return Math.abs((f.normalAt().normalized().toTuple() as V3)[2]) < 1e-6;
  const at = [0.1, 0.5, 0.9];
  try {
    return at.every((s) => at.every((t) => Math.abs(normalAtUV(f, s, t)[2]) < 1e-6));
  } catch {
    return false;
  }
}

/** Ids (in the shape's edge list) of the edges of the faces' outer or inner outlines. */
function outlineEdges(shape: Shape, faces: Face[], which: "outer" | "inner"): number[] {
  const out = new Set<number>();
  for (const f of faces) {
    const wires = which === "outer" ? [f.clone().outerWire()] : f.clone().innerWires();
    for (const w of wires) for (const e of w.edges) {
      const mine = f.edges.find((x) => x.isSame(e));
      if (mine) out.add(mine.hashCode);
    }
  }
  return [...out];
}

export function selectFaces(shape: Shape, name: FaceName): number[] {
  const faces = name === "top" ? capFaces(shape, 1) : name === "bottom" ? capFaces(shape, -1) : shape.faces.filter(isSide);
  return faces.map((f) => f.hashCode);
}

export function selectEdges(shape: Shape, name: EdgeName): number[] {
  let ids: number[];
  if (name === "top_rim" || name === "bottom_rim") ids = outlineEdges(shape, capFaces(shape, name === "top_rim" ? 1 : -1), "outer");
  else if (name === "vertical") ids = [...edgesAlong(shape, "vertical")];
  else if (name === "holes") ids = outlineEdges(shape, shape.faces.filter((f) => f.geomType === "PLANE"), "inner");
  // (shellSharpEdges gives every edge over 2° when none is over its angle: only the truly sharp ones kept)
  else ids = isFaceShape(shape) ? [] : shellSharpEdges(shape, new Set(), SHARP_ANGLE).filter((x) => x.angle > SHARP_ANGLE).map((x) => x.id);
  const seams = seamEdgeIds(shape);
  return ids.filter((id) => !seams.has(id));
}

/** A name, face or edge, → what it picks; an unknown name throws, listing the names there are. */
export function selectByName(shape: Shape, name: string): { kind: "face" | "edge"; ids: number[] } {
  if ((FACE_NAMES as readonly string[]).includes(name)) return { kind: "face", ids: selectFaces(shape, name as FaceName) };
  if ((EDGE_NAMES as readonly string[]).includes(name)) return { kind: "edge", ids: selectEdges(shape, name as EdgeName) };
  throw new Error(`No such name "${name}" — faces: ${FACE_NAMES.join(", ")}; edges: ${EDGE_NAMES.join(", ")}`);
}

/** Places the native kernel gave → the hashCodes of `n`'s faces / edges (a twin's view: the replicad shape's ids). */
const hashes = (n: ShapeRef, kind: "face" | "edge", places: number[]) => {
  const list = kind === "face" ? n.faces : n.edges;
  return places.map((p) => list[p].hashCode);
};

/** selectFaces, in the native kernel when the shape has one (see the top). */
export async function selectFacesAsync(shape: Shape | ShapeRef, name: FaceName): Promise<number[]> {
  const n = twinView(shape);
  return n ? hashes(n, "face", await kn.selectFaces(n, name)) : selectFaces(shape as Shape, name);
}

/** selectEdges, in the native kernel when the shape has one (see the top). */
export async function selectEdgesAsync(shape: Shape | ShapeRef, name: EdgeName): Promise<number[]> {
  const n = twinView(shape);
  return n ? hashes(n, "edge", await kn.selectEdges(n, name)) : selectEdges(shape as Shape, name);
}

/** selectByName, in the native kernel when the shape has one (see the top). */
export async function selectByNameAsync(shape: Shape | ShapeRef, name: string): Promise<{ kind: "face" | "edge"; ids: number[] }> {
  const n = twinView(shape);
  if (!n) return selectByName(shape as Shape, name);
  const r = await kn.selectByName(n, name);
  return { kind: r.kind, ids: hashes(n, r.kind, r.ids) };
}
