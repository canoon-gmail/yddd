/**
 * main.ts's last commands that went to WASM OpenCascade with kernel=native (2026-12-12) — each a row of rustocc
 * crates/kernel-host/src/calls_main.rs (tests/calls_fallback_rows.rs: = kernel.ts): Thicken, Hull, Round tip, Pull to a
 * point, Project, Move edge, Divide face's Done, the Guide tool's edge sides, a side wall's double click. Results are
 * body shapes straight from the doc kernel (mainNative.ts stand-ins); previews unless `keep`.
 */
import type { RefEdge, Shape, Tip, V3 } from "./kernel";
import { call } from "./kernelClient";
import { drop, idAt, nativeView, placeOf, refFor } from "./mainNative";
import { asBody, places, wantFor } from "./mainNativeEdit";
import { timed } from "./mainNativeOps";
import type { ShapeRef } from "./shapeRef";

/** A face to work on: a face body's faces (all of them), or one face of a solid (by id). */
export type FacePick = { body: Shape } | { shape: Shape; faceId: number };

/** The doc kernel's shapes for `picks`: face bodies as they are, a solid's face copied out (faceCopy) — `copies` dropped after. */
async function faceRefs(picks: FacePick[]): Promise<{ refs: ShapeRef[]; copies: ShapeRef[] }> {
  const copies: ShapeRef[] = [];
  const refs = await Promise.all(picks.map(async (p) => {
    if ("body" in p) return refFor(p.body);
    const r = await call<ShapeRef>("faceCopy", [await refFor(p.shape), places(p.shape, "face", [p.faceId])[0]], { mesh: "none", info: null });
    copies.push(r);
    return r;
  }));
  return { refs, copies };
}

/** kernel.ts thickenFaces of the picked faces (sewn together across bodies): Thicken's solids. */
export const thickened = (picks: FacePick[], t: number, side: number, keep: boolean): Promise<Shape[]> =>
  timed(keep ? "thicken" : "thicken preview", async () => {
    const { refs, copies } = await faceRefs(picks);
    try {
      const made = await call<ShapeRef[]>("thickenFacesOf", [refs, t, side], wantFor(6 * picks.length, keep));
      return await Promise.all(made.map((r) => asBody(r, keep)));
    } finally {
      drop(copies);
    }
  });

/** kernel.ts sphereOf of a native body: its centre and radius if it's a sphere. */
export const sphereOfAsync = async (s: Shape): Promise<{ center: V3; r: number } | null> => call("sphereOf", [await refFor(s)]);

/** kernel.ts hullSpheres: Hull's solid. */
export const hulled = (a: { center: V3; r: number }, b: { center: V3; r: number }, keep: boolean): Promise<Shape> =>
  timed(keep ? "hull" : "hull preview", async () => asBody(await call<ShapeRef>("hullSpheres", [a, b], wantFor(3, keep)), keep));

/** kernel.ts roundTip: the solid with `tip` (solidTips') rounded by a ball of radius `r`. */
export const roundedTip = (s: Shape, tip: Tip, r: number, keep: boolean): Promise<Shape> =>
  timed(keep ? "roundTip" : "roundTip preview", async () => {
    const src = await refFor(s);
    return asBody(await call<ShapeRef>("roundTip", [src, tip, r], wantFor(src.info.counts.faces + 2, keep)), keep);
  });

/** kernel.ts pointCenter of a native body's face (Pull to a point's centre dot, its size). */
export const pointCenterAsync = async (s: Shape, faceId: number): Promise<{ center: V3; normal: V3; circle?: number; corners?: V3[] } | null> =>
  call("pointCenter", [await refFor(s), places(s, "face", [faceId])[0]]);

/**
 * main.ts Pull to a point: kernel.ts pullToPoint of the face — a face body's own result; a solid's piece joined to it
 * (a height out) or cut out of it (in), as main.ts's booleanOp.
 */
export const pulledToPoint = (s: Shape, faceId: number, h: number, top: number, isFace: boolean, keep: boolean): Promise<Shape> =>
  timed(keep ? "pullToPoint" : "pullToPoint preview", async () => {
    const src = await refFor(s), p = places(s, "face", [faceId])[0];
    if (isFace) return asBody(await call<ShapeRef>("pullToPoint", [src, p, h, top], wantFor(8, keep)), keep);
    const piece = await call<ShapeRef>("pullToPoint", [src, p, h, top], { mesh: "none", info: null });
    try {
      return await asBody(await call<ShapeRef>("booleanOp", [h > 0 ? "union" : "subtract", src, [piece]], wantFor(src.info.counts.faces + 8, keep)), keep);
    } finally {
      drop([piece]);
    }
  });

/** main.ts Project's pieces (the projectFaces row): each face of the face bodies projected onto `target`. */
export const projected = (outl: Shape[], target: Shape, height: number, cut: boolean, both: boolean, keep: boolean): Promise<Shape[]> =>
  timed(keep ? "project" : "project preview", async () => {
    const made = await call<ShapeRef[]>("projectFaces", [await refFor(target), await Promise.all(outl.map(refFor)), height, cut, both], wantFor(8, keep));
    return Promise.all(made.map((r) => asBody(r, keep)));
  });

/** Project joined / cut: kernel.ts booleanOp of `target` with the pieces, refused if the result isn't a valid solid. */
export const projectJoined = (target: Shape, pieces: Shape[], cut: boolean): Promise<Shape> =>
  timed("project join", async () => {
    const src = await refFor(target);
    const r = await call<ShapeRef>("booleanOp", [cut ? "subtract" : "union", src, await Promise.all(pieces.map(refFor))], wantFor(src.info.counts.faces + 8, true));
    if (!(await call<boolean>("isValid", [r]))) {
      drop([r]);
      throw new Error(`the result isn't a valid solid — try ${cut ? "a shallower cut" : "a lower height"}, or leave it unjoined`);
    }
    return asBody(r, true);
  });

/** kernel.ts canMoveEdges of a native body's edges (by id). */
export const canMoveEdgesAsync = async (s: Shape, edgeIds: number[]): Promise<boolean> => call("canMoveEdges", [await refFor(s), places(s, "edge", edgeIds)]);

/** kernel.ts moveEdges: the solid with its edges (by id) moved by `v`. */
export const edgesMoved = (s: Shape, edgeIds: number[], v: V3, keep: boolean): Promise<Shape> =>
  timed(keep ? "moveEdges" : "moveEdges preview", async () => {
    const src = await refFor(s);
    return asBody(await call<ShapeRef>("moveEdges", [src, places(s, "edge", edgeIds), v], wantFor(src.info.counts.faces, keep)), keep);
  });

/** kernel.ts edgeBetween: the native body's edge from a to b (by id), or null. */
export const edgeBetweenAsync = async (s: Shape, a: V3, b: V3): Promise<number | null> => {
  const p = await call<number | null>("edgeBetween", [await refFor(s), a, b]);
  return p === null ? null : idAt(s, "edge", p);
};

/** kernel.ts edgesOnSegment of a native body: its edges lying on a–b (by id). */
export const edgesOnSegmentAsync = async (s: Shape, a: V3, b: V3, tol: number): Promise<number[]> =>
  (await call<number[]>("edgesOnSegment", [await refFor(s), a, b, tol])).map((p) => idAt(s, "edge", p));

/** kernel.ts sideWallFaceIds of a native body's face (by id): the side wall's faces, null if none. */
export const sideWallAsync = async (s: Shape, faceId: number): Promise<number[] | null> => {
  const got = await call<number[] | null>("sideWallFaces", [await refFor(s), places(s, "face", [faceId])[0]]);
  return got && got.map((p) => idAt(s, "face", p));
};

/** Native bodies' edges' sides asked for (edgeSidesNow), by shape and edge id. */
const sides = new WeakMap<object, Map<number, { faceId: number; ref: RefEdge }[] | Promise<unknown>>>();

/**
 * main.ts edgeSides of a native body's edge (the Guide tool's hover: the flat faces it bounds, each with the edge as its
 * reference) — from the doc kernel (edgeSides) the first time: undefined till it has come.
 */
export function edgeSidesNow(s: Shape, edgeId: number): { faceId: number; ref: RefEdge }[] | undefined {
  if (!nativeView(s)) return undefined;
  let known = sides.get(s);
  if (!known) sides.set(s, (known = new Map()));
  const k = known.get(edgeId);
  if (k !== undefined && !(k instanceof Promise)) return k;
  if (!k) {
    const m = known, p = placeOf(s, "edge", edgeId);
    m.set(edgeId, refFor(s)
      .then((r) => call<{ face: number; a: V3; b: V3; inward: V3; width: number }[]>("edgeSides", [r, p]))
      .then((got) => void m.set(edgeId, got.map((g) => ({ faceId: idAt(s, "face", g.face), ref: { id: edgeId, a: g.a, b: g.b, inward: g.inward, width: g.width } }))), () => void m.set(edgeId, [])));
  }
  return undefined;
}

/** kernel.ts shellSharpEdges of a native body (Shell refused for sharp edges between the walls), with the open face's sharp rim edges (openRimSharpEdges): those edges, by id. */
export const shellSharpEdgesAsync = async (s: Shape, openIds: Iterable<number>, minAngle = 30): Promise<{ id: number; angle: number; convex: boolean }[]> =>
  (await call<{ edge: number; angle: number; convex: boolean }[]>("shellSharpEdges", [await refFor(s), places(s, "face", openIds), minAngle, true])).map((x) => ({ id: idAt(s, "edge", x.edge), angle: x.angle, convex: x.convex }));

/**
 * rustocc ops::round_limits (Shell's advice): each edge alone, the largest fillet up to `size` that works on it — by edge
 * id: `size` itself if it does, null if none does (from 0.05 mm up), undefined if not tried (its 10 s ran out first).
 */
export const roundLimitsAsync = async (s: Shape, edgeIds: number[], size: number): Promise<Map<number, number | null | undefined>> =>
  new Map((await call<{ edge: number; largest: number | null; tried: boolean }[]>("roundLimits", ["fillet", await refFor(s), places(s, "edge", edgeIds), size])).map((x) => [idAt(s, "edge", x.edge), x.tried ? x.largest : undefined]));

/** kernel.ts splitFaceByLine (Divide face): the solid with the flat faces under the line a–b divided along it. */
export const splitByLine = (s: Shape, a: V3, b: V3): Promise<Shape> =>
  timed("splitFaceByLine", async () => {
    const src = await refFor(s);
    return asBody(await call<ShapeRef>("splitFaceByLine", [src, a, b], wantFor(src.info.counts.faces + 2, true)), true);
  });

/** kernel.ts cutFaceByPlane (Cut, a face body): its pieces, largest first. */
export const faceCutByPlane = (s: Shape, point: V3, normal: V3): Promise<Shape[]> =>
  timed("cutFaceByPlane", async () => {
    const made = await call<ShapeRef[]>("cutFaceByPlane", [await refFor(s), point, normal], wantFor(4, true));
    return Promise.all(made.map((r) => asBody(r, true)));
  });
