/**
 * AI agent commands (the MCP server, scripts/yddd-mcp.mjs → the local agent port in main.ts → window.ydddAgent.call):
 * the agent builds in the open window — every change one undo step, the user can carry on by hand. Bodies are named
 * (as the sidebar shows them); faces / edges by name (selectors.ts), by direction ("+x" … "-z": the outermost flat face
 * facing that way), "all", or by id (as `scene` with `detail` lists them). Sketch points are 2D in a plane
 * ("xy" / "xz" / "yz", or { origin, normal, x }); Z is up, the print bed at Z = 0.
 */
import { assembleWire, makeBSplineApproximation, makeCircle, makeFace, makeLine, makeThreePointArc, measureArea, type Edge, type Face } from "replicad";
import {
  booleanOp, deserialize, serializeShape, helixFromRows, offsetFace, boltSolid, boxDividers, boxFromFace, boxLid, chamferEdges, errorMessage, gridfinityBaseplate, gridfinityBin, loadTextFont, makeRectFace, makeTextFaces, METRIC_SIZES, nutSolid, nutTrap, solidPieces, threadCutter, splitByPlane, sketchFaces, sketchPath, type SketchSeg, exportStep, exportStl, extrudeFace, extendStraight, faceWithHoles, filletEdges, findFace, isFaceShape, isValidShape, loftOutlines, loftFace, makeBox, makeCone, makeCylinder,
  makeSphereAt, meshForExport, mirrorShape, offsetSolid, embossProject, curveFacesOnto, pushPull, revolveFace, rotateShape, scaleShape, scrapeSplit, scrapeSurface, shellSolid,
  solidVolume, solidToMesh, sweepFace, isWire, kindOf, TriMesh, boundsOf, thickenFaces, translateShape, type Frame, type Geom, type Shape, type Solid, type V3, type Wire,
} from "./kernel";
import { selectByNameAsync } from "./selectors";
import { AgentIds } from "./agentIds";
import { asBody, pathClosed, pathGoesNative, withFacts, boxOf, distanceOf, dropRefs, faceSegmentsAt, holesOf, makesNatively, nativeFacts, natFacts, natMadeAny, natRef, natRefs, natShape, natShapes, nearestOnEdgeAt, nearestOnFaceAt, readerOf, refArg, refValid, trianglesOf, validOf, volumeOf, type Kind, exportsNatively, exportStlNative, exportStepNative, meshForExportNative, solidToMeshNative } from "./agentNative";
import * as kn from "./kernelApi.gen";
import { nativeReady } from "./kernelClient";
import { sendFont } from "./toolsNative";
import type { ShapeRef } from "./shapeRef";
import { randomCopiesAsync } from "./randomCopies";
import * as mn from "./mainNativeOps";
import { scanGrid } from "./scan";
import { smoothLoop, smoothRun, type Seg as Seg2 } from "./sketch";
import { write3mf } from "./threemf";
import { isBrep, withShape, type Body, type Doc, type ShapeBody } from "./document";
import { logged } from "./oplog";
import { rustBoolean, rustShell } from "./rustmesh";
import { closeGaps, cutMesh, meshBoolean, meshFaceToward, meshPieces, meshReport, meshSection, shellLayers, smoothFaces, growToSolid, smoothTip, meshTipOf } from "./meshops";
import * as THREE from "three";
import type { Viewport } from "./viewport";

/** What the agent needs of the app. */
export interface AgentHost {
  readonly doc: Doc;
  readonly viewport: Viewport;
  whenIdle(): Promise<void>;
  toast(msg: string, kind?: "info" | "error"): void;
  saveTo(path: string): Promise<void>;
  /** File → New without its question: an empty model, no file yet. */
  newModel(): void;
  openFrom(path: string): Promise<void>;
}

type Args = Record<string, unknown>;
type P2 = [number, number];

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => {
  const l = Math.hypot(...a);
  if (!(l > 1e-12)) throw new Error("a direction can't be zero");
  return mul(a, 1 / l);
};
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** The view tool's cameras: named (straight-on ones nearly orthographic) or { turn, up } degrees — perspective from any side. */
type Shot = { key: string; label: string; dir: V3; ortho: boolean };
const NAMED_VIEWS: Record<string, Omit<Shot, "key">> = {
  // (iso: as the viewport's Iso key — ISO_DIR there)
  iso: { label: "Iso", dir: [1, -1.2, 0.9], ortho: false },
  front: { label: "Front (looking +Y: X right, Z up)", dir: [0, -1, 0], ortho: true },
  back: { label: "Back (looking −Y: X left, Z up)", dir: [0, 1, 0], ortho: true },
  right: { label: "Right (looking −X: Y right, Z up)", dir: [1, 0, 0], ortho: true },
  left: { label: "Left (looking +X: Y left, Z up)", dir: [-1, 0, 0], ortho: true },
  top: { label: "Top (looking down: X right, Y up)", dir: [0, -1e-4, 1], ortho: true },
  bottom: { label: "Bottom (looking up: X right, Y down)", dir: [0, -1e-4, -1], ortho: true },
};
function viewShot(v: unknown): Shot {
  if (typeof v === "string" && NAMED_VIEWS[v]) return { key: v, ...NAMED_VIEWS[v] };
  if (v && typeof v === "object" && !Array.isArray(v)) {
    // (turn: round Z from the front, + towards the right side — 90 is the right view; up: above the ground, − below)
    const o = v as Args, t = num(o.turn, "view turn", 0), u = num(o.up, "view up", 20);
    if (Math.abs(u) > 89.9) throw new Error("view up: between −89.9 and 89.9 degrees (straight down / up: top / bottom)");
    const tr = (t * Math.PI) / 180, ur = (u * Math.PI) / 180;
    return { key: `turn ${t} up ${u}`, label: `Turn ${t}°, up ${u}° (0 = front, 90 = right)`, dir: [Math.sin(tr) * Math.cos(ur), -Math.cos(tr) * Math.cos(ur), Math.sin(ur)], ortho: false };
  }
  throw new Error(`views: iso, front, back, right, left, top, bottom, or { turn, up } degrees (got ${JSON.stringify(v)})`);
}

/**
 * Hole sizes by thread (coarse pitch): clear = ISO 273 medium clearance; insert = a typical heat-set insert's hole
 * diameter and the insert's length (Ruthex-style — check the maker's sheet; a diameter given wins).
 */
const HOLE_SIZES: { name: string; d: number; pitch: number; clear: number; insert?: [number, number] }[] = [
  { name: "M2", d: 2, pitch: 0.4, clear: 2.4, insert: [3.2, 4] },
  { name: "M2.5", d: 2.5, pitch: 0.45, clear: 2.9, insert: [3.5, 5] },
  { name: "M3", d: 3, pitch: 0.5, clear: 3.4, insert: [4, 5.7] },
  { name: "M4", d: 4, pitch: 0.7, clear: 4.5, insert: [5.6, 8.1] },
  { name: "M5", d: 5, pitch: 0.8, clear: 5.5, insert: [6.4, 9.5] },
  { name: "M6", d: 6, pitch: 1, clear: 6.6, insert: [8, 12.7] },
  { name: "M8", d: 8, pitch: 1.25, clear: 9, insert: [9.7, 12.7] },
  ...["M10", "M12", "M14", "M16", "M18", "M20", "M22", "M24"].map((n) => {
    const m = METRIC_SIZES.find((x) => x.name === n)!;
    return { name: n, d: m.d, pitch: m.pitch, clear: m.hole };
  }),
];

function vec(v: unknown, what: string): V3 {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === "number" && isFinite(x))) throw new Error(`${what}: give [x, y, z] numbers`);
  return v as V3;
}
function num(v: unknown, what: string, def?: number): number {
  if (v === undefined && def !== undefined) return def;
  if (typeof v !== "number" || !isFinite(v)) throw new Error(`${what}: give a number`);
  return v;
}
function p2(v: unknown, what: string): P2 {
  if (!Array.isArray(v) || v.length !== 2 || !v.every((x) => typeof x === "number" && isFinite(x))) throw new Error(`${what}: give [u, v] numbers`);
  return v as P2;
}

/** A frame whose z is `dir` (x, y any square to it). */
function frameAlong(origin: V3, dir: V3): Frame {
  const z = unit(dir);
  const x = unit(Math.abs(z[2]) < 0.9 ? cross([0, 0, 1], z) : cross(z, [0, 1, 0]));
  return { origin, x, y: cross(z, x), z };
}

/** A sketch plane: "xy" (normal +Z), "xz" (normal −Y: seen from the front, u = X, v = Z), "yz" (normal +X: u = Y, v = Z), or { origin, normal, x }; `offset` along the normal. */
function planeOf(p: unknown, offset = 0): Frame {
  let f: Frame;
  if (p === undefined || p === "xy") f = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
  else if (p === "xz") f = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] };
  else if (p === "yz") f = { origin: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1], z: [1, 0, 0] };
  else if (p && typeof p === "object") {
    const o = p as Args, origin = vec(o.origin ?? [0, 0, 0], "plane.origin"), z = unit(vec(o.normal, "plane.normal"));
    const x0 = o.x ? vec(o.x, "plane.x") : frameAlong(origin, z).x;
    const x = unit(add(x0, mul(z, -dot(x0, z))));
    f = { origin, x, y: cross(z, x), z };
  } else throw new Error(`plane: "xy", "xz", "yz" or { origin, normal, x } (got ${JSON.stringify(p)})`);
  return offset ? { ...f, origin: add(f.origin, mul(f.z, offset)) } : f;
}
const on = (f: Frame, q: P2): V3 => add(f.origin, add(mul(f.x, q[0]), mul(f.y, q[1])));

/**
 * Rounded corners written out: a point [u, v, r] between two straight lines (a drawing's R8 corner) becomes the line
 * stopped short, then an arc of radius r tangent to both — instead of the agent working out each arc's via point. On a
 * closed outline the start point can be rounded too (the outline then starts and ends on its arc).
 */
function roundCorners(items: unknown[], closed: boolean): unknown[] {
  const isPt = (x: unknown): x is number[] => Array.isArray(x) && (x.length === 2 || x.length === 3) && x.every((v) => typeof v === "number" && isFinite(v));
  const rOf = (x: unknown) => (isPt(x) && x.length === 3 ? x[2] : 0);
  if (!items.some((x) => rOf(x) !== 0)) return items;
  let list = items.slice();
  // (a closed outline written back to its start: that last point is the start corner itself)
  const last = list[list.length - 1];
  if (closed && isPt(last) && isPt(list[0]) && Math.hypot(last[0] - list[0][0], last[1] - list[0][1]) < 1e-7) list = list.slice(0, -1);
  const n = list.length;
  type Corner = { t1: P2; via: P2; t2: P2; d: number };
  const corners = new Map<number, Corner>();
  for (let i = 0; i < n; i++) {
    const r = rOf(list[i]);
    if (!r) continue;
    const w = `outline[${i}]`;
    if (!(r > 0)) throw new Error(`${w}: a rounded corner [u, v, r] needs r > 0`);
    const pi = i - 1 >= 0 ? i - 1 : closed ? n - 1 : -1, ni = i + 1 < n ? i + 1 : closed ? 0 : -1;
    if (pi < 0 || ni < 0) throw new Error(`${w}: an open outline's ends can't be rounded`);
    const A = list[pi], B = list[ni], P = list[i] as number[];
    if (!isPt(A) || !isPt(B)) throw new Error(`${w}: a rounded corner [u, v, r] needs straight lines on both sides (points before and after it, not an arc or curve)`);
    const la = Math.hypot(A[0] - P[0], A[1] - P[1]), lb = Math.hypot(B[0] - P[0], B[1] - P[1]);
    if (la < 1e-9 || lb < 1e-9) throw new Error(`${w}: a rounded corner on a line of no length`);
    const ua: P2 = [(A[0] - P[0]) / la, (A[1] - P[1]) / la], ub: P2 = [(B[0] - P[0]) / lb, (B[1] - P[1]) / lb];
    const th = Math.acos(Math.max(-1, Math.min(1, ua[0] * ub[0] + ua[1] * ub[1])));
    if (th < 1e-6 || Math.PI - th < 1e-6) throw new Error(`${w}: no corner to round there (the lines run straight on)`);
    const d = r / Math.tan(th / 2), bl = Math.hypot(ua[0] + ub[0], ua[1] + ub[1]), m = r / Math.sin(th / 2) - r;
    corners.set(i, { d, t1: [P[0] + ua[0] * d, P[1] + ua[1] * d], t2: [P[0] + ub[0] * d, P[1] + ub[1] * d], via: [P[0] + ((ua[0] + ub[0]) / bl) * m, P[1] + ((ua[1] + ub[1]) / bl) * m] });
  }
  // (each line long enough for the arcs at both its ends)
  for (let i = 0; i < n; i++) {
    const j = i + 1 < n ? i + 1 : closed ? 0 : -1;
    if (j < 0 || !isPt(list[i]) || !isPt(list[j])) continue;
    const a = list[i] as number[], b = list[j] as number[], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const need = (corners.get(i)?.d ?? 0) + (corners.get(j)?.d ?? 0);
    if (need > len + 1e-6) throw new Error(`outline[${i}]–[${j}]: the line is ${r3(len)} long, its rounded corners need ${r3(need)} — smaller radii`);
  }
  const out: unknown[] = [];
  for (let i = 0; i < n; i++) {
    const c = corners.get(i), it = list[i];
    if (!c) out.push(isPt(it) ? [it[0], it[1]] : it);
    else if (i === 0) out.push(c.t2);
    else out.push(c.t1, { arc: [c.via, c.t2] });
  }
  const c0 = corners.get(0);
  if (c0) out.push(c0.t1, { arc: [c0.via, c0.t2] });
  return out;
}

/**
 * The centre of an arc given by its radius ({ arc: { to, r, cw, large } }) — a drawing's R200 between two points: the
 * short way round unless large, counter-clockwise in (u, v) unless cw (so the centre is on the left of the chord, or
 * the right). Points a little too far apart for r (rounded numbers) count as a half circle.
 */
function arcCenterByRadius(at: P2, a: Args, w: string): P2 {
  const to = p2(a.to, `${w}: arc.to (with r)`), r = num(a.r, `${w}: arc.r`);
  if (!(r > 0)) throw new Error(`${w}: arc.r > 0`);
  const dx = to[0] - at[0], dy = to[1] - at[1], d = Math.hypot(dx, dy);
  if (!(d > 1e-9)) throw new Error(`${w}: arc.to is where the outline already is`);
  if (d > 2 * r + ARC_SNAP) throw new Error(`${w}: the points are ${r3(d)} apart — more than 2 × r ${r3(r)}: no arc of that radius joins them`);
  const h = Math.sqrt(Math.max(0, r * r - (d / 2) * (d / 2))), left = !a.cw !== !!a.large ? 1 : -1;
  return [(at[0] + to[0]) / 2 - (left * h * dy) / d, (at[1] + to[1]) / 2 + (left * h * dx) / d];
}

/** How far an arc's end may be off its circle (numbers rounded to 2 decimals): taken as on it. */
const ARC_SNAP = 0.02;

/**
 * An arc given by its centre ({ arc: { center, to | angle, cw } }) or radius ({ arc: { to, r, cw, large } }) as the
 * via point and end the edge needs: the radius is the distance from where the outline is; counter-clockwise in (u, v)
 * unless cw; `angle` degrees (signed: − is cw).
 */
function arcByCenter(at: P2, given: Args, w: string): { via: P2; to: P2 } {
  const a = given.r !== undefined && given.center === undefined ? { ...given, center: arcCenterByRadius(at, given, w) } : given;
  if (a.r !== undefined && given.center !== undefined) throw new Error(`${w}: arc by center or by r, not both`);
  if (a.large && a.angle !== undefined) throw new Error(`${w}: large is for an arc by r with to`);
  const c = p2(a.center, `${w}: arc.center`), r = Math.hypot(at[0] - c[0], at[1] - c[1]);
  if (!(r > 1e-9)) throw new Error(`${w}: arc.center is where the outline already is`);
  const a0 = Math.atan2(at[1] - c[1], at[0] - c[0]);
  let sweep: number;
  if (a.angle !== undefined) {
    sweep = (num(a.angle, `${w}: arc.angle`) * Math.PI) / 180;
    if (a.cw) sweep = -Math.abs(sweep);
  } else {
    const to = p2(a.to, `${w}: arc.to (or angle)`), rt = Math.hypot(to[0] - c[0], to[1] - c[1]);
    if (Math.abs(rt - r) > Math.max(ARC_SNAP, r * 1e-4)) throw new Error(`${w}: arc.to is ${r3(rt)} from the centre, the start ${r3(r)} — not on one circle`);
    sweep = Math.atan2(to[1] - c[1], to[0] - c[0]) - a0;
    if (a.cw) while (sweep >= -1e-9) sweep -= 2 * Math.PI;
    else while (sweep <= 1e-9) sweep += 2 * Math.PI;
  }
  if (Math.abs(sweep) < 1e-6 || Math.abs(sweep) > 2 * Math.PI - 1e-6) throw new Error(`${w}: an arc between 0° and 360° (a whole circle: { circle: [cu, cv, r] })`);
  const pt = (t: number): P2 => [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)];
  return { via: pt(a0 + sweep / 2), to: a.to !== undefined && a.angle === undefined ? p2(a.to, w) : pt(a0 + sweep) };
}

/**
 * Edges of an outline: a start point, then each item a point (a line to it; [u, v, r]: the corner rounded r),
 * { arc: [via, to] } / { arc: { center, to | angle, cw } } or { curve: [p1, p2, …, to] } (a smooth curve through them).
 * Closed: back to the start with a line if it doesn't end there.
 */
/**
 * Outline items { around: { center: [cu, cv], r, cw } } written out as a line and an arc: the outline runs on a
 * tangent onto the circle, round it (counter-clockwise in u, v unless cw) and off on a tangent towards the next item —
 * a point, or another around (the tangent between two circles: an arm from an end boss to a hub). Closed: the last item
 * leads back to the start; an outline may be nothing but arounds (it starts where the first is come onto).
 */
function expandAround(items0: unknown[], closed: boolean): unknown[] {
  const isAround = (x: unknown): x is { around: Args } => !!x && typeof x === "object" && !Array.isArray(x) && "around" in x;
  const items = resolveFillets(items0, closed);
  if (!items.some(isAround)) return items;
  type Node = { c: P2; rho: number };
  const circle = (x: { around: Args }, w: string): Node => {
    const o = x.around ?? {}, r = num(o.r, `${w}: around.r`);
    if (!(r > 0)) throw new Error(`${w}: around.r > 0`);
    return { c: p2(o.center, `${w}: around.center`), rho: o.cw ? -r : r };
  };
  // (a neighbour: a circle, or a point as one of no size — before: where that item ends; after: a point)
  const node = (i: number, before: boolean): Node => {
    const it = items[i], w = `outline[${i}]`;
    if (isAround(it)) return circle(it, w);
    if (Array.isArray(it)) return { c: [num(it[0], w), num(it[1], w)], rho: 0 };
    const o = (it ?? {}) as Args, arc = o.arc as Args | unknown[] | undefined;
    if (before && Array.isArray(arc)) return { c: p2(arc[1], w), rho: 0 };
    if (before && arc && !Array.isArray(arc) && (arc as Args).to !== undefined) return { c: p2((arc as Args).to, w), rho: 0 };
    if (before && Array.isArray(o.curve) && o.curve.length) return { c: p2(o.curve[o.curve.length - 1], w), rho: 0 };
    throw new Error(`${w}: next to an around: a point or another around${before ? " (or an arc with to, a curve)" : ""}`);
  };
  // (the tangent from one circle to the next, each centre on the left of the way along if counter-clockwise, right if cw)
  const tangent = (P: Node, Q: Node, w: string): [P2, P2] => {
    const dx = Q.c[0] - P.c[0], dy = Q.c[1] - P.c[1], d = Math.hypot(dx, dy), s = (Q.rho - P.rho) / d;
    // (|s| = 1: the circles touch — a fillet's — and the tangent is the point where)
    if (!(d > 1e-9) || !(Math.abs(s) < 1 + 1e-9)) throw new Error(`${w}: no tangent line that way — a point inside the circle, or circles overlapping (try cw on one)`);
    const t = Math.atan2(dy, dx) - Math.asin(Math.max(-1, Math.min(1, s))), nl: P2 = [-Math.sin(t), Math.cos(t)];
    return [[P.c[0] - P.rho * nl[0], P.c[1] - P.rho * nl[1]], [Q.c[0] - Q.rho * nl[0], Q.c[1] - Q.rho * nl[1]]];
  };
  const n = items.length, out: unknown[] = [];
  for (let i = 0; i < n; i++) {
    const it = items[i], w = `outline[${i}]`;
    if (!isAround(it)) {
      out.push(it);
      continue;
    }
    const pi = i > 0 ? i - 1 : closed ? n - 1 : -1, ni = i < n - 1 ? i + 1 : closed ? 0 : -1;
    if (pi < 0 || ni < 0) throw new Error(`${w}: an open outline can't start or end with an around`);
    const C = circle(it, w), on1 = tangent(node(pi, true), C, w)[1], off = tangent(C, node(ni, false), w)[0];
    const a0 = Math.atan2(on1[1] - C.c[1], on1[0] - C.c[0]);
    let sweep = Math.atan2(off[1] - C.c[1], off[0] - C.c[0]) - a0;
    if (C.rho > 0) while (sweep < 0) sweep += 2 * Math.PI;
    else while (sweep > 0) sweep -= 2 * Math.PI;
    const r = Math.abs(C.rho), mid = a0 + sweep / 2;
    out.push(on1);
    if (Math.abs(sweep) > 1e-9) out.push({ arc: [[C.c[0] + r * Math.cos(mid), C.c[1] + r * Math.sin(mid)], off] });
  }
  return out;
}

/**
 * Outline items { fillet: r } between two arounds made arounds of their own: a circle of radius r touching both from
 * outside, on the side their tangent would run (right of the way from one centre to the next if counter-clockwise, left
 * if cw), turning the other way — the outline goes from one circle round it onto the next (a figure-8's neck).
 */
function resolveFillets(items: unknown[], closed: boolean): unknown[] {
  const isFillet = (x: unknown): x is { fillet: unknown } => !!x && typeof x === "object" && !Array.isArray(x) && "fillet" in x;
  const isAround = (x: unknown): x is { around: Args } => !!x && typeof x === "object" && !Array.isArray(x) && "around" in x;
  if (!items.some(isFillet)) return items;
  const n = items.length, out = items.slice();
  for (let i = 0; i < n; i++) {
    const it = items[i];
    if (!isFillet(it)) continue;
    const w = `outline[${i}]`, r = num(it.fillet, `${w}: fillet`);
    if (!(r > 0)) throw new Error(`${w}: fillet > 0`);
    const pi = i > 0 ? i - 1 : closed ? n - 1 : -1, ni = i < n - 1 ? i + 1 : closed ? 0 : -1;
    const A = pi >= 0 ? items[pi] : null, B = ni >= 0 ? items[ni] : null;
    if (!isAround(A) || !isAround(B)) {
      // (between lines / arcs: filletCorners, once the outline is written out)
      if (isAround(A) || isAround(B)) throw new Error(`${w}: a fillet next to an around goes between two arounds`);
      continue;
    }
    const a1 = A.around ?? {}, a2 = B.around ?? {}, cw = !!a1.cw;
    if (cw !== !!a2.cw) throw new Error(`${w}: a fillet goes between arounds turning the same way (both cw or neither)`);
    const c1 = p2(a1.center, `${w}: around.center`), c2 = p2(a2.center, `${w}: around.center`);
    const a = num(a1.r, `${w}: around.r`) + r, b = num(a2.r, `${w}: around.r`) + r;
    const dx = c2[0] - c1[0], dy = c2[1] - c1[1], d = Math.hypot(dx, dy);
    if (!(d > 1e-9) || d > a + b || d < Math.abs(a - b))
      throw new Error(`${w}: no fillet of r ${r3(r)} touches both circles${d > a + b ? ` — they're too far apart: r ${r3((d - a - b) / 2 + r)} at least` : ""}`);
    const x = (a * a - b * b + d * d) / (2 * d), h = Math.sqrt(Math.max(0, a * a - x * x)), ux = dx / d, uy = dy / d;
    const [nx, ny] = cw ? [-uy, ux] : [uy, -ux];
    out[i] = { around: { center: [c1[0] + x * ux + h * nx, c1[1] + x * uy + h * ny], r, cw: !cw } };
  }
  return out;
}

/**
 * An arc-shaped slot ({ arcSlot: { center: [cu, cv], r, from, to, width } }) written out as its outline: round `center`
 * on radius r from angle `from` to `to` (degrees from +u, counter-clockwise), `width` across, round ends — a bracket's
 * curved adjusting slot (its rim: the same with a bigger width), no end points worked out.
 */
function arcSlotItems(o: Args, w: string): unknown[] {
  const c = p2(o.center, `${w}: arcSlot.center`), r = num(o.r, `${w}: arcSlot.r`), wd = num(o.width, `${w}: arcSlot.width`);
  let a0 = (num(o.from, `${w}: arcSlot.from`) * Math.PI) / 180, a1 = (num(o.to, `${w}: arcSlot.to`) * Math.PI) / 180;
  if (a1 < a0) [a0, a1] = [a1, a0];
  if (!(wd > 0) || !(r - wd / 2 > 0)) throw new Error(`${w}: arcSlot needs width > 0 and less than 2 × r`);
  if (!(a1 - a0 > 1e-6) || a1 - a0 >= 2 * Math.PI) throw new Error(`${w}: arcSlot from and to between 0° and 360° apart`);
  const ro = r + wd / 2, ri = r - wd / 2, h = wd / 2, am = (a0 + a1) / 2;
  const at = (rad: number, a: number): P2 => [c[0] + rad * Math.cos(a), c[1] + rad * Math.sin(a)];
  // (each end's half circle through its far point, beyond the slot along the arc)
  const end = (a: number, out: number): P2 => { const e = at(r, a); return [e[0] - out * h * Math.sin(a), e[1] + out * h * Math.cos(a)]; };
  return [at(ro, a0), { arc: [at(ro, am), at(ro, a1)] }, { arc: [end(a1, 1), at(ri, a1)] }, { arc: [at(ri, am), at(ri, a0)] }, { arc: [end(a0, -1), at(ro, a0)] }];
}

const isFilletItem = (x: unknown): x is { fillet: unknown } => !!x && typeof x === "object" && !Array.isArray(x) && "fillet" in x;

/** A segment of a written-out outline (filletCorners): a line, a circular arc, or a smooth curve left as it is. */
type FSeg = { k: "line"; a: P2; b: P2 } | { k: "arc"; a: P2; b: P2; via: P2; c: P2; r: number; ccw: boolean } | { k: "raw"; item: unknown; a: P2; b: P2 };
const vSub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const vAdd = (a: P2, b: P2, k: number): P2 => [a[0] + k * b[0], a[1] + k * b[1]];
const vDot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const vCross = (a: P2, b: P2) => a[0] * b[1] - a[1] * b[0];
const vLen = (a: P2) => Math.hypot(a[0], a[1]);
const vUnit = (a: P2): P2 => { const l = vLen(a); return [a[0] / l, a[1] / l]; };
// (the left normal of a direction)
const vLeft = (a: P2): P2 => [-a[1], a[0]];
const turn = (x: number) => x - 2 * Math.PI * Math.floor(x / (2 * Math.PI));
// (how far round an arc a point is from its start, the way it goes)
const arcAt = (a: P2, c: P2, ccw: boolean, q: P2) => { const qa = Math.atan2(q[1] - c[1], q[0] - c[0]), aa = Math.atan2(a[1] - c[1], a[0] - c[0]); return turn(ccw ? qa - aa : aa - qa); };
// (the arc's point halfway between its ends: an arc item's via, after it was trimmed)
const arcMid = (a: P2, b: P2, c: P2, r: number, ccw: boolean): P2 => {
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]), sw = arcAt(a, c, ccw, b), m = ccw ? a0 + sw / 2 : a0 - sw / 2;
  return [c[0] + r * Math.cos(m), c[1] + r * Math.sin(m)];
};
const segDir = (sg: FSeg, q: P2): P2 | null => {
  if (sg.k === "line") return vUnit(vSub(sg.b, sg.a));
  if (sg.k === "arc") { const t = vLeft(vUnit(vSub(q, sg.c))); return sg.ccw ? t : [-t[0], -t[1]]; }
  return null;
};
const segHolds = (sg: FSeg, q: P2): boolean => {
  if (sg.k === "line") { const d = vSub(sg.b, sg.a), t = vDot(vSub(q, sg.a), d) / vDot(d, d); return t >= -1e-9 && t <= 1 + 1e-9; }
  if (sg.k === "arc") { const sw = arcAt(sg.a, sg.c, sg.ccw, sg.b), at = arcAt(sg.a, sg.c, sg.ccw, q); return at <= sw + 1e-9 || at >= 2 * Math.PI - 1e-9; }
  return false;
};
// (the point of its line or circle nearest q: where a fillet centred at q touches it)
const segFoot = (sg: FSeg, q: P2): P2 => {
  if (sg.k === "line") { const u = vUnit(vSub(sg.b, sg.a)); return vAdd(sg.a, u, vDot(vSub(q, sg.a), u)); }
  if (sg.k === "arc") return vAdd(sg.c, vUnit(vSub(q, sg.c)), sg.r);
  return sg.a;
};
// (a circle through three points: centre, radius — or null, in a line)
const circle3 = (a: P2, b: P2, c: P2): [P2, number] | null => {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = vDot(a, a), b2 = vDot(b, b), c2 = vDot(c, c);
  const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  return [[ux, uy], vLen(vSub(a, [ux, uy]))];
};
// (a line — point, unit way — or circle — centre, radius — a fillet's centre runs on: the segment moved r to side s)
type FOff = { k: "line"; p: P2; u: P2 } | { k: "circle"; c: P2; r: number };
const segOffset = (sg: FSeg, s: number, r: number): FOff | null => {
  if (sg.k === "line") { const u = vUnit(vSub(sg.b, sg.a)); return { k: "line", p: vAdd(sg.a, vLeft(u), s * r), u }; }
  if (sg.k === "arc") { const ro = sg.ccw ? sg.r - s * r : sg.r + s * r; return ro > 1e-9 ? { k: "circle", c: sg.c, r: ro } : null; }
  return null;
};
const offCrossings = (p: FOff, q: FOff): P2[] => {
  if (p.k === "line" && q.k === "line") {
    const den = vCross(p.u, q.u);
    return Math.abs(den) < 1e-12 ? [] : [vAdd(p.p, p.u, vCross(vSub(q.p, p.p), q.u) / den)];
  }
  if (p.k === "line" || q.k === "line") {
    const L = (p.k === "line" ? p : q) as { p: P2; u: P2 }, C = (p.k === "line" ? q : p) as { c: P2; r: number };
    const f = vSub(L.p, C.c), b = vDot(f, L.u), cc = vDot(f, f) - C.r * C.r, disc = b * b - cc;
    if (disc < -1e-12) return [];
    const h = Math.sqrt(Math.max(0, disc));
    return [vAdd(L.p, L.u, -b - h), vAdd(L.p, L.u, -b + h)];
  }
  const P = p as { c: P2; r: number }, Q = q as { c: P2; r: number };
  const dd = vSub(Q.c, P.c), d = vLen(dd), a = P.r, b = Q.r;
  if (!(d > 1e-9) || d > a + b + 1e-9 || d < Math.abs(a - b) - 1e-9) return [];
  const x = (a * a - b * b + d * d) / (2 * d), h = Math.sqrt(Math.max(0, a * a - x * x)), u = vUnit(dd), n = vLeft(vUnit(dd));
  return [vAdd(vAdd(P.c, u, x), n, h), vAdd(vAdd(P.c, u, x), n, -h)];
};

/**
 * Each { fillet: r } left between two lines or arcs (lines, arc items, arcs by centre or radius — not a smooth curve)
 * written out as both trimmed back and an arc of radius r touching both — the corner's inside, the way the outline turns
 * there. Last in a closed outline (or first, right after the start): the corner at the start. `at`: each fillet's index
 * in the outline as given (its error texts).
 */
function filletCorners(items: unknown[], closed: boolean, at: number[]): unknown[] {
  if (!items.some(isFilletItem)) return items;
  const start = p2(items[0], "outline[0]");
  const same = (a: P2, b: P2) => vLen(vSub(a, b)) < 1e-7;
  const segs: FSeg[] = [];
  const corners: { before: number | null; r: number; w: string }[] = [];
  let cur = start, k = 0;
  for (let i = 1; i < items.length; i++) {
    const it = items[i], w = `outline[${i}]`;
    if (isFilletItem(it)) {
      const wf = `outline[${at[k] ?? i}]`;
      k++;
      const r = num(it.fillet, `${wf}: fillet`);
      if (!(r > 0)) throw new Error(`${wf}: fillet > 0`);
      corners.push({ before: segs.length ? segs.length - 1 : null, r, w: wf });
    } else if (Array.isArray(it)) {
      const p = p2(it, w);
      if (!same(cur, p)) segs.push({ k: "line", a: cur, b: p });
      cur = p;
    } else if (it && typeof it === "object" && "arc" in it) {
      const a = (it as { arc: unknown }).arc;
      let via: P2, to: P2;
      if (a && typeof a === "object" && !Array.isArray(a)) ({ via, to } = arcByCenter(cur, a as Args, w));
      else {
        if (!Array.isArray(a) || a.length !== 2) throw new Error(`${w}: arc is [via, to] or { center, to | angle, cw }`);
        [via, to] = [p2(a[0], w), p2(a[1], w)];
      }
      const cr = circle3(cur, via, to);
      if (!cr) throw new Error(`${w}: an arc's points lie in a line`);
      segs.push({ k: "arc", a: cur, b: to, via, c: cr[0], r: cr[1], ccw: vCross(vSub(via, cur), vSub(to, cur)) > 0 });
      cur = to;
    } else if (it && typeof it === "object" && "curve" in it) {
      const c = (it as { curve: unknown }).curve;
      const to = Array.isArray(c) && c.length ? p2(c[c.length - 1], w) : cur;
      segs.push({ k: "raw", item: it, a: cur, b: to });
      cur = to;
    } else throw new Error(`${w}: a point [u, v], { arc: [via, to] } or { curve: [p1, …, to] }`);
  }
  if (closed && !same(cur, start)) segs.push({ k: "line", a: cur, b: start });
  const n = segs.length;
  const list: { i: number; j: number; r: number; w: string }[] = [];
  for (const { before, r, w } of corners) {
    let i: number;
    if (before !== null) i = before;
    else if (closed && n > 0) i = n - 1;
    else throw new Error(`${w}: an open outline can't start or end with a fillet`);
    let j: number;
    if (i + 1 < n) j = i + 1;
    else if (closed) j = 0;
    else throw new Error(`${w}: an open outline can't start or end with a fillet`);
    list.push({ i, j, r, w });
  }
  list.sort((x, y) => y.i - x.i);
  const trim = (sg: FSeg, a: P2, b: P2): FSeg => (sg.k === "line" ? { k: "line", a, b } : sg.k === "arc" ? { ...sg, a, b, via: arcMid(a, b, sg.c, sg.r, sg.ccw) } : sg);
  for (const { i, j, r, w } of list) {
    const sa = segs[i], sb = segs[j], p = sa.b;
    const ta = segDir(sa, p), tb = segDir(sb, p);
    if (!ta || !tb) throw new Error(`${w}: a fillet goes between two lines or arcs (not a curve)`);
    const cr = vCross(ta, tb);
    if (Math.abs(cr) < 1e-9) throw new Error(`${w}: nothing to round there — the two meet tangent or in a straight line`);
    const s = Math.sign(cr), oa = segOffset(sa, s, r), ob = segOffset(sb, s, r);
    let best: [P2, P2, P2] | null = null, bestD = Infinity;
    if (oa && ob)
      for (const f of offCrossings(oa, ob)) {
        const fa = segFoot(sa, f), fb = segFoot(sb, f);
        if (!segHolds(sa, fa) || !segHolds(sb, fb)) continue;
        const d = vLen(vSub(fa, p)) + vLen(vSub(fb, p));
        if (d < bestD) (best = [f, fa, fb]), (bestD = d);
      }
    if (!best) throw new Error(`${w}: no fillet of r ${r3(r)} fits there — too big for the lines or arcs it joins`);
    const [f, fa, fb] = best, ccw = s > 0;
    segs[i] = trim(sa, sa.a, fa);
    segs[j] = trim(segs[j], fb, sb.b);
    segs.splice(i + 1, 0, { k: "arc", a: fa, b: fb, via: arcMid(fa, fb, f, r, ccw), c: f, r, ccw });
  }
  const out: unknown[] = [segs[0].a];
  for (const sg of segs) {
    if (sg.k === "line") { if (!same(sg.a, sg.b)) out.push(sg.b); }
    else if (sg.k === "arc") { if (!same(sg.a, sg.b)) out.push({ arc: [sg.via, sg.b] }); }
    else out.push(sg.item);
  }
  return out;
}

function outlineEdges(f: Frame, items0: unknown, closed: boolean): Edge[] {
  const slot = (x: unknown) => (x && typeof x === "object" && !Array.isArray(x) && "arcSlot" in x ? ((x as { arcSlot: Args }).arcSlot ?? {}) : null);
  const sl = slot(items0) ?? (Array.isArray(items0) && items0.length === 1 ? slot(items0[0]) : null);
  if (sl) return outlineEdges(f, arcSlotItems(sl, "outline"), true);
  let items: unknown = items0;
  if (Array.isArray(items0)) {
    const resolved = resolveFillets(items0, closed);
    const at = resolved.flatMap((x, i) => (isFilletItem(x) ? [i] : []));
    items = filletCorners(roundCorners(expandAround(resolved, closed), closed), closed, at);
  }
  // (a whole circle: { circle: [cx, cy, r] } — on its own, or as the outline's only item)
  const circ = (x: unknown) => (x && typeof x === "object" && !Array.isArray(x) && "circle" in x ? (x as { circle: unknown }).circle : null);
  const c = circ(items) ?? (Array.isArray(items) && items.length === 1 ? circ(items[0]) : null);
  if (c) {
    if (!Array.isArray(c) || c.length !== 3 || !c.every((v) => typeof v === "number" && isFinite(v)) || !(c[2] > 0)) throw new Error("outline: circle is [cx, cy, r], r > 0");
    return [makeCircle(c[2], on(f, [c[0], c[1]]), f.z)];
  }
  if (!Array.isArray(items) || items.length < 2) throw new Error("outline: a start point and at least one more item — or { circle: [cx, cy, r] }");
  let at = p2(items[0], "outline[0]");
  const edges: Edge[] = [];
  const same = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-7;
  items.slice(1).forEach((it, i) => {
    const w = `outline[${i + 1}]`;
    if (Array.isArray(it)) {
      const to = p2(it, w);
      if (!same(at, to)) edges.push(makeLine(on(f, at), on(f, to)));
      at = to;
    } else if (it && typeof it === "object" && "arc" in it) {
      const a = (it as { arc: unknown }).arc;
      if (a && typeof a === "object" && !Array.isArray(a)) {
        const { via, to } = arcByCenter(at, a as Args, w);
        edges.push(makeThreePointArc(on(f, at), on(f, via), on(f, to)));
        at = to;
        return;
      }
      if (!Array.isArray(a) || a.length !== 2) throw new Error(`${w}: arc is [via, to] or { center, to | angle, cw }`);
      const via = p2(a[0], w), to = p2(a[1], w);
      edges.push(makeThreePointArc(on(f, at), on(f, via), on(f, to)));
      at = to;
    } else if (it && typeof it === "object" && "curve" in it) {
      const c = (it as { curve: unknown }).curve;
      if (!Array.isArray(c) || c.length < 2) throw new Error(`${w}: curve is [p1, …, to] (2 points or more)`);
      const pts = [at, ...c.map((q) => p2(q, w))];
      edges.push(makeBSplineApproximation(pts.map((q) => on(f, q)), { tolerance: 1e-4, degMin: 3, degMax: 3 }));
      at = pts[pts.length - 1];
    } else throw new Error(`${w}: a point [u, v], { arc: [via, to] } or { curve: [p1, …, to] }`);
  });
  const start = p2(items[0], "outline[0]");
  if (closed && !same(at, start)) edges.push(makeLine(on(f, at), on(f, start)));
  return edges;
}

/** A flat face from an outline (and holes), facing the plane's normal. */
function sketchFace(f: Frame, outline: unknown, holes: unknown): Face {
  // (an outline crossing itself makes a face — and a solid — that isn't valid, refused here rather than at a later
  // boolean; an around going the wrong way round is the usual cause)
  const flat = (items: unknown, what: string) => {
    const face = makeFace(assembleWire(outlineEdges(f, items, true)));
    if (!isValidShape(face)) {
      const around = Array.isArray(items) && items.some((x) => !!x && typeof x === "object" && !Array.isArray(x) && "around" in x);
      throw new Error(`sketch: ${what} crosses itself${around ? " — an around goes round counter-clockwise unless cw: true (an outline drawn clockwise needs cw on it)" : ""}`);
    }
    return dot(face.normalAt().toTuple() as V3, f.z) < 0 ? face.flipOrientation() : face;
  };
  // (holes cut out of the face, as the app's Sketch does — wires added as holes kept the outline's turn and made a
  // broken face: a bracket's base with its three holes extruded into an invalid solid)
  const cut = faceWithHoles(flat(outline, "the outline"), Array.isArray(holes) ? holes.map((h, i) => flat(h, `holes[${i}]`)) : [], f.z);
  if (cut.length !== 1) throw new Error("sketch: a hole cuts the outline in two — keep holes inside it");
  return cut[0];
}

/**
 * A recipe's values filled in: "$w" → the variable w; "=…" → worked out ("=$w / 2 + 3": numbers, + − × ÷, brackets,
 * variables); "${w}" inside other text → its value (names: "Wheel ${i}"). Arrays and objects all through.
 */
function fillIn(v: unknown, vars: Record<string, unknown>): unknown {
  if (typeof v === "string") {
    const whole = /^\$([A-Za-z_]\w*)$/.exec(v);
    if (whole) {
      if (!(whole[1] in vars)) throw new Error(`no variable "${whole[1]}"`);
      return vars[whole[1]];
    }
    if (v.startsWith("=")) {
      const expr = v.slice(1).replace(/\$([A-Za-z_]\w*)/g, (_, n: string) => {
        const x = vars[n];
        if (typeof x !== "number") throw new Error(`"${v}": $${n} isn't a number`);
        return `(${x})`;
      });
      if (!/^[\d\s+\-*/().e]*$/.test(expr)) throw new Error(`"${v}": only numbers, + - * / ( ) and $variables`);
      const x = Function(`"use strict"; return (${expr});`)() as number;
      if (typeof x !== "number" || !isFinite(x)) throw new Error(`"${v}" isn't a number`);
      return x;
    }
    return v.replace(/\$\{([A-Za-z_]\w*)\}/g, (_, n: string) => {
      if (!(n in vars)) throw new Error(`no variable "${n}"`);
      return String(vars[n]);
    });
  }
  if (Array.isArray(v)) return v.map((x) => fillIn(x, vars));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillIn(x, vars)]));
  return v;
}

/**
 * check holes' report from the kernel's round holes: a wider hole meeting a narrower one's end on its axis is its
 * counterbore (one hole: Ø, length all through, counterbore { diameter, depth }); holes of one Ø on one axis line with
 * a gap between (two ports across a chamber, a pin's bore through a clevis's cheeks) are listed each, marked onAxis,
 * and counted once in the summary as pieces on one axis.
 */
function holeReport(raw: { diameter: number; axis: V3; center: V3; length: number }[]): Args {
  const ax = (v: V3) => ["X", "Y", "Z"].find((_, k) => Math.abs(Math.abs(v[k]) - 1) < 1e-6) ?? v.map(r3).join(",");
  // (each on its axis line: the direction one way round, the line's foot, and its ends along it)
  const hs = raw.map((h) => {
    const k = h.axis.findIndex((x) => Math.abs(x) > 1e-9), a = (h.axis[k] < 0 ? mul(h.axis, -1) : h.axis) as V3, t = dot(h.center, a);
    return { ...h, a, foot: add(h.center, mul(a, -t)) as V3, lo: t - h.length / 2, hi: t + h.length / 2, cb: undefined as undefined | { diameter: number; depth: number }, gone: false };
  });
  const sameLine = (p: (typeof hs)[0], q: (typeof hs)[0]) => Math.abs(dot(p.a, q.a)) > 1 - 1e-9 && Math.hypot(...add(p.foot, mul(q.foot, -1))) < 1e-4;
  for (const n of [...hs].sort((p, q) => p.diameter - q.diameter))
    for (const w of hs) {
      if (w === n || w.gone || n.gone || n.cb || !(w.diameter > n.diameter + 1e-6) || !sameLine(n, w)) continue;
      const atHi = Math.abs(w.lo - n.hi) < 1e-4, atLo = Math.abs(w.hi - n.lo) < 1e-4;
      if (!atHi && !atLo) continue;
      n.cb = { diameter: r3(w.diameter), depth: r3(w.length) };
      [n.lo, n.hi] = [Math.min(n.lo, w.lo), Math.max(n.hi, w.hi)];
      const m = (n.lo + n.hi) / 2;
      n.center = add(n.foot, mul(n.a, m)) as V3;
      n.length = n.hi - n.lo;
      w.gone = true;
    }
  const kept = hs.filter((h) => !h.gone);
  const label = (h: (typeof hs)[0]) => `Ø${r3(h.diameter)}${h.cb ? ` counterbore Ø${h.cb.diameter} × ${h.cb.depth}` : ""} along ${ax(h.axis)}`;
  const on = kept.map((h) => kept.filter((q) => Math.abs(q.diameter - h.diameter) < 1e-6 && label(q) === label(h) && sameLine(h, q)).length);
  const list = kept
    .map((h, i) => ({ diameter: r3(h.diameter), axis: ax(h.axis), center: h.center.map(r3), length: r3(h.length), ...(h.cb ? { counterbore: h.cb } : {}), ...(on[i] > 1 ? { onAxis: on[i] } : {}) }))
    .sort((p, q) => p.diameter - q.diameter || p.center[0] - q.center[0] || p.center[1] - q.center[1] || p.center[2] - q.center[2]);
  // (the summary: a line's pieces counted once)
  const count = new Map<string, number>();
  kept.forEach((h, i) => {
    const k = label(h) + (on[i] > 1 ? ` (${on[i]} pieces on one axis)` : "");
    count.set(k, (count.get(k) ?? 0) + 1 / on[i]);
  });
  return { holes: list, summary: [...count].map(([k, n]) => `${Math.round(n)} × ${k}`).join(", ") || "no round holes" };
}

/** What a step did, in a line or two (a batch's report: not every box and volume). */
function brief(r: Args): unknown {
  const names = (x: unknown) => (Array.isArray(x) ? x.map((b) => (b && typeof b === "object" ? (b as Args).name : b)) : x && typeof x === "object" ? [(x as Args).name] : undefined);
  const out: Args = {};
  for (const k of ["made", "changed", "removed", "colored", "renamed", "saved", "file"]) if (r[k] !== undefined) out[k] = k === "made" || k === "changed" ? names(r[k]) : r[k];
  for (const k of ["spans", "sections", "issues", "warnings", "ok", "up", "across"]) if (r[k] !== undefined) out[k] = r[k];
  return Object.keys(out).length ? out : r;
}

/**
 * Where lines across at each level cross an outline given as straight pieces (any order): the spans inside, as
 * [from, to] pairs along u (even-odd), and their overall [min, max] with the width.
 */
function spansOf(pieces: [P2, P2][], levels: number[]): Args[] {
  return levels.map((v0) => {
    // (a hair off the level asked: on a hole's centre line it ran exactly through the ends of the pieces, which were
    // then counted twice or not at all)
    const v = v0 + 1e-7, xs: number[] = [];
    for (const [p, q] of pieces) if ((p[1] <= v) !== (q[1] <= v)) xs.push(p[0] + ((v - p[1]) / (q[1] - p[1])) * (q[0] - p[0]));
    xs.sort((x, y) => x - y);
    const spans: [number, number][] = [];
    for (let i = 0; i + 1 < xs.length; i += 2) spans.push([r3(xs[i]), r3(xs[i + 1])]);
    return spans.length ? { at: v0, from: spans[0][0], to: spans[spans.length - 1][1], width: r3(spans[spans.length - 1][1] - spans[0][0]), ...(spans.length > 1 ? { spans } : {}) } : { at: v0, none: true };
  });
}

/** A doc-kernel row's result as a native body's shape (kernel=native, with the row); null: make it with kernel.ts. */
const nat = async (fn: string, args: unknown[]): Promise<Shape | null> => (makesNatively(fn) ? natShape(fn, args) : null);

export class Agent {
  constructor(private host: AgentHost) {}

  private get doc() {
    return this.host.doc;
  }

  private body(ref: unknown): Body {
    if (typeof ref === "number") {
      const b = this.doc.get(ref);
      if (b) return b;
    }
    const name = String(ref ?? "").trim().toLowerCase();
    const b = this.doc.bodies.find((x) => x.name.toLowerCase() === name);
    if (!b) throw new Error(`no object named "${ref}" — there are: ${this.doc.bodies.map((x) => x.name).join(", ") || "none"}`);
    return b;
  }
  private brep(ref: unknown): ShapeBody {
    const b = this.body(ref);
    if (!isBrep(b)) throw new Error(`"${b.name}" is a ${b.kind}, not a solid or face`);
    return b;
  }
  private solid(ref: unknown): ShapeBody {
    const b = this.brep(ref);
    if (b.kind !== "solid") throw new Error(`"${b.name}" is a flat face — extrude it into a solid first`);
    return b;
  }
  private path(ref: unknown): Wire {
    const b = this.body(ref);
    if (b.kind !== "path") throw new Error(`"${b.name}" is a ${b.kind}, not a path`);
    return b.shape;
  }

  /** The agent's face / edge ids (scene detail ↔ pick): agentIds.ts. */
  private ids = new AgentIds();

  /**
   * Faces (kind "face") or edges by a name / direction / "all" / ids (agentIds.ts) — as places in the body's shape
   * (index in shape.faces / .edges; `readerOf(shape).hash(kind, place)` is the hashCode kernel.ts's ops take).
   */
  private async pick(b: ShapeBody, sel: unknown, kind: Kind): Promise<number[]> {
    const shape = b.shape as Shape, rd = readerOf(shape);
    const byId = (x: unknown) => this.ids.placeOf(b, shape, rd, kind, num(x, `${kind} id`), (id) => this.doc.get(id)?.name);
    // (a list: ids and { near / along } picks, together)
    if (Array.isArray(sel)) return [...new Set((await Promise.all(sel.map(async (x) => (x && typeof x === "object" ? this.pickBy(b, x as Args, kind) : [byId(x)])))).flat())];
    if (sel && typeof sel === "object") return this.pickBy(b, sel as Args, kind);
    if (typeof sel === "number") return [byId(sel)];
    const s = String(sel ?? "");
    const places = (n: number) => Array.from({ length: n }, (_, i) => i);
    if (s === "all") {
      if (kind === "face") return places(rd.faceCount);
      const seams = rd.seams();
      return places(rd.edgeCount).filter((p) => !seams.has(p));
    }
    const unit3 = (v: V3): V3 => mul(v, 1 / (Math.hypot(...v) || 1));
    // "facing +y": every face, curved too, whose normal (at its middle) is within ~45° of that way — a scraped
    // side, a glass's outer face
    const facing = /^facing\s*([+-])([xyz])$/.exec(s);
    if (facing) {
      if (kind !== "face") throw new Error(`"${s}" picks faces, not edges`);
      const k = "xyz".indexOf(facing[2]), sg = facing[1] === "+" ? 1 : -1;
      const ids = places(rd.faceCount).filter((p) => {
        try {
          return sg * rd.faceNormal(p)[k] > 0.7;
        } catch {
          return false;
        }
      });
      if (!ids.length) throw new Error(`no face faces ${facing[1]}${facing[2]}`);
      return ids;
    }
    const dir = /^([+-])([xyz])$/.exec(s);
    if (dir) {
      if (kind !== "face") throw new Error(`"${s}" picks a face, not edges — use an edge name (top_rim, bottom_rim, vertical, holes, sharp, all) or ids`);
      const k = "xyz".indexOf(dir[2]), sg = dir[1] === "+" ? 1 : -1;
      const flat = places(rd.faceCount).filter((p) => rd.faceType(p) === "PLANE" && sg * unit3(rd.faceNormal(p))[k] > 1 - 1e-6);
      if (!flat.length) throw new Error(`no flat face faces ${s}`);
      const best = Math.max(...flat.map((p) => sg * rd.faceCenter(p)[k]));
      return flat.filter((p) => sg * rd.faceCenter(p)[k] > best - 1e-6);
    }
    const r = await selectByNameAsync(shape, s);
    if (r.kind !== kind) throw new Error(`"${s}" picks ${r.kind}s, not ${kind}s`);
    if (!r.ids.length) throw new Error(`"${s}" picks nothing on this object`);
    return r.ids.map((h) => rd.placeOf(kind, h));
  }

  /**
   * Faces / edges by place: { along: "x" | "y" | "z" } — the straight edges running that way; { near: [x, y, z] } (or a
   * list of points) — for each point the edge (face) nearest it, within `within` mm (1), refused if two are as near (a
   * point at a corner); both: the nearest of the edges running that way. The fillets a drawing asks for, without ids.
   */
  private async pickBy(b: ShapeBody, o: Args, kind: Kind): Promise<number[]> {
    const shape = b.shape as Shape, rd = readerOf(shape), what = kind === "face" ? "face" : "edge";
    if (o.near === undefined && o.along === undefined) throw new Error(`pick ${what}s by { near: [x, y, z] } or { along: "x" | "y" | "z" }`);
    const seams = kind === "face" ? new Set<number>() : rd.seams();
    let places = Array.from({ length: kind === "face" ? rd.faceCount : rd.edgeCount }, (_, i) => i).filter((p) => !seams.has(p));
    if (o.along !== undefined) {
      if (kind === "face") throw new Error(`along picks edges, not faces`);
      const k = ["x", "y", "z"].indexOf(String(o.along).toLowerCase());
      if (k < 0) throw new Error(`along: "x", "y" or "z"`);
      places = places.filter((p) => {
        if (rd.edgeType(p) !== "LINE") return false;
        const d = add(rd.edgeEnd(p), mul(rd.edgeStart(p), -1)), l = Math.hypot(...d);
        return l > 1e-9 && Math.abs(d[k]) / l > 1 - 1e-6;
      });
      if (!places.length) throw new Error(`no straight edge runs along ${"xyz"[k]} on "${b.name}"`);
      if (o.near === undefined) return places;
    }
    const pts: V3[] = Array.isArray(o.near) && Array.isArray(o.near[0]) ? (o.near as unknown[]).map((q) => vec(q, "near")) : [vec(o.near, "near")];
    const within = num(o.within, "within", 1);
    const faces = kind === "face" ? (shape as unknown as { faces: Face[] }).faces : [];
    const out: number[] = [];
    for (const q of pts) {
      const ds = await Promise.all(
        places.map(async (p) => {
          const on = kind === "face" ? await nearestOnFaceAt(shape, p, q, () => faces[p]) : await nearestOnEdgeAt(shape, p, q);
          return { p, d: on ? Math.hypot(...add(on, mul(q, -1))) : Infinity };
        }),
      );
      ds.sort((x, y) => x.d - y.d);
      const [best, next] = ds;
      const at = `[${q.map(r3).join(", ")}]`;
      if (!best || !(best.d <= within)) throw new Error(`no ${what} within ${r3(within)} mm of ${at}${best && isFinite(best.d) ? ` — the nearest is ${r3(best.d)} mm away` : ""}`);
      if (next && next.d - best.d < 1e-3) throw new Error(`${ds.filter((x) => x.d - best.d < 1e-3).length} ${what}s are as near ${at} (a corner where they meet) — give a point along the one you mean`);
      out.push(best.p);
    }
    return [...new Set(out)];
  }

  /** kernel.ts's ids (replicad hashCodes) of places in a body's shape — what its ops take. */
  private hashes(b: ShapeBody, kind: Kind, places: number[]): number[] {
    const rd = readerOf(b.shape as Shape);
    return places.map((p) => rd.hash(kind, p));
  }

  private info(b: Body, detail = false): Args {
    const out: Args = { name: b.name, kind: b.kind };
    const bb = boxOf(b.shape);
    if (bb) out.box = { min: bb[0].map(r3), max: bb[1].map(r3), size: [0, 1, 2].map((k) => r3(bb[1][k] - bb[0][k])) };
    if (b.group) out.group = b.group;
    if (isBrep(b)) {
      // (read natively when the shape has a twin — agentNative.ts; ids from the table — agentIds.ts)
      const s = b.shape, rd = readerOf(s);
      if (b.kind === "solid") {
        try { out.volume = r3(volumeOf(s as Solid)); } catch { /* (no volume: left out) */ }
      }
      out.faces = rd.faceCount;
      out.edges = rd.edgeCount;
      if (detail) {
        // (in a fixed order — by centre / middle, low to high Z, then Y, X, size — not the kernel's: WASM and native list a
        // shape's faces / edges in their own order after a boolean; the same first 80 / 120 and ids in both builds)
        const q = (x: number) => Math.round(x * 1e3);
        const byPos = (a: { at: V3; size: number }, b: { at: V3; size: number }) =>
          q(a.at[2]) - q(b.at[2]) || q(a.at[1]) - q(b.at[1]) || q(a.at[0]) - q(b.at[0]) || q(a.size) - q(b.size);
        const facePlaces = Array.from({ length: rd.faceCount }, (_, p) => ({ p, at: rd.faceCenter(p), size: rd.faceArea(p) })).sort(byPos).slice(0, 80);
        out.faceList = facePlaces.map(({ p }) => {
          const flat = rd.faceType(p) === "PLANE", n = flat ? rd.faceNormal(p) : null;
          return { id: this.ids.idOf(b.id, s, "face", p, () => rd.print("face", p)), type: rd.faceType(p), center: rd.faceCenter(p).map(r3), ...(n ? { normal: mul(n, 1 / (Math.hypot(...n) || 1)).map(r3) } : {}), area: r3(rd.faceArea(p)) };
        });
        const seams = rd.seams();
        const edgePlaces = Array.from({ length: rd.edgeCount }, (_, p) => p).filter((p) => !seams.has(p)).map((p) => ({ p, at: rd.edgeMid(p), size: rd.edgeLength(p) })).sort(byPos).slice(0, 120);
        // (an edge's ends in a fixed order too: the kernels may run it either way)
        const ends = (p: number): [V3, V3] => {
          const a = rd.edgeStart(p).map(r3) as V3, c = rd.edgeEnd(p).map(r3) as V3;
          return (a[2] - c[2] || a[1] - c[1] || a[0] - c[0]) <= 0 ? [a, c] : [c, a];
        };
        out.edgeList = edgePlaces.map(({ p }) => {
          const [from, to] = ends(p);
          return { id: this.ids.idOf(b.id, s, "edge", p, () => rd.print("edge", p)), type: rd.edgeType(p), from, to, length: r3(rd.edgeLength(p)) };
        });
        if (rd.faceCount > 80 || rd.edgeCount > 120) out.note = "lists cut short (80 faces / 120 edges, lowest first: by centre Z, Y, X)";
      }
    }
    if (b.kind === "mesh" && b.faceColors) out.coloredFaces = coloredFaces(b.shape, b.faceColors);
    return out;
  }

  /** Add new bodies (one undo step), selected; their info back. */
  private added(made: { shape: Geom; name: string; kind: Body["kind"]; exact?: boolean }[], label: string, remove: number[] = []): Args {
    // (a name the agent gave, kept as given if it's free — else numbered like the app's own)
    const taken = new Set(this.doc.bodies.map((b) => b.name.toLowerCase()));
    const bodies = made.map((m) => {
      const b = this.doc.makeBody(m.shape, m.name, m.kind);
      if (m.exact && !taken.has(m.name.toLowerCase())) return { ...b, name: m.name };
      taken.add(b.name.toLowerCase());
      return b;
    });
    this.doc.commit([...this.doc.bodies.filter((b) => !remove.includes(b.id)), ...bodies], `AI: ${label}`);
    return { made: bodies.map((b) => this.info(b)) };
  }
  private changed(b: Body, shape: Geom, label: string): Args {
    // (a flat face pushed / pulled is a solid now: its kind follows — else the next op still took it for a face)
    if (isBrep(b) && !isWire(shape) && !(shape instanceof TriMesh) && kindOf(shape as Shape) !== b.kind) {
      this.doc.commit(this.doc.bodies.map((x) => (x.id === b.id ? ({ ...x, kind: kindOf(shape as Shape), shape } as Body) : x)), `AI: ${label}`);
      return { changed: this.info(this.doc.get(b.id)!) };
    }
    this.doc.replaceShapes(new Map([[b.id, shape]]), `AI: ${label}`);
    return { changed: this.info(this.doc.get(b.id)!) };
  }

  scene(a: Args): Args {
    if (a.detail !== undefined) return this.info(this.body(a.detail), true);
    return { objects: this.doc.bodies.map((b) => this.info(b)), units: "mm, Z up, print bed at Z = 0" };
  }

  async create(a: Args): Promise<Args> {
    const name = typeof a.name === "string" && a.name.trim() ? a.name.trim() : null;
    const t = String(a.type);
    const solid = (shape: Geom, base: string) => this.added([{ shape, name: name ?? base, kind: "solid", exact: !!name }], `create ${base}`);
    const axis = a.axis ? vec(a.axis, "axis") : ([0, 0, 1] as V3);
    switch (t) {
      case "box": {
        const s = vec(a.size, "size"), c = vec(a.center ?? [0, 0, 0], "center");
        return solid((await nat("makeBox", [frameAlong(c, [0, 0, 1]), c, s[0], s[1], s[2]])) ?? makeBox(frameAlong(c, [0, 0, 1]), c, s[0], s[1], s[2]), "Box");
      }
      case "cylinder": {
        const c = vec(a.center ?? [0, 0, 0], "center"), r = num(a.radius, "radius"), h = num(a.height, "height");
        return solid((await nat("makeCylinder", [frameAlong(c, axis), c, r, h])) ?? makeCylinder(frameAlong(c, axis), c, r, h), "Cylinder");
      }
      case "cone": {
        const c = vec(a.center ?? [0, 0, 0], "center"), r = num(a.radius, "radius"), top = num(a.topRadius, "topRadius", 0), h = num(a.height, "height");
        return solid((await nat("makeCone", [frameAlong(c, axis), c, r, top, h])) ?? makeCone(frameAlong(c, axis), c, r, top, h), "Cone");
      }
      case "sphere": {
        const c = vec(a.center ?? [0, 0, 0], "center"), r = num(a.radius, "radius");
        return solid((await nat("makeSphereAt", [c, r])) ?? makeSphereAt(c, r), "Sphere");
      }
      case "sketch": {
        // (from: a flat face — a solid's (face, default "top") or a face object — its outline moved in by inset (−: out;
        // its holes the other way), as a new sketch: a pocket's plan with its walls, a lip; extrude along the face's
        // outward normal, − into the solid)
        let f: Frame, face: Face;
        if (a.from !== undefined) {
          const src = this.brep(a.from), place = src.kind === "face" ? 0 : (await this.pick(src, a.face ?? "top", "face"))[0];
          if (readerOf(src.shape).faceType(place) !== "PLANE") throw new Error("sketch from: a flat face (face: top, \"+z\" …)");
          if (makesNatively("faceCopy", "offsetFace", "extrudeFace", "translateShape", "revolveFace")) return this.sketchFromNative(a, src, place, name);
          const fid = this.hashes(src, "face", [place])[0], f0 = findFace(src.shape, fid)!;
          const inset = num(a.inset, "inset", 0);
          face = inset ? offsetFace(src.shape, fid, -inset, !!a.round) : (f0.clone() as Face);
          const z = unit(face.normalAt().toTuple() as V3), c = face.center.toTuple() as V3, x = unit(Math.abs(z[2]) > 0.9 ? [1, 0, 0] : cross([0, 0, 1], z));
          f = { origin: c, x, y: cross(z, x), z } as Frame;
        } else {
          f = planeOf(a.plane, num(a.offset, "offset", 0));
          // (kernel=native: the face, and what's made of it, in the doc kernel — native bodies)
          if (makesNatively("faceFromSegments", "extrudeFace", "translateShape", "revolveFace")) return this.sketchNative(a, f, name);
          face = sketchFace(f, a.outline, a.holes);
        }
        if (a.extrude !== undefined) {
          const d = num(a.extrude, "extrude");
          const base = a.symmetric ? (face.clone().translate(mul(f.z, -d / 2)) as Face) : face;
          return solid(extrudeFace(base, base.faces[0].hashCode, d), "Solid");
        }
        if (a.revolve) {
          const r = a.revolve as Args, o = p2(r.origin ?? [0, 0], "revolve.origin"), d = p2(r.dir ?? [0, 1], "revolve.dir");
          const dir = unit(add(mul(f.x, d[0]), mul(f.y, d[1])));
          return solid(revolveFace(face, face.faces[0].hashCode, { origin: on(f, o), dir }, num(r.angle, "revolve.angle", 360)), "Revolve");
        }
        return this.added([{ shape: face, name: name ?? "Face", kind: "face", exact: !!name }], "create face");
      }
      case "path": {
        let edges: Edge[];
        // (a helix from a drawing's table — exact curves, see helixFromRows — or one plain helix by diameter and pitch)
        if (a.helix !== undefined) {
          const hx = (a.helix ?? {}) as Args;
          const rows: [number, number, number][] = Array.isArray(hx.rows)
            ? hx.rows.map((r, i) => {
                if (!Array.isArray(r) || r.length !== 3) throw new Error(`helix.rows[${i}]: [height, diameter, turns]`);
                return [num(r[0], `helix.rows[${i}] height`), num(r[1], `helix.rows[${i}] diameter`), num(r[2], `helix.rows[${i}] turns`)];
              })
            : (() => {
                const dia = num(hx.diameter, "helix.diameter (or rows)"), pitch = num(hx.pitch, "helix.pitch"), h = num(hx.height, "helix.height");
                if (!(pitch !== 0)) throw new Error("helix.pitch: not 0 (negative: left-handed)");
                return [[0, dia, 0], [h, dia, h / pitch]];
              })();
          const hargs = [vec(hx.center ?? [0, 0, 0], "helix.center"), vec(hx.axis ?? [0, 0, 1], "helix.axis"), rows, num(hx.start, "helix.start", 0)] as const;
          // (kernel=native: a native path body — paths below too)
          const w = (await nat("helixFromRows", [...hargs])) ?? helixFromRows(...hargs);
          return this.added([{ shape: w, name: name ?? "Helix", kind: "path", exact: !!name }], "create helix");
        }
        const path = (w: Geom) => this.added([{ shape: w, name: name ?? "Path", kind: "path", exact: !!name }], "create path");
        if (Array.isArray(a.points3d)) {
          const pts = a.points3d.map((q, i) => vec(q, `points3d[${i}]`));
          if (pts.length < 2) throw new Error("points3d: 2 points or more");
          const w = await nat("pointsWire", [pts, !!a.smooth]);
          if (w) return path(w);
          edges = a.smooth ? [makeBSplineApproximation(pts, { tolerance: 1e-4, degMin: 3, degMax: 3 })] : pts.slice(1).map((q, i) => makeLine(pts[i], q));
        } else {
          const offset = num(a.offset, "offset", 0), w = await nat("outlineWire", [a.plane ?? null, offset, a.outline, !!a.closed]);
          if (w) return path(w);
          edges = outlineEdges(planeOf(a.plane, offset), a.outline, !!a.closed);
        }
        return path(assembleWire(edges));
      }
      case "text": {
        // Letters standing on a plane (default: flat on the bed, reading along +X), extruded `depth` — one solid
        const f = planeOf(a.plane, num(a.offset, "offset", 0)), at = a.at ? p2(a.at, "at") : ([0, 0] as P2);
        const align = (["left", "center", "right"].includes(String(a.align)) ? a.align : "center") as "left" | "center" | "right";
        const font = a.font === undefined ? "" : String(a.font);
        if (makesNatively("makeTextFaces", "extrudeFace", "booleanOp")) return solid(await this.textNative(f, on(f, at), String(a.text ?? ""), { height: num(a.height, "height", 10), align, lineSpacing: 1, letterSpacing: num(a.letterSpacing, "letterSpacing", 0), font }, num(a.depth, "depth", 2)), "Text");
        const faces = makeTextFaces(f, on(f, at), String(a.text ?? ""), { height: num(a.height, "height", 10), align, lineSpacing: 1, letterSpacing: num(a.letterSpacing, "letterSpacing", 0), font });
        if (!faces.length) throw new Error("text: nothing to write");
        const d = num(a.depth, "depth", 2);
        const letters = faces.map((x) => extrudeFace(x, x.faces[0].hashCode, d));
        const one = letters.length > 1 ? booleanOp("union", letters[0], letters.slice(1)) : letters[0];
        return solid(one, "Text");
      }
      case "gridfinity_bin": {
        const at = vec(a.center ?? [0, 0, 0], "center");
        const o = { width: num(a.width, "width", 2), depth: num(a.depth, "depth", 1), height: num(a.height, "height", 6), columns: num(a.columns, "columns", 1), rows: num(a.rows, "rows", 1), lip: a.lip !== false, magnets: !!a.magnets, wall: num(a.wall, "wall", 1.2) };
        return solid((await nat("gridfinityBin", [o, at])) ?? gridfinityBin(o, at), `Gridfinity bin ${o.width}×${o.depth}×${o.height}`);
      }
      case "gridfinity_baseplate": {
        const at = vec(a.center ?? [0, 0, 0], "center");
        const o = { width: num(a.width, "width", 3), depth: num(a.depth, "depth", 3), drawerWidth: num(a.drawerWidth, "drawerWidth", 0), drawerDepth: num(a.drawerDepth, "drawerDepth", 0), magnets: !!a.magnets };
        return solid((await nat("gridfinityBaseplate", [o, at])) ?? gridfinityBaseplate(o, at), "Gridfinity baseplate");
      }
      case "bolt":
      case "nut":
      case "nut_trap": {
        const size = METRIC_SIZES.find((m) => m.name.toLowerCase() === String(a.size ?? "M8").toLowerCase());
        if (!size) throw new Error(`${t}: size is one of ${METRIC_SIZES.map((m) => m.name).join(", ")}`);
        const o = { size, length: num(a.length, "length", 30), thread: num(a.thread, "thread", 20), clearance: num(a.clearance, "clearance", 0.3) };
        const at = vec(a.center ?? [0, 0, 0], "center");
        const fn = t === "bolt" ? "boltSolid" : t === "nut" ? "nutSolid" : "nutTrap";
        const made = await nat(fn, [size.name, o.length, o.thread, o.clearance, at]);
        return solid(made ?? (t === "bolt" ? boltSolid(o, at) : t === "nut" ? nutSolid(o, at) : nutTrap(o, at)), `${size.name} ${t === "nut_trap" ? "nut trap" : t}`);
      }
      case "storage_box": {
        // An open box: outside w × d, `height` tall, walls / floor, corners rounded `radius`; bottom at center's Z
        const s = vec(a.size, "size"), c = vec(a.center ?? [0, 0, 0], "center");
        // (boxFromFace: the floor under the face, the walls `height` above it)
        // (and the walls outside it: the face is the inside)
        const bottom = num(a.bottom, "bottom", 2), wall = num(a.wall, "wall", 2), at: V3 = [c[0], c[1], c[2] + bottom];
        if (makesNatively("makeRectFace", "boxFromFace")) {
          const face = await natRef("makeRectFace", [{ origin: at, x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, at, s[0] - 2 * wall, s[1] - 2 * wall]);
          try {
            return solid(await natShape("boxFromFace", [face, 0, { wall, bottom, height: s[2] - bottom, radius: num(a.radius, "radius", 3) }]), "Box");
          } finally {
            dropRefs([face]);
          }
        }
        const face = makeRectFace({ origin: at, x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, at, s[0] - 2 * wall, s[1] - 2 * wall);
        return solid(boxFromFace(face, face.faces[0].hashCode, { wall, bottom, height: s[2] - bottom, radius: num(a.radius, "radius", 3) }), "Box");
      }
      default:
        throw new Error(`create: type is box, cylinder, cone, sphere, sketch, path, text, gridfinity_bin, gridfinity_baseplate, bolt, nut, nut_trap or storage_box (got "${t}")`);
    }
  }

  /** edit move / rotate / scale / mirror of a path in the doc kernel (kernel=native): kernel.ts's functions as rows, a native path body. */
  private async pathMoved(g: Wire, op: string, a: Args, mid: V3, lo: V3): Promise<Shape> {
    const r = await refArg(g as unknown as Shape);
    if (op === "move") return natShape("translateShape", [r, vec(a.by, "by")]);
    if (op === "rotate") return natShape("rotateShape", [r, num(a.angle, "angle"), vec(a.center ?? mid, "center"), vec(a.axis ?? [0, 0, 1], "axis")]);
    if (op === "scale") return natShape("scaleShape", [r, typeof a.factor === "number" ? [a.factor, a.factor, a.factor] : vec(a.factor, "factor"), vec(a.center ?? [mid[0], mid[1], lo[2]], "center")]);
    return natShape("mirrorShape", [r, vec(a.point ?? [0, 0, 0], "point"), vec(a.normal ?? [1, 0, 0], "normal")]);
  }

  /** create sketch from a flat face in the doc kernel (kernel=native): the face (copied, or its outline moved in), extruded / revolved there. */
  private async sketchFromNative(a: Args, src: ShapeBody, place: number, name: string | null): Promise<Args> {
    const solid = (shape: Geom, base: string) => this.added([{ shape, name: name ?? base, kind: "solid", exact: !!name }], `create ${base}`);
    const inset = num(a.inset, "inset", 0), sr = await refArg(src.shape as Shape);
    const face = inset ? await natFacts("offsetFace", [sr, place, -inset, !!a.round]) : await natFacts("faceCopy", [sr, place]);
    const made: ShapeRef[] = [face];
    try {
      const fi = face.info.faces[0];
      if (!fi?.normal || !fi.center) throw new Error("sketch from: a flat face (face: top, \"+z\" …)");
      const z = unit(fi.normal), c = fi.center, x = unit(Math.abs(z[2]) > 0.9 ? [1, 0, 0] : cross([0, 0, 1], z));
      const f = { origin: c, x, y: cross(z, x), z } as Frame;
      if (a.extrude !== undefined) {
        const d = num(a.extrude, "extrude");
        const base = a.symmetric ? await natRef("translateShape", [face, mul(f.z, -d / 2)]) : face;
        made.push(base);
        return solid(await natShape("extrudeFace", [base, 0, d]), "Solid");
      }
      if (a.revolve) {
        const r = a.revolve as Args, o = p2(r.origin ?? [0, 0], "revolve.origin"), d = p2(r.dir ?? [0, 1], "revolve.dir");
        const dir = unit(add(mul(f.x, d[0]), mul(f.y, d[1])));
        return solid(await natShape("revolveFace", [face, 0, on(f, o), dir, num(r.angle, "revolve.angle", 360)]), "Revolve");
      }
      made.length = 0;
      return this.added([{ shape: await asBody(face), name: name ?? "Face", kind: "face", exact: !!name }], "create face");
    } finally {
      dropRefs(made);
    }
  }

  /** create sketch (plane + outline) in the doc kernel: the face (agent.ts sketchFace = rustocc faceFromSegments), extruded / revolved there. */
  private async sketchNative(a: Args, f: Frame, name: string | null): Promise<Args> {
    const solid = (shape: Geom, base: string) => this.added([{ shape, name: name ?? base, kind: "solid", exact: !!name }], `create ${base}`);
    const args = [a.plane ?? null, num(a.offset, "offset", 0), a.outline, a.holes ?? null];
    if (a.extrude === undefined && !a.revolve) return this.added([{ shape: await natShape("faceFromSegments", args), name: name ?? "Face", kind: "face", exact: !!name }], "create face");
    const face = await natRef("faceFromSegments", args), made: ShapeRef[] = [face];
    try {
      if (a.extrude !== undefined) {
        const d = num(a.extrude, "extrude");
        const base = a.symmetric ? await natRef("translateShape", [face, mul(f.z, -d / 2)]) : face;
        made.push(base);
        return solid(await natShape("extrudeFace", [base, 0, d]), "Solid");
      }
      const r = a.revolve as Args, o = p2(r.origin ?? [0, 0], "revolve.origin"), d = p2(r.dir ?? [0, 1], "revolve.dir");
      const dir = unit(add(mul(f.x, d[0]), mul(f.y, d[1])));
      return solid(await natShape("revolveFace", [face, 0, on(f, o), dir, num(r.angle, "revolve.angle", 360)]), "Revolve");
    } finally {
      dropRefs(made);
    }
  }

  /** create text in the doc kernel: the letters (kernel::text, Legacy shaping) extruded and joined into one solid. */
  private async textNative(f: Frame, anchor: V3, text: string, o: { height: number; align: string; lineSpacing: number; letterSpacing: number; font: string }, depth: number): Promise<Shape> {
    await sendFont(o.font || undefined);
    const faces = await natRefs("makeTextFaces", [f, anchor, text, o, false]);
    const made: ShapeRef[] = [...faces];
    try {
      if (!faces.length) throw new Error("text: nothing to write");
      if (faces.length === 1) return await natShape("extrudeFace", [faces[0], 0, depth]);
      const letters = await Promise.all(faces.map((x) => natRef("extrudeFace", [x, 0, depth])));
      made.push(...letters);
      return await natShape("booleanOp", ["union", letters[0], letters.slice(1)]);
    } finally {
      dropRefs(made);
    }
  }

  /**
   * edit union / subtract / intersect of solids in the doc kernel (kernel=native): as kernel.ts's way below — nothing
   * left refused, an invalid result of valid solids refused naming the tool that breaks it — on the doc kernel's shapes
   * (no text round trip needed: they're its own, flat).
   */
  private async booleanNative(op: string, b: ShapeBody, tools: ShapeBody[], validIn: boolean, keep: boolean, label: string): Promise<Args> {
    const tr = await refArg(b.shape as Shape), trs = await Promise.all(tools.map((t) => refArg(t.shape as Shape)));
    const s = await natShape("booleanOp", [op, tr, trs]);
    if (!readerOf(s).faceCount) throw new Error(`${op}: nothing is left — ${op === "intersect" ? "they don't overlap (or OpenCascade missed where they do)" : op === "subtract" ? "the tools cover it all" : "OpenCascade failed"}; nothing changed`);
    if (validIn && !(await validOf(s))) {
      let acc = tr, culprit: string | undefined = tools.length > 1 ? undefined : tools[0].name;
      const made: ShapeRef[] = [];
      try {
        for (const [i, tt] of (tools.length > 1 ? trs : []).entries()) {
          const nx = await natFacts("booleanOp", [op, acc, [tt]]);
          made.push(nx);
          if (!nx.info.counts.faces || !(await refValid(nx))) { culprit = tools[i].name; break; }
          acc = nx;
        }
      } finally {
        dropRefs(made);
      }
      throw new Error(`${op}: the result isn't a valid solid${culprit ? ` — "${culprit}" breaks it` : ""}: faces only touching face to face, or edges running exactly along each other (OpenCascade) — overlap them a little (0.1 mm or more, e.g. a rib or rim reaching into the plate it stands on); nothing changed`);
    }
    this.doc.commit(this.doc.bodies.filter((x) => keep || !tools.some((t) => t.id === x.id)).map((x) => (x.id === b.id ? withShape(x, s) : x)), `AI: ${label}`);
    return { changed: this.info(this.doc.get(b.id)!), removed: keep ? [] : tools.map((x) => x.name) };
  }

  /** edit scrape in the doc kernel (kernel=native): as kernel.ts's way in edit — the pieces kept made bodies, the rest let go of. */
  private async scrapeNative(a: Args, blade: Wire, route: Wire, targets: ShapeBody[]): Promise<Args> {
    const made: ShapeRef[] = [];
    const keep = new Set<ShapeRef>();
    try {
      const [bl, ro] = await Promise.all([refArg(blade as unknown as Shape), refArg(route as unknown as Shape)]);
      const extra: { id: number; p: ShapeRef }[] = [];
      const cutBy = async (sf: ShapeRef) => {
        const m = new Map<number, ShapeRef>();
        extra.length = 0;
        for (const b of targets) {
          const pieces = await natRefs("scrapeSplit", [await refArg(b.shape as Shape), sf]);
          made.push(...pieces);
          if (pieces.length < 2) continue;
          const [first, ...more] = a.removeBigger ? pieces.slice(1) : pieces;
          m.set(b.id, first);
          if (a.removeBigger) extra.push(...more.map((p) => ({ id: b.id, p })));
        }
        return m;
      };
      const sf = await natRef("scrapeSurface", [bl, ro]);
      made.push(sf);
      let cut = await cutBy(sf);
      if (!cut.size && targets.length) {
        const d = Math.max(5, 0.05 * Math.max(...targets.map((b) => { const [lo, hi] = boxOf(b.shape); return Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]); })));
        const [b2, r2] = await Promise.all([natRef("extendStraight", [bl, d]), natRef("extendStraight", [ro, d])]);
        const sf2 = await natRef("scrapeSurface", [b2, r2]);
        made.push(b2, r2, sf2);
        cut = await cutBy(sf2);
      }
      if (!cut.size) throw new Error("scrape: nothing was cut — the blade must slide right through a solid (it only touches or misses them)");
      for (const r of [...cut.values(), ...extra.map((x) => x.p)]) keep.add(r);
      const shapes = new Map(await Promise.all([...cut].map(async ([id, r]) => [id, await asBody(r)] as [number, Geom])));
      if (extra.length) {
        const parts = await Promise.all(extra.map(({ p }) => asBody(p)));
        const bodies = extra.map(({ id }, i) => this.doc.makeBody(parts[i], `${this.doc.get(id)!.name} part`, "solid"));
        this.doc.commit([...this.doc.bodies.map((x) => (shapes.has(x.id) ? withShape(x, shapes.get(x.id)!) : x)), ...bodies], "AI: scrape");
        return { changed: [...shapes.keys()].map((id) => this.info(this.doc.get(id)!)), made: bodies.map((b) => this.info(b)) };
      }
      this.doc.replaceShapes(shapes, "AI: scrape");
      return { changed: [...shapes.keys()].map((id) => this.info(this.doc.get(id)!)) };
    } finally {
      dropRefs(made.filter((r) => !keep.has(r)));
    }
  }

  /** edit emboss in the doc kernel (kernel=native): as kernel.ts's way in edit, the face and panels its shapes. */
  private async embossNative(a: Args, b: ShapeBody, src: Body | null, height: number, cut: boolean): Promise<Args> {
    const made: ShapeRef[] = [];
    try {
      const target = await refArg(b.shape as Shape);
      // (the face: a face object's first face, or the outline here — agent.ts sketchFace = faceFromSegments)
      const face = src ? await natFacts("faceCopy", [await refArg(src.shape as Shape), 0]) : await natFacts("faceFromSegments", [a.plane ?? null, num(a.offset, "offset", 0), a.outline, a.holes ?? null]);
      made.push(face);
      const fi = face.info.faces[0];
      if (!fi?.normal || !fi.center) throw new Error("emboss: the face has no normal");
      const n = unit(fi.normal);
      const mode = String(a.mode ?? "project");
      let panels: ShapeRef[];
      if (mode === "project") {
        const dir = a.direction ? vec(a.direction, "direction") : mul(n, -1);
        panels = await natRefs("embossProject", [target, face, dir, height, cut, a.side !== "both"]);
      } else if (mode === "wrap") {
        const c0 = fi.center, at0 = a.at ? vec(a.at, "at") : c0;
        const rd = readerOf(b.shape as Shape);
        const cands = a.faces !== undefined ? await this.pick(b, a.faces, "face") : Array.from({ length: rd.faceCount }, (_, i) => i);
        let best: { f: number; p: V3; dd: number } | null = null;
        for (const f of cands) {
          const p = await nearestOnFaceAt(b.shape as Shape, f, at0, () => findFace(b.shape, rd.hash("face", f))!);
          const dd = p ? Math.hypot(p[0] - at0[0], p[1] - at0[1], p[2] - at0[2]) : Infinity;
          if (p && (!best || dd < best.dd)) best = { f, p, dd };
        }
        if (!best) throw new Error("emboss: no face of the target to wrap onto");
        panels = await natRefs("curveFacesOnto", [[face], target, best.f, best.p, cut ? 0.01 : height, cut ? height : num(a.sink, "sink", 0.2), num(a.rotate, "rotate", 0)]);
      } else throw new Error('emboss: mode "project" or "wrap"');
      made.push(...panels);
      const keepFace = !!a.keepFace;
      const rest = this.doc.bodies.filter((x) => keepFace || !src || x.id !== src.id);
      if (cut || a.join) {
        const s2 = await natShape("booleanOp", [cut ? "subtract" : "union", target, panels]);
        this.doc.commit(rest.map((x) => (x.id === b.id ? withShape(x, s2) : x)), `AI: emboss`);
        return { changed: this.info(this.doc.get(b.id)!), ...(src && !keepFace ? { removed: [src.name] } : {}) };
      }
      const nm = typeof a.name === "string" ? a.name : "Emboss";
      const shapes = await Promise.all(panels.map(asBody));
      const bodies = shapes.map((x) => this.doc.makeBody(x, nm, "solid")).map((x, i) => (typeof a.name === "string" && i === 0 && !rest.some((r) => r.name.toLowerCase() === nm.toLowerCase()) ? { ...x, name: nm } : x));
      this.doc.commit([...rest, ...bodies], "AI: emboss");
      return { made: bodies.map((x) => this.info(x)), ...(src && !keepFace ? { removed: [src.name] } : {}) };
    } finally {
      dropRefs(made);
    }
  }

  /**
   * edit fillet / chamfer's one-edge-at-a-time retry in the doc kernel (kernel=native): as kernel.ts's way in edit — each
   * edge found again by its middle point in the latest result, the rounds that come out valid kept.
   */
  private async roundOneByOneNative(b: ShapeBody, op: string, places: number[], r: number, label: string): Promise<Args> {
    const fn = op === "fillet" ? "filletEdges" : "chamferEdges";
    const rd = readerOf(b.shape as Shape), marks = places.map((p) => rd.edgeMid(p));
    const start = await withFacts(await refArg(b.shape as Shape));
    let cur = start;
    const failed: V3[] = [], made: ShapeRef[] = [];
    try {
      for (const m of marks) {
        let ed: { p: number; d: number } | null = null;
        cur.info.edges.forEach((e, p) => {
          const q = e.mid ?? e.start;
          if (!q) return;
          const dd = Math.hypot(q[0] - m[0], q[1] - m[1], q[2] - m[2]);
          if (!ed || dd < ed.d) ed = { p, d: dd };
        });
        const hit = ed as { p: number; d: number } | null;
        if (!hit || hit.d > 1e-3) { failed.push(m); continue; }
        try {
          const next = await natFacts(fn, [cur, [hit.p], r]);
          made.push(next);
          if (await refValid(next)) cur = next;
          else failed.push(m);
        } catch {
          failed.push(m);
        }
      }
      if (failed.length === marks.length) throw new Error(`${op}: OpenCascade couldn't round any of the ${marks.length} edges at ${r} mm — try a smaller ${op === "fillet" ? "radius" : "distance"}`);
      const sh = cur === start ? (b.shape as Shape) : await asBody(cur);
      return { ...this.changed(b, sh, label), done: marks.length - failed.length, failed: failed.map((p) => ({ middle: p.map(r3) })), note: `all at once failed; ${marks.length - failed.length} of ${marks.length} edges rounded one by one — the failed ones listed by their middle point (try them smaller, or leave them)` };
    } finally {
      dropRefs(made);
    }
  }

  /**
   * edit pushpull of several faces of a solid in the doc kernel (kernel=native): one after the other as kernel.ts's way
   * in edit — each next face the same face in the latest result (rustocc sameFaces, TopoDS IsSame: kernel.ts found it
   * by its hashCode, which only an unchanged face keeps; else "face not found" as there).
   */
  private async pushPullEachNative(b: ShapeBody, picked: number[], d: number): Promise<Shape> {
    let cur = await refArg(b.shape as Shape), left = picked;
    const made: ShapeRef[] = [];
    try {
      while (left.length) {
        if (left[0] < 0) throw new Error("face not found");
        const next = await natRef("pushPull", [cur, left[0], d]);
        made.push(next);
        left = left.length > 1 ? await kn.sameFaces(cur, next, left.slice(1)) : [];
        cur = next;
      }
      return await asBody(cur);
    } finally {
      dropRefs(made);
    }
  }

  async edit(a: Args): Promise<Args> {
    const op = String(a.op);
    const label = op;
    switch (op) {
      case "fillet":
      case "chamfer": {
        const b = this.solid(a.target), places = [...new Set(await this.pick(b, a.edges ?? "all", "edge"))], ids = new Set(this.hashes(b, "edge", places));
        const r = num(a.radius ?? a.distance, op === "fillet" ? "radius" : "distance");
        const round = (sh: Solid, set: Set<number>) => (op === "fillet" ? filletEdges(sh, set, r) : chamferEdges(sh, set, r));
        try {
          // (kernel=native: in the doc kernel, by place — the one-by-one retry below stays kernel.ts's)
          const fn = op === "fillet" ? "filletEdges" : "chamferEdges";
          if (makesNatively(fn)) return this.changed(b, await natShape(fn, [await refArg(b.shape as Shape), places, r]), label);
          return this.changed(b, round(b.shape as Solid, ids), label);
        } catch (e) {
          if (ids.size < 2) throw e;
        }
        if (makesNatively(op === "fillet" ? "filletEdges" : "chamferEdges", "isValid")) return this.roundOneByOneNative(b, op, places, r, label);
        // All at once failed (OpenCascade often can't round every edge of a shape together): one edge at a time — each
        // found again by its middle point, the edges' numbers change with every round — the ones that work kept, the
        // others named by where they are
        const rd = readerOf(b.shape as Shape), marks = places.map((p) => rd.edgeMid(p));
        let sh = b.shape as Solid;
        const failed: V3[] = [];
        for (const m of marks) {
          const ed = sh.edges.reduce<{ id: number; d: number } | null>((best, x) => { const p = x.pointAt(0.5).toTuple() as V3, dd = Math.hypot(p[0] - m[0], p[1] - m[1], p[2] - m[2]); return !best || dd < best.d ? { id: x.hashCode, d: dd } : best; }, null);
          if (!ed || ed.d > 1e-3) { failed.push(m); continue; }
          try {
            const next = round(sh, new Set([ed.id]));
            if (isValidShape(next)) sh = next;
            else failed.push(m);
          } catch {
            failed.push(m);
          }
        }
        if (failed.length === marks.length) throw new Error(`${op}: OpenCascade couldn't round any of the ${marks.length} edges at ${r} mm — try a smaller ${op === "fillet" ? "radius" : "distance"}`);
        return { ...this.changed(b, sh, label), done: marks.length - failed.length, failed: failed.map((p) => ({ middle: p.map(r3) })), note: `all at once failed; ${marks.length - failed.length} of ${marks.length} edges rounded one by one — the failed ones listed by their middle point (try them smaller, or leave them)` };
      }
      case "pushpull": {
        const b = this.brep(a.target), d = num(a.distance, "distance");
        // (as the app: pictures stay flat — move / rotate / scale them)
        if (b.picture) throw new Error(`pushpull: "${b.name}" is a picture — pictures stay flat: move, rotate or scale them (Push/Pull works on faces and flat face objects)`);
        const picked = await this.pick(b, a.face, "face"), ids = this.hashes(b, "face", picked);
        // (kernel=native: one face in the doc kernel — several stay kernel.ts's: each push renumbers the faces)
        if ((picked.length === 1 || b.kind === "face") && makesNatively("extrudeFace", "pushPull")) return this.changed(b, await natShape(b.kind === "face" ? "extrudeFace" : "pushPull", [await refArg(b.shape as Shape), picked[0], d]), label);
        if (makesNatively("pushPull", "sameFaces")) return this.changed(b, await this.pushPullEachNative(b, picked, d), label);
        if (b.kind === "face") return this.changed(b, extrudeFace(b.shape, ids[0], d), label);
        let s = b.shape as Solid;
        for (const id of ids) s = pushPull(s, id, d);
        return this.changed(b, s, label);
      }
      case "union":
      case "subtract":
      case "intersect": {
        const mt = this.body(a.target), mtools = (Array.isArray(a.tools) ? a.tools : [a.tools]).map((x) => this.body(x));
        if (mt.kind === "mesh" || mtools.some((x) => x.kind === "mesh")) {
          // (a mesh among them: Manifold, as the app's mesh booleans — solids meshed first at Fine, their faces kept and
          // gaps closed; the result a mesh in the target's place, pieces apart one object each, largest first)
          if (!mtools.length) throw new Error(`${op}: tools — the objects to ${op} with`);
          const asMesh = async (x: Body): Promise<TriMesh> => {
            if (x.kind === "mesh") return x.shape;
            if (x.kind !== "solid") throw new Error(`${op}: "${x.name}" is a ${x.kind} — solids and meshes only`);
            return this.meshOfSolidBody(x);
          };
          // (rustmesh's, worked out just before by run — else Manifold)
          const fast = this.fastBoolean;
          this.fastBoolean = null;
          const r = fast ? (fast.faceIds.length ? fast : null) : meshBoolean(op, await asMesh(mt), await Promise.all(mtools.map(asMesh)), [mt, ...mtools].map((x) => `"${x.name}"`));
          if (!r) throw new Error(op === "intersect" ? `${op}: nothing left — they don't overlap` : `${op}: nothing would be left`);
          const parts = meshPieces(r, `"${mt.name}"`).map((x) => new TriMesh(x.positions, x.faceIds ?? null));
          if (op === "union" && parts.length > 1) throw new Error(`union: "${mt.name}" and ${mtools.length === 1 ? `"${mtools[0].name}"` : "the others"} don't touch — nothing to join (overlap them a little)`);
          // (a new body: a solid target can't turn into a mesh in place)
          const first: Body = { ...this.doc.makeBody(parts[0], "Mesh", "mesh"), name: mt.name, ...(mt.group ? { group: mt.group } : {}), ...(mt.look ? { look: mt.look } : {}) };
          const extra = parts.slice(1).map((m) => this.doc.makeBody(m, mt.name, "mesh"));
          const keep = !!a.keepTools;
          this.doc.commit(this.doc.bodies.filter((x) => keep || !mtools.some((t) => t.id === x.id)).flatMap((x) => (x.id === mt.id ? [first, ...extra] : [x])), `AI: ${label}`);
          return { changed: this.info(first), ...(extra.length ? { made: extra.map((x) => this.info(x)), note: `came apart: ${parts.length} pieces, largest first` } : {}), removed: keep ? [] : mtools.map((x) => x.name), by: fast ? "rustmesh" : "manifold" };
        }
        const b = this.solid(a.target);
        const tools = (Array.isArray(a.tools) ? a.tools : [a.tools]).map((x) => this.solid(x));
        if (!tools.length) throw new Error(`${op}: tools — the objects to ${op} with`);
        // (booleanOp works on copies: a failed try inside it changes the solids it was given — a refused result must
        // leave the target as it was, in this step and the undo steps sharing its shape; kept tools likewise)
        const validIn = (await validOf(b.shape as Solid)) && (await Promise.all(tools.map((t) => validOf(t.shape as Solid)))).every(Boolean);
        if (makesNatively("booleanOp", "isValid")) return this.booleanNative(op, b, tools, validIn, !!a.keepTools, label);
        const text = (x: Body) => serializeShape(x.shape as Solid), back = (t: string) => deserialize(t) as Solid;
        // (the tools as text-round-tripped copies too, always — as the target: shapes built up through a long session (a
        // bottle after split, 8 wrap cuts, a sweep) overflowed the stack inside OpenCascade in the boolean, and broke its
        // memory for everything after; the same parts read back from the file — flattened — joined fine)
        const tText = text(b), toolTexts = tools.map(text);
        const s = booleanOp(op, back(tText), toolTexts.map(back));
        // (nothing left — a subtract whose tools cover it all, an intersect of solids that don't overlap: OpenCascade
        // gives an empty shape, which mustn't replace the target)
        if (!s.faces.length) throw new Error(`${op}: nothing is left — ${op === "intersect" ? "they don't overlap (or OpenCascade missed where they do)" : op === "subtract" ? "the tools cover it all" : "OpenCascade failed"}; nothing changed`);
        // (valid solids in, an invalid one out: refused here, not found later by check — usually faces only touching,
        // or edges running exactly along each other)
        if (validIn && !isValidShape(s)) {
          // (the tools again one at a time, on fresh copies, to name the one that breaks it)
          let acc = back(tText), culprit: string | undefined = tools.length > 1 ? undefined : tools[0].name;
          for (const [i, tt] of (tools.length > 1 ? toolTexts : []).entries()) {
            const nx = booleanOp(op, acc, [back(tt)]);
            if (!nx.faces.length || !isValidShape(nx)) { culprit = tools[i].name; break; }
            acc = nx;
          }
          throw new Error(`${op}: the result isn't a valid solid${culprit ? ` — "${culprit}" breaks it` : ""}: faces only touching face to face, or edges running exactly along each other (OpenCascade) — overlap them a little (0.1 mm or more, e.g. a rib or rim reaching into the plate it stands on); nothing changed`);
        }
        const keep = !!a.keepTools;
        this.doc.commit(this.doc.bodies.filter((x) => keep || !tools.some((t) => t.id === x.id)).map((x) => (x.id === b.id ? withShape(x, s) : x)), `AI: ${label}`);
        return { changed: this.info(this.doc.get(b.id)!), removed: keep ? [] : tools.map((x) => x.name) };
      }
      case "move":
      case "rotate":
      case "scale":
      case "mirror": {
        // (a mesh too: its points moved — faces kept; a mirror turns its triangles round so it stays the right way out)
        const b = this.body(a.target);
        const g = b.shape as Shape | Wire | TriMesh;
        const [lo, hi] = boxOf(g), mid = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) as V3;
        // (kernel=native: a solid / face in the doc kernel — mainNativeOps, as the app's Move / Rotate / Scale / Mirror)
        // (a path: in the doc kernel too — a native path body, kernel.ts's functions as rows)
        const s: Geom = pathGoesNative(g, "translateShape", "rotateShape", "scaleShape", "mirrorShape") ? await this.pathMoved(g as Wire, op, a, mid, lo)
          : mn.goesNative(g as Geom) ? await (op === "move" ? mn.transformed(g as Shape, [{ type: "translate", vector: vec(a.by, "by") }])
          : op === "rotate" ? mn.transformed(g as Shape, [{ type: "rotate", angleDeg: num(a.angle, "angle"), center: vec(a.center ?? mid, "center"), axis: vec(a.axis ?? [0, 0, 1], "axis") }])
          : op === "scale" ? mn.scaled(g as Shape, typeof a.factor === "number" ? [a.factor, a.factor, a.factor] : vec(a.factor, "factor"), vec(a.center ?? [mid[0], mid[1], lo[2]], "center"))
          : mn.mirrored(g as Shape, vec(a.point ?? [0, 0, 0], "point"), vec(a.normal ?? [1, 0, 0], "normal")))
          : op === "move" ? translateShape(g, vec(a.by, "by"))
          : op === "rotate" ? rotateShape(g, num(a.angle, "angle"), vec(a.center ?? mid, "center"), vec(a.axis ?? [0, 0, 1], "axis"))
          : op === "scale" ? scaleShape(g, typeof a.factor === "number" ? [a.factor, a.factor, a.factor] : vec(a.factor, "factor"), vec(a.center ?? [mid[0], mid[1], lo[2]], "center"))
          : mirrorShape(g, vec(a.point ?? [0, 0, 0], "point"), vec(a.normal ?? [1, 0, 0], "normal"));
        await nativeFacts([s]);
        if (op === "mirror" && a.copy !== false) return this.added([{ shape: s, name: typeof a.name === "string" ? a.name : `${b.name} mirror`, kind: b.kind, exact: typeof a.name === "string" }], label);
        return this.changed(b, s, label);
      }
      case "copy": {
        const b = this.body(a.target);
        const s = pathGoesNative(b.shape, "translateShape", "cloneShape") ? await (a.by ? natShape("translateShape", [await refArg(b.shape as Shape), vec(a.by, "by")]) : natShape("cloneShape", [await refArg(b.shape as Shape)]))
          : mn.goesNative(b.shape as Geom) ? await (a.by ? mn.transformed(b.shape as Shape, [{ type: "translate", vector: vec(a.by, "by") }]) : mn.cloned(b.shape as Shape))
          : a.by ? translateShape(b.shape as Shape | Wire | TriMesh, vec(a.by, "by")) : b.shape;
        await nativeFacts([s]);
        return this.added([{ shape: s, name: typeof a.name === "string" ? a.name : `${b.name} copy`, kind: b.kind, exact: typeof a.name === "string" }], label);
      }
      case "tip": {
        // (a mesh's sharp point rounded within size: the point given, or where the faces given meet)
        const mb = this.body(a.target);
        if (mb.kind !== "mesh") throw new Error(`tip: "${mb.name}" isn't a mesh — make it one first (edit mesh)`);
        let tip: V3 | null;
        if (a.point !== undefined) tip = vec(a.point, "point");
        else {
          const faces = (Array.isArray(a.faces) ? a.faces : [a.faces]).map((x) => {
            if (typeof x !== "number") throw new Error("tip: faces — mesh face ids meeting at the point (or point: [x, y, z])");
            return x;
          });
          tip = meshTipOf(mb.shape, faces);
          if (!tip) throw new Error(`tip: faces ${faces.join(", ")} don't meet at one point — give the faces round it, or point`);
        }
        const res = smoothTip(mb.shape, tip, num(a.size, "size"), `"${mb.name}"`);
        return { ...this.changed(mb, new TriMesh(res.positions, res.faceIds), label), tip: tip.map(r3), shorter: r3(res.shorter) };
      }
      case "grow": {
        // (a mesh's faces — the floor of a gap — pushed out until they meet the solid, the gap filled; direction: one
        // way, else straight up if it works, else the way that meets the solid from every point soonest)
        const mb = this.body(a.target);
        if (mb.kind !== "mesh") throw new Error(`grow: "${mb.name}" isn't a mesh — make it one first (edit mesh)`);
        const faces = (Array.isArray(a.faces) ? a.faces : [a.faces]).map((x) => {
          if (typeof x !== "number") throw new Error("grow: faces — mesh face ids (numbers, from scene: coloredFaces or detail)");
          return x;
        });
        const res = growToSolid(mb.shape, faces, `"${mb.name}"`, a.direction !== undefined ? vec(a.direction, "direction") : undefined);
        const colors: Record<string, string> = { ...mb.faceColors };
        for (const f of faces) delete colors[f];
        const { faceColors: _f, ...rest } = withShape(mb, new TriMesh(res.positions, res.faceIds));
        this.doc.commit(this.doc.bodies.map((x) => (x.id === mb.id ? ((Object.keys(colors).length ? { ...rest, faceColors: colors } : rest) as Body) : x)), `AI: ${label}`);
        return { changed: this.info(this.doc.get(mb.id)!), direction: res.dir.map(r3), gap: r3(res.gap) };
      }
      case "smooth": {
        // (a mesh's faces made one smooth surface: run into `blend` — default its coloured faces not smoothed — else the
        // gently turned neighbours; walls stay sharp)
        const mb = this.body(a.target);
        if (mb.kind !== "mesh") throw new Error(`smooth: "${mb.name}" isn't a mesh — make it one first (edit mesh)`);
        const ids = (a: unknown, what: string) => (Array.isArray(a) ? a : [a]).map((x) => {
          if (typeof x !== "number") throw new Error(`smooth: ${what} — mesh face ids (numbers, from scene: coloredFaces or detail)`);
          return x;
        });
        const faces = ids(a.faces, "faces");
        const blend = a.blend !== undefined ? ids(a.blend, "blend") : Object.keys(mb.faceColors ?? {}).map(Number).filter((f) => !faces.includes(f));
        const res = smoothFaces(mb.shape, faces, `"${mb.name}"`, blend.length ? blend : undefined);
        const colors: Record<string, string> = { ...mb.faceColors };
        for (const f of faces) delete colors[f];
        const { faceColors: _f, ...rest } = withShape(mb, new TriMesh(res.positions, res.faceIds));
        this.doc.commit(this.doc.bodies.map((x) => (x.id === mb.id ? ((Object.keys(colors).length ? { ...rest, faceColors: colors } : rest) as Body) : x)), `AI: ${label}`);
        return { changed: this.info(this.doc.get(mb.id)!), patches: res.patches };
      }
      case "shell": {
        const mb = this.body(a.target);
        if (mb.kind === "mesh") {
          // (a mesh: Manifold — open faces by id, or "top" / "bottom" / "+x" … the outermost flat face that way)
          const dirs: Record<string, V3> = { top: [0, 0, 1], bottom: [0, 0, -1], "+z": [0, 0, 1], "-z": [0, 0, -1], "+x": [1, 0, 0], "-x": [-1, 0, 0], "+y": [0, 1, 0], "-y": [0, -1, 0] };
          const ids = new Set((Array.isArray(a.open) ? a.open : a.open === undefined ? [] : [a.open]).map((x) => {
            if (typeof x === "number") return x;
            const d = dirs[String(x).toLowerCase()];
            const f = d ? meshFaceToward(mb.shape, d) : null;
            if (f === null) throw new Error(`shell: "${mb.name}" (a mesh) has no flat face "${x}" — give top, bottom, +x … or face ids`);
            return f;
          }));
          // (the slicer's way, layers half the wall high unless `layer`; no open faces: a sealed hollow)
          const t = num(a.thickness, "thickness");
          const res = shellLayers(mb.shape, ids, t, `"${mb.name}"`, num(a.layer, "layer", Math.max(0.2, t / 2)));
          return { ...this.changed(mb, new TriMesh(res.positions, res.faceIds ?? null), label), ...(ids.size ? {} : { sealed: true }) };
        }
        const b = this.solid(a.target);
        const open = a.open === undefined ? [] : await this.pick(b, a.open, "face");
        if (makesNatively("shellSolid")) return this.changed(b, await natShape("shellSolid", [await refArg(b.shape as Shape), open, num(a.thickness, "thickness")]), label);
        return this.changed(b, shellSolid(b.shape as Solid, new Set(this.hashes(b, "face", open)), num(a.thickness, "thickness")), label);
      }
      case "sweep": {
        const p = this.brep(a.profile), path = this.path(a.path);
        const place = (await this.pick(p, a.face ?? (isFaceShape(p.shape) ? "all" : undefined), "face"))[0];
        // (kernel=native: in the doc kernel — the path, a replicad wire, read into it)
        const swept = makesNatively("sweepFace") ? await natShape("sweepFace", [await refArg(p.shape), place, await refArg(path as unknown as Shape), !!a.toPath, !!a.round])
          : sweepFace(p.shape, this.hashes(p, "face", [place])[0], path, !!a.toPath, !!a.round);
        return this.added([{ shape: swept, name: typeof a.name === "string" ? a.name : "Sweep", kind: "solid", exact: typeof a.name === "string" }], label);
      }
      case "loft": {
        if (!Array.isArray(a.outlines) || a.outlines.length < 2) throw new Error("loft: outlines — 2 or more closed paths / flat faces, in order (a solid), or 2 or more open paths (a face)");
        const outs = a.outlines.map((x) => {
          const b = this.body(x);
          if (b.kind === "path") return b.shape;
          if (b.kind === "face") return b.shape as Face;
          throw new Error(`loft: "${b.name}" is a ${b.kind} — give closed paths or flat faces`);
        });
        // (open paths: a face through them — the skin from one curve to the next, to thicken or cut with)
        // (a native path's from its edges' ends: no replicad view — agentNative pathClosed)
        const open = outs.every((o) => isWire(o as Geom) && !pathClosed(o as Wire));
        // (kernel=native: in the doc kernel — paths read into it, face objects its own)
        const fn = open ? "loftFace" : "loftOutlines";
        const lofted = makesNatively(fn) ? await natShape(fn, [await Promise.all(outs.map((o) => refArg(o as Shape))), !!a.smooth])
          : open ? loftFace(outs as Wire[], !!a.smooth) : loftOutlines(outs, !!a.smooth);
        if (open) return this.added([{ shape: lofted, name: typeof a.name === "string" ? a.name : "Loft face", kind: "face", exact: typeof a.name === "string" }], label);
        return this.added([{ shape: lofted, name: typeof a.name === "string" ? a.name : "Loft", kind: "solid", exact: typeof a.name === "string" }], label);
      }
      case "scrape": {
        // As Scrape in the app: the blade slid along the route without turning; each solid it cuts right through split
        // there, the largest piece kept (or only `targets`)
        const blade = this.path(a.blade), route = this.path(a.route);
        const targets = (a.targets === undefined ? this.doc.bodies.filter((b) => b.kind === "solid" && !b.locked) : (Array.isArray(a.targets) ? a.targets : [a.targets]).map((x) => this.solid(x))) as ShapeBody[];
        if (makesNatively("scrapeSurface", "scrapeSplit", "extendStraight")) return this.scrapeNative(a, blade, route, targets);
        // (removeBigger: the biggest piece taken away, the rest kept — the next biggest the solid, any others new solids)
        const extra: { id: number; p: Solid }[] = [];
        const cutBy = (sf: Shape) => {
          const m = new Map<number, Geom>();
          extra.length = 0;
          for (const b of targets) {
            const pieces = scrapeSplit(b.shape as Solid, sf);
            if (pieces.length < 2) continue;
            const [first, ...more] = a.removeBigger ? pieces.slice(1) : pieces;
            m.set(b.id, first);
            if (a.removeBigger) extra.push(...more.map((p) => ({ id: b.id, p })));
          }
          return m;
        };
        let cut = cutBy(scrapeSurface(blade, route));
        if (!cut.size && targets.length) {
          const d = Math.max(5, 0.05 * Math.max(...targets.map((b) => { const [lo, hi] = boxOf(b.shape); return Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]); })));
          cut = cutBy(scrapeSurface(extendStraight(blade, d), extendStraight(route, d)));
        }
        if (!cut.size) throw new Error("scrape: nothing was cut — the blade must slide right through a solid (it only touches or misses them)");
        if (extra.length) {
          const made = extra.map(({ id, p }) => this.doc.makeBody(p, `${this.doc.get(id)!.name} part`, "solid"));
          this.doc.commit([...this.doc.bodies.map((x) => (cut.has(x.id) ? withShape(x, cut.get(x.id)!) : x)), ...made], "AI: scrape");
          return { changed: [...cut.keys()].map((id) => this.info(this.doc.get(id)!)), made: made.map((b) => this.info(b)) };
        }
        this.doc.replaceShapes(cut, "AI: scrape");
        return { changed: [...cut.keys()].map((id) => this.info(this.doc.get(id)!)) };
      }
      case "thicken": {
        // Faces: a face object's own, or a solid's faces picked by name / ids
        const b = this.brep(a.target);
        const places = await this.pick(b, a.faces ?? (b.kind === "face" ? "all" : undefined), "face");
        const sides = { out: 0, in: 1, both: 2 } as const;
        const side = sides[(a.side as keyof typeof sides) ?? "out"] ?? 0;
        // (kernel=native: in the doc kernel, the faces by place)
        const thick = makesNatively("thickenFaces") ? await natShapes("thickenFaces", [await refArg(b.shape), places, num(a.thickness, "thickness"), side])
          : thickenFaces(this.hashes(b, "face", places).map((id) => findFace(b.shape, id)!).filter(Boolean), num(a.thickness, "thickness"), side);
        return this.added(thick.map((s) => ({ shape: s, name: typeof a.name === "string" ? a.name : "Thicken", kind: "solid" as const, exact: typeof a.name === "string" })), label);
      }
      case "array":
      case "circular": {
        // Copies: `count` in all (the original the first) — a row `step` apart, or round `axis` through `center`, `angle` in all (360: evenly round)
        const b = this.body(a.target);
        if (b.kind === "mesh") throw new Error(`${op}: "${b.name}" is a mesh — not here yet`);
        const n = Math.round(num(a.count, "count"));
        if (!(n >= 2 && n <= 200)) throw new Error(`${op}: count 2…200`);
        const g = b.shape as Shape | Wire, made: { shape: Geom; name: string; kind: Body["kind"] }[] = [];
        // (kernel=native: each copy moved in the doc kernel — mainNativeOps, as the app's Array)
        const native = mn.goesNative(g as Geom);
        if (pathGoesNative(g, "transformCopies")) {
          // (a path: the copies from one call to the doc kernel — native path bodies; kernel.ts translateShape / rotateShape's steps)
          let chains: unknown[][];
          if (op === "array") {
            const step = vec(a.step, "step");
            chains = Array.from({ length: n - 1 }, (_, k) => [{ type: "translate", vector: mul(step, k + 1) }]);
          } else {
            const total = num(a.angle, "angle", 360), each = Math.abs(Math.abs(total) - 360) < 1e-9 ? total / n : total / (n - 1);
            const center = vec(a.center ?? [0, 0, 0], "center"), axis = vec(a.axis ?? [0, 0, 1], "axis");
            chains = Array.from({ length: n - 1 }, (_, k) => [{ type: "rotate", angleDeg: each * (k + 1), center, axis }]);
          }
          made.push(...(await natShapes("transformCopies", [await refArg(g as Shape), chains])).map((shape) => ({ shape, name: b.name, kind: b.kind })));
        } else if (op === "array") {
          const step = vec(a.step, "step");
          const at = (i: number) => (native ? mn.transformed(g as Shape, [{ type: "translate", vector: mul(step, i) }]) : translateShape(g, mul(step, i)));
          made.push(...(await Promise.all(Array.from({ length: n - 1 }, (_, k) => at(k + 1)))).map((shape) => ({ shape, name: b.name, kind: b.kind })));
        } else {
          const total = num(a.angle, "angle", 360), each = Math.abs(Math.abs(total) - 360) < 1e-9 ? total / n : total / (n - 1);
          const center = vec(a.center ?? [0, 0, 0], "center"), axis = vec(a.axis ?? [0, 0, 1], "axis");
          const at = (i: number) => (native ? mn.transformed(g as Shape, [{ type: "rotate", angleDeg: each * i, center, axis }]) : rotateShape(g, each * i, center, axis));
          made.push(...(await Promise.all(Array.from({ length: n - 1 }, (_, k) => at(k + 1)))).map((shape) => ({ shape, name: b.name, kind: b.kind })));
        }
        await nativeFacts(made.map((m) => m.shape));
        return this.added(made, label);
      }
      case "random": {
        // Macro → Random: copies of `target` (one object or a list: each copy one of them at random) scattered on a flat
        // face — `on` a face object, or a solid's `face` (default "top") — random spots, sizes (% of each) and spins,
        // kept inside the face and clear of each other (unless overlap); the same seed, the same layout
        const refs = Array.isArray(a.target) ? a.target : [a.target];
        const sources = refs.map((r) => this.body(r));
        for (const s of sources) if (s.kind !== "solid" && s.kind !== "mesh") throw new Error(`random: "${s.name}" is a ${s.kind} — copies are of solids or meshes`);
        if (a.on === undefined) throw new Error("random: on — the object to scatter on (a face object, or a solid + face)");
        const on = this.brep(a.on);
        const faceAt = a.face === undefined && on.kind === "face" ? 0 : (await this.pick(on, a.face ?? "top", "face"))[0];
        const face = await faceSegmentsAt(on.shape, faceAt);
        if (!face) throw new Error(`random: that face of "${on.name}" isn't flat — copies go on a flat face`);
        const count = Math.round(num(a.count, "count", 20));
        if (!(count >= 1 && count <= 500)) throw new Error("random: count 1…500");
        const smallest = num(a.smallest, "smallest", 50), biggest = num(a.biggest, "biggest", 150);
        if (!(smallest > 0) || biggest < smallest) throw new Error("random: smallest > 0 and biggest ≥ smallest (percent of each object's size)");
        const aligns = { on: 0, half: 1, sunk: 2 } as const;
        const align = aligns[(a.align as keyof typeof aligns) ?? "on"];
        if (align === undefined) throw new Error('random: align is "on" (standing on the face), "half" (half in) or "sunk" (top on the face)');
        // (randomCopiesAsync: kernel=native, the copies of native bodies built in the doc kernel; else as randomCopies)
        const copies = await randomCopiesAsync(sources, face, { count, smallest: smallest / 100, biggest: biggest / 100, align, spin: a.spin !== false, overlap: a.overlap === true, seed: Math.round(num(a.seed, "seed", 1)) });
        if (!copies.length) throw new Error("random: none fit on that face — smaller sizes, fewer, or overlap: true");
        const used = new Set(this.doc.bodies.map((b) => b.group));
        let g = 1;
        while (used.has(`Random ${g}`)) g++;
        const group = typeof a.name === "string" && !used.has(a.name) ? a.name : `Random ${g}`;
        const shapes = await Promise.all(copies.map((c) => c.buildAsync()));
        const made = copies.map((c, i) => ({ ...this.doc.makeBody(shapes[i], sources[c.pick].name.replace(/\s+\d+$/, ""), sources[c.pick].kind), group }) as Body);
        await nativeFacts(made.map((b) => b.shape));
        this.doc.commit([...this.doc.bodies, ...made], `AI: ${label}`);
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (const b of made) {
          const [p, q] = isBrep(b) ? boxOf(b.shape) : boundsOf(b.shape);
          for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], q[k]); }
        }
        return { group, made: made.length, box: { min: lo.map(r3), max: hi.map(r3) }, ...(made.length < count ? { note: `${made.length} of ${count} fit — fewer, smaller, or overlap: true` } : {}) };
      }
      case "hole": {
        // Holes drilled in: at points (one [x, y, z] or a list) on the surface, along `direction` (default: into the
        // picked `face`, else straight down), through or `depth` deep; countersink { diameter, angle } (a flat head's
        // cone), counterbore { diameter, depth } (a socket head's step) — plain cylinders and cones cut out, simple
        // booleans OpenCascade does well
        // thread "M18" + fit: printed (a thread cut, M5…M24; default), tap (the tap drill), insert (a heat-set insert's
        // hole), clearance (the bolt passes through) — the diameter from the size; tip: a drill's cone at a blind hole's
        // bottom (true = 118°); depth "wall": only through the first wall it meets (not on across a pocket)
        const b = this.solid(a.target);
        let dia = a.diameter === undefined ? NaN : num(a.diameter, "diameter"), thread: (typeof METRIC_SIZES)[number] | undefined, fit = "";
        if (a.thread !== undefined) {
          const name = String(a.thread).toUpperCase(), t = HOLE_SIZES.find((s) => s.name === name);
          if (!t) throw new Error(`hole: thread is one of ${HOLE_SIZES.map((s) => s.name).join(", ")}`);
          fit = String(a.fit ?? "printed");
          if (fit === "printed") {
            thread = METRIC_SIZES.find((m) => m.name === name);
            if (!thread) throw new Error(`hole: a printed thread is M5…M24 (${name}: fit tap, insert or clearance)`);
            dia = thread.d + 2 * num(a.clearance, "clearance", 0.3);
          } else if (fit === "tap") dia = r3(t.d - t.pitch);
          else if (fit === "clearance") dia = t.clear;
          else if (fit === "insert") {
            if (!t.insert) throw new Error(`hole: no heat-set insert size for ${name} (M2…M8) — give diameter`);
            dia = a.diameter === undefined ? t.insert[0] : dia;
            if (a.depth === undefined) a = { ...a, depth: t.insert[1] + 1 };
          } else throw new Error('hole: fit is "printed", "tap", "insert" or "clearance"');
        }
        if (!(dia > 0)) throw new Error("hole: diameter > 0 (or thread: \"M8\" …)");
        let dir: V3 = [0, 0, -1], ats: V3[] = [], plane: { c: V3; n: V3 } | null = null;
        if (a.face !== undefined) {
          const rd = readerOf(b.shape as Shape), fp = (await this.pick(b, a.face, "face"))[0];
          if (rd.faceType(fp) !== "PLANE") throw new Error("hole: the face must be flat (or give direction)");
          const n = unit(rd.faceNormal(fp));
          dir = mul(n, -1);
          ats = [rd.faceCenter(fp)];
          plane = { c: ats[0], n };
        }
        if (a.direction !== undefined) dir = unit(vec(a.direction, "direction"));
        if (a.at !== undefined) ats = Array.isArray(a.at) && Array.isArray(a.at[0]) ? (a.at as unknown[]).map((p, i) => vec(p, `at[${i}]`)) : [vec(a.at, "at")];
        if (!ats.length) throw new Error("hole: at — the point(s) on the surface (or a face: its middle)");
        // (pattern circle: count holes evenly round the one point — at, or the face's middle — radius out, square to
        // the hole; the first at start degrees from +X (from +Z for a level hole), on counter-clockwise as the drill sees it)
        if (a.pattern !== undefined) {
          const pc = (a.pattern as Args)?.circle as Args | undefined;
          if (!pc || ats.length !== 1) throw new Error("hole: pattern { circle: { radius, count, start } } round one point (at, or a face's middle)");
          const R = num(pc.radius, "pattern.circle.radius"), cnt = Math.round(num(pc.count, "pattern.circle.count"));
          if (!(R > 0) || !(cnt >= 1)) throw new Error("hole: pattern.circle radius > 0, count 1 or more");
          const ref: V3 = Math.abs(dir[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1], u = unit(add(ref, mul(dir, -dot(ref, dir)))), v = cross(u, dir);
          const s0 = (num(pc.start, "pattern.circle.start", 0) * Math.PI) / 180, c0 = ats[0];
          ats = Array.from({ length: cnt }, (_, i) => add(c0, add(mul(u, R * Math.cos(s0 + (2 * Math.PI * i) / cnt)), mul(v, R * Math.sin(s0 + (2 * Math.PI * i) / cnt)))));
        }
        // (with a face: points anywhere are moved along the hole onto the face's plane — only the spot on it matters)
        if (plane) {
          const pl = plane, along = dot(dir, pl.n);
          if (Math.abs(along) < 1e-6) throw new Error("hole: direction runs along the face");
          ats = ats.map((p) => add(p, mul(dir, dot(add(pl.c, mul(p, -1)), pl.n) / along)));
        }
        const [lo, hi] = boxOf(b.shape), through = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) + 1;
        const wall = a.depth === "wall", depth = a.depth === undefined || wall ? through : num(a.depth, "depth"), lead = 0.5;
        const tipDeg = a.tip === true ? 118 : a.tip === undefined || a.tip === false ? 0 : num(a.tip, "tip");
        if (tipDeg && !(tipDeg > 30 && tipDeg < 180)) throw new Error("hole: tip is the drill's angle, 30…180° (true: 118°)");
        if (tipDeg && (a.depth === undefined || wall)) throw new Error("hole: tip is for a blind hole — give depth");
        // (kernel=native: the drills made and cut in the doc kernel — T: kernel.ts's makers, or the doc kernel's rows)
        const native = makesNatively("makeCylinder", "makeCone", "booleanOp", "solidPieces", "threadCutter", "rotateShape", "translateShape", "bounds");
        type Tool = Solid | ShapeRef;
        const made: ShapeRef[] = [];
        const nr = async (fn: string, args: unknown[]) => {
          const r = await natRef(fn, args);
          made.push(r);
          return r;
        };
        const target = native ? await refArg(b.shape as Shape) : null;
        const T = {
          cyl: (fr: Frame, at: V3, r: number, h: number): Promise<Tool> => (native ? nr("makeCylinder", [fr, at, r, h]) : Promise.resolve(makeCylinder(fr, at, r, h))),
          cone: (fr: Frame, at: V3, r1: number, r2: number, h: number): Promise<Tool> => (native ? nr("makeCone", [fr, at, r1, r2, h]) : Promise.resolve(makeCone(fr, at, r1, r2, h))),
          /** the drill's pieces inside the solid: each one's box */
          inside: async (cyl: Tool): Promise<[V3, V3][]> => {
            if (!native) return solidPieces(booleanOp("intersect", b.shape as Solid, [cyl as Solid])).map((x) => x.boundingBox.bounds as [V3, V3]);
            const pieces = await natRefs("solidPieces", [await nr("booleanOp", ["intersect", target, [cyl]])]);
            made.push(...pieces);
            return Promise.all(pieces.map((x) => kn.bounds(x)));
          },
          thread: async (size: (typeof METRIC_SIZES)[number], len: number, clearance: number, ang: number, ax: V3, at: V3): Promise<Tool> => {
            const axis: V3 = Math.hypot(...ax) > 1e-9 ? ax : [1, 0, 0];
            if (!native) {
              let cut: Solid = threadCutter({ size, length: len, thread: len, clearance });
              if (ang > 1e-6) cut = rotateShape(cut, ang, [0, 0, 0], axis);
              return translateShape(cut, at);
            }
            let cut = await nr("threadCutter", [size.name, len, len, clearance, [0, 0, 0]]);
            if (ang > 1e-6) cut = await nr("rotateShape", [cut, ang, [0, 0, 0], axis]);
            return nr("translateShape", [cut, at]);
          },
        };
        try {
        const tools: Tool[] = [];
        for (const p of ats) {
          // (started a little outside the surface: a cut face lying exactly on it is a poor boolean)
          const st = add(p, mul(dir, -lead)), fr = frameAlong(st, dir);
          let len = depth + lead, cyl: Tool = await T.cyl(fr, st, dia / 2, len);
          if (wall) {
            // (the long drill's piece inside the solid that starts at the surface: the first wall only)
            const boxes = await T.inside(cyl);
            const first = boxes.map((bx) => ({ bx, k: dot(add([0, 1, 2].map((k) => bx[0][k] + (bx[1][k] - bx[0][k]) / 2) as V3, mul(st, -1)), dir) })).sort((x, y) => x.k - y.k)[0];
            if (!first) throw new Error(`hole: at [${p.map(r3)}] the drill doesn't meet the solid`);
            const [l2, h2] = first.bx, far = Math.max(...[0, 1, 2, 3, 4, 5, 6, 7].map((m) => dot(add([m & 1 ? h2[0] : l2[0], m & 2 ? h2[1] : l2[1], m & 4 ? h2[2] : l2[2]], mul(st, -1)), dir)));
            // (the wall's far side, as far as the drill reaches, plus a little: its own cylinder, cleaner than the piece)
            len = Math.min(len, far + 0.2);
            cyl = await T.cyl(fr, st, dia / 2, len);
          }
          if (thread) {
            // (the thread's cutter turned from +Z onto the hole's direction and moved to its start)
            const z: V3 = [0, 0, 1], ax = cross(z, dir), ang = (Math.acos(Math.max(-1, Math.min(1, dir[2]))) * 180) / Math.PI;
            tools.push(await T.thread(thread, len, num(a.clearance, "clearance", 0.3), ang, ax, st));
          } else tools.push(cyl);
          if (tipDeg) {
            const half = (tipDeg * Math.PI) / 360, end = add(st, mul(dir, depth + lead));
            tools.push(await T.cone(frameAlong(end, dir), end, dia / 2, 0, dia / 2 / Math.tan(half)));
          }
          if (a.countersink) {
            const cs = a.countersink as Args, D = num(cs.diameter, "countersink.diameter"), half = (num(cs.angle, "countersink.angle", 90) * Math.PI) / 360;
            if (!(D > dia)) throw new Error("hole: countersink diameter must be more than the hole's");
            const r1 = D / 2 + lead * Math.tan(half);
            tools.push(await T.cone(fr, st, r1, dia / 2, (r1 - dia / 2) / Math.tan(half)));
          }
          if (a.counterbore) {
            const cb = a.counterbore as Args, D = num(cb.diameter, "counterbore.diameter");
            if (!(D > dia)) throw new Error("hole: counterbore diameter must be more than the hole's");
            tools.push(await T.cyl(fr, st, D / 2, num(cb.depth, "counterbore.depth") + lead));
          }
        }
        const s2: Shape = native ? await natShape("booleanOp", ["subtract", target, tools]) : booleanOp("subtract", b.shape as Solid, tools as Solid[]);
        if (!readerOf(s2).faceCount) throw new Error("hole: nothing would be left");
        return { ...this.changed(b, s2, label), holes: ats.length, diameter: r3(dia), ...(fit ? { thread: String(a.thread).toUpperCase(), fit } : {}) };
        } finally {
          dropRefs(made);
        }
      }
      case "offset": {
        // The whole solid grown (> 0) / shrunk (< 0) square to its faces — a fit's clearance, glass standing clear of a body
        const b = this.solid(a.target);
        if (makesNatively("offsetSolid")) return this.changed(b, await natShape("offsetSolid", [await refArg(b.shape as Shape), num(a.distance, "distance")]), label);
        return this.changed(b, offsetSolid(b.shape as Solid, num(a.distance, "distance")), label);
      }
      case "emboss": {
        // A flat outline (a face object — create sketch / trace — or plane + outline here) made a panel on the target's
        // surface: project (straight along a direction, as seen from the outline's side: a window off a side view) or
        // wrap (round the surface at true lengths: a logo on a cup — Curve face); raised by height, or cut in.
        const b = this.solid(a.target), height = num(a.height, "height", 0.6), cut = !!a.cut;
        let face: Face, src: Body | null = null;
        if (a.face !== undefined) {
          src = this.brep(a.face);
          if (src.kind !== "face") throw new Error(`emboss: "${src.name}" is a solid — give a flat face object (create sketch without extrude, or trace)`);
        }
        if (makesNatively("faceCopy", "faceFromSegments", "embossProject", "curveFacesOnto", "booleanOp")) return this.embossNative(a, b, src, height, cut);
        if (src) face = (src.shape as Shape).faces[0];
        else face = sketchFace(planeOf(a.plane, num(a.offset, "offset", 0)), a.outline, a.holes);
        const n = unit(face.normalAt().toTuple() as V3);
        const mode = String(a.mode ?? "project");
        let panels: Solid[];
        if (mode === "project") {
          const dir = a.direction ? vec(a.direction, "direction") : mul(n, -1);
          panels = embossProject(b.shape as Solid, face, dir, height, cut, a.side !== "both");
        } else if (mode === "wrap") {
          // (where: `at`, else the outline's middle; onto the target face nearest it — or the one picked by `faces`)
          const c0 = face.center.toTuple() as V3, at0 = a.at ? vec(a.at, "at") : c0;
          const rd = readerOf(b.shape as Shape);
          const cands = a.faces !== undefined ? await this.pick(b, a.faces, "face") : Array.from({ length: rd.faceCount }, (_, i) => i);
          let best: { f: number; p: V3; dd: number } | null = null;
          for (const f of cands) {
            const p = await nearestOnFaceAt(b.shape as Shape, f, at0, () => findFace(b.shape, rd.hash("face", f))!);
            const dd = p ? Math.hypot(p[0] - at0[0], p[1] - at0[1], p[2] - at0[2]) : Infinity;
            if (p && (!best || dd < best.dd)) best = { f, p, dd };
          }
          if (!best) throw new Error("emboss: no face of the target to wrap onto");
          // (cut: sunk the whole depth, standing 0.01 out — subtracted, a recess that deep)
          panels = curveFacesOnto([face], b.shape, rd.hash("face", best.f), best.p, cut ? 0.01 : height, cut ? height : num(a.sink, "sink", 0.2), num(a.rotate, "rotate", 0));
        } else throw new Error('emboss: mode "project" or "wrap"');
        const keepFace = !!a.keepFace;
        const rest = this.doc.bodies.filter((x) => keepFace || !src || x.id !== src.id);
        if (cut || a.join) {
          const s2 = booleanOp(cut ? "subtract" : "union", b.shape as Solid, panels);
          this.doc.commit(rest.map((x) => (x.id === b.id ? withShape(x, s2) : x)), `AI: emboss`);
          return { changed: this.info(this.doc.get(b.id)!), ...(src && !keepFace ? { removed: [src.name] } : {}) };
        }
        const nm = typeof a.name === "string" ? a.name : "Emboss";
        const made = panels.map((x) => this.doc.makeBody(x, nm, "solid")).map((x, i) => (typeof a.name === "string" && i === 0 && !rest.some((r) => r.name.toLowerCase() === nm.toLowerCase()) ? { ...x, name: nm } : x));
        this.doc.commit([...rest, ...made], "AI: emboss");
        return { made: made.map((x) => this.info(x)), ...(src && !keepFace ? { removed: [src.name] } : {}) };
      }
      case "split": {
        // Cut in two by a plane (e.g. to print in halves): the part on the normal's side a new object — or by `face` (a
        // face object, curved too: a loft face), the largest piece staying the target, the others new objects
        if (a.face !== undefined) {
          const f = this.body(a.face), b = this.solid(a.target);
          if (f.kind !== "face") throw new Error(`split: face — "${f.name}" is a ${f.kind}, give a face object (e.g. edit loft through open paths)`);
          // (kernel=native: in the doc kernel — the pieces made bodies, or let go of)
          const pieces: Geom[] = makesNatively("scrapeSplit") ? await (async () => {
            const refs = await natRefs("scrapeSplit", [await refArg(b.shape as Shape), await refArg(f.shape as Shape)]);
            if (refs.length < 2) return dropRefs(refs), [];
            return Promise.all(refs.map(asBody));
          })() : scrapeSplit(b.shape as Solid, f.shape as Shape);
          if (pieces.length < 2) throw new Error(`split: "${f.name}" doesn't cut right through "${b.name}" — its edge ends inside (or it misses): make it bigger`);
          const [big, ...rest] = pieces;
          const parts = rest.map((p, i) => ({ ...this.doc.makeBody(p, `${b.name} part`, "solid"), ...(i === 0 && typeof a.name === "string" ? { name: a.name } : {}) }) as Body);
          this.doc.commit([...this.doc.bodies.map((x) => (x.id === b.id ? withShape(x, big) : x)), ...parts], "AI: split by face");
          return { changed: this.info(this.doc.get(b.id)!), made: parts.map((p) => this.info(p)) };
        }
        const mb = this.body(a.target);
        if (mb.kind === "mesh") {
          // (a mesh: Manifold's cut, each side closed by a flat cap — the largest piece each side)
          const { above, below } = cutMesh(mb.shape, vec(a.point ?? [0, 0, 0], "point"), vec(a.normal ?? [0, 0, 1], "normal"), `"${mb.name}"`);
          if (!above.length || !below.length) throw new Error("split: the plane doesn't cut through it");
          const part = this.doc.makeBody(new TriMesh(above[0].positions, above[0].faceIds ?? null), `${mb.name} part`, "mesh");
          this.doc.commit([...this.doc.bodies.map((x) => (x.id === mb.id ? withShape(x, new TriMesh(below[0].positions, below[0].faceIds ?? null)) : x)), part], "AI: split");
          return { changed: this.info(this.doc.get(mb.id)!), made: [this.info(part)] };
        }
        const b = this.solid(a.target), point = vec(a.point ?? [0, 0, 0], "point"), normal = vec(a.normal ?? [0, 0, 1], "normal");
        // (kernel=native: in the doc kernel, both sides made as bodies are)
        const { above, below } = makesNatively("splitByPlane") ? await (async () => {
          const r = await natMadeAny<{ above: ShapeRef | null; below: ShapeRef | null }>("splitByPlane", [await refArg(b.shape as Shape), point, normal]);
          if (!r.above || !r.below) return dropRefs([r.above, r.below]), { above: null, below: null };
          return { above: await asBody(r.above), below: await asBody(r.below) };
        })() : splitByPlane(b.shape as Solid, point, normal);
        if (!above || !below) throw new Error("split: the plane doesn't cut through it");
        const part = this.doc.makeBody(above, `${b.name} part`, "solid");
        this.doc.commit([...this.doc.bodies.map((x) => (x.id === b.id ? withShape(x, below) : x)), part], "AI: split");
        return { changed: this.info(this.doc.get(b.id)!), made: [this.info(part)] };
      }
      case "lid": {
        // A lid for an open box (storage_box / gridfinity…): over = slips over the walls, else a lip inside
        const b = this.solid(a.target), over = !!a.over;
        const lo = { over, thickness: num(a.thickness, "thickness", 2), lipDepth: num(a.lipDepth, "lipDepth", over ? 5 : 3), lipWall: num(a.lipWall, "lipWall", 1.5), clearance: num(a.clearance, "clearance", 0.2) };
        const lid = makesNatively("boxLid") ? await natShape("boxLid", [await refArg(b.shape as Shape), lo]) : boxLid(b.shape as Solid, lo);
        return this.added([{ shape: lid, name: typeof a.name === "string" ? a.name : `${b.name} lid`, kind: "solid", exact: typeof a.name === "string" }], label);
      }
      case "dividers": {
        const b = this.solid(a.target);
        const o = { columns: num(a.columns, "columns", 2), rows: num(a.rows, "rows", 1), wall: num(a.wall, "wall", 1.2), topGap: num(a.topGap, "topGap", 0) };
        return this.changed(b, makesNatively("boxDividers") ? await natShape("boxDividers", [await refArg(b.shape as Shape), o]) : boxDividers(b.shape as Solid, o), label);
      }
      case "color": {
        const which = (Array.isArray(a.target) ? a.target : [a.target]).map((x) => this.body(x));
        const color = String(a.color ?? "");
        if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error('color: "#rrggbb"');
        this.doc.commit(this.doc.bodies.map((b) => (which.includes(b) ? { ...b, look: { ...b.look, color: color.toLowerCase() } } : b)), "AI: color");
        return { colored: which.map((b) => b.name) };
      }
      case "mesh": {
        // Convert to mesh (as the app's): solids made mesh solids at a quality — their faces kept, gaps closed
        const qs: Record<string, { tolerance: number; angle: number }> = { draft: { tolerance: 0.1, angle: 15 }, normal: { tolerance: 0.02, angle: 8 }, fine: { tolerance: 0.005, angle: 3 } };
        const q = qs[String(a.quality ?? "fine").toLowerCase()];
        if (!q) throw new Error('mesh: quality — "draft", "normal" or "fine" (default)');
        const list = (Array.isArray(a.target) ? a.target : [a.target]).map((x) => this.solid(x));
        const made = new Map<number, Body>();
        for (const b of list) {
          // (kernel=native: meshed by the doc kernel — the same triangles, calls_export.rs)
          const m = exportsNatively() ? await solidToMeshNative(b.shape as Solid, q) : solidToMesh(b.shape as Solid, q), closed = closeGaps(m);
          made.set(b.id, { ...this.doc.makeBody(closed ? new TriMesh(closed.positions, closed.faceIds) : m, "Mesh", "mesh"), name: b.name, ...(b.group ? { group: b.group } : {}), ...(b.look ? { look: b.look } : {}) });
        }
        this.doc.commit(this.doc.bodies.map((b) => made.get(b.id) ?? b), `AI: ${label}`);
        return { changed: [...made.values()].map((b) => ({ ...this.info(b), triangles: (b.shape as TriMesh).triangleCount })) };
      }
      case "delete": {
        const gone = (Array.isArray(a.target) ? a.target : [a.target]).map((x) => this.body(x));
        this.doc.commit(this.doc.bodies.filter((b) => !gone.includes(b)), "AI: delete");
        return { removed: gone.map((b) => b.name) };
      }
      case "rename": {
        const b = this.body(a.target), to = String(a.name ?? "").trim();
        if (!to) throw new Error("rename: name");
        if (this.doc.bodies.some((x) => x !== b && x.name.toLowerCase() === to.toLowerCase())) throw new Error(`rename: "${to}" is taken`);
        this.doc.commit(this.doc.bodies.map((x) => (x === b ? { ...x, name: to } : x)), "AI: rename");
        return { renamed: to };
      }
      default:
        throw new Error(`edit: op is fillet, chamfer, pushpull, union, subtract, intersect, move, rotate, scale, mirror, copy, shell, sweep, loft, scrape, thicken, array, circular, offset, hole, emboss, split, lid, dividers, delete, rename or color (got "${op}")`);
    }
  }

  /**
   * The model from four sides (or `views`: iso, front, back, right, left, top, bottom, or { turn, up } degrees — a
   * perspective view from any side), each fitted: one PNG, 2 across, labelled (base64, no data: prefix). A reference
   * picture over one of them (its view added if not asked for).
   */
  async view(a: Args): Promise<Args> {
    const shots = (Array.isArray(a.views) && a.views.length ? a.views : ["iso", "front", "right", "top"]).map((v) => viewShot(v));
    const ids = a.focus === undefined ? undefined : (Array.isArray(a.focus) ? a.focus : [a.focus]).map((x) => this.body(x).id);
    await new Promise((r) => requestAnimationFrame(r));
    const r = a.reference as Args | undefined, refShot = r ? viewShot(r.view ?? "front") : null;
    if (refShot && !shots.some((s) => s.key === refShot.key)) shots.push(refShot);
    // (straight-on: the picture laid in the scene at the model's size; a turned view: over the picture after, 2D)
    const ref = r && refShot?.ortho ? await this.referenceObject(r, refShot.key, ids) : null;
    let snaps: { url: string; box?: [number, number, number, number] }[];
    try {
      snaps = this.host.viewport.snapshots(shots.map((s) => ({ dir: s.dir, ortho: s.ortho, extra: ref && s.key === refShot!.key ? ref.object : undefined, box: !!r && !refShot!.ortho && s.key === refShot!.key })), ids);
    } finally {
      ref?.dispose();
    }
    const load = (u: string) => new Promise<HTMLImageElement>((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = u; });
    const imgs: CanvasImageSource[] = await Promise.all(snaps.map((s) => load(s.url)));
    let report: Args | undefined = ref?.report;
    if (r && refShot && !refShot.ortho) {
      const i = shots.findIndex((s) => s.key === refShot.key), over = await this.referenceOverlay(r, imgs[i] as HTMLImageElement, snaps[i].box!);
      imgs[i] = over.canvas;
      report = { view: refShot.key, ...over.report };
    }
    const cell = Math.min(640, num(a.size, "size", 480));
    const cols = imgs.length > 1 ? 2 : 1, rows = Math.ceil(imgs.length / cols);
    const c = document.createElement("canvas");
    c.width = cols * cell;
    c.height = rows * cell;
    const g = c.getContext("2d")!;
    g.fillStyle = "#33373d";
    g.fillRect(0, 0, c.width, c.height);
    imgs.forEach((im, i) => {
      const x = (i % cols) * cell, y = Math.floor(i / cols) * cell;
      g.fillStyle = "#33373d";
      g.fillRect(x, y, cell, cell);
      const iw = (im as HTMLImageElement).width, ih = (im as HTMLImageElement).height;
      const k = Math.min(cell / iw, cell / ih), w = iw * k, h = ih * k;
      g.drawImage(im, x + (cell - w) / 2, y + (cell - h) / 2, w, h);
      g.strokeStyle = "#111";
      g.strokeRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
      g.fillStyle = "#fff";
      g.font = "14px sans-serif";
      g.fillText(shots[i].label + (refShot && refShot.key === shots[i].key ? " + reference" : ""), x + 8, y + 20);
    });
    return { png: c.toDataURL("image/png").replace(/^data:image\/png;base64,/, ""), ...(report ? { reference: report } : {}) };
  }

  /**
   * A reference picture's crop (`crop` [x, y, w, h] px: the part to use — a sheet of views) on a canvas, and the thing's
   * extent in it: `bounds` [x0, y0, x1, y1] px if given, else found from the background colour (as each row's ends show it).
   */
  private async referenceCrop(r: Args): Promise<{ cv: HTMLCanvasElement; cw: number; ch: number; bounds: number[] }> {
    if (typeof r.data !== "string") throw new Error("reference.file: a full path to a PNG / JPEG");
    const img = await new Promise<HTMLImageElement>((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error("reference: not a picture")); im.src = r.data as string; });
    const crop = Array.isArray(r.crop) ? (r.crop as number[]) : [0, 0, img.width, img.height];
    const [cx, cy, cw, ch] = crop.map(Math.round);
    if (!(cw > 4 && ch > 4) || cx < 0 || cy < 0 || cx + cw > img.width || cy + ch > img.height) throw new Error(`reference.crop: inside the ${img.width}×${img.height} picture`);
    const cv = document.createElement("canvas");
    cv.width = cw;
    cv.height = ch;
    const g = cv.getContext("2d", { willReadFrequently: true })!;
    g.drawImage(img, cx, cy, cw, ch, 0, 0, cw, ch);
    let bounds = Array.isArray(r.bounds) ? (r.bounds as number[]) : null;
    if (!bounds) {
      // (the background: each row's own colour at its two ends — a studio backdrop shades from top to bottom; a column /
      // row with enough pixels unlike it holds the thing)
      const d = g.getImageData(0, 0, cw, ch).data, px = (x: number, y: number) => [d[4 * (y * cw + x)], d[4 * (y * cw + x) + 1], d[4 * (y * cw + x) + 2]];
      const e = Math.min(4, Math.floor(cw / 20));
      const cols = new Array(cw).fill(0), rows = new Array(ch).fill(0);
      for (let y = 0; y < ch; y++) {
        const l = px(e, y), rr = px(cw - 1 - e, y);
        for (let x = 0; x < cw; x++) {
          const q = px(x, y), off = (b: number[]) => Math.max(...q.map((v, k) => Math.abs(v - b[k])));
          if (Math.min(off(l), off(rr)) > 40) cols[x]++, rows[y]++;
        }
      }
      const span = (arr: number[], min: number) => [arr.findIndex((v) => v > min), arr.length - 1 - [...arr].reverse().findIndex((v) => v > min)];
      const [x0, x1] = span(cols, Math.max(2, ch * 0.01)), [y0, y1] = span(rows, Math.max(2, cw * 0.01));
      if (x0 < 0 || y0 < 0 || x1 <= x0 || y1 <= y0) throw new Error("reference: couldn't find the thing against the background — give bounds [x0, y0, x1, y1] px");
      bounds = [x0, y0, x1, y1];
    }
    return { cv, cw, ch, bounds };
  }

  /**
   * A reference picture over a turned (perspective) view, after it's drawn: the thing as wide as the model on screen,
   * bottom to bottom, centred — a 3/4 photo, to compare the look (the proportions, how the parts sit), not to measure.
   */
  private async referenceOverlay(r: Args, shot: HTMLImageElement, box: [number, number, number, number]): Promise<{ canvas: HTMLCanvasElement; report: Args }> {
    const { cv, bounds } = await this.referenceCrop(r);
    const [bx0, by0, bx1, by1] = bounds, [mx0, my0, mx1, my1] = box;
    if (!(mx1 > mx0)) throw new Error("reference: nothing in the model to compare with");
    const k = (mx1 - mx0) / (bx1 - bx0), flip = !!r.flip;
    const c = document.createElement("canvas");
    c.width = shot.width;
    c.height = shot.height;
    const g = c.getContext("2d")!;
    g.drawImage(shot, 0, 0);
    g.globalAlpha = num(r.opacity, "reference.opacity", 0.5);
    g.translate((mx0 + mx1) / 2, my1);
    g.scale(flip ? -k : k, k);
    g.drawImage(cv, -(bx0 + bx1) / 2, -by1);
    const refH = (by1 - by0) * k, modelH = my1 - my0;
    return {
      canvas: c,
      report: { bounds, modelOnScreen: box.map(Math.round), heightRatio: r3(refH / modelH), note: `fitted to the model's width on screen, bottom to bottom: the thing is ${Math.round((100 * refH) / modelH)} % of the model's height there — a turned view is perspective: compare the look, measure in the straight-on views` },
    };
  }

  /**
   * A reference picture laid over one straight-on view (front / back / right / left / top / bottom), half see-through,
   * scaled so the thing in it is as long as the model and stands on the same ground — for comparing the model's outline
   * with it. `flip`: mirrored (it faces the other way).
   */
  private async referenceObject(r: Args, view: string, ids?: number[]): Promise<{ object: THREE.Object3D; report: Args; dispose(): void }> {
    const { cv, cw, ch, bounds } = await this.referenceCrop(r);
    // The model's extent along the view's across (u) and up (v) axes, and in front of it (d)
    const shown = this.doc.bodies.filter((b) => b.kind !== "path" && b.kind !== "mesh" && (!ids || ids.includes(b.id)));
    if (!shown.length) throw new Error("reference: nothing in the model to compare with");
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const b of shown) {
      const [l, h] = boxOf(b.shape);
      for (let k = 0; k < 3; k++) lo[k] = Math.min(lo[k], l[k]), hi[k] = Math.max(hi[k], h[k]);
    }
    // (u, v: the world axes across and up the picture; su / sv: +1 if the screen's right / up is along them, −1 if
    // against — the back's X runs left; d: the axis towards the camera, and its side)
    const [ku, su, kv, sv, kd, dSide] = ({ front: [0, 1, 2, 1, 1, -1], back: [0, -1, 2, 1, 1, 1], right: [1, 1, 2, 1, 0, 1], left: [1, -1, 2, 1, 0, -1], top: [0, 1, 1, 1, 2, 1], bottom: [0, 1, 1, -1, 2, -1] } as Record<string, number[]>)[view];
    const [bx0, by0, bx1, by1] = bounds, flip = !!r.flip, s = flip ? -su : su;
    // (`scale` mm per px + `anchor` { px: [x, y] in the crop, at: [u, v] mm }: placed as measured — the model need not be
    // whole yet; else the thing's extent fitted to the model's length, on its ground)
    const anchored = r.scale !== undefined;
    const k = anchored ? num(r.scale, "reference.scale") : (hi[ku] - lo[ku]) / (bx1 - bx0);
    const an = anchored ? (r.anchor as Args | undefined) : undefined;
    const apx = an ? p2(an.px, "reference.anchor.px") : ([bx0, by1] as P2), aat = an ? p2(an.at, "reference.anchor.at") : ([s > 0 ? lo[ku] : hi[ku], sv > 0 ? lo[kv] : hi[kv]] as P2);
    const d = dSide > 0 ? hi[kd] + 1 : lo[kd] - 1;
    const world = (x: number, y: number) => {
      const p = [0, 0, 0];
      p[ku] = aat[0] + s * (x - apx[0]) * k;
      p[kv] = aat[1] + sv * (apx[1] - y) * k;
      p[kd] = d;
      return p;
    };
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute([...world(0, ch), ...world(cw, ch), ...world(cw, 0), ...world(0, 0)], 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: num(r.opacity, "reference.opacity", 0.5), depthTest: false, depthWrite: false, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 9999;
    const height = r3((by1 - by0) * k), modelH = r3(hi[kv] - lo[kv]);
    return {
      object: mesh,
      report: { view, bounds, mmPerPixel: r3(k), referenceLength: r3((bx1 - bx0) * k), modelLength: r3(hi[ku] - lo[ku]), referenceHeight: height, modelHeight: modelH, note: anchored ? "placed by scale and anchor" : `scaled to the model's length along ${"xyz"[ku].toUpperCase()}, on its ground` },
      dispose: () => { geo.dispose(); mat.dispose(); tex.dispose(); },
    };
  }

  async export(a: Args): Promise<Args> {
    const file = String(a.file ?? "");
    if (!file.startsWith("/")) throw new Error("export: file — a full path ending in .stl, .step or .3mf");
    const ext = file.toLowerCase().split(".").pop();
    // (solids and meshes — STL / 3MF write meshes as they are; STEP holds solids only)
    const bodies = a.objects === undefined ? this.doc.bodies.filter((b) => b.kind === "solid" || b.kind === "mesh")
      : (Array.isArray(a.objects) ? a.objects : [a.objects]).map((x) => { const b = this.body(x); return b.kind === "mesh" ? b : this.solid(x); });
    if (!bodies.length) throw new Error("export: no solids");
    if ((ext === "step" || ext === "stp") && bodies.some((b) => b.kind === "mesh")) throw new Error(`export: STEP holds solids only — ${bodies.filter((b) => b.kind === "mesh").map((b) => `"${b.name}"`).join(", ")} a mesh: export STL or 3MF`);
    const q = { tolerance: 0.02, angle: 8 };
    // (kernel=native: solids meshed / written by the doc kernel; 3MF zipped here either way — the same file)
    const nat = exportsNatively();
    const data = ext === "stl" ? (nat ? await exportStlNative(bodies.map((b) => b.shape as Solid | TriMesh), q) : new Uint8Array(await exportStl(bodies.map((b) => b.shape as Solid | TriMesh), q)))
      : ext === "step" || ext === "stp" ? (nat ? await exportStepNative(bodies.map((b) => ({ shape: b.shape as Shape, name: b.name }))) : new Uint8Array(await exportStep(bodies.map((b) => ({ shape: b.shape as Shape, name: b.name })))))
      : ext === "3mf" ? await write3mf(nat ? await Promise.all(bodies.map(async (b) => ({ name: b.name, mesh: await meshForExportNative(b.shape as Solid | TriMesh, q) }))) : bodies.map((b) => ({ name: b.name, mesh: meshForExport(b.shape as Solid | TriMesh, q) })))
      : null;
    if (!data) throw new Error("export: .stl, .step or .3mf");
    await (window as unknown as { yddd: { writeFile(p: string, d: Uint8Array): Promise<string> } }).yddd.writeFile(file, data);
    return { file, bytes: data.length, objects: bodies.map((b) => b.name) };
  }

  /**
   * Ready to print? Per solid: valid, one piece (else floating parts), on the bed (lowest Z = 0), fits the bed, and the
   * area facing down steeper than 45° off the bed (needs support). `bed`: its size, mm (default 256).
   */
  async check(a: Args): Promise<Args> {
    const bed = num(a.bed, "bed", 256);
    // (solids and meshes: a mesh named, or every one when none are)
    const picked = a.objects === undefined ? this.doc.bodies.filter((b) => b.kind === "solid" || b.kind === "mesh") : (Array.isArray(a.objects) ? a.objects : [a.objects]).map((x) => { const b = this.body(x); return b.kind === "mesh" ? b : this.solid(x); });
    const bodies = picked.filter((b) => b.kind === "solid") as ShapeBody[], meshes = picked.filter((b) => b.kind === "mesh");
    if (a.together) {
      if (meshes.length) throw new Error(`check together: solids only for now — ${meshes.map((b) => `"${b.name}"`).join(", ")} a mesh`);
      return await this.checkTogether(bodies, bed);
    }
    if (a.holes && meshes.length && !bodies.length) throw new Error("check holes: solids only (round holes are read from exact faces) — a mesh has none to read");
    return {
      objects: [...(await Promise.all(bodies.map((b) => this.checkSolid(b, bed, !!a.holes)))), ...meshes.map((b) => this.checkMesh(b, bed))],
    };
  }

  /** check for one mesh: closed (no gaps), its pieces (floating ones with size and centre), on the bed, fits, overhangs. */
  private checkMesh(b: Body, bed: number): Args {
    const m = b.shape as TriMesh, [lo, hi] = m.boundingBox.bounds, issues: string[] = [], warnings: string[] = [];
    const r = meshReport(m, lo[2], `"${b.name}"`);
    if (r.open) issues.push(`not closed — ${r.open} open edge${r.open === 1 ? "" : "s"} (gaps in the mesh: a slicer may refuse it or print it wrong)`);
    const floats = (r.pieces ?? []).filter((x) => x.lo[2] > lo[2] + 0.05);
    const where = floats.map((x) => ({ size: [0, 1, 2].map((k) => r3(x.hi[k] - x.lo[k])), center: [0, 1, 2].map((k) => r3((x.lo[k] + x.hi[k]) / 2)), volume: r3(x.volume) }));
    if (floats.length) {
      const tell = where.slice(0, 4).map((w) => `${w.size.join(" × ")} at (${w.center.join(", ")})`).join("; ");
      issues.push(`${floats.length} of its ${r.pieces!.length} pieces float — not touching the bed: ${tell}${floats.length > 4 ? "; …" : ""}`);
    }
    if (Math.abs(lo[2]) > 0.01) issues.push(lo[2] > 0 ? `floats ${r3(lo[2])} mm above the bed` : `goes ${r3(-lo[2])} mm below the bed`);
    if (hi[0] - lo[0] > bed || hi[1] - lo[1] > bed || hi[2] - lo[2] > bed) issues.push(`bigger than the ${bed} mm bed`);
    // (overhang: a warning — it prints with support; ok is about what can't print as it is)
    if (r.overhang > 1) warnings.push(`${r3(r.overhang)} mm² faces down past 45° — overhangs / bridges (support, or turn it over)`);
    return { name: b.name, kind: "mesh", triangles: m.triangleCount, ...(r.pieces && r.pieces.length > 1 ? { pieces: r.pieces.length } : {}), ...(where.length ? { floating: where.slice(0, 20) } : {}), size: [0, 1, 2].map((k) => r3(hi[k] - lo[k])), volume: r3(r.volume), ok: !issues.length, issues, ...(warnings.length ? { warnings } : {}) };
  }

  /** check for one solid (see check). */
  private async checkSolid(b: ShapeBody, bed: number, withHoles: boolean): Promise<Args> {
    const a = { holes: withHoles };
    return (await Promise.all([b].map(async (b) => {
        const s = b.shape as Solid, [lo, hi] = boxOf(s), issues: string[] = [];
        // (separate pieces all on the bed are fine — letters of a text; one not reaching down to the rest's bed floats)
        // (each floating piece told by its size and centre — a sliver left between two cuts, found without sections)
        // (kernel=native: the pieces in the doc kernel — their boxes, the floating ones' volumes — then let go of)
        const { pieces, where } = makesNatively("solidPieces", "bounds", "solidVolume") ? await (async () => {
          const refs = await natRefs("solidPieces", [await refArg(s)]);
          try {
            const boxes = await Promise.all(refs.map((x) => kn.bounds(x)));
            const fl = refs.map((x, i) => ({ x, bx: boxes[i] })).filter((p) => p.bx[0][2] > lo[2] + 0.05);
            const vols = await Promise.all(fl.map((p) => kn.solidVolume(p.x)));
            return { pieces: refs, where: fl.map(({ bx: [l, h] }, i) => ({ size: [0, 1, 2].map((k) => r3(h[k] - l[k])), center: [0, 1, 2].map((k) => r3((l[k] + h[k]) / 2)), volume: r3(vols[i]) })).sort((p, q) => q.volume - p.volume) };
          } finally {
            dropRefs(refs);
          }
        })() : (() => {
          const pieces = solidPieces(s), floats = pieces.filter((x) => x.boundingBox.bounds[0][2] > lo[2] + 0.05);
          const where = floats.map((x) => {
            const [l, h] = x.boundingBox.bounds;
            return { size: [0, 1, 2].map((k) => r3(h[k] - l[k])), center: [0, 1, 2].map((k) => r3((l[k] + h[k]) / 2)), volume: r3(solidVolume(x)) };
          }).sort((p, q) => q.volume - p.volume);
          return { pieces, where };
        })();
        const floats = where;
        if (!(await validOf(s))) issues.push("not a valid solid");
        if (floats.length) {
          const tell = where.slice(0, 4).map((w) => `${w.size.join(" × ")} at (${w.center.join(", ")})`).join("; ");
          issues.push(`${floats.length} of its ${pieces.length} pieces float — not touching the bed: ${tell}${floats.length > 4 ? "; …" : ""}`);
        }
        if (Math.abs(lo[2]) > 0.01) issues.push(lo[2] > 0 ? `floats ${r3(lo[2])} mm above the bed` : `goes ${r3(-lo[2])} mm below the bed`);
        if (hi[0] - lo[0] > bed || hi[1] - lo[1] > bed || hi[2] - lo[2] > bed) issues.push(`bigger than the ${bed} mm bed`);
        // (downward-facing triangles steeper than 45°, not lying on the bed)
        const t = trianglesOf(s), v = t.vertices, ix = t.triangles;
        let over = 0;
        for (let i = 0; i < ix.length; i += 3) {
          const p = [ix[i], ix[i + 1], ix[i + 2]].map((k) => [v[3 * k], v[3 * k + 1], v[3 * k + 2]] as V3);
          const n = cross(add(p[1], mul(p[0], -1)), add(p[2], mul(p[0], -1))), len = Math.hypot(...n);
          if (!(len > 0) || n[2] / len > -0.72) continue; // (45° itself prints: a little past it)
          if (p.every((q) => q[2] < lo[2] + 0.05)) continue;
          over += len / 2;
        }
        const warnings = over > 1 ? [`${r3(over)} mm² faces down past 45° — overhangs / bridges (support, or turn it over)`] : [];
        // (holes: every round hole — to tick off against a drawing — and a count by size and axis)
        let holes: Args | undefined;
        if (a.holes) {
          holes = holeReport(await holesOf(s));
        }
        return { name: b.name, ...(pieces.length > 1 ? { pieces: pieces.length } : {}), ...(where.length ? { floating: where.slice(0, 20) } : {}), size: [0, 1, 2].map((k) => r3(hi[k] - lo[k])), volume: r3(volumeOf(s)), ok: !issues.length, issues, ...(warnings.length ? { warnings } : {}), ...holes };
    })))[0];
  }

  /**
   * Trace (Sketch → Scan's own steps, for agents): the outline of the thing in a picture as a face or path in the model,
   * on the view's plane (front: X right, Z up, at Y = depth; right: Y right, Z up, at X = depth; top: X, Y at Z = depth).
   * mode "color": the thing told from the background by colour (a photo — each row's own backdrop colour at its ends);
   * "dark": dark areas / ink (a drawing). Placed by scale (mm per px) + anchor { px, at }, or by length (the thing's
   * size across, mm; anchor default: its bottom middle at [0, 0]). clean (px): thin bits narrower than this taken off
   * (an antenna). output "face" (extrude / symmetric too), "path" (closed), "top": just its upper edge, open, carried on
   * `extend` mm straight out at both ends — a Scrape blade. levels: the outline's spans at these heights (v).
   */
  async trace(a: Args): Promise<Args> {
    const r = (a.reference ?? {}) as Args;
    const view = String(a.view ?? r.view ?? "front");
    if (!["front", "right", "top"].includes(view)) throw new Error('trace: view "front", "right" or "top"');
    if (typeof r.data !== "string") throw new Error("trace: reference.file — a full path to a PNG / JPEG");
    const img = await new Promise<HTMLImageElement>((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error("trace: not a picture")); im.src = r.data as string; });
    const crop = Array.isArray(r.crop) ? (r.crop as number[]) : [0, 0, img.width, img.height];
    const [cx, cy, cw, ch] = crop.map(Math.round);
    if (!(cw > 4 && ch > 4) || cx < 0 || cy < 0 || cx + cw > img.width || cy + ch > img.height) throw new Error(`trace: crop inside the ${img.width}×${img.height} picture`);
    const cv = document.createElement("canvas");
    cv.width = cw;
    cv.height = ch;
    const g2 = cv.getContext("2d", { willReadFrequently: true })!;
    g2.drawImage(img, cx, cy, cw, ch, 0, 0, cw, ch);
    const d = g2.getImageData(0, 0, cw, ch).data, px = (x: number, y: number) => [d[4 * (y * cw + x)], d[4 * (y * cw + x) + 1], d[4 * (y * cw + x) + 2]];
    const mode = String(a.mode ?? "color");
    if (mode !== "color" && mode !== "dark") throw new Error('trace: mode "color" (a photo) or "dark" (a drawing)');
    // Grown (or shrunk) by r px: a square window, one way then the other
    const pass = (m: Uint8Array, r: number, grow: boolean): Uint8Array => {
      let cur: Uint8Array = m;
      for (const horiz of [true, false]) {
        const out = new Uint8Array(cur.length);
        for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
          let v = grow ? 0 : 1;
          for (let t = -r; t <= r; t++) {
            const xx = horiz ? x + t : x, yy = horiz ? y : y + t;
            const m1 = xx < 0 || yy < 0 || xx >= cw || yy >= ch ? 0 : cur[yy * cw + xx];
            if (grow ? m1 : !m1) { v = grow ? 1 : 0; break; }
          }
          out[y * cw + x] = v;
        }
        cur = out;
      }
      return cur;
    };
    // The thing as a mask (top row first)
    let mask: Uint8Array = new Uint8Array(cw * ch);
    const lum = (x: number, y: number) => { const q = px(x, y); return (0.299 * q[0] + 0.587 * q[1] + 0.114 * q[2]) / 255; };
    if (mode === "color") {
      const e = Math.min(4, Math.floor(cw / 20));
      for (let y = 0; y < ch; y++) {
        const l = px(e, y), rr = px(cw - 1 - e, y);
        for (let x = 0; x < cw; x++) {
          const q = px(x, y), off = (b: number[]) => Math.max(...q.map((v, k) => Math.abs(v - b[k])));
          mask[y * cw + x] = Math.min(off(l), off(rr)) > num(a.threshold, "threshold", 40) ? 1 : 0;
        }
      }
    } else {
      // (dark: ink darker than `level` — a grey watermark over a drawing isn't ink)
      const level = num(a.level, "level", 0.5);
      for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) mask[y * cw + x] = lum(x, y) < level ? 1 : 0;
      if (a.fill) {
        // A line drawing filled in: its lines thickened `close` px (gaps shut), the paper reached from the crop's edge
        // the outside, everything else the thing, then thinned back
        const close = Math.round(num(a.close, "close", 3)), thick = close > 0 ? pass(mask, close, true) : mask;
        const outside = new Uint8Array(cw * ch), stack: number[] = [];
        for (let x = 0; x < cw; x++) stack.push(x, (ch - 1) * cw + x);
        for (let y = 0; y < ch; y++) stack.push(y * cw, y * cw + cw - 1);
        while (stack.length) {
          const i = stack.pop()!;
          if (outside[i] || thick[i]) continue;
          outside[i] = 1;
          const x = i % cw, y = (i - x) / cw;
          if (x > 0) stack.push(i - 1);
          if (x < cw - 1) stack.push(i + 1);
          if (y > 0) stack.push(i - cw);
          if (y < ch - 1) stack.push(i + cw);
        }
        for (let i = 0; i < mask.length; i++) mask[i] = outside[i] ? 0 : 1;
        if (close > 0) mask = pass(mask, close, false);
      }
    }
    // (thin bits off: shrunk then grown back by `clean` px — an antenna; default for photos and filled drawings)
    const c = Math.round(num(a.clean, "clean", mode === "color" || a.fill ? 3 : 0));
    if (c > 0) mask = pass(pass(mask, c, false), c, true);
    // Scan's grid: row 0 at the bottom; 0 = the thing
    const grey = new Float32Array(cw * ch);
    for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) grey[j * cw + i] = mask[(ch - 1 - j) * cw + i] ? 0 : 1;
    // (tolerance: how far the outline's points may be left from the picture's edge, px — more: fewer points, smoother;
    // a Scrape blade off a drawing's small jogs twisted back on itself and the cut broke)
    const found = scanGrid(grey, cw, ch, { kind: "face", dark: 0.5, even: false, specks: Math.round(num(a.specks, "specks", 40)) }, num(a.tolerance, "tolerance", 1.2));
    if (!found.loops.length) throw new Error("trace: no outline found — try mode, threshold or crop");
    const areaOf = (q: [number, number][]) => Math.abs(q.reduce((t, p, i) => { const n = q[(i + 1) % q.length]; return t + p[0] * n[1] - n[0] * p[1]; }, 0) / 2);
    const loop = found.loops.reduce((b, l) => (areaOf(l) > areaOf(b) ? l : b));
    // (grid corners → crop px: y down)
    const pxPts = loop.map(([gx, gy]) => [gx, ch - gy] as P2);
    const bx0 = Math.min(...pxPts.map((p) => p[0])), bx1 = Math.max(...pxPts.map((p) => p[0])), by1 = Math.max(...pxPts.map((p) => p[1]));
    const flip = !!(a.flip ?? r.flip);
    const k = r.scale !== undefined || a.scale !== undefined ? num(a.scale ?? r.scale, "scale") : num(a.length, "length (the thing's size across, mm) — or scale + anchor") / (bx1 - bx0);
    const an = (a.anchor ?? r.anchor) as Args | undefined;
    const apx = an?.px ? p2(an.px, "anchor.px") : ([(bx0 + bx1) / 2, by1] as P2), aat = an?.at ? p2(an.at, "anchor.at") : ([0, 0] as P2);
    const uv = (q: P2): P2 => [flip ? aat[0] - (q[0] - apx[0]) * k : aat[0] + (q[0] - apx[0]) * k, aat[1] + (apx[1] - q[1]) * k];
    const pts = pxPts.map(uv);
    const depth = num(a.depth, "depth", 0);
    const to3 = (q: P2): V3 => (view === "front" ? [q[0], depth, q[1]] : view === "right" ? [depth, q[0], q[1]] : [q[0], q[1], depth]);
    const normal: V3 = view === "front" ? [0, -1, 0] : view === "right" ? [1, 0, 0] : [0, 0, 1];
    const seg3 = (sg: Seg2): SketchSeg => (sg.kind === "line" ? { kind: "line", a: to3(sg.a), b: to3(sg.b) } : sg.kind === "arc" ? { kind: "arc", a: to3(sg.a), m: to3(sg.m), b: to3(sg.b) } : { kind: "spline", pts: sg.pts.map(to3), w: sg.w });
    const report: Args = { found: found.loops.length, mmPerPixel: r3(k), across: [r3(Math.min(...pts.map((p) => p[0]))), r3(Math.max(...pts.map((p) => p[0])))], up: [r3(Math.min(...pts.map((p) => p[1]))), r3(Math.max(...pts.map((p) => p[1])))] };
    if (Array.isArray(a.levels)) report.spans = spansOf(pts.map((p, i) => [p, pts[(i + 1) % pts.length]] as [P2, P2]), a.levels.map((x) => num(x, "levels")));
    const name = typeof a.name === "string" ? a.name : null, output = String(a.output ?? "face");
    if (output === "top") {
      // (the upper of the two runs between the leftmost and rightmost points, left to right, carried on straight)
      // (an end that's a straight edge across — a car's bumper seen from above: of its points, the one nearest the
      // outline's middle height, so the run starts on the middle line, not part-way down the far side)
      const vMid = (Math.min(...pts.map((p) => p[1])) + Math.max(...pts.map((p) => p[1]))) / 2;
      const endAt = (sg: 1 | -1) => {
        const best = Math.max(...pts.map((p) => sg * p[0]));
        return pts.reduce((b, p, i) => (sg * p[0] > best - 0.3 && (b < 0 || Math.abs(p[1] - vMid) < Math.abs(pts[b][1] - vMid)) ? i : b), -1);
      };
      // (ends "bottom": the lowest point of each half instead — the run down both sides to the ground, a front view's
      // whole outline over the top, so its lower sides are cut too)
      const uMid = (Math.min(...pts.map((p) => p[0])) + Math.max(...pts.map((p) => p[0]))) / 2;
      const lowest = (left: boolean) => pts.reduce((b, p, i) => ((left ? p[0] < uMid : p[0] >= uMid) && (b < 0 || p[1] < pts[b][1] - 1e-6 || (Math.abs(p[1] - pts[b][1]) <= 1e-6 && (left ? p[0] < pts[b][0] : p[0] > pts[b][0]))) ? i : b), -1);
      const bottom = a.ends === "bottom";
      const iL = bottom ? lowest(true) : endAt(-1), iR = bottom ? lowest(false) : endAt(1);
      const run = (from: number, to: number) => { const out: P2[] = []; for (let i = from; ; i = (i + 1) % pts.length) { out.push(pts[i]); if (i === to) break; } return out; };
      const A = run(iL, iR), B = run(iR, iL).reverse(), mean = (q: P2[]) => q.reduce((t, p) => t + p[1], 0) / q.length;
      const top = mean(A) > mean(B) ? A : B, ext = num(a.extend, "extend", 10);
      const segs: Seg2[] = [{ kind: "line", a: [top[0][0] - ext, top[0][1]], b: top[0] }, ...smoothRun(top, false), { kind: "line", a: top[top.length - 1], b: [top[top.length - 1][0] + ext, top[top.length - 1][1]] }];
      return { ...this.added([{ shape: (await nat("sketchPath", [segs.map(seg3)])) ?? sketchPath(segs.map(seg3)), name: name ?? "Trace", kind: "path", exact: !!name }], "trace"), ...report };
    }
    const segs = smoothLoop(pts);
    // (kernel=native: a native path body)
    if (output === "path") return { ...this.added([{ shape: (await nat("sketchPath", [segs.map(seg3)])) ?? sketchPath(segs.map(seg3)), name: name ?? "Trace", kind: "path", exact: !!name }], "trace"), ...report };
    if (output !== "face") throw new Error('trace: output "face", "path" or "top"');
    if (makesNatively("sketchFaces", "translateShape", "extrudeFace")) {
      // (kernel=native: the face, and its extrusion, in the doc kernel)
      const faces = await natRefs("sketchFaces", [{ kind: "path", segs: segs.map(seg3) }, [], normal]);
      const made: ShapeRef[] = [...faces];
      try {
        if (!faces.length) throw new Error("trace: no face from the outline");
        if (a.extrude !== undefined) {
          const dd = num(a.extrude, "extrude");
          const base = a.symmetric ? await natRef("translateShape", [faces[0], mul(normal, -dd / 2)]) : faces[0];
          made.push(base);
          return { ...this.added([{ shape: await natShape("extrudeFace", [base, 0, dd]), name: name ?? "Trace", kind: "solid", exact: !!name }], "trace"), ...report };
        }
        made.shift();
        return { ...this.added([{ shape: await asBody(faces[0]), name: name ?? "Trace", kind: "face", exact: !!name }], "trace"), ...report };
      } finally {
        dropRefs(made);
      }
    }
    let face = sketchFaces({ kind: "path", segs: segs.map(seg3) }, [], normal)[0];
    if (a.extrude !== undefined) {
      const dd = num(a.extrude, "extrude");
      if (a.symmetric) face = face.clone().translate(mul(normal, -dd / 2)) as Face;
      return { ...this.added([{ shape: extrudeFace(face, face.faces[0].hashCode, dd), name: name ?? "Trace", kind: "solid", exact: !!name }], "trace"), ...report };
    }
    return { ...this.added([{ shape: face, name: name ?? "Trace", kind: "face", exact: !!name }], "trace"), ...report };
  }

  /**
   * A section of solids (Cut by guide's plane cut, kept apart — nothing changes): the cut faces on the plane square to
   * `axis` at `at`, with their size (u, v: the other two axes in order — x: Y, Z; y: X, Z; z: X, Y), area, and at each
   * of `levels` (v) the spans across (u) — e.g. a cabin's width at several heights, to compare with a trace.
   */
  async section(a: Args): Promise<Args> {
    const axis = String(a.axis ?? "x"), k = "xyz".indexOf(axis);
    if (k < 0) throw new Error('section: axis "x", "y" or "z"');
    const at = num(a.at, "at"), [ku, kv] = k === 0 ? [1, 2] : k === 1 ? [0, 2] : [0, 1];
    const n = [0, 0, 0] as V3, point = [0, 0, 0] as V3;
    n[k] = 1;
    point[k] = at;
    const targets = a.target === undefined ? this.doc.bodies.filter((b) => b.kind === "solid" || b.kind === "mesh") : (Array.isArray(a.target) ? a.target : [a.target]).map((x) => { const b = this.body(x); return b.kind === "mesh" ? b : this.solid(x); });
    const out: Args[] = [];
    for (const b of targets) {
      const [lo, hi] = boxOf(b.shape);
      if (!(lo[k] < at && at < hi[k])) continue;
      if (b.kind === "mesh") {
        // (a mesh: its triangles cut straight — the lines and the area they close)
        const { lines, area } = meshSection(b.shape, k, at);
        if (!lines.length) continue;
        const us = lines.flatMap((l) => [l[0][0], l[1][0]]), vs = lines.flatMap((l) => [l[0][1], l[1][1]]);
        out.push({
          name: b.name, area: r3(area),
          across: [r3(Math.min(...us)), r3(Math.max(...us))], up: [r3(Math.min(...vs)), r3(Math.max(...vs))],
          ...(Array.isArray(a.levels) ? { spans: spansOf(lines, a.levels.map((x) => num(x, "levels"))) } : {}),
        });
        continue;
      }
      if (makesNatively("sectionCut")) {
        // (kernel=native: the cut, its flat faces and their edges' points read in the doc kernel — rustocc sectionCut)
        const r = await kn.sectionCut(await refArg((b as ShapeBody).shape as Shape), k, at);
        if (!r) continue;
        const pieces: [P2, P2][] = [];
        for (const l of r.lines) for (let i = 1; i < l.length; i++) pieces.push([l[i - 1], l[i]]);
        const us = pieces.flatMap((s) => [s[0][0], s[1][0]]), vs = pieces.flatMap((s) => [s[0][1], s[1][1]]);
        out.push({
          name: b.name, area: r3(r.area),
          across: [r3(Math.min(...us)), r3(Math.max(...us))], up: [r3(Math.min(...vs)), r3(Math.max(...vs))],
          ...(Array.isArray(a.levels) ? { spans: spansOf(pieces, a.levels.map((x) => num(x, "levels"))) } : {}),
        });
        continue;
      }
      const { below } = splitByPlane((b as ShapeBody).shape as Solid, point, n);
      if (!below) continue;
      const faces = below.faces.filter((f) => f.geomType === "PLANE" && (f.normalAt().normalized().toTuple() as V3)[k] > 0.999 && Math.abs((f.center.toTuple() as V3)[k] - at) < 1e-3);
      if (!faces.length) continue;
      // (each edge of the cut as short straight pieces, for the spans — even-odd needs no order)
      const pieces: [P2, P2][] = [];
      for (const f of faces) for (const e of f.edges) {
        const m = Math.max(4, Math.ceil(e.length / 0.5));
        let prev: P2 | null = null;
        for (let i = 0; i <= m; i++) {
          const p = e.pointAt(i / m).toTuple() as V3, q: P2 = [p[ku], p[kv]];
          if (prev) pieces.push([prev, q]);
          prev = q;
        }
      }
      const us = pieces.flatMap((s) => [s[0][0], s[1][0]]), vs = pieces.flatMap((s) => [s[0][1], s[1][1]]);
      out.push({
        name: b.name, area: r3(faces.reduce((t, f) => t + measureArea(f), 0)),
        across: [r3(Math.min(...us)), r3(Math.max(...us))], up: [r3(Math.min(...vs)), r3(Math.max(...vs))],
        ...(Array.isArray(a.levels) ? { spans: spansOf(pieces, a.levels.map((x) => num(x, "levels"))) } : {}),
      });
    }
    if (!out.length) throw new Error(`section: the plane ${axis} = ${at} doesn't cut ${a.target === undefined ? "any solid" : "it"}`);
    return { plane: `${axis} = ${at}`, axes: [ "XYZ"[ku], "XYZ"[kv] ], sections: out };
  }

  /** Area (mm²) of the solid's faces looking down past ~45°, not lying on the bed at `ground`. */
  private overhang(s: Solid, ground: number): number {
    const t = trianglesOf(s), v = t.vertices, ix = t.triangles;
    let over = 0;
    for (let i = 0; i < ix.length; i += 3) {
      const p = [ix[i], ix[i + 1], ix[i + 2]].map((k) => [v[3 * k], v[3 * k + 1], v[3 * k + 2]] as V3);
      const n = cross(add(p[1], mul(p[0], -1)), add(p[2], mul(p[0], -1))), len = Math.hypot(...n);
      if (!(len > 0) || n[2] / len > -0.72) continue;
      if (p.every((q) => q[2] < ground + 0.05)) continue;
      over += len / 2;
    }
    return over;
  }

  /**
   * Check several solids printed as one (a model in parts — a car's body, glass, wheels): the bed under the lowest of
   * them; a part floats if nothing joins it to the bed — not on it, and not touching (within 0.05 mm) a part that is.
   */
  private async checkTogether(bodies: ShapeBody[], bed: number): Promise<Args> {
    if (!bodies.length) throw new Error("check: no solids");
    const box = bodies.map((b) => boxOf(b.shape));
    const ground = Math.min(...box.map((x) => x[0][2])), lo = [0, 1, 2].map((k) => Math.min(...box.map((x) => x[0][k]))), hi = [0, 1, 2].map((k) => Math.max(...box.map((x) => x[1][k])));
    const near = (i: number, j: number) => [0, 1, 2].every((k) => box[i][0][k] <= box[j][1][k] + 0.05 && box[j][0][k] <= box[i][1][k] + 0.05);
    const touch = new Map<string, boolean>();
    const touches = async (i: number, j: number) => {
      const key = i < j ? `${i}:${j}` : `${j}:${i}`;
      if (!touch.has(key)) touch.set(key, near(i, j) && (await distanceOf(bodies[i].shape, bodies[j].shape)) < 0.05);
      return touch.get(key)!;
    };
    const anyTouches = async (i: number, js: Iterable<number>) => {
      for (const j of js) if (await touches(i, j)) return true;
      return false;
    };
    // (held up: on the bed, or touching a part that is — spread out from the bed)
    const held = new Set(bodies.map((_, i) => i).filter((i) => box[i][0][2] < ground + 0.05));
    for (let grew = true; grew; ) {
      grew = false;
      for (let i = 0; i < bodies.length; i++) if (!held.has(i) && (await anyTouches(i, [...held]))) held.add(i), (grew = true);
    }
    const issues: string[] = [];
    // Floating parts in groups (touching each other), each with the gap to close: the nearest part held up — of the 4
    // nearest by box, measured exactly (a car's body on axles that ran inside its wheel arches, never touching it)
    const gapBox = (i: number, j: number) => Math.hypot(...[0, 1, 2].map((k) => Math.max(0, box[i][0][k] - box[j][1][k], box[j][0][k] - box[i][1][k])));
    const left = new Set(bodies.map((_, i) => i).filter((i) => !held.has(i)));
    for (const s of left) {
      left.delete(s);
      const group = [s];
      for (let g = 0; g < group.length; g++) for (const j of [...left]) if (await touches(group[g], j)) left.delete(j), group.push(j);
      const pairs = group.flatMap((i) => [...held].map((j) => ({ i, j, d: gapBox(i, j) }))).sort((x, y) => x.d - y.d).slice(0, 4);
      const best = (await Promise.all(pairs.map(async (p) => ({ ...p, d: await distanceOf(bodies[p.i].shape, bodies[p.j].shape) })))).sort((x, y) => x.d - y.d)[0];
      const names = group.map((i) => bodies[i].name).join(", ");
      issues.push(`not joined to the rest or the bed: ${names}` + (best ? ` — nearest: ${bodies[best.i].name} is ${r3(best.d)} mm from ${bodies[best.j].name} (close the gap, or add a part joining them)` : ""));
    }
    const valid = await Promise.all(bodies.map((b) => validOf(b.shape)));
    const bad = bodies.filter((_, i) => !valid[i]).map((b) => b.name);
    if (bad.length) issues.push(`not valid solids: ${bad.join(", ")}`);
    if (hi[0] - lo[0] > bed || hi[1] - lo[1] > bed || hi[2] - lo[2] > bed) issues.push(`bigger than the ${bed} mm bed`);
    if (Math.abs(ground) > 0.01) issues.push(ground > 0 ? `the lowest part is ${r3(ground)} mm above the bed` : `goes ${r3(-ground)} mm below the bed`);
    const over = bodies.map((b) => ({ name: b.name, area: r3(this.overhang(b.shape as Solid, ground)) })).filter((x) => x.area > 1).sort((x, y) => y.area - x.area);
    const total = over.reduce((t, x) => t + x.area, 0);
    const warnings = total > 1 ? [`${r3(total)} mm² faces down past 45° (support, or print in parts) — most: ${over.slice(0, 4).map((x) => `${x.name} ${x.area}`).join(", ")}`] : [];
    return { together: bodies.length, size: [0, 1, 2].map((k) => r3(hi[k] - lo[k])), ok: !issues.length, issues, ...(warnings.length ? { warnings } : {}), note: "parts overlapping or touching print as one piece only if joined (union) — or print them apart" };
  }

  async save(a: Args): Promise<Args> {
    if (a.file === undefined && !this.doc.filePath) throw new Error("save: a new model, not saved yet — give file (a full path ending in .yddd)");
    const file = String(a.file ?? this.doc.filePath ?? "");
    if (!file.startsWith("/") || !file.endsWith(".yddd")) throw new Error("save: file — a full path ending in .yddd");
    await this.host.saveTo(file);
    return { saved: file };
  }

  async open(a: Args): Promise<Args> {
    const file = String(a.file ?? "");
    if (this.doc.dirty && this.doc.bodies.length && !a.discard) throw new Error(`open: the open model has unsaved changes${this.lastChange()} — save it first, or give discard: true`);
    await this.host.openFrom(file);
    return { opened: file, objects: this.doc.bodies.length };
  }

  /**
   * What the unsaved change was, for open / new / quit's refusal: the last undo step, and whether an agent made it or
   * someone in YDDD's window ("AI: …" steps are an agent's) — a model found unsaved with no edit sent is then explained.
   */
  private lastChange(): string {
    const l = this.doc.undoLabel;
    if (!l) return " (no undo step: a recovered model, or one thrown out of Kept)";
    return ` (last change: "${l}"${l.startsWith("AI") ? "" : ", made in YDDD's window"})`;
  }

  /** A new empty model (File → New): refused with unsaved changes unless `discard`; no file yet — save then needs one. */
  newModel(a: Args): Args {
    if (this.doc.dirty && this.doc.bodies.length && !a.discard) throw new Error(`new: the open model has unsaved changes${this.lastChange()} — save it first, or give discard: true`);
    this.host.newModel();
    return { new: true, note: "an empty model, no file yet — save with file" };
  }

  /**
   * Close YDDD as File → Quit would, without its "save changes?" question (an agent restarting it, or done): refused
   * while the model has unsaved changes, unless `discard`. Closed a moment after the answer is sent.
   */
  quit(a: Args): Args {
    if (this.doc.dirty && this.doc.bodies.length && !a.discard) throw new Error(`quit: the model has unsaved changes${this.lastChange()} — save it first, or give discard: true`);
    setTimeout(() => (window as unknown as { yddd: { closeNow(): void } }).yddd.closeNow(), 200);
    return { quitting: true };
  }

  undo(): Args {
    const label = this.doc.undo();
    return { undone: label ?? "nothing to undo" };
  }

  /**
   * Steps run in order as one undo step (an AI agent's whole build, or a recipe); a step that fails puts everything back
   * as it was before the batch and says which step. `vars` fill in the steps' "$name" / "=expr" / "${name}" (fillIn).
   * `saveAs`: once it ran, kept as a recipe file (steps as given, with their variables) to run again — `recipe`.
   */
  async batch(a: Args): Promise<Args> {
    const steps = a.steps;
    if (!Array.isArray(steps) || !steps.length) throw new Error("batch: steps — [{ tool, args }, …]");
    const vars = (a.vars && typeof a.vars === "object" ? a.vars : {}) as Record<string, unknown>;
    const ALLOWED = ["scene", "create", "edit", "check", "trace", "section", "export"];
    const label = typeof a.label === "string" ? a.label : `batch of ${steps.length}`;
    const mark = this.doc.historyMark(), results: unknown[] = [];
    for (let i = 0; i < steps.length; i++) {
      const st = steps[i] as Args;
      const tool = String(st?.tool ?? "");
      let r: Args;
      try {
        if (!ALLOWED.includes(tool)) throw new Error(`"${tool}" can't be a step (${ALLOWED.join(", ")})`);
        r = await this.run(tool, fillIn(st.args ?? {}, vars) as Args);
      } catch (e) {
        r = { error: errorMessage(e) };
      }
      if (r.error) {
        this.doc.rollbackTo(mark);
        return { error: `batch: step ${i + 1} (${tool}${(st?.args as Args)?.op ? " " + (st.args as Args).op : ""}${(st?.args as Args)?.type ? " " + (st.args as Args).type : ""}) failed: ${r.error} — nothing changed (all ${i} steps before it undone)`, done: results };
      }
      results.push(brief(r));
    }
    this.doc.squashSince(mark, `AI: ${label}`);
    let saved: string | undefined;
    if (typeof a.saveAs === "string") {
      if (!a.saveAs.startsWith("/") || !a.saveAs.endsWith(".json")) throw new Error("batch: saveAs — a full path ending in .json (it ran; nothing saved)");
      const recipe = { yddd: "recipe", label, vars, steps };
      // (pictures as their files, not the data the agent port read them into)
      const text = JSON.stringify(recipe, (k, v) => (k === "data" && typeof v === "string" && v.startsWith("data:") ? undefined : v), 1);
      await (window as unknown as { yddd: { writeFile(p: string, d: string): Promise<string> } }).yddd.writeFile(a.saveAs, text);
      saved = a.saveAs;
    }
    return { ok: true, steps: steps.length, label, results, ...(saved ? { recipe: saved } : {}) };
  }

  /** Run a recipe file (batch's saveAs; read by the agent port): its steps with its variables, any given here instead. */
  async recipe(a: Args): Promise<Args> {
    if (typeof a.data !== "string") throw new Error("recipe: file — a full path to a recipe .json");
    let rc: Args;
    try {
      rc = JSON.parse(a.data) as Args;
    } catch {
      throw new Error("recipe: not a recipe file (not JSON)");
    }
    if (rc.yddd !== "recipe" || !Array.isArray(rc.steps)) throw new Error("recipe: not a recipe file");
    const vars = { ...(rc.vars as object), ...((a.vars as object) ?? {}) };
    return this.batch({ steps: rc.steps, vars, label: typeof rc.label === "string" ? rc.label : "recipe" });
  }

  /**
   * A part of a picture (a drawing's view) blown up with a labelled grid — to read positions off it in px (or in mm
   * with scale mm per px + origin [x, y] px: u right, v up from there) for sizes the drawing doesn't give.
   * reference { file, crop [x, y, w, h] }; size: the picture's longest side, px (1000).
   */
  async look(a: Args): Promise<Args> {
    const r = (a.reference ?? {}) as Args;
    if (typeof r.data !== "string") throw new Error("look: reference.file — a full path to a PNG / JPEG");
    const img = await new Promise<HTMLImageElement>((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error("look: not a picture")); im.src = r.data as string; });
    const [cx, cy, cw, ch] = (Array.isArray(r.crop) ? (r.crop as number[]) : [0, 0, img.width, img.height]).map(Math.round);
    if (!(cw > 4 && ch > 4) || cx < 0 || cy < 0 || cx + cw > img.width || cy + ch > img.height) throw new Error(`look: crop inside the ${img.width}×${img.height} picture`);
    const size = Math.min(2000, Math.max(200, num(a.size, "size", 1000))), z = size / Math.max(cw, ch), m = 36;
    const c = document.createElement("canvas");
    c.width = Math.round(cw * z) + m;
    c.height = Math.round(ch * z) + m;
    const g = c.getContext("2d")!;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = "high";
    g.drawImage(img, cx, cy, cw, ch, m, m, cw * z, ch * z);
    // (grid every `step` px of the picture — a round number giving ~10 lines across; labels in px, or mm if scaled)
    const mm = a.scale !== undefined, k = mm ? num(a.scale, "scale") : 1;
    const o = mm ? p2(a.origin ?? [cx, cy + ch], "origin") : ([0, 0] as P2);
    const nice = (x: number) => [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000].find((s) => s >= x) ?? 1000;
    const step = num(a.grid, "grid", nice((Math.max(cw, ch) * k) / 10)) / k;
    g.font = "11px sans-serif";
    const lines = (from: number, len: number, draw: (p: number, v: number) => void, sign: number, org: number) => {
      for (let t = Math.ceil((from - org) / step) * step + org; t <= from + len + 1e-9; t += step) draw(t, r3(sign * (t - org) * k));
    };
    lines(cx, cw, (px, v) => {
      const X = m + (px - cx) * z;
      g.strokeStyle = "rgba(220,0,0,0.35)";
      g.beginPath(); g.moveTo(X + 0.5, m); g.lineTo(X + 0.5, c.height); g.stroke();
      g.fillStyle = "#c00";
      g.fillText(String(v), X + 2, 12 + ((Math.round((px - o[0]) / step) & 1) ? 12 : 0));
    }, 1, o[0]);
    lines(cy, ch, (py, v) => {
      const Y = m + (py - cy) * z;
      g.strokeStyle = "rgba(0,0,220,0.35)";
      g.beginPath(); g.moveTo(m, Y + 0.5); g.lineTo(c.width, Y + 0.5); g.stroke();
      g.fillStyle = "#00c";
      g.fillText(String(v), 2, Y - 2);
    }, mm ? -1 : 1, o[1]);
    return {
      png: c.toDataURL("image/png").replace(/^data:image\/png;base64,/, ""),
      picture: [img.width, img.height], crop: [cx, cy, cw, ch], zoom: r3(z),
      grid: mm ? { every: r3(step * k), units: "mm", origin: o, note: "red: u (right), blue: v (up)" } : { every: r3(step), units: "px of the picture", note: "red: x, blue: y (down)" },
    };
  }

  /** A mesh boolean's result from rustmesh, worked out before edit (async) — edit's mesh branch takes it (null: Manifold). */
  private fastBoolean: { positions: Float32Array; faceIds: Uint32Array } | null = null;

  /** rustmesh's boolean of edit's args (solids meshed as edit does), or null when it can't (edit then uses Manifold). */
  private async rustBooleanOf(a: Args): Promise<{ positions: Float32Array; faceIds: Uint32Array } | null> {
    try {
      const all = [this.body(a.target), ...(Array.isArray(a.tools) ? a.tools : [a.tools]).map((x) => this.body(x))];
      if (all.some((x) => x.kind !== "mesh" && x.kind !== "solid") || all.length < 2) return null;
      const meshes = await Promise.all(all.map((x) => (x.kind === "mesh" ? x.shape : this.meshOfSolidBody(x))));
      return await rustBoolean(a.op as "union" | "subtract" | "intersect", meshes[0], meshes.slice(1));
    } catch (e) {
      // (a refusal of rustmesh's own: said by edit's Manifold try too, or it works there)
      console.warn("rustmesh boolean:", e);
      return null;
    }
  }

  /** A solid body as a mesh for the mesh booleans (Fine, faces kept, gaps closed) — natively with kernel=native. */
  private async meshOfSolidBody(x: Body): Promise<TriMesh> {
    const q = { tolerance: 0.005, angle: 3 };
    const m = exportsNatively() ? await solidToMeshNative(x.shape as Solid, q) : solidToMesh(x.shape as Solid, q), closed = closeGaps(m);
    return closed ? new TriMesh(closed.positions, closed.faceIds) : m;
  }

  /** edit shell on a mesh: through rustmesh when it can (one flat face opened, installed), else as edit's (shellLayers). */
  private async meshShellFast(a: Args): Promise<Args> {
    const mb = this.body(a.target);
    if (mb.kind !== "mesh" || a.open === undefined || a.layer !== undefined) return this.edit(a);
    const dirs: Record<string, V3> = { top: [0, 0, 1], bottom: [0, 0, -1], "+z": [0, 0, 1], "-z": [0, 0, -1], "+x": [1, 0, 0], "-x": [-1, 0, 0], "+y": [0, 1, 0], "-y": [0, -1, 0] };
    // (one face: Shell; two facing opposite ways — a tube's ends: rustmesh's Tube)
    const list = Array.isArray(a.open) ? a.open : [a.open];
    if (list.length !== 1 && list.length !== 2) return this.edit(a);
    const fs = list.map((x) => (typeof x === "number" ? x : dirs[String(x).toLowerCase()] ? meshFaceToward(mb.shape, dirs[String(x).toLowerCase()]) : null));
    if (fs.some((f) => f === null)) return this.edit(a);
    const t = num(a.thickness, "thickness");
    const r = await rustShell(mb.shape, new Set(fs as number[]), t, Math.max(0.2, t / 2));
    if (!r) return this.edit(a);
    return { ...this.changed(mb, new TriMesh(r.positions, r.faceIds), "shell"), by: "rustmesh", ...(typeof r.report.elapsed_ms === "number" ? { ms: r.report.elapsed_ms } : {}) };
  }

  /** One tool by name (a batch step, or call). */
  private async run(tool: string, a: Args): Promise<Args> {
    // (kernel=native: the bodies' full native facts here first — boxes, volumes, faces' centres … read from them)
    await nativeFacts(this.doc.bodies.filter((b) => isBrep(b) || b.kind === "path").map((b) => b.shape));
    switch (tool) {
      case "scene": return this.scene(a);
      case "create":
        if (a.type === "text") await loadTextFont();
        return this.create(a);
      case "edit":
        // (Shell on a mesh: rustmesh first — async — see rustshell.ts)
        if (a.op === "shell" && typeof a.target !== "object" && this.doc.bodies.some((b) => b.kind === "mesh" && (b.id === a.target || b.name.toLowerCase() === String(a.target ?? "").trim().toLowerCase()))) return await this.meshShellFast(a);
        if (a.op === "union" || a.op === "subtract" || a.op === "intersect") {
          const isMesh = (x: unknown) => this.doc.bodies.some((b) => b.kind === "mesh" && (b.id === x || b.name.toLowerCase() === String(x ?? "").trim().toLowerCase()));
          if (isMesh(a.target) || (Array.isArray(a.tools) ? a.tools : [a.tools]).some(isMesh)) {
            // (meshes: rustmesh's exact booleans first — async — handed to edit's mesh branch as the result)
            this.fastBoolean = await this.rustBooleanOf(a);
            try {
              return await this.edit(a);
            } finally {
              this.fastBoolean = null;
            }
          }
        }
        return this.edit(a);
      case "view": return await this.view(a);
      case "export": return await this.export(a);
      case "check": return this.check(a);
      case "trace": return await this.trace(a);
      case "look": return await this.look(a);
      case "section": return await this.section(a);
      case "save": return await this.save(a);
      case "open": return await this.open(a);
      case "new": return this.newModel(a);
      case "batch": return await this.batch(a);
      case "recipe": return await this.recipe(a);
      case "undo": return this.undo();
      case "quit": return this.quit(a);
      default: throw new Error(`unknown tool "${tool}"`);
    }
  }

  /** One command (from main.ts): its result, or { error }. */
  async call(req: { tool: string; args?: Args }): Promise<Args> {
    // (kernel=native: the doc kernel up first — a body made before that would be a replicad one in a native document)
    await nativeReady();
    await this.host.whenIdle();
    try {
      return await logged(`AI ${req.tool}`, req.args ?? {}, undefined, () => this.run(req.tool, req.args ?? {}));
    } catch (e) {
      return { error: errorMessage(e) };
    }
  }
}

/**
 * A mesh's faces the user coloured ("/" Colour faces — to point them out): by colour, each face's id (usable as a
 * mesh face id, e.g. edit shell's faces), centre, average normal and area.
 */
function coloredFaces(m: TriMesh, colors: Readonly<Record<string, string>>): Args[] {
  const P = m.positions, F = m.faceIds, acc = new Map<number, { c: V3; n: V3; area: number }>();
  for (let t = 0; t < P.length / 9; t++) {
    const id = F ? F[t] : 0;
    if (!colors[id]) continue;
    const i = t * 9, u: V3 = [P[i + 3] - P[i], P[i + 4] - P[i + 1], P[i + 5] - P[i + 2]], v: V3 = [P[i + 6] - P[i], P[i + 7] - P[i + 1], P[i + 8] - P[i + 2]];
    const n = cross(u, v), area = Math.hypot(...n) / 2;
    let e = acc.get(id);
    if (!e) acc.set(id, (e = { c: [0, 0, 0], n: [0, 0, 0], area: 0 }));
    for (let k = 0; k < 3; k++) {
      e.c[k] += ((P[i + k] + P[i + 3 + k] + P[i + 6 + k]) / 3) * area;
      e.n[k] += n[k] / 2;
    }
    e.area += area;
  }
  const by = new Map<string, Args[]>();
  for (const [id, e] of acc) {
    const nl = Math.hypot(...e.n) || 1;
    by.set(colors[id], [...(by.get(colors[id]) ?? []), { id, center: e.c.map((x) => r3(x / (e.area || 1))), normal: e.n.map((x) => r3(x / nl)), area: r3(e.area) }]);
  }
  return [...by].map(([color, faces]) => ({ color, faces }));
}
