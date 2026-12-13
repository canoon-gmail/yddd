/**
 * Sketch (K): draw flat outlines on a plane — a selected flat face, or the ground — with the view
 * turned square to it (orbit off; pan and zoom still work) and a small 3D view in the corner.
 * L lines (a line's end catches where it just touches a circle / arc), A arcs (tangent to the previous segment; the first one: its end point, then a point it
 * passes through — a typed number fixes the arc's radius), R rectangles, C circles. Points snap to the model's corners / midpoints / centres
 * and to the sketch's own points; a line near horizontal / vertical (in the plane) locks onto it;
 * typed numbers + Enter give exact sizes. Clicking the start point closes an outline; Enter or a
 * double-click ends the lines there, open — a path (e.g. for a pipe to follow) — unless both ends lie
 * on one straight edge of an outline (a half circle on a rectangle's side): then it closes along it.
 * Done (button) keeps the closed outlines as flat faces — an outline inside another is a hole — and
 * the open ones as paths;
 * Cancel drops the sketch. Esc only drops the outline being drawn (then switches to Select — a right
 * click goes straight there, keeping what is being drawn: click an
 * outline or a path to select it, Shift+click adds, drag moves (typed dx,dy too), S scales or rotates about the
 * selection's centre (mouse or a typed %), J joins — outlines into one face, paths end to end into
 * one path —, Del deletes);
 * F Fillet: click corners where two straight lines meet (or an outline: all its corners; again: unpicked)
 * — they're shown rounded; the radius in the panel's box, typed (+ Enter, or Tab) or dragged with the yellow
 * handle along the line (too big: the largest that fits); the box's Done rounds them (one undo step), then more.
 * Right drag (any tool): a red cut line — the lines / arcs / circles / curves it crosses are deleted when let go
 * (one undo step; an outline cut open: its other sides left as paths). A right click without dragging: as before.
 * Ctrl+Z / Backspace undo a step.
 */
import { PICTURE_TYPES } from "./picture";
import * as THREE from "three";
import type { Tool, ToolHost } from "./tools";
import { sketchFaces, sketchOfShape, sketchPath, type Shape, type SketchLoop, type SketchSeg, type V3, type Wire } from "./kernel";
import { nativePath } from "./mainNative";
import { nativeOnPlane, nativeRegionLoops, nativeRegionMesh, nativeRegions, nativeSketchFaces, regionFaces, regionMesh, type RegionMesh, type SketchRegion } from "./sketchNative";
import { circleSize, num, parseLen, typedUnit } from "./format";
import { FILLET_CURSOR, ICONS, SCAN_CURSOR, TAPE_CURSOR } from "./icons";
import { scanGrid, type GP, type ScanOptions } from "./scan";
import { dragGesture, navAction } from "./keymap";

/** A point in the sketch plane: [u, v] along the frame's x / y. */
type P = [number, number];
/**
 * spline: a freeform curve (what an arc / circle becomes when stretched unevenly) — rational quadratic
 * pieces end to end: `pts` = 2n+1 control points (pts[0] = a, the last = b, every 2nd one on the curve),
 * `w` their weights. Exact for circles / arcs, and stays exact when scaled (only the points move).
 * A Curve (Shift+C) keeps its control points (`ctrl`; `closed`: round past all of them, see controlCurve) — drag
 * them in Select to reshape it.
 */
export type Seg = { kind: "line"; a: P; b: P } | { kind: "arc"; a: P; m: P; b: P } | { kind: "spline"; a: P; b: P; pts: P[]; w: number[]; ctrl?: P[]; closed?: boolean };
/** A closed outline; `g`: its join group (outlines joined with J become one face at Done). */
type Loop = ({ kind: "path"; segs: Seg[] } | { kind: "circle"; c: P; r: number }) & { g?: number };
type Mode = "select" | "line" | "arc" | "curve" | "rect" | "circle" | "round" | "guide" | "picture" | "scan";
/** A guide line: through `a`, along unit `d` — as long as the view (to snap to; never a face). */
type Guide = { a: P; d: P };
/** How long a guide counts as, for where it crosses things (mm each way). */
const GUIDE_REACH = 1e5;
/** What Fillet would pick at the cursor: corners (`at`), a circle / arc (`circ`), or a straight side between two arcs (`side`). */
type RoundHover = { item: Item; at: number[]; q: P; circ?: { c: P; r: number }; side?: { c1: P; r1: number; c2: P; r2: number; a: P; b: P } };
/** A selectable part of the sketch: a closed outline or an open path (by index). */
type Item = { kind: "loop" | "open"; i: number };
const sameItem = (a: Item | null, b: Item | null) => !!a && !!b && a.kind === b.kind && a.i === b.i;
/** Select: how near (px) a line must be to pick it. */
const PICK_PX = 6;
/** Select: a press that moves further than this (px) is a drag (moves the selection), else a click. */
const DRAG_PX = 4;

const moveP = (p: P, d: P): P => [p[0] + d[0], p[1] + d[1]];
/** A segment with each of its points mapped by f. */
const mapSeg = (g: Seg, f: (p: P) => P): Seg => {
  if (g.kind === "line") return { kind: "line", a: f(g.a), b: f(g.b) };
  if (g.kind === "arc") return { kind: "arc", a: f(g.a), m: f(g.m), b: f(g.b) };
  const pts = g.pts.map(f);
  return { kind: "spline", a: pts[0], b: pts[pts.length - 1], pts, w: g.w, ...(g.ctrl ? { ctrl: g.ctrl.map(f), closed: g.closed } : {}) };
};
const moveSeg = (g: Seg, d: P): Seg => mapSeg(g, (p) => moveP(p, d));
/** The same segment run the other way. */
const revSeg = (g: Seg): Seg =>
  g.kind === "line" ? { kind: "line", a: g.b, b: g.a } : g.kind === "arc" ? { kind: "arc", a: g.b, m: g.m, b: g.a }
  : g.ctrl ? controlCurve([...g.ctrl].reverse(), !!g.closed) : { kind: "spline", a: g.b, b: g.a, pts: [...g.pts].reverse(), w: [...g.w].reverse() };
/** Scaling about c by kx along X, ky along Y — unevenly, arcs / circles become freeform curves (they'd be ellipses). */
const scaleP = (p: P, c: P, kx: number, ky: number): P => [c[0] + (p[0] - c[0]) * kx, c[1] + (p[1] - c[1]) * ky];
const scaleSeg = (g: Seg, c: P, kx: number, ky: number): Seg => {
  const even = Math.abs(kx - ky) < 1e-12;
  return mapSeg(g.kind === "arc" && !even ? arcSpline(g) : g, (p) => scaleP(p, c, kx, ky));
};
const scaleLoop = (l: Loop, c: P, kx: number, ky: number): Loop => {
  if (l.kind === "circle" && Math.abs(kx - ky) < 1e-12) return { ...l, c: scaleP(l.c, c, kx, ky), r: l.r * Math.abs(kx) };
  const segs = l.kind === "circle" ? [circleSpline(l.c, l.r)] : l.segs;
  return { ...l, kind: "path", segs: segs.map((g) => scaleSeg(g, c, kx, ky)) } as Loop;
};
/** Turning about c by a (radians, + = counter-clockwise) — arcs / circles stay exact. */
const rotP = (p: P, c: P, a: number): P => {
  const cs = Math.cos(a), sn = Math.sin(a), x = p[0] - c[0], y = p[1] - c[1];
  return [c[0] + x * cs - y * sn, c[1] + x * sn + y * cs];
};
const rotLoop = (l: Loop, c: P, a: number): Loop => (l.kind === "circle" ? { ...l, c: rotP(l.c, c, a) } : { ...l, segs: l.segs.map((g) => mapSeg(g, (p) => rotP(p, c, a))) });
/** Mirror (M): the sides of the selection's box to mirror across. */
type MirrorSide = "+x" | "-x" | "+y" | "-y";
const MIRROR_SIDES: MirrorSide[] = ["+x", "-x", "+y", "-y"];
/** Mirror marks: how far out from the selection's side (px), their size (px), how near a click must be (px). */
const MIRROR_OUT_PX = 30, MIRROR_MARK_PX = 9, MIRROR_PICK_PX = 14;
/** Scale / rotate gizmo handles: X (red square), Y (green square), XY (yellow ring, even), rotate (blue ring, top left). */
/** (e0 / e1: a lone path's start / end — dragged, it extends there) */
type Handle = "x" | "y" | "xy" | "rot" | "e0" | "e1";
/** How near (px) the cursor must be to grab a handle; how far (px) the handles sit outside the selection. */
const HANDLE_PX = 10, HANDLE_PAD_PX = 16;
/** Move gizmo (G) parts: X arrow (red), Y arrow (green), XY square (yellow, free) — its sizes (px). */
type MoveHandle = "x" | "y" | "xy";
const MOVE_ARROW_PX = 80, MOVE_SQ_PX = 26, MOVE_SQ_HALF_PX = 9;
/** Ctrl while scaling: the nearest of these. */
const SCALE_STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 10];
/** An outline / path as it is (an outline's join group left out): the same key — unchanged (see SketchTool.giveBack). */
const loopKey = (l: Loop): string => "L" + JSON.stringify({ ...l, g: undefined });
const openKey = (o: Seg[]): string => "O" + JSON.stringify(o);
const moveLoop = (l: Loop, d: P): Loop => (l.kind === "circle" ? { ...l, c: moveP(l.c, d) } : { ...l, segs: l.segs.map((g) => moveSeg(g, d)) });

/**
 * A picture to trace (shown only while sketching — never part of the model), remembered per sketch plane
 * for the session: its texture, size (mm) and placement in world space (centre; `u`: along its width).
 */
interface StoredPicture {
  tex: THREE.Texture;
  opacity: number;
  /** Its width when loaded (100%), and its turn since then (rad, + = counter-clockwise). */
  w0: number;
  turned: number;
  w: number;
  h: number;
  center: THREE.Vector3;
  u: THREE.Vector3;
}
const pictures = new Map<string, StoredPicture>();
/** The same plane (the same face) gives the same key: its normal and distance from the origin. */
const planeKey = (f: SketchFrame) => [...f.z.toArray().map((v) => v.toFixed(3)), f.origin.dot(f.z).toFixed(2)].join(",");

/** A small square thumbnail of a picture (the whole picture, centred). */
/** A picture's grey values (0 = black, 1 = white; transparent = white), row 0 at the top — at most 2048 px across. */
const greys = new WeakMap<THREE.Texture, { g: Float32Array; w: number; h: number }>();
function greyOf(tex: THREE.Texture): { g: Float32Array; w: number; h: number } {
  let r = greys.get(tex);
  if (r) return r;
  const img = tex.image as HTMLImageElement | HTMLCanvasElement;
  const k = Math.min(1, 2048 / Math.max(img.width, img.height, 1)), w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  const c = cv.getContext("2d", { willReadFrequently: true })!;
  c.drawImage(img, 0, 0, w, h);
  const d = c.getImageData(0, 0, w, h).data, g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const a = d[4 * i + 3] / 255;
    g[i] = a * ((0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]) / 255) + (1 - a);
  }
  greys.set(tex, (r = { g, w, h }));
  return r;
}

function thumbOf(tex: THREE.Texture): HTMLCanvasElement {
  const img = tex.image as HTMLImageElement | HTMLCanvasElement, cv = document.createElement("canvas"), n = 44;
  cv.width = cv.height = n;
  const k = n / Math.max(img.width, img.height, 1), w = img.width * k, h = img.height * k;
  const g = cv.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect((n - w) / 2, (n - h) / 2, w, h);
  g.drawImage(img, (n - w) / 2, (n - h) / 2, w, h);
  return cv;
}

/** Width of a sketch's open paths on screen, px (outlines are 1 px). */
const PATH_WIDTH = 2.5;
/** A selected path / the one under the cursor: as wide as a selected edge in the main view. */
const PATH_SEL_WIDTH = 3.5;
/** Fillet's radius (mm): the last one set, for the session. */
let roundR = 2;

export interface SketchFrame {
  origin: THREE.Vector3;
  x: THREE.Vector3;
  y: THREE.Vector3;
  z: THREE.Vector3;
}

const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
const add = (a: P, b: P): P => [a[0] + b[0], a[1] + b[1]];
const mul = (a: P, k: number): P => [a[0] * k, a[1] * k];
const len = (a: P) => Math.hypot(a[0], a[1]);
const dist = (a: P, b: P) => len(sub(a, b));
const dot = (a: P, b: P) => a[0] * b[0] + a[1] * b[1];
const cross = (a: P, b: P) => a[0] * b[1] - a[1] * b[0];
const norm = (a: P): P => {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l] : [1, 0];
};
const same = (a: P, b: P) => dist(a, b) < 1e-9;
const TAU = Math.PI * 2;
/** Angle in [0, 2π). */
const wrap = (a: number) => ((a % TAU) + TAU) % TAU;
/** Within ~4° of the plane's horizontal / vertical, a line locks onto it. */
const LOCK_SIN = Math.sin((4 * Math.PI) / 180);
const SNAP_PX = 12;
/** Lines ended (Enter / double-click) this close to their start point (px) close there. */
const NEAR_START_PX = 20;
/** Within this many pixels of a sketch point's X or Y (in the plane), the cursor lines up with it. */
const ALIGN_PX = 8;

/** Centre of the circle through three points, or null if they are in line. */
function center3(a: P, m: P, b: P): P | null {
  const d = 2 * (a[0] * (m[1] - b[1]) + m[0] * (b[1] - a[1]) + b[0] * (a[1] - m[1]));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = dot(a, a), m2 = dot(m, m), b2 = dot(b, b);
  return [(a2 * (m[1] - b[1]) + m2 * (b[1] - a[1]) + b2 * (a[1] - m[1])) / d, (a2 * (b[0] - m[0]) + m2 * (a[0] - b[0]) + b2 * (m[0] - a[0])) / d];
}

/** An arc's centre, radius, start angle and signed sweep (+ = counter-clockwise in the plane). */
function arcGeom(g: Extract<Seg, { kind: "arc" }>): { c: P; r: number; a0: number; sweep: number } | null {
  const c = center3(g.a, g.m, g.b);
  if (!c) return null;
  const ang = (p: P) => Math.atan2(p[1] - c[1], p[0] - c[0]);
  const a0 = ang(g.a), a1 = ang(g.b);
  const ccw = cross(sub(g.m, g.a), sub(g.b, g.m)) > 0;
  return { c, r: dist(g.a, c), a0, sweep: ccw ? wrap(a1 - a0) || TAU : -(wrap(a0 - a1) || TAU) };
}

/** Points along a segment, from a (included) to b (left out). */
function segPoints(g: Seg): P[] {
  if (g.kind === "line") return [g.a];
  if (g.kind === "spline") return splinePoints(g);
  const k = arcGeom(g);
  if (!k) return [g.a];
  const n = Math.max(6, Math.ceil(Math.abs(k.sweep) / 0.08));
  return Array.from({ length: n }, (_, i) => {
    const t = k.a0 + (k.sweep * i) / n;
    return [k.c[0] + k.r * Math.cos(t), k.c[1] + k.r * Math.sin(t)] as P;
  });
}

/** Shortest a line / arc is left when a path end is pulled back (mm). */
const EXTEND_MIN = 0.01;

/** A path's end lengthened by d (mm; < 0: shortened): a line straight on, an arc round its circle, a curve by a straight line off its end (not shortened). */
function extendEnd(segs: Seg[], d: number): Seg[] {
  const g = segs[segs.length - 1], rest = segs.slice(0, -1);
  if (g.kind === "line") return [...rest, { kind: "line", a: g.a, b: add(g.a, mul(norm(sub(g.b, g.a)), Math.max(dist(g.a, g.b) + d, EXTEND_MIN))) }];
  if (g.kind === "arc") {
    const k = arcGeom(g);
    if (!k) return segs;
    const sw = Math.sign(k.sweep) * Math.min(Math.max(Math.abs(k.sweep) + d / k.r, EXTEND_MIN / k.r), TAU - 1e-3);
    const at = (a: number): P => [k.c[0] + k.r * Math.cos(a), k.c[1] + k.r * Math.sin(a)];
    return [...rest, { kind: "arc", a: g.a, m: at(k.a0 + sw / 2), b: at(k.a0 + sw) }];
  }
  return d > 0 ? [...segs, { kind: "line", a: g.b, b: add(g.b, mul(endDir(g), d)) }] : segs;
}

/** A path lengthened by d0 at its start and d1 at its end (see extendEnd). */
function extendPath(o: Seg[], d0: number, d1: number): Seg[] {
  let segs = d1 ? extendEnd(o, d1) : o;
  if (d0) segs = extendEnd(segs.map(revSeg).reverse(), d0).map(revSeg).reverse();
  return segs;
}

/** Direction of travel at the end of a segment. */
function endDir(g: Seg): P {
  if (g.kind === "line") return norm(sub(g.b, g.a));
  if (g.kind === "spline") {
    // (along the last control point → the end; a piece squeezed flat: from further back)
    const q = [...g.pts].reverse().find((p) => !same(p, g.b));
    return norm(q ? sub(g.b, q) : sub(g.b, g.a));
  }
  const k = arcGeom(g);
  if (!k) return norm(sub(g.b, g.a));
  const r = sub(g.b, k.c);
  return norm(k.sweep > 0 ? [-r[1], r[0]] : [r[1], -r[0]]);
}

/** Arc from `a` leaving in direction `t`, ending at `b` (null when b lies straight ahead). */
function tangentArc(a: P, t: P, b: P): Seg | null {
  const n: P = [-t[1], t[0]], d = sub(b, a), k = dot(d, n);
  if (len(d) < 1e-9 || Math.abs(k) < 1e-9 * len(d)) return null;
  const r = dot(d, d) / (2 * k), c = add(a, mul(n, r));
  const ang = (p: P) => Math.atan2(p[1] - c[1], p[0] - c[0]);
  const a0 = ang(a), a1 = ang(b);
  const sweep = r > 0 ? wrap(a1 - a0) : -wrap(a0 - a1);
  const mid = a0 + sweep / 2;
  return { kind: "arc", a, m: [c[0] + Math.abs(r) * Math.cos(mid), c[1] + Math.abs(r) * Math.sin(mid)], b };
}

/**
 * An arc's point dragged to q (sketch Select): k 1 its middle — the arc through it; k 0 / 2 an end — the arc through its
 * middle to there, the line / arc / Curve joined on at that end (the one before / after; closed: round) moved with it.
 * Null when that can't be (an arc squeezed straight, a joined freeform curve that isn't a Curve).
 */
function arcPointMoved(segs: Seg[], si: number, k: number, q: P, closed: boolean): Seg[] | null {
  const g = segs[si] as Extract<Seg, { kind: "arc" }>, n = segs.length, out = [...segs];
  if (k === 1) {
    const a = threePointArc(g.a, q, g.b);
    return a && ((out[si] = a), out);
  }
  const me = k === 0 ? threePointArc(q, g.m, g.b) : threePointArc(g.a, g.m, q);
  if (!me) return null;
  out[si] = me;
  const ni = k === 0 ? (si > 0 ? si - 1 : closed ? n - 1 : -1) : si < n - 1 ? si + 1 : closed ? 0 : -1;
  const h = ni >= 0 && ni !== si ? segs[ni] : null;
  const end = k === 0 ? "b" : "a";
  if (!h || dist(h[end], k === 0 ? g.a : g.b) > 1e-6) return out;
  let moved: Seg | null;
  if (h.kind === "line") moved = { ...h, [end]: q };
  else if (h.kind === "arc") moved = end === "a" ? threePointArc(q, h.m, h.b) : threePointArc(h.a, h.m, q);
  else if (h.ctrl && !h.closed) moved = controlCurve(h.ctrl.map((p, i) => (i === (end === "a" ? 0 : h.ctrl!.length - 1) ? q : p)), false);
  else moved = null;
  if (!moved) return null;
  out[ni] = moved;
  return out;
}

/** Arc from a to b through p, stored with its middle point. */
function threePointArc(a: P, p: P, b: P): Seg | null {
  if (same(a, b) || same(a, p) || same(p, b)) return null;
  const g = arcGeom({ kind: "arc", a, m: p, b });
  if (!g) return null;
  const mid = g.a0 + g.sweep / 2;
  return { kind: "arc", a, m: [g.c[0] + g.r * Math.cos(mid), g.c[1] + g.r * Math.sin(mid)], b };
}

/**
 * Fillet: the corner at p between straight lines from a and on to b, rounded to radius r — the arc
 * (tangent to both) and how far back along each line it starts (t); null when the lines are in line.
 */
function cornerArc(a: P, p: P, b: P, r: number): { t: number; arc: Extract<Seg, { kind: "arc" }> } | null {
  const u1 = norm(sub(a, p)), u2 = norm(sub(b, p)), th = Math.acos(Math.max(-1, Math.min(1, dot(u1, u2))));
  if (th < 1e-6 || th > Math.PI - 1e-6) return null;
  const t = r / Math.tan(th / 2), bis = norm(add(u1, u2)), c = add(p, mul(bis, r / Math.sin(th / 2)));
  return { t, arc: { kind: "arc", a: add(p, mul(u1, t)), m: sub(c, mul(bis, r)), b: add(p, mul(u2, t)) } };
}

/**
 * Fillet's bridge between two circles (centres c1 / c2, radii r1 / r2): the centre p of the circle of radius
 * r touching both from outside, on `side` (+1: left of c1 → c2). { min } if r can't reach both (the smallest that does);
 * null if one circle is inside the other (or they share a centre).
 */
function bridgeCircle(c1: P, r1: number, c2: P, r2: number, r: number, side: number): { p: P } | { min: number } | null {
  const d = dist(c1, c2);
  if (d < 1e-9 || d <= Math.abs(r1 - r2) + 1e-9) return null;
  const a = r1 + r, b = r2 + r;
  if (d >= a + b - 1e-9) return { min: (d - r1 - r2) / 2 };
  const x = (a * a - b * b + d * d) / (2 * d), h = Math.sqrt(Math.max(0, a * a - x * x)), u = norm(sub(c2, c1));
  return { p: add(add(c1, mul(u, x)), mul([-u[1], u[0]], side * h)) };
}

/**
 * The straight line touching two circles on the same side (an outer tangent, as a belt runs), on `side` (+1: left of
 * c1 → c2): its ends on each circle; null if one circle is inside the other.
 */
function outerTangent(c1: P, r1: number, c2: P, r2: number, side: number): [P, P] | null {
  const d = dist(c1, c2);
  if (d < 1e-9 || d <= Math.abs(r1 - r2) + 1e-9) return null;
  const u = norm(sub(c2, c1)), k = (r1 - r2) / d, m = add(mul(u, k), mul([-u[1], u[0]], side * Math.sqrt(1 - k * k)));
  return [add(c1, mul(m, r1)), add(c2, mul(m, r2))];
}

/** The corners of an outline (closed) / a path that Fillet can round: j = between segs[j] and the next, both straight, not in line. */
function lineCorners(segs: Seg[], closed: boolean): number[] {
  const n = segs.length, out: number[] = [];
  if (closed && n < 3) return out;
  for (let j = 0; j < (closed ? n : n - 1); j++) {
    const g = segs[j], h = segs[(j + 1) % n];
    if (g.kind === "line" && h.kind === "line" && cornerArc(g.a, g.b, h.b, 1)) out.push(j);
  }
  return out;
}

/**
 * The segments with the corners `at` (see lineCorners) rounded to radius r: each line shortened, an arc in
 * the corner (a line used up completely is left out). Too big for the lines: the largest radius that fits.
 */
function roundCorners(segs: Seg[], at: number[], r: number): Seg[] | number {
  const n = segs.length, trim = segs.map(() => [0, 0]), arcs = new Map<number, Seg>();
  for (const j of at) {
    const g = segs[j], h = segs[(j + 1) % n], c = cornerArc(g.a, g.b, h.b, r);
    if (!c) continue;
    trim[j][1] += c.t;
    trim[(j + 1) % n][0] += c.t;
    arcs.set(j, c.arc);
  }
  let max = Infinity;
  segs.forEach((g, i) => {
    const used = trim[i][0] + trim[i][1];
    if (used > 0) max = Math.min(max, (r * dist(g.a, g.b)) / used);
  });
  if (max < r * (1 - 1e-9)) return max;
  const out: Seg[] = [];
  segs.forEach((g, i) => {
    // (the ends taken from the arcs: exactly where they start / end)
    const [s, e] = trim[i];
    if (g.kind !== "line") out.push(g); // (arcs / curves: never trimmed)
    else if (dist(g.a, g.b) - s - e > 1e-9) out.push({ kind: "line", a: s ? arcs.get((i + n - 1) % n)!.b : g.a, b: e ? arcs.get(i)!.a : g.b });
    const arc = arcs.get(i);
    if (arc) out.push(arc);
  });
  return out;
}

/** Rational quadratic pieces of a circle arc (centre c, radius r, from angle a0, signed sweep): ≤ 90° each. */
function arcPieces(c: P, r: number, a0: number, sweep: number): { pts: P[]; w: number[] } {
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9)), th = sweep / n, wm = Math.cos(th / 2);
  const at = (t: number, k = r): P => [c[0] + k * Math.cos(t), c[1] + k * Math.sin(t)];
  const pts: P[] = [at(a0)], w = [1];
  for (let i = 0; i < n; i++) {
    pts.push(at(a0 + th * (i + 0.5), r / wm), at(a0 + th * (i + 1)));
    w.push(wm, 1);
  }
  return { pts, w };
}

/** An arc as a freeform curve (the same shape — exact). */
function arcSpline(g: Extract<Seg, { kind: "arc" }>): Seg {
  const k = arcGeom(g);
  if (!k) return { kind: "line", a: g.a, b: g.b };
  const { pts, w } = arcPieces(k.c, k.r, k.a0, k.sweep);
  pts[0] = g.a;
  pts[pts.length - 1] = g.b;
  return { kind: "spline", a: g.a, b: g.b, pts, w };
}

/** A full circle as one closed freeform curve (starting and ending on its right-hand side). */
function circleSpline(c: P, r: number): Seg {
  const { pts, w } = arcPieces(c, r, 0, TAU);
  pts[pts.length - 1] = pts[0];
  return { kind: "spline", a: pts[0], b: pts[0], pts, w };
}

/**
 * Scan's Smooth: a smooth curve through the points `q` (closed: round back to q[0], not repeated) — each gap a cubic
 * whose ends lean along the line through the points either side (Catmull-Rom), as two quadratic pieces: a Curve whose
 * control points sit a quarter of the way along those lines either side of each point.
 */
function smoothThrough(q: P[], closed: boolean): Extract<Seg, { kind: "spline" }> {
  const n = q.length;
  const tan = (i: number): P =>
    closed ? mul(sub(q[(i + 1) % n], q[(i - 1 + n) % n]), 0.5) : i === 0 ? sub(q[1], q[0]) : i === n - 1 ? sub(q[n - 1], q[n - 2]) : mul(sub(q[i + 1], q[i - 1]), 0.5);
  const c: P[] = closed ? [] : [q[0]];
  for (let i = 0; i < (closed ? n : n - 1); i++) c.push(add(q[i], mul(tan(i), 0.25)), sub(q[(i + 1) % n], mul(tan((i + 1) % n), 0.25)));
  if (!closed) c.push(q[n - 1]);
  return controlCurve(c, closed);
}

/**
 * Scan's Smooth: points (closed: round back to the first) as smooth curves that keep their corners — split where the
 * line turns more than 55°, each piece between corners one smooth curve through its points (two points: a straight
 * line); no corners at all, closed: one smooth closed curve.
 */
export function smoothRun(q: P[], closed: boolean, cornerDeg = 55): Seg[] {
  const n = q.length, turn = (i: number) => {
    const a = sub(q[i], q[(i - 1 + n) % n]), b = sub(q[(i + 1) % n], q[i]);
    return Math.abs(Math.atan2(cross(a, b), a[0] * b[0] + a[1] * b[1]));
  };
  const corners: number[] = [];
  for (let i = closed ? 0 : 1; i < (closed ? n : n - 1); i++) if (turn(i) > (cornerDeg * Math.PI) / 180) corners.push(i);
  if (closed && !corners.length) return n >= 3 ? [smoothThrough(q, true)] : [];
  const piece = (run: P[]): Seg[] => (run.length >= 3 ? [smoothThrough(run, false)] : [{ kind: "line", a: run[0], b: run[1] }]);
  if (!closed) {
    const cuts = [0, ...corners, n - 1], out: Seg[] = [];
    for (let k = 0; k + 1 < cuts.length; k++) out.push(...piece(q.slice(cuts[k], cuts[k + 1] + 1)));
    return out;
  }
  const out: Seg[] = [];
  for (let k = 0; k < corners.length; k++) {
    const a = corners[k], b = corners[(k + 1) % corners.length], run: P[] = [];
    for (let i = a; ; i = (i + 1) % n) {
      run.push(q[i]);
      if (i === b && run.length > 1) break;
    }
    out.push(...piece(run));
  }
  return out;
}

/** Does a closed outline (its points in order) cross itself? (Segments swept left to right: only those side by side are compared.) */
function crossesItself(pts: P[]): boolean {
  const n = pts.length;
  if (n < 4) return false;
  const o = (p: P, q: P, r: P) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const segs = Array.from({ length: n }, (_, i) => {
    const a = pts[i], b = pts[(i + 1) % n];
    return { i, a, b, x0: Math.min(a[0], b[0]), x1: Math.max(a[0], b[0]) };
  }).sort((s, t) => s.x0 - t.x0);
  const open: typeof segs = [];
  for (const s of segs) {
    for (let k = open.length - 1; k >= 0; k--) if (open[k].x1 < s.x0) open.splice(k, 1);
    for (const t of open) {
      const d = Math.abs(s.i - t.i);
      if (d <= 1 || d === n - 1) continue; // (neighbours share an end)
      const d1 = o(t.a, t.b, s.a), d2 = o(t.a, t.b, s.b), d3 = o(s.a, s.b, t.a), d4 = o(s.a, s.b, t.b);
      if (d1 * d2 < 0 && d3 * d4 < 0) return true;
    }
    open.push(s);
  }
  return false;
}

/**
 * Scan's Smooth for an outline: smooth curves that don't cross themselves — at a tight turn (between letters) a curve
 * can swing out across the outline's other side (the face then can't be made: "an outline crosses itself"). Tried
 * again with more corners (shorter curves swing out less), else straight lines through its points.
 */
export function smoothLoop(q: P[]): Seg[] {
  for (const deg of [55, 35, 20]) {
    const segs = smoothRun(q, true, deg);
    if (!crossesItself(segs.flatMap(segPoints))) return segs;
  }
  return q.map((a, i) => ({ kind: "line", a, b: q[(i + 1) % q.length] }) as Seg);
}

/**
 * Curve (Shift+C): a smooth curve pulled towards its control points `c` — it starts on c[0] and ends on the last (closed:
 * round past all of them, touching none), each piece a quadratic from halfway between two control points to halfway
 * between the next two (a quadratic B-spline): the sketch's freeform curve (weights 1), exact, as any other.
 */
function controlCurve(c: P[], closed: boolean): Extract<Seg, { kind: "spline" }> {
  const n = c.length, mid = (i: number) => mul(add(c[i % n], c[(i + 1) % n]), 0.5);
  const pts: P[] = [];
  if (closed) {
    for (let i = 0; i < n; i++) pts.push(mid(i), c[(i + 1) % n]);
    pts.push(pts[0]);
  } else {
    pts.push(c[0]);
    for (let i = 1; i < n - 1; i++) pts.push(c[i], i < n - 2 ? mid(i) : c[n - 1]);
  }
  return { kind: "spline", a: pts[0], b: pts[pts.length - 1], pts, w: pts.map(() => 1), ctrl: [...c], closed };
}

/**
 * A freeform curve that is a Curve (back from a saved face / path: its control points found again), else it as it is —
 * a Spline of older versions (a smooth curve through its points) is one too: it comes back as a Curve.
 */
function withCtrl(g: Extract<Seg, { kind: "spline" }>): Extract<Seg, { kind: "spline" }> {
  if (g.ctrl || g.pts.length < 3 || g.w.some((w) => Math.abs(w - 1) > 1e-9)) return g;
  const odd = g.pts.filter((_, i) => i % 2), closed = same(g.a, g.b) && g.pts.length >= 7;
  const c = closed ? [odd[odd.length - 1], ...odd.slice(0, -1)] : [g.a, ...odd, g.b];
  const t = controlCurve(c, closed);
  return t.pts.length === g.pts.length && t.pts.every((p, i) => dist(p, g.pts[i]) < 1e-6) ? t : g;
}

/** Point on piece i (0-based) of a freeform curve at t ∈ [0, 1]. */
function splineAt(g: Extract<Seg, { kind: "spline" }>, i: number, t: number): P {
  const [p0, p1, p2] = g.pts.slice(2 * i, 2 * i + 3), [w0, w1, w2] = g.w.slice(2 * i, 2 * i + 3);
  const b0 = (1 - t) * (1 - t) * w0, b1 = 2 * t * (1 - t) * w1, b2 = t * t * w2, s = b0 + b1 + b2;
  return [(b0 * p0[0] + b1 * p1[0] + b2 * p2[0]) / s, (b0 * p0[1] + b1 * p1[1] + b2 * p2[1]) / s];
}

/** Points along a freeform curve, from a (included) to b (left out); `per`: per piece. */
function splinePoints(g: Extract<Seg, { kind: "spline" }>, per = 24): P[] {
  const n = (g.pts.length - 1) / 2, out: P[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < per; j++) out.push(splineAt(g, i, j / per));
  return out;
}

/** A segment's middle point (a freeform curve: the middle of its pieces). */
function segMid(g: Seg): P {
  if (g.kind === "line") return mul(add(g.a, g.b), 0.5);
  if (g.kind === "arc") return g.m;
  const n = (g.pts.length - 1) / 2;
  return n % 2 ? splineAt(g, (n - 1) / 2, 0.5) : g.pts[n];
}

/** Outlines' polygons, worked out once each (an outline isn't changed in place: an edit makes a new one). */
const polygons = new WeakMap<Loop, P[]>();

/** Points round an outline (don't change the array: it's shared). */
function loopPolygon(l: Loop): P[] {
  let pts = polygons.get(l);
  if (!pts) {
    pts = l.kind === "circle" ? Array.from({ length: 72 }, (_, i) => [l.c[0] + l.r * Math.cos((i / 72) * TAU), l.c[1] + l.r * Math.sin((i / 72) * TAU)] as P) : l.segs.flatMap(segPoints);
    polygons.set(l, pts);
  }
  return pts;
}

/** A sketch line, or a circle / arc (sweep: signed, ±2π for a full circle). */
type Curve = { kind: "line"; a: P; b: P } | { kind: "arc"; c: P; r: number; a0: number; sweep: number } | Extract<Seg, { kind: "spline" }>;

function curvesOf(loops: Loop[], path: Seg[]): Curve[] {
  const seg = (g: Seg): Curve | null => {
    if (g.kind !== "arc") return g;
    const k = arcGeom(g);
    return k && { kind: "arc", ...k };
  };
  const out: Curve[] = [];
  for (const l of loops) {
    if (l.kind === "circle") out.push({ kind: "arc", c: l.c, r: l.r, a0: 0, sweep: TAU });
    else for (const g of l.segs) out.push(seg(g)!);
  }
  for (const g of path) out.push(seg(g)!);
  return out.filter((c) => !!c);
}

/** Whether a point of an arc's circle lies on the arc. */
function onArc(k: Extract<Curve, { kind: "arc" }>, p: P): boolean {
  if (Math.abs(k.sweep) >= TAU - 1e-9) return true;
  const t = Math.atan2(p[1] - k.c[1], p[0] - k.c[0]);
  const eps = 1e-9 / Math.max(k.r, 1e-9);
  return k.sweep > 0 ? wrap(t - k.a0 + eps) <= k.sweep + 2 * eps : wrap(k.a0 - t + eps) <= -k.sweep + 2 * eps;
}

/** Where two sketch curves cross (or touch). */
function crossings(p: Curve, q: Curve): P[] {
  const EPS = 1e-9;
  if (p.kind !== "spline" && q.kind === "spline") return crossings(q, p);
  if (p.kind === "spline") {
    // With a line: exact (each piece put into the line's equation is a quadratic in t). Else: along
    // short chords of the freeform curve (close enough to snap to).
    if (q.kind === "line") return splineLineCrossings(p, q);
    const pts = [...splinePoints(p, 64), p.b], out: P[] = [];
    for (let i = 0; i + 1 < pts.length; i++) out.push(...crossings(q, { kind: "line", a: pts[i], b: pts[i + 1] }));
    return out;
  }
  if (p.kind === "line" && q.kind === "line") {
    const r = sub(p.b, p.a), s = sub(q.b, q.a), den = cross(r, s);
    if (Math.abs(den) < EPS * len(r) * len(s)) return [];
    const t = cross(sub(q.a, p.a), s) / den, u = cross(sub(q.a, p.a), r) / den;
    return t >= -EPS && t <= 1 + EPS && u >= -EPS && u <= 1 + EPS ? [add(p.a, mul(r, t))] : [];
  }
  if (p.kind === "arc" && q.kind === "line") return crossings(q, p);
  if (p.kind === "line" && q.kind === "arc") {
    const d = sub(p.b, p.a), f = sub(p.a, q.c);
    const A = dot(d, d), B = 2 * dot(f, d), C = dot(f, f) - q.r * q.r, disc = B * B - 4 * A * C;
    if (A < EPS || disc < -EPS) return [];
    const sq = Math.sqrt(Math.max(0, disc));
    return [...new Set([(-B - sq) / (2 * A), (-B + sq) / (2 * A)])]
      .filter((t) => t >= -EPS && t <= 1 + EPS)
      .map((t) => add(p.a, mul(d, t)))
      .filter((x) => onArc(q, x));
  }
  const a = p as Extract<Curve, { kind: "arc" }>, b = q as Extract<Curve, { kind: "arc" }>;
  const dv = sub(b.c, a.c), d = len(dv);
  if (d < EPS || d > a.r + b.r + EPS || d < Math.abs(a.r - b.r) - EPS) return [];
  const x = (d * d + a.r * a.r - b.r * b.r) / (2 * d), h = Math.sqrt(Math.max(0, a.r * a.r - x * x));
  const m = add(a.c, mul(dv, x / d)), n: P = [-dv[1] / d, dv[0] / d];
  return (h < EPS ? [m] : [add(m, mul(n, h)), sub(m, mul(n, h))]).filter((pt) => onArc(a, pt) && onArc(b, pt));
}

/** Where a freeform curve crosses a line segment. */
function splineLineCrossings(g: Extract<Seg, { kind: "spline" }>, l: { a: P; b: P }): P[] {
  const EPS = 1e-9, d = sub(l.b, l.a), L = len(d);
  if (L < EPS) return [];
  const nrm: P = [-d[1] / L, d[0] / L], out: P[] = [];
  for (let i = 0; i < (g.pts.length - 1) / 2; i++) {
    // Σ wk·Bk(t)·hk = 0, hk: the control points' signed distances from the line.
    const [h0, h1, h2] = [0, 1, 2].map((k) => g.w[2 * i + k] * dot(sub(g.pts[2 * i + k], l.a), nrm));
    const A = h0 - 2 * h1 + h2, B = 2 * (h1 - h0), C = h0;
    let ts: number[];
    if (Math.abs(A) < 1e-12) ts = Math.abs(B) < 1e-12 ? [] : [-C / B];
    else {
      const disc = B * B - 4 * A * C;
      if (disc < -EPS) continue;
      const sq = Math.sqrt(Math.max(0, disc));
      ts = [(-B - sq) / (2 * A), (-B + sq) / (2 * A)];
    }
    for (const t of ts) {
      if (t < -EPS || t > 1 + EPS) continue;
      const x = splineAt(g, i, Math.min(1, Math.max(0, t))), u = dot(sub(x, l.a), d) / (L * L);
      if (u >= -EPS && u <= 1 + EPS && !out.some((y) => same(x, y))) out.push(x);
    }
  }
  return out;
}

function polyArea(pts: P[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) s += cross(pts[i], pts[(i + 1) % pts.length]);
  return Math.abs(s) / 2;
}

function inside(p: P, poly: P[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** Distance from p to a closed polygon's outline. */
function edgeDist(p: P, poly: P[]): number {
  let d = Infinity;
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k], ab = sub(poly[(k + 1) % poly.length], a), l2 = dot(ab, ab);
    const t = l2 > 0 ? Math.min(1, Math.max(0, dot(sub(p, a), ab) / l2)) : 0;
    d = Math.min(d, dist(p, add(a, mul(ab, t))));
  }
  return d;
}

/** Whether one outline lies inside another (see nest), by the two outlines (each a new object when edited). */
const insideOf = new WeakMap<Loop, WeakMap<Loop, boolean>>();

/**
 * Outer outlines with their holes: an outline inside an odd number of others is a hole of the
 * smallest one around it. Inside = all of it inside or on the other's outline (one that only touches
 * or overlaps another — a half circle on a rectangle's side, two crossing circles — isn't); outlines
 * joined with J are never holes of each other. Outlines joined with J count as one: an outline inside their joined
 * shape — across the line where two of them meet (a circle on a rectangle's seam with a half circle) — is a hole of it
 * (listed with one of them; see groupFaces, which cuts a group's holes out of the joined face).
 */
function nest(loops: Loop[]): { outer: number; holes: number[] }[] {
  const polys = loops.map(loopPolygon), areas = polys.map(polyArea);
  const boxes = polys.map((q) => {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of q) {
      b[0] = Math.min(b[0], x);
      b[1] = Math.min(b[1], y);
      b[2] = Math.max(b[2], x);
      b[3] = Math.max(b[3], y);
    }
    return b;
  });
  const within = (i: number, j: number) => {
    // (remembered for the two outlines: drawing one more outline checks only its own pairs — a lettered logo's 18
    // outlines, ~0.4 s from scratch)
    let row = insideOf.get(loops[i]);
    const known = row?.get(loops[j]);
    if (known !== undefined) return known;
    const tol = 1e-6 * Math.max(1, Math.sqrt(areas[j]));
    // (not inside its box: not inside it — no point-by-point check)
    const a = boxes[i], b = boxes[j];
    const r = !(a[0] < b[0] - tol || a[1] < b[1] - tol || a[2] > b[2] + tol || a[3] > b[3] + tol) && polys[i].every((p) => inside(p, polys[j]) || edgeDist(p, polys[j]) < tol);
    if (!row) insideOf.set(loops[i], (row = new WeakMap()));
    row.set(loops[j], r);
    return r;
  };
  const joined = (i: number, j: number) => loops[i].g !== undefined && loops[i].g === loops[j].g;
  const parents = loops.map((_, i) => loops.map((_, j) => j).filter((j) => j !== i && !joined(i, j) && areas[j] > areas[i] && within(i, j)));
  // (a joined group counts once: a circle inside two of its overlapping outlines is still one level in — a hole)
  const depth = parents.map((p) => new Set(p.map((j) => (loops[j].g !== undefined ? `g${loops[j].g}` : j))).size);
  // An outline in nothing, with nothing in it, inside a group (also of outlines in nothing) as a whole: its hole
  const inGroup = new Map<number, number>(); // (outline → the group's outline it's listed with)
  const groups = new Map<number, number[]>();
  loops.forEach((l, i) => l.g !== undefined && groups.set(l.g, [...(groups.get(l.g) ?? []), i]));
  const around = new Set(parents.flat()); // (outlines with others inside them)
  for (const [g, members] of groups) {
    if (members.length < 2 || members.some((j) => depth[j])) continue;
    const box = [Math.min(...members.map((j) => boxes[j][0])), Math.min(...members.map((j) => boxes[j][1])), Math.max(...members.map((j) => boxes[j][2])), Math.max(...members.map((j) => boxes[j][3]))];
    const tol = 1e-6 * Math.max(1, Math.sqrt(members.reduce((t, j) => t + areas[j], 0)));
    loops.forEach((l, i) => {
      if (l.g === g || depth[i] || inGroup.has(i) || around.has(i)) return;
      const a = boxes[i];
      if (a[0] < box[0] - tol || a[1] < box[1] - tol || a[2] > box[2] + tol || a[3] > box[3] + tol) return;
      if (polys[i].every((p) => members.some((j) => inside(p, polys[j]) || edgeDist(p, polys[j]) < tol))) inGroup.set(i, members[0]);
    });
  }
  return loops
    .map((_, i) => i)
    .filter((i) => depth[i] % 2 === 0 && !inGroup.has(i))
    .map((i) => ({ outer: i, holes: loops.map((_, j) => j).filter((j) => (depth[j] === depth[i] + 1 && parents[j].includes(i)) || inGroup.get(j) === i) }));
}

interface State {
  loops: Loop[];
  opens: Seg[][];
  path: Seg[];
  first: P | null;
  arcEnd: P | null;
  anchor: P | null;
  thru?: P[];
  /** The tool it was in (undo back to a half-drawn outline: that tool again). */
  mode?: Mode;
  guides?: Guide[];
  taken?: number[];
}

/** Fillet's bridge worked out: its outlines (and the ones it replaces), why not, or still coming from the native kernel. */
type BridgeRes = { loops: Loop[]; members: number[] } | { err: string } | { wait: true };

export class SketchTool implements Tool {
  readonly name = "Sketch";
  private mode: Mode = "line";
  /** Closed outlines. */
  private loops: Loop[] = [];
  /** Select mode: the selected outlines / paths, and the one under the cursor. */
  private selected: Item[] = [];
  private hoverItem: Item | null = null;
  /** Scaling the selection (S): about c; the cursor's distance from c over r0 is the factor. */
  private scaling: {
    c: P;
    /** Half the selection's size (X, Y): where the handles sit. */
    ext: P;
    kx: number;
    ky: number;
    /** The turn (radians, + = counter-clockwise), after the scaling — the X / Y handles turn with it. */
    ang: number;
    /** The selection has arcs / circles (scaled unevenly they become freeform curves). */
    curves: boolean;
    loops: Loop[];
    opens: Seg[][];
    snap: string;
    /** The handle being dragged (from `grab`, the factors then `k0`, the turn `a0`), or under the cursor. */
    handle: Handle | null;
    grab: P | null;
    k0: P;
    a0: number;
    hover: Handle | null;
    /** A lone open path selected: its ends can be dragged (e0 / e1) — lengthened by e[0] at its start, e[1] at its end (mm, after the scale / turn); eGrab: e when grabbed; last: the end last dragged (Shift: both). */
    ends: boolean;
    e: P;
    eGrab: P;
    last: { k: 0 | 1; both: boolean } | null;
    /** The grabbed end's outward direction (when grabbed). */
    eDir?: P;
  } | null = null;
  /** Moving the selection with the gizmo (G): from where it was (c0, loops, opens) by d; the part being dragged (from `grab`, the offset then `d0`), or under the cursor. */
  /** Mirror (M): the selection's box, the sketch before (hovering a mark previews the copy in it), the side under the cursor. */
  private mirroring: { lo: P; hi: P; loops: Loop[]; opens: Seg[][]; sel: Item[]; snap: string; hover: MirrorSide | null } | null = null;
  private moving: { c0: P; d: P; loops: Loop[]; opens: Seg[][]; snap: string; handle: MoveHandle | null; grab: P | null; d0: P; hover: MoveHandle | null; last?: MoveHandle } | null = null;
  /** Select: a press on a selected outline / path — dragging it moves the selection. */
  private drag: { x: number; y: number; at: P; loops: Loop[]; opens: Seg[][]; snap: string; moved: boolean; item: Item; wasSelected: boolean } | null = null;
  /**
   * Select: a box dragged from empty space (client px) — left → right picks what's wholly inside, right → left what it
   * touches; `add` (Shift / Ctrl): to what was selected (`base`). `el`: the box on screen.
   */
  /** Right drag: the cut line (from `a` to `b` in the plane; sx / sy: where it was pressed, on screen) and the segments it crosses (j: the segment; -1: a whole circle). */
  private slash: { sx: number; sy: number; a: P; b: P; moved: boolean; hits: { item: Item; j: number }[] } | null = null;
  private boxSel: { x: number; y: number; x2: number; y2: number; add: boolean; base: Item[]; el: HTMLDivElement | null } | null = null;
  /** Finished open lines (Enter / double-click): paths. */
  private opens: Seg[][] = [];
  /** The outline being drawn (lines / arcs) and its first point. */
  private path: Seg[] = [];
  private first: P | null = null;
  /** Curve being drawn: the control points clicked after `first`. */
  private thru: P[] = [];
  /** Select: a Curve's control point / an arc's end or middle being dragged (see splineHandles), from the state before (its lines: segs0); the one under the cursor ("item:seg:k"). */
  private ptDrag: { item: Item; seg: number; k: number; snap: string; moved: boolean; segs0: Seg[] } | null = null;
  private ptHover: string | null = null;
  /** First arc with nothing to be tangent to: its end point, waiting for a point it passes through. */
  private arcEnd: P | null = null;
  /** Rectangle: first corner; circle: centre. */
  private anchor: P | null = null;
  /** Fillet: the corners picked (rounded at the box's Done); the ones under the cursor (one, or all of an outline / path), and where the cursor is. */
  private roundPicks: { item: Item; j: number }[] = [];
  private roundHover: RoundHover | null = null;
  /** Guide lines (Shift+L): the sketch's own, to snap to — they stay out of the faces. */
  private guides: Guide[] = [];
  /** Guide: the straight line it slides off (picked), the one under the cursor (to pick). */
  private guideFrom: Guide | null = null;
  private guideHover: Guide | null = null;
  /** Select: the guide lines selected (Del removes them, Shift+D copies one off), the one under the cursor. */
  private selGuides: number[] = [];
  private hoverGuide = -1;
  /** The bridge's side is that of a picked straight side (not the cursor's): its ends (on the first circle, the second). */
  private bridgeFixed = false;
  private bridgeLine: [P, P] | null = null;
  /** Fillet's bridge: the circles (or arcs of outlines: their circles) picked, at most 2; the side it goes on (+1: left of the first → the second). */
  private bridge: { item: Item; c: P; r: number }[] = [];
  private bridgeSide = 1;
  private bridgeCache: { key: string; res: BridgeRes } | null = null;
  /** The last bridge outline that came, and its picks (all of bridgeResult's key but the radius): drawn while the next
   *  radius is still coming from the native kernel — the bare circles shown in between flickered on every wheel step. */
  private bridgeShown: { pick: string; res: BridgeRes } | null = null;
  /** Disposed: native kernel results coming in after it are dropped. */
  private gone = false;
  /** Fillet: the radius handle — under the cursor, being dragged. */
  private roundGrip = { hover: false, drag: false };
  /** Radius typed for the next arc (the mouse then picks where it ends). */
  private arcR: number | null = null;
  private cursor: P | null = null;
  /** Line lock: 0 = horizontal, 1 = vertical, 2 = straight on (along the last line: lockDir), -1 = none. */
  private lock = -1;
  /** The straight-on lock's direction (unit). */
  private lockDir: P = [1, 0];
  /** The cursor is on a point where the line just touches a circle / arc (see tangentPoints). */
  private touching = false;
  /** The sketch points the cursor is lined up with (same X: k = 0, same Y: k = 1), drawn as dashed guides. */
  private aligned: { ref: P; k: 0 | 1 }[] = [];
  /** The last cursor point was placed free (Auto snap + Ctrl, or Hold Ctrl without it): no arc snapping to a quarter / half turn either. */
  private free = false;
  private typed = "";
  private undoStack: string[] = [];
  /** Steps undone (Redo brings them back; a new step forgets them). */
  private redoStack: string[] = [];

  /** A sketch step about to happen: what it was before (Undo), and nothing left to redo. */
  private pushUndo(snap: string): void {
    this.undoStack.push(snap);
    this.redoStack = [];
  }
  private last: PointerEvent | null = null;
  /** Last click (for double-clicks). */
  private lastDown: { t: number; x: number; y: number } | null = null;
  private panel: HTMLElement;
  /** What the panel shows (null: drawn again next time — an empty panel, Pro's, is "" too). */
  private panelHtml: string | null = null;
  /** The Sketch tools on the top toolbar (see the constructor). */
  private bar: HTMLDivElement;
  /** The closed outlines' sizes on the view: a rectangle's W × H, a circle's / arc's R (or Ø) — labels kept on their points. */
  private sizeBox = Object.assign(document.createElement("div"), { id: "sketch-sizes" });
  /** (`dir`: its label sits that way from its point — an angle's ~22 px into its corner, an arc's just outside the curve) */
  private sizes: { el: HTMLElement; at: THREE.Vector3; dir?: THREE.Vector3; angle?: boolean }[] = [];
  private sizeKey = "";
  private sizeView = "";
  private sizeRaf = 0;
  /** The Sizes switch on the bar: the size labels shown (remembered; off to start with). */
  private static sizesOn = localStorage.getItem("yddd.sketchSizes") === "1";
  private barHtml = "";
  /** The sketch `version` the 3D corner view was last framed for. */
  private insetVersion = -1;
  /** Bumped on every change to the outlines (keeps the crossing points cached until then). */
  private version = 0;
  private crossCache: { version: number; pts: P[] } | null = null;
  private groupCache: { version: number; views: Map<number, { tris: THREE.BufferGeometry; lines: THREE.BufferGeometry } | null> } | null = null;
  private saved: { camera: ReturnType<ToolHost["viewport"]["cameraState"]>; xray: boolean } | null = null;
  /** Bottom-left corner icons: turn the view, load a picture — and, with one loaded, its thumbnail (hover: its menu). */
  private corner: HTMLElement;
  /** The picture to trace: centre, angle (rad, from the plane's x), size (mm). */
  private pic: { tex: THREE.Texture; mat: THREE.MeshBasicMaterial; c: P; ang: number; w: number; h: number; thumb: HTMLCanvasElement; w0: number; turned: number } | null = null;
  /** The mode to go back to when Picture mode ends (a click off the picture). */
  private prevMode: Mode = "select";
  /**
   * Picture mode: its handles at its bottom-right corner — a two-headed arrow on the corner (scale) and a curved
   * arrow a little past it (rotate), both about its centre; `drag`: the one being dragged (from `at`; the picture's size and
   * turn then), `hover`: the one under the cursor.
   */
  private picGrip: { hover: "scale" | "rotate" | null; drag: { kind: "scale" | "rotate"; at: P; w: number; turned: number } | null } = { hover: null, drag: null };
  /** Picture mode, Match: two points on the picture, then the two on the model they belong at. */
  private picPts: P[] = [];
  /** Picture mode: a press — dragging moves the picture, else a click (a Match point). */
  private picDrag: { x: number; y: number; at: P; c0: P; moved: boolean } | null = null;
  /** Scan: the area (lowest / highest corner in the plane), a first click waiting for the 2nd corner, a drag drawing it, what it found. */
  private scanArea: [P, P] | null = null;
  private scanFirst: P | null = null;
  private scanDrag: { x: number; y: number; at: P; to: P; moved: boolean } | null = null;
  private scanFound: { loops: Loop[]; opens: Seg[][]; level: number } | null = null;
  private scanTimer = 0;
  /** Scan's settings (kept while the app runs): Faces / Outlines, Dark below (null: automatic), Even out lighting, specks (px), Smooth. */
  private static scanOpts: ScanOptions & { smooth: boolean } = { kind: "face", dark: null, even: true, specks: 20, smooth: true };
  private readonly mats = {
    line: new THREE.LineBasicMaterial({ color: 0xffd166, depthTest: false, transparent: true }),
    open: new THREE.LineBasicMaterial({ color: 0xff69b4, depthTest: false, transparent: true }),
    // Selected / under the cursor: as in the main view — a selected outline gold with a blue rim, a selected path
    // gold, the one under the cursor grey / white (viewport.ts: COLORS, edgeSelected / edgeHover, SilhouetteGlow).
    sel: new THREE.LineBasicMaterial({ color: 0x1e88ff, depthTest: false, transparent: true }),
    hover: new THREE.LineBasicMaterial({ color: 0xe2e5e8, depthTest: false, transparent: true }),
    selFill: new THREE.MeshBasicMaterial({ color: 0xf0d78c, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthTest: false, depthWrite: false }),
    hoverFill: new THREE.MeshBasicMaterial({ color: 0xc0c4c8, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthTest: false, depthWrite: false }),
    selPath: new THREE.LineBasicMaterial({ color: 0xffe08a, depthTest: false, transparent: true }),
    hoverPath: new THREE.LineBasicMaterial({ color: 0xe2e5e8, depthTest: false, transparent: true }),
    rubber: new THREE.LineBasicMaterial({ color: 0x8fd3ff, depthTest: false, transparent: true }),
    /** A Curve's control lines (point to point): faint, under the curve. */
    ctrl: new THREE.LineBasicMaterial({ color: 0x4f9dff, depthTest: false, transparent: true, opacity: 0.5 }),
    fill: new THREE.MeshBasicMaterial({ color: 0x5aa9ff, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthTest: false, depthWrite: false }),
    guide: new THREE.LineDashedMaterial({ color: 0xff6fb5, dashSize: 1, gapSize: 1, depthTest: false, transparent: true }),
    /** Guide lines (Shift+L). */
    // (as the main view's guide lines: pink, white under the cursor, yellow selected / picked)
    guideLine: new THREE.LineDashedMaterial({ color: 0xff6fb5, dashSize: 1, gapSize: 1, depthTest: false, transparent: true }),
    guideHover: new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 1, gapSize: 1, depthTest: false, transparent: true }),
    guideSel: new THREE.LineDashedMaterial({ color: 0xffd166, dashSize: 1, gapSize: 1, depthTest: false, transparent: true }),
    /** Right drag's cut line and the segments it would delete. */
    slash: new THREE.LineBasicMaterial({ color: 0xff4d4d, depthTest: false, transparent: true }),
  };

  constructor(
    private host: ToolHost,
    private frame: SketchFrame,
    /** Where the view is centred (e.g. the face's centre). */
    private center: THREE.Vector3,
    private what: string,
    /** Exit Sketch: the faces, paths and the guide lines (3D, for the model's guides — see loadGuides). */
    private done: (faces: Shape[], paths: Wire[], guides: { a: V3; b: V3; n: V3 }[]) => void,
    private cancel: () => void,
  ) {
    this.panel = document.createElement("div");
    this.panel.id = "sketch-panel";
    // The top toolbar while sketching: the Sketch tools (text buttons), Undo / Redo, Exit Sketch — the main tools,
    // the Recent strip and the corner tools hidden (none work in here); the bar keeps its height (the view doesn't jump)
    this.bar = document.createElement("div");
    this.bar.id = "sketch-bar";
    const onClick = (e: MouseEvent) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("button");
      if (!b || (b as HTMLButtonElement).disabled) return;
      b.blur();
      this.endMirror(false);
      if (b.dataset.mode) this.setMode(b.dataset.mode as Mode);
      else if (b.dataset.act === "undo") this.undo();
      else if (b.dataset.act === "sizes") {
        SketchTool.sizesOn = !SketchTool.sizesOn;
        localStorage.setItem("yddd.sketchSizes", SketchTool.sizesOn ? "1" : "0");
        this.sizeBox.hidden = !SketchTool.sizesOn;
        this.sizeView = ""; // (placed again when shown)
        this.update();
      }
      else if (b.dataset.act === "redo") this.redo();
      else if (b.dataset.act === "done") this.finish();
      else if (b.dataset.act === "cancel") this.cancel();
      else if (b.dataset.act === "join") this.join();
      else if (b.dataset.act === "scale") this.scaling ? this.endScale(true) : this.startScale();
      else if (b.dataset.act === "move") this.moving ? this.endMove(true) : this.startMove();
      else if (b.dataset.act === "round-done") this.roundDone();
      else if (b.dataset.act === "scan-add") this.scanAdd();
      else if (b.dataset.act === "scan-auto") {
        SketchTool.scanOpts.dark = null;
        this.runScan();
      }
    };
    this.panel.addEventListener("click", onClick);
    this.bar.addEventListener("click", onClick);
    // Scan's settings: scanned again (a slider / typed number: once it rests a moment)
    const scanField = (f: HTMLInputElement | HTMLSelectElement, soon: boolean) => {
      const k = f.dataset.scan, o = SketchTool.scanOpts;
      if (!k) return;
      if (k === "kind") o.kind = f.value === "outline" ? "outline" : "face";
      else if (k === "dark") o.dark = Number(f.value) / 100;
      else if (k === "even") o.even = (f as HTMLInputElement).checked;
      else if (k === "smooth") o.smooth = (f as HTMLInputElement).checked;
      else if (k === "specks" && Number(f.value) >= 0) o.specks = Number(f.value);
      clearTimeout(this.scanTimer);
      if (soon) this.scanTimer = window.setTimeout(() => this.runScan(), 60);
      else this.runScan();
    };
    this.panel.addEventListener("input", (e) => {
      const f = e.target as HTMLInputElement;
      if (f.dataset.scan === "dark" || f.dataset.scan === "specks") scanField(f, true);
    });
    this.panel.addEventListener("change", (e) => {
      const f = e.target as HTMLInputElement;
      if (f.dataset.scan && f.dataset.scan !== "dark" && f.dataset.scan !== "specks") scanField(f, false);
    });
    // Fillet's radius field: as typed (too big: the largest that fits, shown once it's left), Enter: Done
    this.panel.addEventListener("input", (e) => {
      const f = e.target as HTMLInputElement, v = Number(f.value);
      if (f.dataset.round === "r" && v > 0) {
        this.setRoundR(v);
        this.update();
      }
    });
    this.panel.addEventListener("change", (e) => {
      if ((e.target as HTMLInputElement).dataset.round === "r") (e.target as HTMLInputElement).value = num(roundR);
    });
    // …and the mouse wheel over it, as over an op panel's fields (main.ts: its step, Shift ×10) — a radius stays over 0
    this.panel.addEventListener("wheel", (e) => {
      const f = e.target as HTMLInputElement;
      if (f.dataset?.round !== "r") return;
      e.preventDefault();
      const step = Number(f.step || 0.5) * (e.shiftKey ? 10 : 1);
      const v = +((Number(f.value) || roundR) + (e.deltaY < 0 ? step : -step)).toFixed(6);
      if (!(v > 0)) return;
      f.value = num(v);
      f.dispatchEvent(new Event("input", { bubbles: true })); // (as if typed: the radius set, the preview redrawn)
    }, { passive: false });
    this.panel.addEventListener("keydown", (e) => {
      const f = e.target as HTMLInputElement;
      if (f.dataset.round !== "r") return;
      if (e.key === "Enter") {
        f.blur();
        this.roundDone();
      } else if (e.key === "Escape") f.blur();
    });
    host.viewport.canvas.parentElement!.appendChild(this.panel);
    this.corner = document.createElement("div");
    this.corner.id = "sketch-corner";
    this.corner.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("button");
      if (!b) return;
      b.blur();
      const p = this.pic, act = b.dataset.act;
      if (act === "turn") this.turnView();
      else if (act === "mirror") this.mirroring ? this.endMirror(false) : this.startMirror();
      else if (act === "picture") void this.loadPicture();
      else if (!p) return;
      else if (act === "pic") this.setMode(this.mode === "picture" ? this.prevMode : "picture"); // (on / off)
      else if (act === "pic-scan") this.setMode("scan");
      else if (act === "pic-remove") {
        this.removePicture();
        this.host.toast("Picture removed");
        if (this.mode === "picture") this.setMode(this.prevMode);
        else this.update();
      }
    });
    // The menu's fields: Scale % (of its size when loaded), Rotate ° (since loaded), Opacity % — typed, or
    // the mouse wheel over one (Shift: finer steps)
    this.corner.addEventListener("input", (e) => this.picField(e.target as HTMLInputElement));
    this.corner.addEventListener("wheel", (e) => {
      const f = e.target as HTMLInputElement;
      if (!f.dataset?.act?.startsWith("pic-")) return;
      e.preventDefault();
      const step = Number(f.dataset.step) / (e.shiftKey ? 5 : 1);
      const v = Number(f.value) + (e.deltaY < 0 ? step : -step);
      f.value = String(+(f.type === "range" ? Math.min(Number(f.max), Math.max(Number(f.min), v)) : f.dataset.act === "pic-scale" ? Math.max(step, v) : v).toFixed(2));
      this.picField(f);
    }, { passive: false });
    this.corner.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === "Escape") && e.target instanceof HTMLInputElement) e.target.blur();
    });
    host.viewport.canvas.parentElement!.appendChild(this.corner);
    const st = pictures.get(planeKey(frame));
    if (st) this.pic = { tex: st.tex, mat: this.picMat(st.tex, st.opacity), c: this.local(st.center), ang: Math.atan2(st.u.dot(frame.y), st.u.dot(frame.x)), w: st.w, h: st.h, thumb: thumbOf(st.tex), w0: st.w0, turned: st.turned };
    this.renderCorner();
  }

  /** A menu field changed: the picture follows. */
  private picField(f: HTMLInputElement): void {
    const p = this.pic, v = Number(f.value);
    if (!p || f.value === "" || !Number.isFinite(v)) return;
    if (f.dataset.act === "pic-scale" && v > 0) this.placePicture((p.w0 * v) / 100 / p.w);
    else if (f.dataset.act === "pic-rotate") this.placePicture(1, null, (v * Math.PI) / 180 - p.turned);
    else if (f.dataset.act === "pic-opacity") {
      p.mat.opacity = v / 100;
      this.storePicture();
    } else return;
    this.update();
  }

  /** The menu's fields show the picture as it is (e.g. after a Match) — the one being typed in stays as typed. */
  private syncPicMenu(): void {
    const p = this.pic;
    if (!p) return;
    const deg = (((p.turned * 180) / Math.PI + 540) % 360) - 180;
    const vals: Record<string, string> = { "pic-scale": num((p.w / p.w0) * 100), "pic-rotate": num(Math.abs(deg) < 1e-9 ? 0 : deg), "pic-opacity": String(Math.round(p.mat.opacity * 100)) };
    for (const f of this.corner.querySelectorAll<HTMLInputElement>(".pic-menu input")) {
      if (f !== document.activeElement && f.value !== vals[f.dataset.act!]) f.value = vals[f.dataset.act!];
      if (f.dataset.act === "pic-opacity") f.nextElementSibling!.textContent = `${f.value}%`;
    }
  }

  /** The corner icons; with a picture: a gap, then its thumbnail, its menu shown on hover. */
  private renderCorner(): void {
    this.corner.innerHTML = `<button type="button" data-act="turn" title="Turn the view a quarter (the sketch stays as it is)">${ICONS.turnView}</button><button type="button" data-act="mirror" title="Mirror the selected outlines / paths (M): click a side mark — the copy appears beyond it, touching">${ICONS.mirror}</button><button type="button" data-act="picture" title="Load a picture to trace (shown only while sketching, remembered for this face)">${ICONS.picture}</button>`;
    const p = this.pic;
    if (!p) return;
    const opacity = Math.round(p.mat.opacity * 100);
    const wrap = document.createElement("div");
    wrap.className = `pic-wrap${this.mode === "picture" ? " on" : ""}`;
    wrap.innerHTML = `<button type="button" class="pic-thumb" data-act="pic" title="The picture — click: work on it (drag to move, scale, rotate, opacity, match) · click again: done"></button>
      <div class="pic-menu"><div class="box">
        <label class="row"><span>Scale</span><input type="number" data-act="pic-scale" data-step="5" min="0" step="any" title="Size, % of the size it was loaded at — mouse wheel: ±5 (Shift: ±1)"><em>%</em></label>
        <label class="row"><span>Rotate</span><input type="number" data-act="pic-rotate" data-step="5" step="any" title="Turn, ° (+ = counter-clockwise) — mouse wheel: ±5 (Shift: ±1)"><em>°</em></label>
        <label class="row"><span>Opacity</span><input type="range" data-act="pic-opacity" data-step="5" min="5" max="100" step="1" value="${opacity}" title="How solid the picture is: 100% hides what is behind it — mouse wheel: ±5 (Shift: ±1)"><output>${opacity}%</output></label>
        <div class="row"><button type="button" class="btn" data-act="pic-scan" title="Scan: drag over the picture (or click 2 corners) — its dark areas become outlines (faces), or its drawn lines paths">Scan…</button><button type="button" class="btn" data-act="pic-remove">Remove picture</button></div>
      </div></div>`;
    wrap.querySelector(".pic-thumb")!.appendChild(p.thumb);
    this.corner.appendChild(wrap);
    this.syncPicMenu();
  }

  // ------------------------------------------------------------ view, picture

  /** Turn the view a quarter about the plane's normal (e.g. when the sketch opened sideways). */
  private turnView(): void {
    const vp = this.host.viewport, s = vp.cameraState();
    s.up.applyAxisAngle(s.target.clone().sub(s.position).normalize(), -Math.PI / 2);
    vp.restoreCamera(s);
  }

  private picMat(tex: THREE.Texture, opacity = 0.55): THREE.MeshBasicMaterial {
    return new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity, side: THREE.DoubleSide, depthTest: false, depthWrite: false });
  }

  /** Load a picture to trace (replacing one): centred in the view, most of its height. */
  private async loadPicture(): Promise<void> {
    const file = await window.yddd.openFile({ title: "Picture to trace", filters: [{ name: "Pictures", extensions: Object.keys(PICTURE_TYPES) }], binary: true });
    if (!file) return;
    try {
      await this.pictureFromBytes(file.data as Uint8Array<ArrayBuffer>, file.path.split(".").pop()!.toLowerCase());
      this.host.toast("Picture loaded — drag it to move, type a % + Enter to scale, or click 2 points on it and then where they belong on the model");
    } catch (e) {
      this.host.toast(`Couldn't read the picture "${file.path}"${e instanceof Error && e.message ? ` (${e.message})` : ""}`, "error");
    }
  }

  /** A picture file's bytes (`ext`: its type) as the picture. */
  async pictureFromBytes(data: Uint8Array<ArrayBuffer>, ext: string): Promise<void> {
    const url = URL.createObjectURL(new Blob([data], { type: PICTURE_TYPES[ext] ?? "image/png" }));
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      this.setPicture(img);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /** Show `img` as the picture (replacing one): centred in the view, upright on screen, 70% of its height. */
  setPicture(img: HTMLImageElement | HTMLCanvasElement): void {
    const tex = new THREE.Texture(img);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    const vp = this.host.viewport, s = vp.cameraState();
    const h = vp.worldPerPixel(s.target) * vp.canvas.clientHeight * 0.7, aspect = img.width / Math.max(1, img.height);
    this.removePicture();
    const up = this.local(s.target.clone().add(s.up)), c = this.local(s.target);
    this.pic = { tex, mat: this.picMat(tex), c, ang: Math.atan2(up[1] - c[1], up[0] - c[0]) - Math.PI / 2, w: h * aspect, h, thumb: thumbOf(tex), w0: h * aspect, turned: 0 };
    this.storePicture();
    this.renderCorner();
    this.setMode("picture");
  }

  private storePicture(): void {
    const p = this.pic;
    if (!p) return;
    const u = this.frame.x.clone().multiplyScalar(Math.cos(p.ang)).addScaledVector(this.frame.y, Math.sin(p.ang));
    pictures.set(planeKey(this.frame), { tex: p.tex, opacity: p.mat.opacity, w0: p.w0, turned: p.turned, w: p.w, h: p.h, center: this.world(p.c), u });
  }

  /** The picture's corners (in the plane). */
  private picCorners(): P[] {
    const p = this.pic!, cs = Math.cos(p.ang), sn = Math.sin(p.ang);
    return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as P[]).map(([i, j]) => {
      const x = (i * p.w) / 2, y = (j * p.h) / 2;
      return add(p.c, [x * cs - y * sn, x * sn + y * cs]);
    });
  }

  /** Where the picture's handles are: its bottom-right corner (scale), a little past it (rotate). */
  private picGripPos(kind: "scale" | "rotate"): P {
    const p = this.pic!, k = this.picCorners()[1];
    if (kind === "scale") return k;
    return add(k, mul(norm(sub(k, p.c)), 40 * this.host.viewport.worldPerPixel(this.world(k))));
  }

  /** The picture's handle under the cursor. */
  private picGripAt(e: PointerEvent): "scale" | "rotate" | null {
    if (!this.pic || this.picPts.length) return null;
    const vp = this.host.viewport;
    for (const kind of ["scale", "rotate"] as const) {
      const s = vp.toScreen(this.world(this.picGripPos(kind)));
      if (Math.hypot(s.x - e.clientX, s.y - e.clientY) <= HANDLE_PX) return kind;
    }
    return null;
  }

  /** Dragging a picture handle: scale (by the cursor's distance from the centre) or rotate (by its turn about it) — smoothly, no steps. */
  private picGripTo(e: PointerEvent): void {
    const p = this.pic!, g = this.picGrip.drag!, q = this.planeAt(e);
    if (!q) return;
    if (g.kind === "scale") {
      const pct = ((g.w * dist(q, p.c)) / Math.max(dist(g.at, p.c), 1e-9) / p.w0) * 100;
      if (pct > 0.5) this.placePicture((p.w0 * pct) / 100 / p.w);
    } else {
      const ang = g.turned + Math.atan2(q[1] - p.c[1], q[0] - p.c[0]) - Math.atan2(g.at[1] - p.c[1], g.at[0] - p.c[0]);
      this.placePicture(1, null, ang - p.turned);
    }
    this.update();
  }

  /** Is q on the picture? */
  private onPicture(q: P): boolean {
    const p = this.pic;
    if (!p) return false;
    const d = sub(q, p.c), cs = Math.cos(p.ang), sn = Math.sin(p.ang);
    return Math.abs(d[0] * cs + d[1] * sn) <= p.w / 2 && Math.abs(-d[0] * sn + d[1] * cs) <= p.h / 2;
  }

  /** Scan: the area from two corners (too small: none) — scanned at once. */
  private setScanArea(a: P, b: P): void {
    const px = this.host.viewport.worldPerPixel(this.world(a));
    if (Math.abs(a[0] - b[0]) < 3 * px || Math.abs(a[1] - b[1]) < 3 * px) return this.update();
    this.scanArea = [[Math.min(a[0], b[0]), Math.min(a[1], b[1])], [Math.max(a[0], b[0]), Math.max(a[1], b[1])]];
    this.runScan();
  }

  /**
   * Scan the area: the picture's grey values on a grid over it (its own pixels, or coarser for a big area: at most
   * 800 across), turned into outlines / paths (see scanGrid) — lines, or with Smooth one smooth curve each.
   */
  private runScan(): void {
    const p = this.pic, ar = this.scanArea, o = SketchTool.scanOpts;
    if (!p || !ar) {
      this.scanFound = null;
      return this.update();
    }
    const g = greyOf(p.tex), [[x0, y0], [x1, y1]] = ar;
    const cell = Math.max(p.w / g.w, Math.max(x1 - x0, y1 - y0) / 800);
    const w = Math.max(2, Math.round((x1 - x0) / cell)), h = Math.max(2, Math.round((y1 - y0) / cell));
    const cw = (x1 - x0) / w, ch = (y1 - y0) / h, cs = Math.cos(p.ang), sn = Math.sin(p.ang);
    const grey = new Float32Array(w * h);
    const at = (x: number, y: number) => (x < 0 || y < 0 || x >= g.w || y >= g.h ? 1 : g.g[y * g.w + x]);
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        // (the cell's centre on the picture: its pixel, between the 4 nearest)
        const dx = x0 + (i + 0.5) * cw - p.c[0], dy = y0 + (j + 0.5) * ch - p.c[1];
        const u = ((dx * cs + dy * sn) / p.w + 0.5) * g.w - 0.5, v = (0.5 - (-dx * sn + dy * cs) / p.h) * g.h - 0.5;
        const iu = Math.floor(u), iv = Math.floor(v), fu = u - iu, fv = v - iv;
        grey[j * w + i] = (at(iu, iv) * (1 - fu) + at(iu + 1, iv) * fu) * (1 - fv) + (at(iu, iv + 1) * (1 - fu) + at(iu + 1, iv + 1) * fu) * fv;
      }
    }
    const r = scanGrid(grey, w, h, o, o.smooth ? 1.2 : 0.8);
    const toP = ([gx, gy]: GP): P => [x0 + gx * cw, y0 + gy * ch];
    const loopOf = (q: P[]): Loop => ({ kind: "path", segs: o.smooth ? smoothLoop(q) : q.map((a, i) => ({ kind: "line", a, b: q[(i + 1) % q.length] }) as Seg) });
    const openOf = (q: P[]): Seg[] => (o.smooth ? smoothRun(q, false) : q.slice(1).map((b, i) => ({ kind: "line", a: q[i], b }) as Seg));
    this.scanFound = { loops: r.loops.map((l) => loopOf(l.map(toP))), opens: r.paths.map((l) => openOf(l.map(toP))), level: r.level };
    this.update();
  }

  /** Scan: what was found goes into the sketch (one undo step); then another area. */
  private scanAdd(): void {
    const f = this.scanFound;
    if (!f || (!f.loops.length && !f.opens.length)) return this.host.hint(this.scanArea ? "Scan: nothing found — try Dark below, Even out lighting or smaller specks" : "Scan: drag over the picture first (or click 2 corners)");
    this.pushUndo(JSON.stringify(this.state()));
    this.loops = [...this.loops, ...f.loops];
    this.opens = [...this.opens, ...f.opens];
    this.version++;
    this.scanArea = this.scanFound = null;
    const n = f.loops.length, m = f.opens.length;
    this.host.toast(`Scan: added ${[n ? `${n} outline${n > 1 ? "s" : ""}` : "", m ? `${m} path${m > 1 ? "s" : ""}` : ""].filter(Boolean).join(" and ")}`);
    this.update();
  }

  /** Drop the picture (and forget it for this plane). */
  private removePicture(): void {
    if (!this.pic) return;
    this.pic.mat.dispose();
    this.pic.tex.dispose();
    this.pic = null;
    this.picPts = [];
    pictures.delete(planeKey(this.frame));
    this.renderCorner();
  }

  /** Scale the picture by k about q (default: its centre), turn it by `rot` and move it so q lands on `to`. */
  private placePicture(k: number, q: P | null = null, rot = 0, to: P | null = null): void {
    const p = this.pic!, a = q ?? p.c, d = mul(sub(p.c, a), k), cs = Math.cos(rot), sn = Math.sin(rot);
    p.c = add(to ?? a, [d[0] * cs - d[1] * sn, d[0] * sn + d[1] * cs]);
    p.w *= k;
    p.h *= k;
    p.ang += rot;
    p.turned += rot;
    this.storePicture();
  }

  /** Picture mode: a click — the next Match point (2 on the picture, then 2 on the model: they're matched up). */
  private picClick(e: PointerEvent): void {
    const n = this.picPts.length, p = n < 2 ? this.planeAt(e) : this.pointAt(e);
    if (!p) return;
    if (n % 2 === 1 && same(p, this.picPts[n - 1])) return this.host.hint("Sketch: the two points must differ");
    this.picPts.push(p);
    if (this.picPts.length < 4) return this.update();
    const [a1, a2, b1, b2] = this.picPts, da = sub(a2, a1), db = sub(b2, b1);
    this.picPts = [];
    this.placePicture(len(db) / len(da), a1, Math.atan2(db[1], db[0]) - Math.atan2(da[1], da[0]), b1);
    this.host.viewport.showSnapMarker(null);
    this.host.toast(`Picture matched — scaled ${num((len(db) / len(da)) * 100)}%`);
    this.update();
  }

  /**
   * Existing outlines / paths (in 3D, on the sketch's plane) to edit: they start out in the sketch
   * (not an undo step — Cancel leaves the originals as they were).
   */
  load(loops: SketchLoop[], opens: SketchSeg[][], own?: number): this {
    const n0 = this.loops.length, m0 = this.opens.length;
    const p2 = (p: V3): P => this.local(new THREE.Vector3(...p));
    const seg = (g: SketchSeg): Seg => {
      if (g.kind === "line") return { kind: "line", a: p2(g.a), b: p2(g.b) };
      if (g.kind === "arc") return { kind: "arc", a: p2(g.a), m: p2(g.m), b: p2(g.b) };
      const pts = g.pts.map(p2);
      return withCtrl({ kind: "spline", a: pts[0], b: pts[pts.length - 1], pts, w: g.w });
    };
    for (const l of loops) this.loops.push(l.kind === "circle" ? { kind: "circle", c: p2(l.c), r: l.r } : { kind: "path", segs: l.segs.map(seg) });
    for (const segs of opens) this.opens.push(segs.map(seg));
    if (own !== undefined) this.cameIn.set(own, [...this.loops.slice(n0).map(loopKey), ...this.opens.slice(m0).map(openKey)]);
    this.version++;
    return this;
  }

  /** Each object taken in (see taken): its outlines / paths as they came in (loopKey / openKey) — to give it back unchanged. */
  private cameIn = new Map<number, string[]>();

  /**
   * An object taken in, handed back to the model (hidden or locked in the Bodies panel meanwhile): its outlines / paths
   * out of the sketch (one undo step) — Exit Sketch leaves the object as it is. false: some of them were changed here
   * (moved, joined, deleted...): now part of the drawing — nothing done.
   */
  giveBack(id: number): boolean {
    const keys = this.cameIn.get(id);
    if (!keys || !this.taken.includes(id)) return false;
    const lk = this.loops.map(loopKey), ok = this.opens.map(openKey), dropL = new Set<number>(), dropO = new Set<number>();
    for (const k of keys) {
      const i = lk.findIndex((x, j) => x === k && !dropL.has(j));
      if (i >= 0) {
        dropL.add(i);
        continue;
      }
      const j = ok.findIndex((x, n) => x === k && !dropO.has(n));
      if (j < 0) return false;
      dropO.add(j);
    }
    if (this.first || this.arcEnd || this.anchor) this.endLines();
    this.pushUndo(JSON.stringify(this.state()));
    this.loops = this.loops.filter((_, i) => !dropL.has(i));
    this.opens = this.opens.filter((_, i) => !dropO.has(i));
    this.taken = this.taken.filter((x) => x !== id);
    this.host.sketchTakenChanged?.(this.taken);
    this.selected = [];
    this.version++;
    this.update();
    return true;
  }

  /** The model's face objects / paths in the sketch to edit (K on them, or dragged in from the Bodies panel): Exit Sketch replaces them. */
  taken: number[] = [];

  /** Whether a shape lies in the sketch's plane (each edge's points). */
  onPlane(shape: Shape | Wire): boolean {
    const z = this.frame.z, o = this.frame.origin;
    // (natively: from the body's twin's facts where they decide it — sketchNative.ts)
    const nat = nativeOnPlane(shape, o.toArray() as V3, z.toArray() as V3);
    if (nat !== undefined) return nat;
    return shape.edges.every((e) => [0, 0.25, 0.5, 0.75, 1].every((t) => {
      const p = new THREE.Vector3(...(e.pointAt(t).toTuple() as V3));
      return Math.abs(p.sub(o).dot(z)) < 1e-6 * Math.max(1, p.length());
    }));
  }

  /** An object's outlines / paths brought in to edit (one undo step): `id` joins the taken ones. */
  takeIn(id: number, loops: SketchLoop[], opens: SketchSeg[][]): void {
    if (this.first || this.arcEnd || this.anchor) this.endLines();
    this.pushUndo(JSON.stringify(this.state()));
    const n0 = this.loops.length, m0 = this.opens.length;
    this.load(loops, opens, id);
    this.taken = [...this.taken, id];
    this.host.sketchTakenChanged?.(this.taken);
    this.setMode("select");
    this.selected = [...this.loops.slice(n0).map((_, k) => ({ kind: "loop" as const, i: n0 + k })), ...this.opens.slice(m0).map((_, k) => ({ kind: "open" as const, i: m0 + k }))];
    this.update();
  }

  /** The model's guide lines that lie in this sketch's plane (their indices): taken in by loadGuides, given back on Exit Sketch. */
  loadedGuides: number[] = [];

  /** The model's guide lines lying in the sketch's plane come in as its guides (Exit Sketch puts them back — see guides3D). */
  loadGuides(list: readonly { a: V3; b: V3 }[]): this {
    const z = this.frame.z, o = this.frame.origin;
    list.forEach((g, i) => {
      const a = new THREE.Vector3(...g.a), b = new THREE.Vector3(...g.b), tol = 1e-6 * Math.max(1, a.length(), b.length());
      if (Math.abs(a.clone().sub(o).dot(z)) > tol || Math.abs(b.clone().sub(o).dot(z)) > tol || a.distanceTo(b) < 1e-9) return;
      const pa = this.local(a), pb = this.local(b);
      this.guides.push({ a: pa, d: norm(sub(pb, pa)) });
      this.loadedGuides.push(i);
    });
    if (this.loadedGuides.length) this.version++;
    return this;
  }

  /** The sketch's guide lines in 3D for the model: long lines through the point nearest its centre; n: across, in the plane (Cut's plane). */
  private guides3D(): { a: V3; b: V3; n: V3 }[] {
    const c = this.local(this.center), reach = Math.max(50, 6 * (this.viewRadius || 20));
    return this.guides.map((g) => {
      const t = (c[0] - g.a[0]) * g.d[0] + (c[1] - g.a[1]) * g.d[1], at = add(g.a, mul(g.d, t));
      const n = this.frame.x.clone().multiplyScalar(-g.d[1]).add(this.frame.y.clone().multiplyScalar(g.d[0])).normalize();
      return { a: this.world(add(at, mul(g.d, -reach))).toArray() as V3, b: this.world(add(at, mul(g.d, reach))).toArray() as V3, n: n.toArray() as V3 };
    });
  }

  /** How much around the centre the view shows at the start (a face's size, with a margin); 0: every body. */
  viewRadius = 0;

  start(): this {
    const vp = this.host.viewport;
    this.saved = { camera: vp.cameraState(), xray: vp.xray };
    vp.lookAtPlane(this.center, this.frame.z, this.frame.y, this.viewRadius, this.viewRadius > 0);
    vp.viewLocked = true;
    vp.setZAxisVisible(false);
    if (!vp.xray) vp.setXray(true);
    vp.setDimmed(true); // (the model faded back: only the sketch is worked on here)
    // (the bar on the top toolbar from here to dispose — not from the constructor: a tool made but never started left one)
    const top = document.getElementById("toolbar");
    if (top) {
      top.style.minHeight = `${top.offsetHeight}px`;
      top.appendChild(this.bar);
    }
    document.body.classList.add("sketching");
    SketchTool.sizesOn = localStorage.getItem("yddd.sketchSizes") === "1"; // (as last left — another window may have changed it)
    this.sizeBox.hidden = !SketchTool.sizesOn;
    vp.canvas.parentElement?.appendChild(this.sizeBox);
    // Each frame: the size labels kept on their points; the view zoomed / panned (the mouse wheel draws nothing itself)
    // with screen-sized handles up — the move / scale gizmo, the picture's, Fillet's, a Curve's points: drawn again
    let viewWas = "";
    const follow = () => {
      this.placeSizes();
      const c = vp.camera, view = c.matrixWorld.elements.concat(c.projectionMatrix.elements).join();
      if (view !== viewWas) {
        const first = !viewWas;
        viewWas = view;
        if (!first && (this.moving || this.scaling || this.mode === "picture" || this.mode === "round" || this.splineHandles().length)) this.update();
      }
      this.sizeRaf = requestAnimationFrame(follow);
    };
    this.sizeRaf = requestAnimationFrame(follow);
    this.update();
    return this;
  }

  dispose(): void {
    this.gone = true;
    const vp = this.host.viewport;
    vp.viewLocked = false;
    vp.setZAxisVisible(true);
    vp.setInset(false);
    vp.setDimmed(false);
    if (this.saved) {
      vp.restoreCamera(this.saved.camera);
      if (vp.xray !== this.saved.xray) vp.setXray(this.saved.xray);
    }
    vp.showSnapMarker(null);
    vp.setOverlay([]);
    this.host.hud(null);
    this.panel.remove();
    this.bar.remove();
    this.boxSel?.el?.remove();
    cancelAnimationFrame(this.sizeRaf);
    this.sizeBox.remove();
    document.body.classList.remove("sketching");
    const top = document.getElementById("toolbar");
    if (top) top.style.minHeight = "";
    this.corner.remove();
    this.pic?.mat.dispose(); // (the texture stays, remembered for this plane)
    for (const m of [...Object.values(this.mats), ...this.gizmoMats.values()]) m.dispose();
  }

  // ------------------------------------------------------------ geometry helpers

  private world(p: P): THREE.Vector3 {
    return this.frame.origin.clone().addScaledVector(this.frame.x, p[0]).addScaledVector(this.frame.y, p[1]);
  }

  private local(w: THREE.Vector3): P {
    const d = w.clone().sub(this.frame.origin);
    return [d.dot(this.frame.x), d.dot(this.frame.y)];
  }

  private v3(p: P): V3 {
    return this.world(p).toArray() as V3;
  }

  /** The end of the outline being drawn. */
  private get cur(): P | null {
    if (this.thru.length) return this.thru[this.thru.length - 1];
    return this.path.length ? this.path[this.path.length - 1].b : this.first;
  }

  /** The sketch's own snap points: ends of lines / arcs, their middles, circle centres. */
  private ownPoints(): { p: P; kind: "vertex" | "midpoint" | "center" }[] {
    const pts: { p: P; kind: "vertex" | "midpoint" | "center" }[] = [];
    const seg = (g: Seg) => {
      pts.push({ p: g.a, kind: "vertex" }, { p: g.b, kind: "vertex" });
      pts.push({ p: segMid(g), kind: "midpoint" });
      // (an arc: its circle's centre too — a capsule / belt's two ends, a rounded corner)
      const k = g.kind === "arc" ? arcGeom(g) : null;
      if (k) pts.push({ p: k.c, kind: "center" });
    };
    for (const l of this.loops) {
      if (l.kind === "circle") pts.push({ p: l.c, kind: "center" });
      else l.segs.forEach(seg);
    }
    this.opens.flat().forEach(seg);
    this.path.forEach(seg);
    for (const p of [this.first, this.arcEnd, this.anchor]) if (p) pts.push({ p, kind: "vertex" });
    for (const p of this.crossingPoints()) pts.push({ p, kind: "vertex" });
    return pts;
  }

  /** Where a line from `from` just touches one of the sketch's circles / arcs (two per circle it's outside of; on an arc: those on it). */
  private tangentPoints(from: P): P[] {
    const out: P[] = [];
    const curves: { c: P; r: number; k?: Extract<Curve, { kind: "arc" }> }[] = [];
    for (const l of this.loops) {
      if (l.kind === "circle") curves.push({ c: l.c, r: l.r });
      else for (const g of l.segs) if (g.kind === "arc") { const k = arcGeom(g); if (k) curves.push({ c: k.c, r: k.r, k: { kind: "arc", ...k } }); }
    }
    for (const o of [...this.opens, this.path]) for (const g of o) if (g.kind === "arc") { const k = arcGeom(g); if (k) curves.push({ c: k.c, r: k.r, k: { kind: "arc", ...k } }); }
    for (const { c, r, k } of curves) {
      const d = dist(from, c);
      if (d <= r * (1 + 1e-9)) continue;
      const base = Math.atan2(from[1] - c[1], from[0] - c[0]), alpha = Math.acos(r / d);
      for (const a of [base + alpha, base - alpha]) {
        const p: P = [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)];
        if (!k || onArc(k, p)) out.push(p);
      }
    }
    return out;
  }

  /** Where guide lines cross the sketch's lines / arcs / circles, each other and its X / Y axes (in crossingPoints too). */
  private guideCrossings(): P[] {
    if (this.guideCrossCache?.version !== this.version) {
      const cs = curvesOf(this.loops, [...this.opens.flat(), ...this.path]), gs = this.guides.map((g): Curve => ({ kind: "line", a: add(g.a, mul(g.d, -GUIDE_REACH)), b: add(g.a, mul(g.d, GUIDE_REACH)) })), pts: P[] = [];
      // (and the sketch's own X / Y axes, through its origin)
      const axes: Curve[] = [{ kind: "line", a: [-GUIDE_REACH, 0], b: [GUIDE_REACH, 0] }, { kind: "line", a: [0, -GUIDE_REACH], b: [0, GUIDE_REACH] }];
      gs.forEach((g, i) => {
        for (const c of [...cs, ...axes]) pts.push(...crossings(g, c));
        for (let j = i + 1; j < gs.length; j++) pts.push(...crossings(g, gs[j]));
      });
      this.guideCrossCache = { version: this.version, pts };
    }
    return this.guideCrossCache.pts;
  }
  private guideCrossCache: { version: number; pts: P[] } | null = null;

  /** Where the sketch's lines / arcs / circles (and guide lines) cross each other. */
  private crossingPoints(): P[] {
    if (this.crossCache?.version !== this.version) {
      const cs = [...curvesOf(this.loops, [...this.opens.flat(), ...this.path]), ...this.guides.map((g): Curve => ({ kind: "line", a: add(g.a, mul(g.d, -GUIDE_REACH)), b: add(g.a, mul(g.d, GUIDE_REACH)) }))], pts: P[] = [];
      for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) pts.push(...crossings(cs[i], cs[j]));
      if (this.guides.length) pts.push(...this.guideCrossings()); // (guides on the axes too)
      this.crossCache = { version: this.version, pts };
    }
    return this.crossCache.pts;
  }

  // ------------------------------------------------------------ pointer

  /**
   * Cursor point in the plane: the sketch's own points, then the model's points, else the plane (grid when snapping).
   * Free as the Snap setting says (Settings → Snap: Auto — with Ctrl; Hold Ctrl — without it): no points, grid or lining
   * up — but the outline's start still catches, so it can always be closed; the level / upright lock stays (Auto: Ctrl frees it).
   */
  private pointAt(e: PointerEvent): P | null {
    const vp = this.host.viewport;
    this.lock = -1;
    this.touching = false;
    this.aligned = [];
    const free = (this.free = !vp.snapping(e));
    let best: { p: P; kind: "vertex" | "midpoint" | "center" | "tangent"; score: number } | null = null;
    for (const { p, kind } of free ? (this.first ? [{ p: this.first, kind: "vertex" as const }] : []) : this.ownPoints()) {
      const s = vp.toScreen(this.world(p));
      const d = Math.hypot(s.x - e.clientX, s.y - e.clientY);
      const score = d + (kind === "vertex" ? 0 : 4); // ends before middles / centres
      if (d <= SNAP_PX && (!best || score < best.score)) best = { p, kind, score };
    }
    // Where guide lines cross things — like the level lock, with snapping off too (Auto: Ctrl frees it)
    const helpers = !(vp.autoSnap && e.ctrlKey);
    if (free && helpers && this.guides.length)
      for (const p of this.guideCrossings()) {
        const s = vp.toScreen(this.world(p)), d = Math.hypot(s.x - e.clientX, s.y - e.clientY);
        if (d <= SNAP_PX && (!best || d < best.score)) best = { p, kind: "vertex", score: d };
      }
    // A line's end where it just touches a circle / arc (tangent) — like the level lock, with snapping off too (Auto: Ctrl frees it)
    if (this.mode === "line" && this.cur && !(vp.autoSnap && e.ctrlKey))
      for (const p of this.tangentPoints(this.cur)) {
        const s = vp.toScreen(this.world(p)), d = Math.hypot(s.x - e.clientX, s.y - e.clientY), score = d + 2;
        if (d <= SNAP_PX && (!best || score < best.score)) best = { p, kind: "tangent", score };
      }
    if (best) {
      this.touching = best.kind === "tangent";
      vp.showSnapMarker({ point: this.world(best.p), kind: best.kind });
      return best.p;
    }
    const sp = free ? null : vp.snapPoint(e.clientX, e.clientY);
    // (a point on an axis line / guide: only if it's in the sketch's plane — a sketch on the ground, on the axes;
    // one on a raised face isn't, the axes below it)
    const inPlane = (w: THREE.Vector3) => Math.abs(w.clone().sub(this.frame.origin).dot(this.frame.z)) < 1e-6;
    const q = vp.ray(e.clientX, e.clientY).intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(this.frame.z, this.frame.origin), new THREE.Vector3());
    if (sp && (sp.kind !== "axis" || inPlane(sp.point))) {
      let p = this.local(sp.point);
      // Locked level / upright (or straight on) from the line's start: where that line crosses the axis / guide line,
      // not its nearest point to the cursor (a little off level)
      if (sp.kind === "axis" && sp.dir && Math.abs(sp.dir.dot(this.frame.z)) < 1e-6 && q && this.cur && this.locks(e)) {
        const from = this.cur;
        this.levelLock(this.local(q), from);
        if (this.lock >= 0) {
          const u: P = this.lock === 0 ? [1, 0] : this.lock === 1 ? [0, 1] : this.lockDir;
          const v = sub(this.local(sp.point.clone().add(sp.dir)), p), den = cross(u, v);
          const x = Math.abs(den) > 1e-9 ? add(from, mul(u, cross(sub(p, from), v) / den)) : null;
          const s = x && vp.toScreen(this.world(x));
          if (s && Math.hypot(s.x - e.clientX, s.y - e.clientY) <= 2 * SNAP_PX) p = x!;
          else this.lock = -1; // (along the axis, or crossing it far off: the axis point as it was)
        }
      }
      vp.showSnapMarker({ point: this.world(p), kind: sp.kind });
      return p;
    }
    vp.showSnapMarker(null);
    if (!q) return null;
    let p = this.local(q);
    const step = this.host.snapStep(e);
    if (step > 0) p = [Math.round(p[0] / step) * step, Math.round(p[1] / step) * step];
    const from = this.cur;
    if (from && this.locks(e)) p = this.levelLock(p, from);
    // (snapping off: still caught onto a guide line — Auto snap's Ctrl frees it)
    if (free) return vp.autoSnap && e.ctrlKey ? p : this.onGuide(p, from, vp.worldPerPixel(this.world(p)));
    // Lined up with a sketch point — same X or same Y in the plane: onto that line (e.g. an arc's end
    // straight above the line it bends on from: a half circle).
    const tol = ALIGN_PX * vp.worldPerPixel(this.world(p));
    for (const k of [0, 1] as const) {
      if (this.lock === 2 || (this.lock === 0 && k === 1) || (this.lock === 1 && k === 0)) continue; // already level / upright / straight on
      let ref: P | null = null;
      for (const { p: q } of this.ownPoints()) if (Math.abs(q[k] - p[k]) < tol && (!ref || Math.abs(q[k] - p[k]) < Math.abs(ref[k] - p[k]))) ref = q;
      if (!ref) continue;
      p = k === 0 ? [ref[0], p[1]] : [p[0], ref[1]];
      this.aligned.push({ ref, k });
    }
    return this.onGuide(p, from, vp.worldPerPixel(this.world(p)));
  }

  /**
   * Lines — and an arc's end, picked after its start — lock horizontal / vertical (in the plane) near those directions:
   * with snapping off too (Hold Ctrl: no Ctrl needed); with Auto snap, Ctrl frees it.
   */
  private locks(e: PointerEvent): boolean {
    return !(this.host.viewport.autoSnap && e.ctrlKey) && (this.mode === "line" || (this.mode === "arc" && !this.path.length && !this.arcEnd));
  }

  /** `p` locked from `from` (see locks): level / upright / straight on (`lock`, `lockDir` set), or as it was. */
  private levelLock(p: P, from: P): P {
    this.lock = -1;
    const d = sub(p, from), l = len(d);
    // Straight on: a line drawn on from a line, near its direction — the same direction exactly (past a circle it
    // just touches, on past a corner); nearer that than level / upright
    const last = this.mode === "line" && !this.thru.length ? this.path[this.path.length - 1] : undefined;
    let u = last?.kind === "line" && same(last.b, from) ? mul(sub(last.b, last.a), 1 / len(sub(last.b, last.a))) : null;
    if (u && Math.min(Math.abs(u[0]), Math.abs(u[1])) < 1e-9) u = null; // (a level / upright line: those locks go straight on already)
    const off = u && l > 1e-9 && dot(d, u) > 0 ? Math.abs(cross(u, d)) / l : Infinity;
    if (off < LOCK_SIN && off <= Math.min(Math.abs(d[1]), Math.abs(d[0])) / l) {
      p = add(from, mul(u!, dot(d, u!)));
      this.lock = 2;
      this.lockDir = u!;
    } else if (l > 1e-9 && Math.abs(d[1]) / l < LOCK_SIN) {
      p = [p[0], from[1]];
      this.lock = 0;
    } else if (l > 1e-9 && Math.abs(d[0]) / l < LOCK_SIN) {
      p = [from[0], p[1]];
      this.lock = 1;
    }
    return p;
  }

  /** The sketch's X / Y axes (through its origin) and the world X / Y / Z lines lying in its plane — caught like guide lines. */
  private axisLines(): Guide[] {
    const out: Guide[] = [{ a: [0, 0], d: [1, 0] }, { a: [0, 0], d: [0, 1] }];
    const o = new THREE.Vector3(), z = this.frame.z;
    if (Math.abs(o.clone().sub(this.frame.origin).dot(z)) < 1e-6)
      for (let k = 0; k < 3; k++) {
        const dir = new THREE.Vector3().setComponent(k, 1);
        if (Math.abs(dir.dot(z)) > 1e-6) continue;
        const a = this.local(o), d = sub(this.local(dir), a);
        if (out.some((g) => Math.abs(cross(g.d, d)) < 1e-9 && Math.abs(cross(g.d, sub(a, g.a))) < 1e-9)) continue; // (the same line)
        out.push({ a, d });
      }
    return out;
  }

  /**
   * `p` caught onto a guide line within a few px (locked level / upright from `from`: where that line meets the guide —
   * the axes too: e.g. a level line's end exactly on the Y axis).
   */
  private onGuide(p: P, from: P | null, wpp: number): P {
    let best: { q: P; d: number } | null = null;
    for (const g of from && this.lock >= 0 ? [...this.guides, ...this.axisLines()] : this.guides) {
      const off = cross(g.d, sub(p, g.a)), d = Math.abs(off);
      if (d > SNAP_PX * wpp || (best && d >= best.d)) continue;
      let q: P = sub(p, mul([-g.d[1], g.d[0]], off));
      if (from && this.lock >= 0) {
        // (along the locked direction from `from` to the guide)
        const u: P = this.lock === 0 ? [1, 0] : this.lock === 1 ? [0, 1] : this.lockDir, den = cross(g.d, u);
        if (Math.abs(den) < 1e-9) continue;
        q = add(from, mul(u, -cross(g.d, sub(from, g.a)) / den));
      }
      best = { q, d };
    }
    return best ? best.q : p;
  }

  move(e: PointerEvent): void {
    this.last = e;
    if (this.slash) return this.dragSlash(e);
    if (this.boxSel) return this.dragBox(e);
    if (this.mode === "scan") {
      const q = this.planeAt(e), dr = this.scanDrag;
      this.cursor = q;
      if (dr && q) {
        dr.to = q;
        if (Math.hypot(e.clientX - dr.x, e.clientY - dr.y) >= DRAG_PX) dr.moved = true;
      }
      return this.update();
    }
    if (this.mode === "picture") {
      if (this.picGrip.drag) return this.picGripTo(e);
      const grip = this.picGripAt(e);
      if (grip !== this.picGrip.hover) this.picGrip.hover = grip;
      if (grip) {
        this.cursor = null;
        this.host.viewport.showSnapMarker(null);
        return this.update();
      }
      const dr = this.picDrag;
      if (dr && this.pic && this.picPts.length < 2 && (dr.moved || Math.hypot(e.clientX - dr.x, e.clientY - dr.y) >= DRAG_PX)) {
        const q = this.planeAt(e);
        if (!q) return;
        dr.moved = true;
        this.pic.c = add(dr.c0, sub(q, dr.at));
        this.cursor = null;
        return this.update();
      }
      this.cursor = this.picPts.length < 2 ? this.planeAt(e) : this.pointAt(e);
      if (this.picPts.length < 2) this.host.viewport.showSnapMarker(null);
      return this.update();
    }
    if (this.mode === "select" && this.mirroring) {
      const h = this.mirrorAt(e);
      if (h !== this.mirroring.hover) {
        this.mirroring.hover = h;
        this.showMirror(h);
        this.update();
      }
      return;
    }
    if (this.mode === "select") {
      const mv = this.moving;
      if (mv) {
        if (!mv.handle) {
          const h = this.moveHandleAt(e);
          if (h !== mv.hover) {
            mv.hover = h;
            this.update();
          }
          return;
        }
        const q = this.planeAt(e);
        if (!q) return;
        // An arrow: along its axis only; the square: free. In grid steps when snapping.
        let d = sub(q, mv.grab!);
        if (mv.handle === "x") d = [d[0], 0];
        else if (mv.handle === "y") d = [0, d[1]];
        d = add(mv.d0, d);
        const step = this.host.snapStep(e);
        if (step > 0) d = [Math.round(d[0] / step) * step, Math.round(d[1] / step) * step];
        return this.moveTo(this.catchPoints(d, mv.handle === "x" ? 0 : mv.handle === "y" ? 1 : null, mv.loops, mv.opens, e));
      }
      const sc = this.scaling;
      if (sc) {
        if (!sc.handle) {
          const h = this.handleAt(e);
          if (h !== sc.hover) {
            sc.hover = h;
            this.update();
          }
          return;
        }
        const q = this.planeAt(e), g = sc.grab!;
        if (!q) return;
        if (sc.handle === "e0" || sc.handle === "e1") {
          // A path end: lengthened by how far the cursor has gone along the way it heads out (Shift: both ends alike); in grid steps when snapping
          const k = sc.handle === "e0" ? 0 : 1, step = this.host.snapStep(e);
          let v = sc.eGrab[k] + dot(sub(q, g), sc.eDir!);
          if (step > 0) v = Math.round(v / step) * step;
          sc.e = e.shiftKey ? [v, v] : k ? [sc.eGrab[0], v] : [v, sc.eGrab[1]];
          sc.last = { k, both: e.shiftKey };
          this.reshape();
          return;
        }
        if (sc.handle === "rot") {
          // Rotate: by the cursor's turn about the centre; when snapping, 15° steps
          let deg = ((sc.a0 + Math.atan2(q[1] - sc.c[1], q[0] - sc.c[0]) - Math.atan2(g[1] - sc.c[1], g[0] - sc.c[0])) * 180) / Math.PI;
          deg = ((((deg + 180) % 360) + 360) % 360) - 180;
          if (this.host.snapStep(e) > 0) deg = Math.round(deg / 15) * 15;
          this.turnTo((deg * Math.PI) / 180);
          return;
        }
        // (X / Y: along the gizmo's turned axes)
        const lq = rotP(q, sc.c, -sc.ang), lg = rotP(g, sc.c, -sc.ang);
        const ratio = (k: 0 | 1) => (Math.abs(lg[k] - sc.c[k]) > 1e-9 ? (lq[k] - sc.c[k]) / (lg[k] - sc.c[k]) : 1);
        const f = sc.handle === "xy" ? dist(q, sc.c) / Math.max(dist(g, sc.c), 1e-9) : ratio(sc.handle === "x" ? 0 : 1);
        const snapK = (k: number) => (this.host.snapStep(e) > 0 ? SCALE_STEPS.reduce((b, x) => (Math.abs(x - k) < Math.abs(b - k) ? x : b)) : k);
        let kx = sc.k0[0], ky = sc.k0[1];
        if (sc.handle === "x") kx = snapK(Math.max(0.01, sc.k0[0] * f));
        else if (sc.handle === "y") ky = snapK(Math.max(0.01, sc.k0[1] * f));
        else {
          kx = snapK(Math.max(0.01, sc.k0[0] * f));
          ky = kx * (sc.k0[1] / sc.k0[0]);
        }
        this.scaleTo(kx, ky);
        return;
      }
      if (this.ptDrag) return this.ptDragTo(e);
      if (this.drag) return this.dragTo(e);
      const pt = this.splineHandleAt(e), key = pt && `${pt.item.kind}${pt.item.i}:${pt.seg}:${pt.k}`;
      if (key !== this.ptHover) {
        this.ptHover = key; // (update's panel hint says what to do)
        this.update();
      }
      if (pt) return;
      const h = this.itemAt(e);
      const hg = h ? -1 : this.guideIndexAt(e);
      if (hg !== this.hoverGuide) {
        this.hoverGuide = hg;
        if (sameItem(h, this.hoverItem) || (!h && !this.hoverItem)) return this.update();
      }
      if (sameItem(h, this.hoverItem) || (!h && !this.hoverItem)) return;
      this.hoverItem = h;
      return this.update();
    }
    if (this.mode === "guide") {
      if (this.guideFrom) this.cursor = this.pointAt(e);
      else {
        this.guideHover = this.guideRefAt(e);
        this.cursor = null;
        this.host.viewport.showSnapMarker(null);
      }
      return this.update();
    }
    if (this.mode === "round") {
      if (this.roundGrip.drag) return this.roundGripTo(e);
      this.roundGrip.hover = this.roundGripAt(e);
      this.roundHover = this.roundGrip.hover ? null : this.roundAt(e);
      const q = this.bridge.length === 2 && !this.bridgeFixed ? this.planeAt(e) : null;
      if (q) this.bridgeSide = this.sideOf(q);
      return this.update();
    }
    this.cursor = this.pointAt(e);
    this.update();
  }

  /** The cursor's point in the sketch plane (no snapping). */
  /**
   * Moving the selection (the gizmo, or a drag) with snapping on (Auto snap — Ctrl: free; or Ctrl held): its corners,
   * middles and circle centres catch on the other outlines' / paths' and the origin's within SNAP_PX — along the
   * arrow dragged only (`axis`), as the main view's gizmo. `loops` / `opens`: the sketch before the move. The offset `d`, caught.
   */
  private catchPoints(d: P, axis: 0 | 1 | null, loops: Loop[], opens: Seg[][], e: PointerEvent): P {
    const vp = this.host.viewport;
    if (!vp.snapping(e)) {
      vp.showSnapMarker(null);
      return d;
    }
    type Pt = { p: P; kind: "vertex" | "midpoint" | "center" };
    const ofSegs = (segs: Seg[], out: Pt[]) => segs.forEach((g) => out.push({ p: g.a, kind: "vertex" }, { p: g.b, kind: "vertex" }, { p: segMid(g), kind: "midpoint" }));
    const ofLoop = (l: Loop, out: Pt[]) => (l.kind === "circle" ? out.push({ p: l.c, kind: "center" }) : ofSegs(l.segs, out));
    const sel = (kind: Item["kind"], i: number) => this.selected.some((x) => x.kind === kind && x.i === i);
    const mine: Pt[] = [], others: Pt[] = [{ p: [0, 0], kind: "center" }];
    loops.forEach((l, i) => ofLoop(l, sel("loop", i) ? mine : others));
    opens.forEach((o, i) => ofSegs(o, sel("open", i) ? mine : others));
    if (!mine.length || mine.length * others.length > 400_000) return d; // (a scanned outline against another: too many to try)
    const r = SNAP_PX * this.mmPerPixel(add(mine[0].p, d));
    let best: { diff: P; at: Pt; dist: number } | null = null;
    for (const m of mine) {
      const x = m.p[0] + d[0], y = m.p[1] + d[1];
      for (const t of others) {
        const dx = t.p[0] - x, dy = t.p[1] - y, dist = axis === 0 ? Math.abs(dx) : axis === 1 ? Math.abs(dy) : Math.hypot(dx, dy);
        if (dist <= r && (!best || dist < best.dist)) best = { diff: [axis === 1 ? 0 : dx, axis === 0 ? 0 : dy], at: t, dist };
      }
    }
    vp.showSnapMarker(best ? { point: this.world(best.at.p), kind: best.at.kind } : null);
    return best ? add(d, best.diff) : d;
  }

  private planeAt(e: PointerEvent): P | null {
    const w = this.host.viewport.ray(e.clientX, e.clientY).intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(this.frame.z, this.frame.origin), new THREE.Vector3());
    return w && this.local(w);
  }

  /** Dragging the selection: everything selected follows the cursor (in grid steps when snapping). */
  private dragTo(e: PointerEvent): void {
    const dr = this.drag!;
    if (!dr.moved && Math.hypot(e.clientX - dr.x, e.clientY - dr.y) < DRAG_PX) return;
    const q = this.planeAt(e);
    if (!q) return;
    dr.moved = true;
    let d = sub(q, dr.at);
    const step = this.host.snapStep(e);
    if (step > 0) d = [Math.round(d[0] / step) * step, Math.round(d[1] / step) * step];
    d = this.catchPoints(d, null, dr.loops, dr.opens, e);
    this.translateSelection(d, dr.loops, dr.opens);
    this.host.hud(`Move ${num(d[0])}, ${num(d[1])} mm`, this.world(q));
  }

  /** The selected outlines / paths of `loops` / `opens` (as they were) moved by d. */
  private translateSelection(d: P, loops = this.loops, opens = this.opens): void {
    const sel = (kind: Item["kind"], i: number) => this.selected.some((s) => s.kind === kind && s.i === i);
    this.loops = loops.map((l, i) => (sel("loop", i) ? moveLoop(l, d) : l));
    this.opens = opens.map((o, i) => (sel("open", i) ? o.map((g) => moveSeg(g, d)) : o));
    this.version++;
    this.update();
  }

  /** An item with the outlines joined to it. */
  private groupOf(it: Item): Item[] {
    const g = it.kind === "loop" ? this.loops[it.i].g : undefined;
    if (g === undefined) return [it];
    return this.loops.flatMap((l, i) => (l.g === g ? [{ kind: "loop" as const, i }] : []));
  }

  /**
   * J: the selected outlines become one group (one face at Done); the selected paths are linked end to
   * end into one (closed into an outline if the chain comes back to its start).
   */
  private join(): void {
    if (this.moving) this.endMove(true);
    const loopIdx = this.selected.filter((s) => s.kind === "loop").map((s) => s.i);
    const openIdx = this.selected.filter((s) => s.kind === "open").map((s) => s.i);
    if (loopIdx.length < 2 && openIdx.length < 2) {
      if (this.mode !== "select") this.setMode("select"); // (from drawing: pick them now)
      return this.host.hint("Join: select two or more outlines (or paths) first — Shift+click adds");
    }
    // Two separate circles: a belt round them — straight lines just touching both, one outline (same sizes: a capsule)
    const [ca, cb] = loopIdx.map((i) => this.loops[i]);
    if (loopIdx.length === 2 && !openIdx.length && ca.kind === "circle" && cb.kind === "circle" && dist(ca.c, cb.c) > ca.r + cb.r + 1e-9) return this.belt(loopIdx[0], loopIdx[1]);
    // Three or more circles: a belt round them all (those inside it kept, joined to it, for their centres)
    if (loopIdx.length >= 3 && !openIdx.length && loopIdx.every((i) => this.loops[i].kind === "circle") && this.beltAll(loopIdx)) return;
    // Paths: chain them end to end (turning a path round where needed).
    let chain: Seg[] | null = null;
    if (openIdx.length >= 2) {
      const rev = (o: Seg[]): Seg[] => [...o].reverse().map(revSeg);
      const left = openIdx.map((i) => this.opens[i]);
      chain = left.shift()!;
      while (left.length) {
        const start = chain[0].a, end = chain[chain.length - 1].b;
        const k = left.findIndex((o) => [o[0].a, o[o.length - 1].b].some((p) => same(p, start) || same(p, end)));
        if (k < 0) return this.host.hint("Join: the paths must meet end to end (draw from one path's end, or move them together)");
        const o = left.splice(k, 1)[0];
        if (same(o[0].a, end)) chain = [...chain, ...o];
        else if (same(o[o.length - 1].b, end)) chain = [...chain, ...rev(o)];
        else if (same(o[o.length - 1].b, start)) chain = [...o, ...chain];
        else chain = [...rev(o), ...chain];
      }
    }
    this.pushUndo(JSON.stringify(this.state()));
    this.version++;
    // The result stays selected (e.g. S scales it next).
    const result: Item[] = [];
    if (loopIdx.length >= 2) {
      const g = Math.max(-1, ...this.loops.map((l) => l.g ?? -1)) + 1;
      const old = new Set(loopIdx.map((i) => this.loops[i].g).filter((x) => x !== undefined));
      this.loops = this.loops.map((l, i) => (loopIdx.includes(i) || (l.g !== undefined && old.has(l.g)) ? { ...l, g } : l));
      this.loops.forEach((l, i) => l.g === g && result.push({ kind: "loop", i }));
    }
    if (chain) {
      this.opens = this.opens.filter((_, i) => !openIdx.includes(i));
      if (same(chain[0].a, chain[chain.length - 1].b)) {
        this.loops.push({ kind: "path", segs: chain });
        result.push({ kind: "loop", i: this.loops.length - 1 });
      } else {
        this.opens.push(chain);
        result.push({ kind: "open", i: this.opens.length - 1 });
      }
    }
    this.selected = result;
    this.hoverItem = null;
    this.host.toast(chain && same(chain[0].a, chain[chain.length - 1].b) ? "Joined: the paths close into an outline" : "Joined");
    this.update();
  }

  /**
   * J on three or more circles: a belt round them all — straight lines just touching each pair of outer circles in turn
   * (as round pulleys), one outline; the circles inside it stay, joined to it (nothing to the face, their centres snap
   * — a hole drawn there again). Selected; one undo step. False (nothing done): no belt to make (one circle round all).
   */
  private beltAll(idx: number[]): boolean {
    const cs = idx.map((i) => this.loops[i] as Extract<Loop, { kind: "circle" }>);
    // Outer pairs: the tangent on the right of a → b with every other circle on its left (inside)
    const next = new Map<number, { j: number; t: [P, P] }>();
    cs.forEach((a, i) => cs.forEach((b, j) => {
      if (i === j || next.has(i)) return;
      const t = outerTangent(a.c, a.r, b.c, b.r, -1);
      if (!t) return;
      const u = norm(sub(t[1], t[0])), tol = 1e-7 * Math.max(1, a.r, b.r);
      if (cs.every((k, m) => m === i || m === j || cross(u, sub(k.c, t[0])) >= k.r - tol)) next.set(i, { j, t });
    }));
    if (next.size < 2) return false;
    // (in turn round the outside, from one of them)
    const ring: number[] = [];
    for (let i = next.keys().next().value!; !ring.includes(i) && next.has(i); i = next.get(i)!.j) ring.push(i);
    if (ring.length < 2 || ring.some((i) => !next.has(i)) || next.get(ring[ring.length - 1])!.j !== ring[0]) return false;
    const face = (l: Loop) => this.kernelLoop(l);
    const quad = (a: P, [p, q]: [P, P], b: P): Loop => ({ kind: "path", segs: [{ kind: "line", a, b: p }, { kind: "line", a: p, b: q }, { kind: "line", a: q, b }, { kind: "line", a: b, b: a }] });
    const parts = ring.flatMap((i) => [face(cs[i]), face(quad(cs[i].c, next.get(i)!.t, cs[next.get(i)!.j].c))]);
    // (the middle, between the outer circles' centres)
    const mid = ring.map((i) => cs[i].c);
    if (mid.length >= 3 && Math.abs(mid.reduce((t, p, k) => t + cross(p, mid[(k + 1) % mid.length]), 0)) > 1e-9)
      parts.push(face({ kind: "path", segs: mid.map((p, k) => ({ kind: "line", a: p, b: mid[(k + 1) % mid.length] })) }));
    this.regionLoops({ join: parts }, "Belt", (loops) => this.beltAllPut(idx, cs, ring, loops), (e) => this.host.toast(`Join: ${e}`, "error"));
    return true;
  }

  /** beltAll's outline come back: put in with the circles inside it (one undo step). */
  private beltAllPut(idx: number[], cs: Extract<Loop, { kind: "circle" }>[], ring: number[], loops: Loop[]): void {
    const inner = cs.filter((_, i) => !ring.includes(i));
    this.pushUndo(JSON.stringify(this.state()));
    this.version++;
    const g = inner.length ? Math.max(-1, ...this.loops.map((l) => l.g ?? -1)) + 1 : undefined;
    const made: Loop[] = [...loops, ...inner].map((l) => (g === undefined ? l : { ...l, g }));
    this.loops = [...this.loops.filter((_, k) => !idx.includes(k)), ...made];
    this.selected = made.map((_, k) => ({ kind: "loop" as const, i: this.loops.length - made.length + k }));
    this.hoverItem = null;
    this.host.toast(`Joined: a belt round ${ring.length} circles${inner.length ? ` — ${inner.length} inside it kept for ${inner.length > 1 ? "their centres" : "its centre"}` : ""} · F on a straight side curves it in`);
    this.update();
  }

  /**
   * A region's outlines (sketchOfShape's, as the sketch's own), then `put` with them: natively (async — dropped if the
   * sketch changed or closed meanwhile) or with kernel.ts (at once). `fail`: the kernel's words.
   */
  private regionLoops(r: SketchRegion, name: string, put: (loops: Loop[]) => void, fail: (err: string) => void): void {
    const n = this.frame.z.toArray() as V3, v0 = this.version, words = (e: unknown) => (e instanceof Error ? e.message : String(e));
    if (nativeRegions()) {
      const still = () => !this.gone && this.version === v0;
      void nativeRegionLoops(r, n, name).then(
        (ls) => still() && put(ls.map((l) => this.fromKernelLoop(l))),
        (e) => still() && fail(words(e)),
      );
      return;
    }
    let loops: Loop[];
    try {
      loops = regionFaces(r, n).flatMap((f) => sketchOfShape(f, name).loops.map((l) => this.fromKernelLoop(l)));
    } catch (e) {
      return fail(words(e));
    }
    put(loops);
  }

  /** J on two separate circles: the belt round them (see join) in their place, selected; one undo step. */
  private belt(i: number, j: number): void {
    const a = this.loops[i] as Extract<Loop, { kind: "circle" }>, b = this.loops[j] as Extract<Loop, { kind: "circle" }>;
    const top = outerTangent(a.c, a.r, b.c, b.r, 1), bottom = outerTangent(a.c, a.r, b.c, b.r, -1);
    if (!top || !bottom) return this.host.hint("Join: one circle is inside the other");
    const face = (l: Loop) => this.kernelLoop(l);
    const quad = ([p, q]: [P, P]): Loop => ({ kind: "path", segs: [{ kind: "line", a: a.c, b: p }, { kind: "line", a: p, b: q }, { kind: "line", a: q, b: b.c }, { kind: "line", a: b.c, b: a.c }] });
    this.regionLoops({ join: [face(a), face(b), face(quad(top)), face(quad(bottom))] }, "Belt", (loops) => this.beltPut(i, j, a, b, loops), (e) => this.host.toast(`Join: ${e}`, "error"));
  }

  /** belt's outline come back: put in place of the two circles (one undo step). */
  private beltPut(i: number, j: number, a: Extract<Loop, { kind: "circle" }>, b: Extract<Loop, { kind: "circle" }>, loops: Loop[]): void {
    this.pushUndo(JSON.stringify(this.state()));
    this.version++;
    this.loops = [...this.loops.filter((_, k) => k !== i && k !== j), ...loops];
    this.selected = loops.map((_, k) => ({ kind: "loop" as const, i: this.loops.length - loops.length + k }));
    this.hoverItem = null;
    this.host.toast(Math.abs(a.r - b.r) < 1e-9 ? "Joined: a capsule round the two circles — F on a straight side curves it in" : "Joined: a belt round the two circles — F on a straight side curves it in");
    this.update();
  }

  /** The selection's centre (middle of its bounding box). */
  private selectionCenter(): P | null {
    const pts = this.selected.flatMap((it) => (it.kind === "loop" ? loopPolygon(this.loops[it.i]) : this.opens[it.i].flatMap((g) => [...segPoints(g), g.b])));
    if (!pts.length) return null;
    const lo = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))], hi = [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
    return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
  }

  /** S: the scale / rotate gizmo round the selection — drag its X / Y / XY handles or the rotate ring; Enter or a click elsewhere applies. */
  private startScale(): void {
    if (this.moving) this.endMove(true);
    const c = this.selectionCenter();
    if (!c) return this.host.hint("Scale / rotate: select outlines / paths first");
    const pts = this.selected.flatMap((it) => (it.kind === "loop" ? loopPolygon(this.loops[it.i]) : this.opens[it.i].flatMap((g) => [...segPoints(g), g.b])));
    const ext: P = [Math.max(...pts.map((p) => Math.abs(p[0] - c[0]))), Math.max(...pts.map((p) => Math.abs(p[1] - c[1])))];
    const curves = this.selected.some((it) => (it.kind === "loop" ? this.loops[it.i].kind === "circle" || (this.loops[it.i] as { segs: Seg[] }).segs.some((g) => g.kind === "arc") : this.opens[it.i].some((g) => g.kind === "arc")));
    const lone = this.selected.length === 1 && this.selected[0].kind === "open" ? this.opens[this.selected[0].i] : null;
    const ends = !!lone && !same(lone[0].a, lone[lone.length - 1].b);
    this.scaling = { c, ext, kx: 1, ky: 1, ang: 0, curves, loops: this.loops, opens: this.opens, snap: JSON.stringify(this.state()), handle: null, grab: null, k0: [1, 1], a0: 0, hover: null, ends, e: [0, 0], eGrab: [0, 0], last: null };
    this.update();
  }

  /** Where a handle of the scale / rotate gizmo is (in the plane) — turned with the selection. */
  handlePos(h: Handle): P {
    if (h === "e0" || h === "e1") {
      const o = this.opens[this.selected[0].i];
      return h === "e0" ? o[0].a : o[o.length - 1].b;
    }
    const sc = this.scaling!, pad = HANDLE_PAD_PX * this.host.viewport.worldPerPixel(this.world(sc.c));
    const x = sc.ext[0] * sc.kx + pad, y = sc.ext[1] * sc.ky + pad;
    const d: P = h === "x" ? [x, 0] : h === "y" ? [0, y] : h === "rot" ? [-x, y] : [x, y];
    return rotP(add(sc.c, d), sc.c, sc.ang);
  }

  /** Where a lone path's end (0: start, 1: end) heads out, along its last segment. */
  private endOut(k: 0 | 1): P {
    const o = this.opens[this.selected[0].i];
    return k ? endDir(o[o.length - 1]) : endDir(revSeg(o[0]));
  }

  /** The handle under the cursor. */
  private handleAt(e: PointerEvent): Handle | null {
    const vp = this.host.viewport;
    for (const h of [...(this.scaling?.ends ? ["e1", "e0"] : []), "xy", "rot", "x", "y"] as Handle[]) {
      const s = vp.toScreen(this.world(this.handlePos(h)));
      if (Math.hypot(s.x - e.clientX, s.y - e.clientY) <= HANDLE_PX) return h;
    }
    return null;
  }

  /** Scale the selection (from where it was when S was pressed) by kx, ky; unevenly, its arcs / circles become freeform curves. */
  private scaleTo(kx: number, ky = kx): boolean {
    const sc = this.scaling!;
    sc.kx = kx;
    sc.ky = ky;
    return this.reshape();
  }

  /** Turn the selection (from where it was when S was pressed) by a (radians, + = counter-clockwise) about its centre. */
  private turnTo(a: number): boolean {
    this.scaling!.ang = a;
    return this.reshape();
  }

  /** The selection as it was when S was pressed, scaled (kx, ky) then turned (ang) about its centre. */
  private reshape(): boolean {
    const sc = this.scaling!, { c, kx, ky, ang } = sc;
    const sel = (kind: Item["kind"], i: number) => this.selected.some((x) => x.kind === kind && x.i === i);
    const seg = (g: Seg) => (ang ? mapSeg(scaleSeg(g, c, kx, ky), (p) => rotP(p, c, ang)) : scaleSeg(g, c, kx, ky));
    this.loops = sc.loops.map((l, i) => (sel("loop", i) ? (ang ? rotLoop(scaleLoop(l, c, kx, ky), c, ang) : scaleLoop(l, c, kx, ky)) : l));
    this.opens = sc.opens.map((o, i) => (sel("open", i) ? o.map(seg) : o));
    if (sc.ends && (sc.e[0] || sc.e[1])) {
      const i = this.selected[0].i;
      this.opens[i] = extendPath(this.opens[i], sc.e[0], sc.e[1]);
    }
    this.version++;
    this.update();
    return true;
  }

  private endScale(apply: boolean): void {
    const sc = this.scaling;
    if (!sc) return;
    this.scaling = null;
    if (apply && (Math.abs(sc.kx - 1) > 1e-12 || Math.abs(sc.ky - 1) > 1e-12 || Math.abs(sc.ang) > 1e-12 || sc.e[0] || sc.e[1])) this.pushUndo(sc.snap);
    else {
      this.loops = sc.loops;
      this.opens = sc.opens;
      this.version++;
    }
    this.host.hud(null);
    this.update();
  }

  /** G: the move gizmo at the selection's centre — drag its X / Y arrows or the XY square; Enter or a click elsewhere applies. */
  private startMove(): void {
    if (this.scaling) this.endScale(true);
    if (this.moving) return;
    const c0 = this.selectionCenter();
    if (!c0) return this.host.hint("Move: select outlines / paths first, then G");
    this.moving = { c0, d: [0, 0], loops: this.loops, opens: this.opens, snap: JSON.stringify(this.state()), handle: null, grab: null, d0: [0, 0], hover: null };
    this.update();
  }

  /** Mm per screen pixel at a point of the sketch (a mm step there, measured on screen: right however the view is zoomed). */
  private mmPerPixel(p: P): number {
    const vp = this.host.viewport, a = vp.toScreen(this.world(p)), b = vp.toScreen(this.world(add(p, [1, 0]))), px = Math.hypot(b.x - a.x, b.y - a.y);
    return px > 1e-9 ? 1 / px : vp.worldPerPixel(this.world(p));
  }

  /** The move gizmo's parts in the plane: its centre, the X / Y arrow tips, the XY square's middle; w: mm per pixel there. */
  private moveGizmo(): { o: P; x: P; y: P; sq: P; w: number } {
    const mv = this.moving!, o = add(mv.c0, mv.d), w = this.mmPerPixel(o);
    return { o, x: add(o, [MOVE_ARROW_PX * w, 0]), y: add(o, [0, MOVE_ARROW_PX * w]), sq: add(o, [MOVE_SQ_PX * w, MOVE_SQ_PX * w]), w };
  }

  /** The move gizmo part under the cursor. */
  private moveHandleAt(e: PointerEvent): MoveHandle | null {
    const vp = this.host.viewport, g = this.moveGizmo(), s = (p: P) => vp.toScreen(this.world(p));
    const sq = s(g.sq);
    if (Math.max(Math.abs(sq.x - e.clientX), Math.abs(sq.y - e.clientY)) <= MOVE_SQ_HALF_PX + 3) return "xy";
    const o = s(g.o);
    for (const h of ["x", "y"] as const) {
      const t = s(g[h]), dx = t.x - o.x, dy = t.y - o.y, l2 = dx * dx + dy * dy || 1;
      const k = ((e.clientX - o.x) * dx + (e.clientY - o.y) * dy) / l2;
      if (k > 0.2 && k < 1.1 && Math.hypot(e.clientX - o.x - k * dx, e.clientY - o.y - k * dy) <= HANDLE_PX) return h;
    }
    return null;
  }

  /** Move the selection (from where it was when G was pressed) by d. */
  private moveTo(d: P): void {
    const mv = this.moving!;
    mv.d = d;
    this.translateSelection(d, mv.loops, mv.opens);
  }

  /** The move gizmo goes: applied (one undo step) or put back. */
  private endMove(apply: boolean): void {
    const mv = this.moving;
    if (!mv) return;
    this.moving = null;
    this.host.viewport.showSnapMarker(null);
    if (apply && (mv.d[0] || mv.d[1])) this.pushUndo(mv.snap);
    else if (!apply) {
      this.loops = mv.loops;
      this.opens = mv.opens;
      this.version++;
    }
    this.host.hud(null);
    this.update();
  }

  up(e: PointerEvent): void {
    if (this.scanDrag && e.button === 0) {
      // A drag: the area; a click: its first corner (the next click, the other)
      const dr = this.scanDrag;
      this.scanDrag = null;
      if (dr.moved) return this.setScanArea(dr.at, dr.to);
      this.scanFirst = dr.at;
      return this.update();
    }
    if (this.roundGrip.drag && e.button === 0) {
      this.roundGrip.drag = false;
      this.host.hud(null);
      return this.update();
    }
    if (this.picGrip.drag && e.button === 0) {
      this.picGrip.drag = null;
      this.host.hud(null);
      return this.update();
    }
    if (this.picDrag && e.button === 0) {
      const dr = this.picDrag;
      this.picDrag = null;
      if (dr.moved) this.storePicture();
      else this.picClick(e);
      return this.update();
    }
    if (this.moving?.handle) {
      // (let go: the gizmo stays for more; Enter / a click elsewhere applies)
      this.host.viewport.showSnapMarker(null);
      this.moving.last = this.moving.handle; // (Tab then: just that arrow's field)
      this.moving.handle = null;
      this.moving.grab = null;
      return this.update();
    }
    if (this.scaling?.handle) {
      // (one handle let go: the gizmo stays for more; Enter / a click elsewhere applies)
      this.scaling.handle = null;
      this.scaling.grab = null;
      return this.update();
    }
    if (this.ptDrag && e.button === 0) {
      const pd = this.ptDrag;
      this.ptDrag = null;
      if (pd.moved) this.pushUndo(pd.snap);
      this.host.hud(null);
      this.host.viewport.showSnapMarker(null);
      return this.update();
    }
    if (this.boxSel && e.button === 0) return this.endBox();
    const dr = this.drag;
    if (!dr || e.button !== 0) return;
    this.drag = null;
    this.host.viewport.showSnapMarker(null);
    if (dr.moved) this.pushUndo(dr.snap);
    // A click (no drag) on one of several selected: just that one.
    else if (dr.wasSelected && !e.shiftKey) this.selected = this.groupOf(dr.item); // (a joined outline: its whole group)
    this.host.hud(null);
    this.update();
  }

  /**
   * Select: the points of the selected lines to drag — a Curve's control points (not an end where it joins on to other
   * lines), an arc's ends and middle (k 0 / 1 / 2; an end joined to another arc: that one's only).
   */
  private splineHandles(): { item: Item; seg: number; k: number; p: P }[] {
    const out: { item: Item; seg: number; k: number; p: P }[] = [];
    for (const it of this.selected) {
      const l = it.kind === "loop" ? this.loops[it.i] : null, segs = l ? (l.kind === "path" ? l.segs : []) : this.opens[it.i] ?? [];
      segs.forEach((g, si) => {
        if (g.kind === "arc") {
          const prev = si > 0 ? segs[si - 1] : l ? segs[segs.length - 1] : null;
          if (!(prev && prev !== g && prev.kind === "arc" && dist(prev.b, g.a) < 1e-6)) out.push({ item: it, seg: si, k: 0, p: g.a });
          out.push({ item: it, seg: si, k: 1, p: g.m }, { item: it, seg: si, k: 2, p: g.b });
          return;
        }
        const q = g.kind === "spline" ? g.ctrl : null;
        if (!q || g.kind !== "spline") return;
        const last = q.length - 1;
        q.forEach((p, k) => {
          const joinedAt = !g.closed && ((k === 0 && (l || si > 0)) || (k === last && (l || si < segs.length - 1)));
          if (!joinedAt) out.push({ item: it, seg: si, k, p });
        });
      });
    }
    return out;
  }

  /** The Curve's control point under the cursor (see splineHandles), or null. */
  private splineHandleAt(e: PointerEvent): { item: Item; seg: number; k: number } | null {
    if (this.moving || this.scaling) return null;
    const vp = this.host.viewport;
    let best: { item: Item; seg: number; k: number } | null = null, bd = HANDLE_PX;
    for (const h of this.splineHandles()) {
      const s = vp.toScreen(this.world(h.p)), d = Math.hypot(s.x - e.clientX, s.y - e.clientY);
      if (d < bd) [best, bd] = [h, d];
    }
    return best;
  }

  /**
   * Drag a Curve's control point to `e`: onto a point of the sketch's other lines (ends first, then middles / centres) or of
   * the model, else the plane (grid steps when snapping); free as the Snap setting says (see pointAt). The curve made again.
   */
  private ptDragTo(e: PointerEvent): void {
    const dr = this.ptDrag!;
    const vp = this.host.viewport, free = !vp.snapping(e);
    let q: P | null = null;
    if (!free) {
      // (the dragged Curve's own lines left out: its point would stick where it was)
      const pts: { p: P; kind: "vertex" | "midpoint" | "center" }[] = [];
      const seg = (g: Seg) => pts.push({ p: g.a, kind: "vertex" }, { p: g.b, kind: "vertex" }, { p: segMid(g), kind: "midpoint" });
      this.loops.forEach((l, i) => (dr.item.kind === "loop" && dr.item.i === i ? undefined : l.kind === "circle" ? pts.push({ p: l.c, kind: "center" }) : l.segs.forEach(seg)));
      this.opens.forEach((o, i) => (dr.item.kind === "loop" || dr.item.i !== i ? o.forEach(seg) : undefined));
      let best: { p: P; kind: "vertex" | "midpoint" | "center"; score: number } | null = null;
      for (const { p, kind } of pts) {
        const sc = vp.toScreen(this.world(p)), d = Math.hypot(sc.x - e.clientX, sc.y - e.clientY), score = d + (kind === "vertex" ? 0 : 4);
        if (d <= SNAP_PX && (!best || score < best.score)) best = { p, kind, score };
      }
      const sp = best ? null : vp.snapPoint(e.clientX, e.clientY);
      if (best) q = best.p;
      else if (sp && sp.kind !== "axis") q = this.local(sp.point);
      vp.showSnapMarker(best ? { point: this.world(best.p), kind: best.kind } : q && sp ? { point: this.world(q), kind: sp.kind } : null);
    } else vp.showSnapMarker(null);
    if (!q) {
      q = this.planeAt(e);
      if (!q) return;
      const step = this.host.snapStep(e);
      if (step > 0) q = [Math.round(q[0] / step) * step, Math.round(q[1] / step) * step];
    }
    const segs = dr.segs0, g = segs[dr.seg];
    let next: Seg[] | null;
    if (g.kind === "arc") next = arcPointMoved(segs, dr.seg, dr.k, q, dr.item.kind === "loop");
    else {
      const c = g as Extract<Seg, { kind: "spline" }>;
      const moved = c.ctrl!.map((p, k) => (k === dr.k ? q! : p));
      next = segs.map((x, i) => (i === dr.seg ? controlCurve(moved, !!c.closed) : x));
    }
    if (!next) return; // (an arc squeezed straight: left as it was)
    if (dr.item.kind === "loop") this.loops = this.loops.map((l, i) => (i === dr.item.i ? ({ ...l, segs: next } as Loop) : l));
    else this.opens = this.opens.map((o, i) => (i === dr.item.i ? next : o));
    dr.moved = true;
    this.version++;
    this.host.hud(`${g.kind === "arc" ? (dr.k === 1 ? "Arc middle" : "Arc end") : "Control point"} ${num(q[0])}, ${num(q[1])}`, this.world(q));
    this.update();
  }

  /** Select: the path whose line is under the cursor, else the outline whose line is, else the smallest outline around it. */
  /** The box being dragged: drawn (solid: wholly inside, dashed: touching), what it would pick lit as it goes. */
  private dragBox(e: PointerEvent): void {
    const b = this.boxSel!;
    b.x2 = e.clientX;
    b.y2 = e.clientY;
    if (!b.el && Math.hypot(b.x2 - b.x, b.y2 - b.y) < DRAG_PX) return;
    if (!b.el) {
      b.el = Object.assign(document.createElement("div"), { className: "sk-box" });
      document.body.appendChild(b.el);
    }
    const l = Math.min(b.x, b.x2), t = Math.min(b.y, b.y2);
    Object.assign(b.el.style, { left: `${l}px`, top: `${t}px`, width: `${Math.abs(b.x2 - b.x)}px`, height: `${Math.abs(b.y2 - b.y)}px` });
    b.el.classList.toggle("touch", b.x2 < b.x);
    this.selected = this.boxPick(b);
    this.update();
  }

  private endBox(): void {
    const b = this.boxSel!;
    this.boxSel = null;
    if (b.el) {
      b.el.remove();
      this.selected = this.boxPick(b);
    }
    this.update();
  }

  /**
   * What the box picks (with what was selected, adding): dragged left → right, the outlines / paths wholly inside it;
   * right → left, those it touches (crosses, has a point in, or lies in). An outline joined to others brings its group.
   */
  private boxPick(b: NonNullable<SketchTool["boxSel"]>): Item[] {
    const vp = this.host.viewport, l = Math.min(b.x, b.x2), r = Math.max(b.x, b.x2), t = Math.min(b.y, b.y2), bt = Math.max(b.y, b.y2);
    const touch = b.x2 < b.x;
    const scr = (p: P) => vp.toScreen(this.world(p));
    const inBox = (q: { x: number; y: number }) => q.x >= l && q.x <= r && q.y >= t && q.y <= bt;
    /** Does the screen segment p–q cross the box's outline? */
    const crosses = (p: { x: number; y: number }, q: { x: number; y: number }) => {
      const hit = (a: { x: number; y: number }, c: { x: number; y: number }, d: { x: number; y: number }, e2: { x: number; y: number }) => {
        const den = (c.x - a.x) * (e2.y - d.y) - (c.y - a.y) * (e2.x - d.x);
        if (Math.abs(den) < 1e-12) return false;
        const u = ((d.x - a.x) * (e2.y - d.y) - (d.y - a.y) * (e2.x - d.x)) / den, v = ((d.x - a.x) * (c.y - a.y) - (d.y - a.y) * (c.x - a.x)) / den;
        return u >= 0 && u <= 1 && v >= 0 && v <= 1;
      };
      const c = [{ x: l, y: t }, { x: r, y: t }, { x: r, y: bt }, { x: l, y: bt }];
      return c.some((a, k) => hit(p, q, a, c[(k + 1) % 4]));
    };
    const picks = (pts: P[], closed: boolean): boolean => {
      const s2 = pts.map(scr);
      if (!touch) return s2.every(inBox);
      if (s2.some(inBox)) return true;
      for (let k = 0; k + (closed ? 0 : 1) < s2.length; k++) if (crosses(s2[k], s2[(k + 1) % s2.length])) return true;
      // (the box wholly inside an outline)
      if (closed) {
        const c = this.local(vp.ray((l + r) / 2, (t + bt) / 2).intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(this.frame.z, this.frame.origin), new THREE.Vector3()) ?? this.frame.origin);
        return inside(c, pts);
      }
      return false;
    };
    const hits: Item[] = [];
    this.loops.forEach((lp, i) => picks(loopPolygon(lp), true) && hits.push(...this.groupOf({ kind: "loop", i })));
    this.opens.forEach((o, i) => picks([...o.flatMap(segPoints), o[o.length - 1].b], false) && hits.push({ kind: "open", i }));
    const out = [...b.base];
    for (const h of hits) if (!out.some((x) => sameItem(x, h))) out.push(h);
    return out;
  }

  private itemAt(e: PointerEvent): Item | null {
    const vp = this.host.viewport;
    const w = vp.ray(e.clientX, e.clientY).intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(this.frame.z, this.frame.origin), new THREE.Vector3());
    if (!w) return null;
    const q = this.local(w), tol = PICK_PX * vp.worldPerPixel(w);
    const near = (pts: P[], closed: boolean) => {
      let d = Infinity;
      for (let k = 0; k + (closed ? 0 : 1) < pts.length; k++) {
        const a = pts[k], b = pts[(k + 1) % pts.length], ab = sub(b, a), l2 = dot(ab, ab);
        const t = l2 > 0 ? Math.min(1, Math.max(0, dot(sub(q, a), ab) / l2)) : 0;
        d = Math.min(d, dist(q, add(a, mul(ab, t))));
      }
      return d;
    };
    let best: { item: Item; d: number } | null = null;
    this.opens.forEach((o, i) => {
      const d = near([...o.flatMap(segPoints), o[o.length - 1].b], false);
      if (d < tol && (!best || d < best.d)) best = { item: { kind: "open", i }, d };
    });
    this.loops.forEach((l, i) => {
      const d = near(loopPolygon(l), true);
      if (d < tol && (!best || d < best.d)) best = { item: { kind: "loop", i }, d };
    });
    if (best) return (best as { item: Item }).item;
    let inner: { i: number; area: number } | null = null;
    this.loops.forEach((l, i) => {
      const poly = loopPolygon(l), area = polyArea(poly);
      if (inside(q, poly) && (!inner || area < inner.area)) inner = { i, area };
    });
    return inner ? { kind: "loop", i: (inner as { i: number }).i } : null;
  }

  /** An outline's / a path's segments, and whether it's closed (a circle: none). */
  private segsOf(it: Item): { segs: Seg[]; closed: boolean } {
    if (it.kind === "open") return { segs: this.opens[it.i], closed: false };
    const l = this.loops[it.i];
    return { segs: l.kind === "path" ? l.segs : [], closed: true };
  }

  /** Fillet: the corner under the cursor (where two straight lines meet), else all the corners of the outline / path there. */
  private roundAt(e: PointerEvent): RoundHover | null {
    const q = this.planeAt(e);
    if (!q) return null;
    const vp = this.host.viewport;
    let best: { item: Item; j: number; d: number } | null = null;
    const items: Item[] = [...this.loops.map((_, i) => ({ kind: "loop", i }) as Item), ...this.opens.map((_, i) => ({ kind: "open", i }) as Item)];
    for (const item of items) {
      const { segs, closed } = this.segsOf(item);
      for (const j of lineCorners(segs, closed)) {
        const s = vp.toScreen(this.world(segs[j].b)), d = Math.hypot(s.x - e.clientX, s.y - e.clientY);
        if (d <= SNAP_PX && (!best || d < best.d)) best = { item, j, d };
      }
    }
    if (best) return { item: best.item, at: [best.j], q };
    const tol = PICK_PX * vp.worldPerPixel(this.world(q));
    // A straight side between two arcs that it just touches (a belt's): curved in — a bridge between their circles, on its side
    for (let i = 0; i < this.loops.length; i++) {
      const l = this.loops[i];
      if (l.kind !== "path") continue;
      for (let j = 0; j < l.segs.length; j++) {
        const g = l.segs[j], before = l.segs[(j + l.segs.length - 1) % l.segs.length], after = l.segs[(j + 1) % l.segs.length];
        if (g.kind !== "line" || before.kind !== "arc" || after.kind !== "arc") continue;
        const k1 = arcGeom(before), k2 = arcGeom(after), L = len(sub(g.b, g.a));
        if (!k1 || !k2 || L < 1e-9) continue;
        const u = mul(sub(g.b, g.a), 1 / L), t = Math.max(0, Math.min(L, dot(sub(q, g.a), u)));
        if (dist(q, add(g.a, mul(u, t))) > tol) continue;
        // (touching both: each circle's centre as far from the line as its radius)
        const off = (c: P) => Math.abs(cross(u, sub(c, g.a)));
        if (Math.abs(off(k1.c) - k1.r) > 1e-6 * Math.max(1, k1.r) || Math.abs(off(k2.c) - k2.r) > 1e-6 * Math.max(1, k2.r)) continue;
        return { item: { kind: "loop", i }, at: [], q, side: { c1: k1.c, r1: k1.r, c2: k2.c, r2: k2.r, a: g.a, b: g.b } };
      }
    }
    // A circle, or an arc of an outline: picked for a bridge (its whole circle)
    let near: { item: Item; c: P; r: number; d: number } | null = null;
    this.loops.forEach((l, i) => {
      const curves = l.kind === "circle" ? [{ c: l.c, r: l.r, on: true }] : l.segs.flatMap((g) => {
        const k = g.kind === "arc" ? arcGeom(g) : null;
        return k ? [{ c: k.c, r: k.r, on: onArc({ kind: "arc", ...k }, q) }] : [];
      });
      for (const k of curves) {
        const d = Math.abs(dist(q, k.c) - k.r);
        if (k.on && d <= tol && (!near || d < near.d)) near = { item: { kind: "loop", i }, c: k.c, r: k.r, d };
      }
    });
    if (near) {
      const n = near as { item: Item; c: P; r: number };
      return { item: n.item, at: [], q, circ: { c: n.c, r: n.r } };
    }
    const it = this.itemAt(e);
    if (!it) return null;
    const { segs, closed } = this.segsOf(it), at = lineCorners(segs, closed);
    return at.length ? { item: it, at, q } : null;
  }

  /** The picked corners, by outline / path. */
  private roundGroups(): { item: Item; at: number[] }[] {
    const m = new Map<string, { item: Item; at: number[] }>();
    for (const { item, j } of this.roundPicks) {
      const k = `${item.kind}${item.i}`;
      if (!m.has(k)) m.set(k, { item, at: [] });
      m.get(k)!.at.push(j);
    }
    return [...m.values()];
  }

  /** The largest radius the picked corners take (Infinity: none picked / any). */
  private roundFit(): number {
    let fit = Infinity;
    for (const g of this.roundGroups()) {
      const res = roundCorners(this.segsOf(g.item).segs, g.at, roundR);
      if (typeof res === "number") fit = Math.min(fit, res);
    }
    return fit;
  }

  /**
   * Set the radius — too big for the picked corners: the largest that fits (to 0.001 mm); too small for a bridge
   * between the picked circles: the smallest that reaches both (see bridgeLow). Whether it was cut down.
   */
  private setRoundR(r: number): boolean {
    roundR = Math.max(r, this.bridgeLow());
    const fit = this.roundFit();
    if (roundR <= fit) return false;
    roundR = Math.floor(fit * 1000 + 1e-6) / 1000;
    return true;
  }

  /** The smallest radius a bridge between the two picked circles can have (they're further apart than they reach), else 0. */
  private bridgeLow(): number {
    const [a, b] = this.bridge;
    if (!a || !b) return 0;
    const d = dist(a.c, b.c), min = (d - a.r - b.r) / 2;
    if (min <= 0 || d <= Math.abs(a.r - b.r)) return 0;
    // (to 0.01 mm, a hair over: exactly the smallest, the arc's centre is on the line between theirs — nothing between)
    const up = Math.ceil(min * 100 - 1e-6) / 100;
    return up > min + 1e-9 ? up : up + 0.01;
  }

  /** Two circles just picked (or a belt's side): a radius too small to reach both raised to the smallest that does, said so. */
  private bridgeRaise(): void {
    const low = this.bridgeLow();
    if (roundR >= low) return;
    const was = roundR;
    roundR = low;
    this.host.hint(`Bridge: R ${num(was)} can't reach both — R ${num(roundR)}, the smallest that does (type a bigger one for a shallower curve)`);
  }

  /** Fillet click: the corners under the cursor picked (all of them picked already: unpicked); the radius cut down if they don't take it. */
  private roundPick(): void {
    const h = this.roundHover;
    if (!h) return this.host.hint("Fillet: click where two straight lines meet — or on an outline, for all its corners — or two circles, for a bridge between them");
    if (h.side) {
      const { c1, r1, c2, r2, a, b } = h.side;
      this.bridge = [{ item: h.item, c: c1, r: r1 }, { item: h.item, c: c2, r: r2 }];
      this.bridgeSide = this.sideOf(mul(add(a, b), 0.5));
      this.bridgeFixed = true;
      this.bridgeLine = [a, b];
      this.bridgeRaise();
      return this.update();
    }
    if (h.circ) {
      this.bridgeFixed = false;
      const { c, r } = h.circ, i = this.bridge.findIndex((b) => sameItem(b.item, h.item) && same(b.c, c) && Math.abs(b.r - r) < 1e-9);
      if (i >= 0) this.bridge.splice(i, 1);
      else if (this.nested().some((g) => g.holes.includes(h.item.i))) return this.host.hint("Bridge: that circle is a hole — pick outlines (circles or arcs) on the outside");
      else this.bridge = [...(this.bridge.length < 2 ? this.bridge : []), { item: h.item, c, r }];
      if (this.bridge.length === 2) {
        this.bridgeSide = this.sideOf(h.q);
        this.bridgeRaise();
      }
      return this.update();
    }
    const picked = (j: number) => this.roundPicks.some((p) => sameItem(p.item, h.item) && p.j === j);
    if (h.at.every(picked)) this.roundPicks = this.roundPicks.filter((p) => !(sameItem(p.item, h.item) && h.at.includes(p.j)));
    else this.roundPicks.push(...h.at.filter((j) => !picked(j)).map((j) => ({ item: h.item, j })));
    const r = roundR;
    if (this.setRoundR(r)) this.host.toast(`Fillet: R ${num(r)} is too big there — R ${num(roundR)}, the largest that fits`);
    this.update();
  }

  /** The box's Done: the picked corners rounded (one undo step); Fillet stays on for more. */
  private roundDone(): void {
    if (!this.roundPicks.length && this.bridge.length === 2) return this.bridgeDone();
    if (!this.roundPicks.length) return this.host.hint(this.bridge.length ? "Bridge: click a second circle" : "Fillet: click the corners to round first — or two circles, for a bridge");
    this.setRoundR(roundR);
    const out = this.roundGroups().map((g) => ({ g, res: roundCorners(this.segsOf(g.item).segs, g.at, roundR) }));
    if (out.some((x) => typeof x.res === "number")) return this.host.toast("Fillet: the radius doesn't fit", "error");
    this.pushUndo(JSON.stringify(this.state()));
    this.version++;
    for (const { g, res } of out) {
      if (g.item.kind === "open") this.opens[g.item.i] = res as Seg[];
      else this.loops[g.item.i] = { ...this.loops[g.item.i], kind: "path", segs: res as Seg[] } as Loop;
    }
    this.roundPicks = [];
    this.roundGrip = { hover: false, drag: false };
    if (this.bridge.length === 2) return this.bridgeDone(false); // (both: one undo step each)
    this.roundHover = this.last && this.roundAt(this.last);
    this.update();
  }

  /** Guide: the straight line (a line of an outline / a path, or a guide) under the cursor, else null. */
  private guideRefAt(e: PointerEvent): Guide | null {
    const q = this.planeAt(e);
    if (!q) return null;
    const tol = PICK_PX * this.host.viewport.worldPerPixel(this.world(q));
    let best: { g: Guide; d: number } | null = null;
    const consider = (a: P, b: P, infinite: boolean) => {
      const L = dist(a, b);
      if (L < 1e-9) return;
      const u = mul(sub(b, a), 1 / L), t = dot(sub(q, a), u), at = infinite ? t : Math.max(0, Math.min(L, t));
      const d = dist(q, add(a, mul(u, at)));
      if (d <= tol && (!best || d < best.d)) best = { g: { a, d: u }, d };
    };
    for (const l of this.loops) if (l.kind === "path") for (const g of l.segs) if (g.kind === "line") consider(g.a, g.b, false);
    for (const o of this.opens) for (const g of o) if (g.kind === "line") consider(g.a, g.b, false);
    for (const g of this.guides) consider(g.a, add(g.a, g.d), true);
    // (the sketch's own X / Y axes, through its origin)
    consider([0, 0], [1, 0], true);
    consider([0, 0], [0, 1], true);
    return best ? (best as { g: Guide }).g : null;
  }

  /** Edit → Clear All Guides while sketching: the sketch's guide lines gone (one undo step; on Exit, from the model too). */
  clearGuides(): void {
    const n = this.guides.length;
    if (!n) return this.host.hint("Sketch: no guide lines here");
    this.pushUndo(JSON.stringify(this.state()));
    this.version++;
    this.guides = [];
    this.selGuides = [];
    this.hoverGuide = -1;
    this.guideFrom = null;
    this.host.toast(`${n > 1 ? `${n} guide lines` : "Guide line"} cleared — Ctrl+Z brings ${n > 1 ? "them" : "it"} back`);
    this.update();
  }

  /** Select: the guide line under the cursor (its index), else -1. */
  private guideIndexAt(e: PointerEvent | MouseEvent): number {
    const q = this.planeAt(e as PointerEvent);
    if (!q || !this.guides.length) return -1;
    const tol = PICK_PX * this.host.viewport.worldPerPixel(this.world(q));
    let best = -1, bestD = tol;
    this.guides.forEach((g, i) => {
      const d = Math.abs(cross(g.d, sub(q, g.a)));
      if (d <= bestD) (bestD = d), (best = i);
    });
    return best;
  }

  /** How far `p` is from the picked line, across it (+: left of its direction). */
  private guideOffset(p: P): number {
    const g = this.guideFrom!;
    return cross(g.d, sub(p, g.a));
  }

  /** Guide click: a straight line picked to slide a guide off, then where it goes (no move: on the line itself). */
  private guideClick(e: PointerEvent): void {
    if (!this.guideFrom) {
      const g = this.guideRefAt(e);
      if (!g) return this.host.hint("Guide: click a straight line — a guide goes along it, then move it off (or type how far + Enter)");
      this.guideFrom = g;
      this.cursor = this.pointAt(e);
      return this.update();
    }
    const p = this.cursor ?? this.planeAt(e);
    if (!p) return;
    // (within 3 px of the line: on it — a small distance is typed)
    const off = this.guideOffset(p);
    this.addGuide(Math.abs(off) <= 3 * this.host.viewport.worldPerPixel(this.world(p)) ? 0 : off);
  }

  /** A guide `off` across from the picked line (one undo step); Guide stays on for more. */
  private addGuide(off: number): void {
    const g = this.guideFrom!;
    this.pushUndo(JSON.stringify(this.state()));
    this.version++;
    this.guides = [...this.guides, { a: add(g.a, mul([-g.d[1], g.d[0]], Math.abs(off) < 1e-9 ? 0 : off)), d: g.d }];
    this.guideFrom = null;
    this.host.hint(`Guide line ${Math.abs(off) < 1e-9 ? "on the line" : `${num(Math.abs(off))} mm off it`} — lines snap where it crosses things · click another straight line for more`);
    this.update();
  }

  /** Which side of the line from the first picked circle's centre to the second's `q` is on (+1: left). */
  private sideOf(q: P): number {
    const [a, b] = this.bridge;
    return !a || !b || cross(sub(b.c, a.c), sub(q, a.c)) >= 0 ? 1 : -1;
  }

  /**
   * The bridge between the two picked circles, as it would be: the outlines they're on and everything joined to them
   * (J), with the web between the circles (the triangle from each centre to the bridge circle's centre) added and the
   * bridge circle cut out — one outline (or more, if it comes apart). `members`: the outlines it replaces.
   */
  private bridgeResult(): BridgeRes {
    const [p1, p2] = this.bridge;
    const line = this.bridgeFixed ? this.bridgeLine : null;
    const pick = this.bridgePick();
    const key = `${pick}:${roundR}`;
    if (this.bridgeCache?.key === key) return this.bridgeCache.res;
    const res = ((): BridgeRes => {
      const bc = bridgeCircle(p1.c, p1.r, p2.c, p2.r, roundR, this.bridgeSide);
      if (!bc) return { err: "one circle is inside the other — nothing to bridge" };
      if ("min" in bc) return { err: `R ${num(roundR)} can't reach both circles — at least R ${num(Math.ceil(bc.min * 1000 + 1e-6) / 1000)}` };
      const groups = new Set([this.loops[p1.item.i].g, this.loops[p2.item.i].g].filter((g) => g !== undefined));
      const members = this.loops.flatMap((l, i) => (i === p1.item.i || i === p2.item.i || (l.g !== undefined && groups.has(l.g)) ? [i] : []));
      const n = this.frame.z.toArray() as V3;
      // The circles (with the outlines joined to them) and the web between them joined, the bridge's circle cut out
      const face = (l: Loop) => this.kernelLoop(l);
      const web: Loop = { kind: "path", segs: [{ kind: "line", a: p1.c, b: bc.p }, { kind: "line", a: bc.p, b: p2.c }, { kind: "line", a: p2.c, b: p1.c }] };
      const cuts: SketchRegion[] = [face({ kind: "circle", c: bc.p, r: roundR })];
      if (line) {
        // A straight side curved in: the strip between it and the new arc goes too (outside the two circles — a
        // rounded corner's circle reaches past the outline)
        const t1 = add(p1.c, mul(sub(bc.p, p1.c), p1.r / (p1.r + roundR))), t2 = add(p2.c, mul(sub(bc.p, p2.c), p2.r / (p2.r + roundR)));
        const strip = face({ kind: "path", segs: [{ kind: "line", a: line[0], b: line[1] }, { kind: "line", a: line[1], b: t2 }, { kind: "line", a: t2, b: t1 }, { kind: "line", a: t1, b: line[0] }] });
        cuts.push({ cut: strip, by: [p1, p2].map((x) => face({ kind: "circle", c: x.c, r: x.r })) });
      }
      const region: SketchRegion = { cut: { join: [...members.map((i) => face(this.loops[i])), face(web)] }, by: cuts };
      const got = (loops: Loop[]): BridgeRes => (loops.length ? { loops, members } : { err: "nothing left — the bridge circle covers it all" });
      const words = (e: unknown) => (e instanceof Error ? e.message : String(e));
      if (nativeRegions()) {
        // (natively: worked out in the background — drawn when it has come, if still the bridge asked for)
        void nativeRegionLoops(region, n, "Bridge")
          .then((ls) => got(ls.map((l) => this.fromKernelLoop(l))), (e): BridgeRes => ({ err: words(e) }))
          .then((r) => {
            if (this.gone || this.bridgeCache?.key !== key || !("wait" in this.bridgeCache.res)) return;
            this.bridgeCache = { key, res: r };
            if ("loops" in r) this.bridgeShown = { pick, res: r };
            this.update();
          })
          .catch((e) => console.warn(`[sketch] bridge: ${words(e)}`))
          .finally(() => this.bridgeCame());
        return { wait: true };
      }
      try {
        return got(regionFaces(region, n).flatMap((f) => sketchOfShape(f, "Bridge").loops.map((l) => this.fromKernelLoop(l))));
      } catch (e) {
        return { err: words(e) };
      }
    })();
    this.bridgeCache = { key, res };
    if ("loops" in res) this.bridgeShown = { pick, res };
    return res;
  }

  /** What the preview draws of the bridge: bridgeResult — or, while that's still coming, the last outline that came for
   *  the same picks (another radius), so the preview doesn't drop back to the bare circles in between. */
  private bridgePreview(): BridgeRes {
    const res = this.bridgeResult();
    return "wait" in res && this.bridgeShown?.pick === this.bridgePick() ? this.bridgeShown.res : res;
  }

  /** The bridge's picks as a key: the sketch's version, the two circles, the side, a straight side curved in. */
  private bridgePick(): string {
    const [p1, p2] = this.bridge;
    const line = this.bridgeFixed ? this.bridgeLine : null;
    return `${this.version}:${p1.item.i}:${p1.c}:${p1.r}:${p2.item.i}:${p2.c}:${p2.r}:${this.bridgeSide}:${line}`;
  }

  /** Done with two circles picked: the bridge put in (one undo step); Fillet stays on for more. */
  private bridgeDone(undoStep = true): void {
    const res = this.bridgeResult();
    // (still coming from the native kernel: put in when it comes — bridgeCame; Done / leaving Fillet wait for it, not
    // worked out here with WASM OpenCascade)
    if ("wait" in res) {
      this.bridgeWaiting = { undoStep };
      this.host.hint("Bridge: working it out…");
      return;
    }
    this.bridgeWaiting = null;
    if ("err" in res) return this.host.toast(`Bridge: ${res.err}`, "error");
    if (undoStep) this.pushUndo(JSON.stringify(this.state()));
    this.version++;
    const drop = new Set(res.members);
    this.loops = [...this.loops.filter((_, i) => !drop.has(i)), ...res.loops];
    this.bridge = [];
    this.selected = [];
    this.hoverItem = null;
    this.roundHover = this.last && this.roundAt(this.last);
    this.host.hint(`Bridge R ${num(roundR)} added — pick more corners or circles`);
    this.update();
  }

  /** A Done of the bridge waiting for its native answer (bridgeDone); then what waits for that (finish: Done of the sketch). */
  private bridgeWaiting: { undoStep: boolean } | null = null;
  private afterBridge: (() => void) | null = null;

  /** A native bridge answer came (or failed): a Done waiting for it carried on — asked again if the sketch changed meanwhile. */
  private bridgeCame(): void {
    const w = this.bridgeWaiting;
    if (!w || this.gone || this.bridge.length !== 2) return void ((this.bridgeWaiting = null), (this.afterBridge = null));
    this.bridgeDone(w.undoStep);
    if (this.bridgeWaiting) return;
    const then = this.afterBridge;
    this.afterBridge = null;
    then?.();
  }

  /** An outline read back from the kernel (3D, on the plane) as the sketch's own. */
  private fromKernelLoop(l: SketchLoop): Loop {
    const p2 = (p: V3): P => this.local(new THREE.Vector3(...p));
    if (l.kind === "circle") return { kind: "circle", c: p2(l.c), r: l.r };
    return {
      kind: "path",
      segs: l.segs.map((g): Seg => {
        if (g.kind === "line") return { kind: "line", a: p2(g.a), b: p2(g.b) };
        if (g.kind === "arc") return { kind: "arc", a: p2(g.a), m: p2(g.m), b: p2(g.b) };
        const pts = g.pts.map(p2);
        return withCtrl({ kind: "spline", a: pts[0], b: pts[pts.length - 1], pts, w: g.w });
      }),
    };
  }

  /**
   * The radius handle: on the line into the last picked corner, where its arc starts — dragged along that line
   * (corner p, the line's direction u from it, k = how far back the arc starts per mm of radius).
   */
  private roundGripLine(): { p: P; u: P; k: number; at: P } | null {
    const last = this.roundPicks[this.roundPicks.length - 1];
    if (!last) return null;
    const segs = this.segsOf(last.item).segs, g = segs[last.j], h = segs[(last.j + 1) % segs.length];
    const c = cornerArc(g.a, g.b, h.b, 1);
    if (!c) return null;
    const u = norm(sub(g.a, g.b));
    return { p: g.b, u, k: c.t, at: add(g.b, mul(u, c.t * roundR)) };
  }

  private roundGripAt(e: PointerEvent): boolean {
    const gl = this.roundGripLine();
    if (!gl) return false;
    const s = this.host.viewport.toScreen(this.world(gl.at));
    return Math.hypot(s.x - e.clientX, s.y - e.clientY) <= HANDLE_PX;
  }

  /** Dragging the radius handle: the radius from how far along the line it is (grid steps when snapping), at most the largest that fits. */
  private roundGripTo(e: PointerEvent): void {
    const gl = this.roundGripLine(), q = this.planeAt(e);
    if (!gl || !q) return;
    let r = Math.max(0, dot(sub(q, gl.p), gl.u)) / gl.k;
    const step = this.host.snapStep(e);
    if (step > 0) r = Math.round(r / step) * step;
    this.setRoundR(Math.max(r, step > 0 ? step : 0.01));
    this.update();
  }

  /**
   * Shift+D: copies of the selected outlines / paths, in place, selected, with the move gizmo on them
   * (as in the main view). One undo step for the copy; a move after it is another. Joined outlines
   * stay joined to each other in the copy (a new group), not to the originals.
   */
  private duplicateSelected(): void {
    if (this.mode !== "select" || !this.selected.length) return this.host.hint("Duplicate: select outlines / paths first (Esc: Select, click them), then Shift+D");
    if (this.scaling) this.endScale(true);
    if (this.moving) this.endMove(true);
    this.pushUndo(JSON.stringify(this.state()));
    this.version++;
    let g = Math.max(-1, ...this.loops.map((l) => l.g ?? -1)) + 1;
    const groups = new Map<number, number>();
    const copies: Item[] = [];
    for (const it of [...this.selected].sort((a, b) => a.i - b.i)) {
      if (it.kind === "loop") {
        const l: Loop = structuredClone(this.loops[it.i]);
        if (l.g !== undefined) {
          if (!groups.has(l.g)) groups.set(l.g, g++);
          l.g = groups.get(l.g);
        }
        this.loops.push(l);
        copies.push({ kind: "loop", i: this.loops.length - 1 });
      } else {
        this.opens.push(structuredClone(this.opens[it.i]));
        copies.push({ kind: "open", i: this.opens.length - 1 });
      }
    }
    this.selected = copies;
    this.hoverItem = null;
    this.host.toast(`${copies.length === 1 ? "Copied" : `${copies.length} copied`} — move it (drag the gizmo, or type dx,dy + Enter)`);
    this.startMove();
  }

  /**
   * Mirror (M, or the corner button), as in the main view: marks just outside the selection's four sides (±X red,
   * ±Y green); hovering one shows the mirrored copy beyond that side, touching it — a half drawn up to its middle
   * line meets its mirror there (J joins them); a click keeps it (the copies selected, the originals kept; one
   * undo step). Esc, a right click or a click away: none. Joined outlines stay joined in the copy.
   */
  private startMirror(): void {
    if (this.scaling) this.endScale(true);
    if (this.moving) this.endMove(true);
    if (this.mode !== "select" || !this.selected.length) return this.host.hint("Mirror: select outlines / paths first (Esc: Select, click them), then M");
    const pts = this.selected.flatMap((it) => (it.kind === "loop" ? loopPolygon(this.loops[it.i]) : this.opens[it.i].flatMap((g) => [...segPoints(g), g.b])));
    const lo: P = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))], hi: P = [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
    this.mirroring = { lo, hi, loops: this.loops, opens: this.opens, sel: this.selected, snap: JSON.stringify(this.state()), hover: null };
    this.update();
  }

  /** The mirror marks: each side's middle (`from`), the mark beyond it (`at`), outwards (`dir`); w: mm per pixel. */
  private mirrorMarks(): { side: MirrorSide; from: P; at: P; dir: P; w: number }[] {
    const { lo, hi } = this.mirroring!, c: P = mul(add(lo, hi), 0.5), w = this.mmPerPixel(c);
    return MIRROR_SIDES.map((side) => {
      const axis = side[1] === "x" ? 0 : 1, sgn = side[0] === "+" ? 1 : -1, from: P = [...c], dir: P = [0, 0];
      from[axis] = sgn > 0 ? hi[axis] : lo[axis];
      dir[axis] = sgn;
      return { side, from, at: add(from, mul(dir, MIRROR_OUT_PX * w)), dir, w };
    });
  }

  /** The mirror mark under the cursor. */
  private mirrorAt(e: PointerEvent): MirrorSide | null {
    const vp = this.host.viewport;
    for (const m of this.mirrorMarks()) {
      const s = vp.toScreen(this.world(m.at));
      if (Math.hypot(s.x - e.clientX, s.y - e.clientY) <= MIRROR_PICK_PX) return m.side;
    }
    return null;
  }

  /** The sketch with the selection's mirror copies beyond `side` added (none: as it was); the copies' items. */
  private showMirror(side: MirrorSide | null): Item[] {
    const mr = this.mirroring!;
    this.loops = [...mr.loops];
    this.opens = [...mr.opens];
    this.version++;
    const copies: Item[] = [];
    if (side) {
      const axis = side[1] === "x" ? 0 : 1, at = side[0] === "+" ? mr.hi[axis] : mr.lo[axis];
      const flip = (p: P): P => (axis ? [p[0], 2 * at - p[1]] : [2 * at - p[0], p[1]]);
      // (paths run the other way after a flip: turned back, so outlines keep their direction)
      const flipSegs = (segs: Seg[]) => segs.map((g) => revSeg(mapSeg(g, flip))).reverse();
      let g = Math.max(-1, ...this.loops.map((l) => l.g ?? -1)) + 1;
      const groups = new Map<number, number>();
      for (const it of [...mr.sel].sort((a, b) => a.i - b.i)) {
        if (it.kind === "loop") {
          const src = mr.loops[it.i];
          const l: Loop = src.kind === "circle" ? { ...src, c: flip(src.c) } : { ...src, segs: flipSegs(src.segs) };
          if (l.g !== undefined) {
            if (!groups.has(l.g)) groups.set(l.g, g++);
            l.g = groups.get(l.g);
          }
          this.loops.push(l);
          copies.push({ kind: "loop", i: this.loops.length - 1 });
        } else {
          this.opens.push(flipSegs(mr.opens[it.i]));
          copies.push({ kind: "open", i: this.opens.length - 1 });
        }
      }
    }
    return copies;
  }

  /** Mirror ends: `apply` with a mark hovered keeps that copy (selected), else the sketch as it was. */
  private endMirror(apply: boolean): void {
    const mr = this.mirroring;
    if (!mr) return;
    const side = apply ? mr.hover : null, copies = this.showMirror(side);
    this.mirroring = null;
    if (side) {
      this.pushUndo(mr.snap);
      this.selected = copies;
      this.hoverItem = null;
      this.host.toast(`Mirrored across the ${side.toUpperCase().replace("-", "−")} side${copies.some((it) => it.kind === "open") ? " — J joins paths that meet into an outline" : ""}`);
    } else this.selected = mr.sel;
    this.host.hud(null);
    this.update();
  }

  /** Delete the selected outlines / paths (one undo step). */
  private deleteSelected(): void {
    if (!this.selected.length) return;
    if (this.moving) this.endMove(true);
    this.pushUndo(JSON.stringify(this.state()));
    this.version++;
    const gone = (kind: Item["kind"], i: number) => this.selected.some((s) => s.kind === kind && s.i === i);
    this.loops = this.loops.filter((_, i) => !gone("loop", i));
    this.opens = this.opens.filter((_, i) => !gone("open", i));
    this.selected = [];
    this.hoverItem = null;
    this.update();
  }

  /** Right press: a cut line may start (not while mirroring / scaling, nor when a right drag moves the view — Settings → Keys). */
  rightDown(e: PointerEvent): void {
    this.slash = null;
    const g = dragGesture(e), a = this.planeAt(e);
    if (!a || this.mirroring || this.scaling || (g && navAction(this.host.viewport.nav, g))) return;
    this.slash = { sx: e.clientX, sy: e.clientY, a, b: a, moved: false, hits: [] };
  }

  private dragSlash(e: PointerEvent): void {
    const sl = this.slash!;
    if (!(e.buttons & 2)) {
      // (let go off the view: dropped)
      this.slash = null;
      return this.update();
    }
    const b = this.planeAt(e);
    if (!b) return;
    if (!sl.moved && Math.hypot(e.clientX - sl.sx, e.clientY - sl.sy) < DRAG_PX) return;
    sl.moved = true;
    sl.b = b;
    sl.hits = this.slashHits(sl.a, b);
    this.update();
  }

  /** Right let go: after a drag, the segments the cut line crossed deleted (true: no right click). */
  rightUp(): boolean {
    const sl = this.slash;
    this.slash = null;
    if (!sl?.moved) return false;
    if (sl.hits.length) this.slashDelete(sl.hits);
    else this.update();
    return true;
  }

  /** The outlines' / paths' segments the line a–b crosses or touches (a circle: whole, j = -1). */
  private slashHits(a: P, b: P): { item: Item; j: number }[] {
    const cut: Curve = { kind: "line", a, b }, out: { item: Item; j: number }[] = [];
    const hit = (c: Curve | undefined) => !!c && crossings(cut, c).length > 0;
    this.loops.forEach((l, i) => {
      if (l.kind === "circle") {
        if (hit(curvesOf([l], [])[0])) out.push({ item: { kind: "loop", i }, j: -1 });
      } else l.segs.forEach((g, j) => hit(curvesOf([], [g])[0]) && out.push({ item: { kind: "loop", i }, j }));
    });
    this.opens.forEach((o, i) => o.forEach((g, j) => hit(curvesOf([], [g])[0]) && out.push({ item: { kind: "open", i }, j })));
    return out;
  }

  /** Delete these segments (one undo step): an outline cut open leaves its other sides as paths, a path cut in the middle two paths. */
  private slashDelete(hits: { item: Item; j: number }[]): void {
    if (this.moving) this.endMove(true);
    this.pushUndo(JSON.stringify(this.state()));
    this.version++;
    const cutAt = (kind: Item["kind"], i: number) => new Set(hits.filter((h) => h.item.kind === kind && h.item.i === i).map((h) => h.j));
    /** The runs of segments between the cut ones (closed: round past the end). */
    const runs = (segs: Seg[], cut: Set<number>, closed: boolean): Seg[][] => {
      const n = segs.length, start = closed ? [...cut][0] + 1 : 0, out: Seg[][] = [];
      let run: Seg[] = [];
      for (let k = 0; k < n; k++) {
        const j = (start + k) % n;
        if (cut.has(j)) {
          if (run.length) out.push(run);
          run = [];
        } else run.push(segs[j]);
      }
      if (run.length) out.push(run);
      return out;
    };
    const loops: Loop[] = [], opens: Seg[][] = [];
    this.loops.forEach((l, i) => {
      const cut = cutAt("loop", i);
      if (!cut.size) loops.push(l);
      else if (l.kind === "path") opens.push(...runs(l.segs, cut, true));
    });
    this.opens.forEach((o, i) => {
      const cut = cutAt("open", i);
      if (!cut.size) opens.push(o);
      else opens.push(...runs(o, cut, false));
    });
    this.loops = loops;
    this.opens = opens;
    this.selected = [];
    this.hoverItem = null;
    this.roundPicks = [];
    this.bridge = [];
    this.host.toast(`Deleted ${hits.length} ${hits.length > 1 ? "lines" : "line"} — Ctrl+Z: undo`);
    this.update();
  }

  down(e: PointerEvent): void {
    if (e.button !== 0) return;
    if (this.mode === "guide") return this.guideClick(e);
    if (this.mode === "scan") {
      const at = this.planeAt(e);
      if (!at) return;
      if (this.scanFirst) {
        const a = this.scanFirst;
        this.scanFirst = null;
        return this.setScanArea(a, at);
      }
      this.scanDrag = { x: e.clientX, y: e.clientY, at, to: at, moved: false };
      return this.update();
    }
    if (this.mode === "picture") {
      const at = this.planeAt(e), grip = this.picGripAt(e);
      if (grip && at && this.pic) {
        this.picGrip.drag = { kind: grip, at, w: this.pic.w, turned: this.pic.turned };
        return this.update();
      }
      // A first click off the picture (no Match going on) only ends Picture mode — back to what it was.
      if (at && !this.picPts.length && !this.onPicture(at)) return this.setMode(this.prevMode);
      // (Match's last 2 points are on the model: those are clicks, not drags)
      if (this.pic && at) this.picDrag = { x: e.clientX, y: e.clientY, at, c0: this.pic.c, moved: false };
      return;
    }
    if (this.mode === "select" && this.mirroring) {
      this.mirroring.hover = this.mirrorAt(e);
      return this.endMirror(true); // (a mark: that copy kept; a click away: none)
    }
    if (this.mode === "select") {
      if (this.moving) {
        const h = this.moveHandleAt(e), q = this.planeAt(e);
        if (!h || !q) return this.endMove(true); // (a click away from the gizmo: done)
        Object.assign(this.moving, { handle: h, grab: q, d0: this.moving.d });
        return this.update();
      }
      if (this.scaling) {
        const h = this.handleAt(e), q = this.planeAt(e);
        if (!h || !q) return this.endScale(true); // (a click away from the handles: done)
        Object.assign(this.scaling, { handle: h, grab: q, k0: [this.scaling.kx, this.scaling.ky], a0: this.scaling.ang, eGrab: [...this.scaling.e], eDir: h === "e0" ? this.endOut(0) : h === "e1" ? this.endOut(1) : undefined });
        return this.update();
      }
      const pt = this.splineHandleAt(e);
      if (pt) {
        const segs0 = pt.item.kind === "loop" ? (this.loops[pt.item.i] as Extract<Loop, { kind: "path" }>).segs : this.opens[pt.item.i];
        this.ptDrag = { ...pt, snap: JSON.stringify(this.state()), moved: false, segs0 };
        return this.update();
      }
      const it = this.itemAt(e);
      const gi = it ? -1 : this.guideIndexAt(e);
      if (gi >= 0) {
        // A guide line (off the outlines): selected (Shift: added / taken off)
        const had = this.selGuides.includes(gi);
        if (e.shiftKey || e.ctrlKey || e.metaKey) this.selGuides = had ? this.selGuides.filter((x) => x !== gi) : [...this.selGuides, gi];
        else (this.selGuides = [gi]), (this.selected = []);
        return this.update();
      }
      if (!(e.shiftKey || e.ctrlKey || e.metaKey)) this.selGuides = [];
      if (!it) {
        // Empty space: a box (dragged) — or, just a click, nothing selected (Shift / Ctrl: as it was)
        const add = e.shiftKey || e.ctrlKey || e.metaKey;
        this.boxSel = { x: e.clientX, y: e.clientY, x2: e.clientX, y2: e.clientY, add, base: add ? [...this.selected] : [], el: null };
        if (!add) this.selected = [];
        return this.update();
      }
      const wasSelected = !!it && this.selected.some((s) => sameItem(s, it));
      // (an outline joined to others brings its whole group along)
      const group = it ? this.groupOf(it) : [];
      if (e.shiftKey) {
        if (it) this.selected = wasSelected ? this.selected.filter((s) => !group.some((g) => sameItem(g, s))) : [...this.selected, ...group];
      } else if (!wasSelected) this.selected = group;
      // On a selected outline / path: dragging from here moves the selection.
      const at = it && this.selected.some((s) => sameItem(s, it)) ? this.planeAt(e) : null;
      this.drag = at && it ? { x: e.clientX, y: e.clientY, at, loops: this.loops, opens: this.opens, snap: JSON.stringify(this.state()), moved: false, item: it, wasSelected } : null;
      return this.update();
    }
    if (this.mode === "round") {
      if (this.roundGripAt(e)) {
        this.roundGrip.drag = true;
        return this.update();
      }
      return this.roundPick();
    }
    const prev = this.lastDown, now = performance.now();
    const lines = this.mode === "line" || this.mode === "arc" || this.mode === "curve";
    const double = lines && !!prev && now - prev.t < 400 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 5;
    this.lastDown = double ? null : { t: now, x: e.clientX, y: e.clientY };
    // The 2nd click of a double-click only ends the lines (on an arc it would start another one) —
    // or, when the 1st click closed the outline (on its start point), does nothing.
    if (double) return this.first ? this.endLines() : undefined;
    const p = this.pointAt(e);
    if (p) this.click(p);
  }

  /**
   * Enter / double-click: the lines being drawn end here, open (a path) — unless both ends lie on one
   * straight edge of a closed outline (e.g. a half circle on a rectangle's side): closed along it.
   */
  private endLines(): void {
    if (this.mode === "rect" || this.mode === "circle" || !this.first) return;
    this.pushUndo(JSON.stringify(this.state()));
    this.version++;
    if (this.mode === "curve") {
      // (two points: a straight line)
      const q = [this.first, ...this.thru];
      if (q.length === 2) this.opens.push([{ kind: "line", a: q[0], b: q[1] }]);
      else if (q.length > 2) this.opens.push([controlCurve(q, false)]);
      this.thru = [];
    } else if (this.path.length) {
      const closing: Seg = { kind: "line", a: this.cur!, b: this.first };
      const near = this.nearStart();
      if (near) this.loops.push({ kind: "path", segs: near });
      else if (this.onOneEdge(this.first, this.cur!) && polyArea([...this.path, closing].flatMap(segPoints)) > 1e-9) this.loops.push({ kind: "path", segs: [...this.path, closing] });
      else this.opens.push(this.path);
    }
    this.path = [];
    this.first = null;
    this.arcEnd = null;
    this.update();
  }

  /**
   * Ended just short of the start point (within a few pixels — a click that missed it): the
   * outline with its last line / arc moved to end exactly there; null if it isn't that close.
   */
  private nearStart(): Seg[] | null {
    const first = this.first!, end = this.cur!, vp = this.host.viewport;
    const a = vp.toScreen(this.world(first)), b = vp.toScreen(this.world(end));
    if (same(first, end) || Math.hypot(a.x - b.x, a.y - b.y) > NEAR_START_PX) return null;
    const last = this.path[this.path.length - 1];
    const moved: Seg | null = last.kind === "line" ? (same(last.a, first) ? null : { ...last, b: first }) : last.kind === "arc" ? threePointArc(last.a, last.m, first) : null;
    if (!moved) return null;
    const segs = [...this.path.slice(0, -1), moved];
    return polyArea(segs.flatMap(segPoints)) > 1e-9 ? segs : null;
  }

  /** Whether a and b both lie on one straight edge of a closed outline. */
  private onOneEdge(a: P, b: P): boolean {
    if (same(a, b)) return false;
    const on = (p: P, s: P, t: P) => {
      const d = sub(t, s), l = len(d), u = dot(sub(p, s), d) / (l * l);
      return l > 1e-9 && u > -1e-9 && u < 1 + 1e-9 && Math.abs(cross(d, sub(p, s))) / l < 1e-6;
    };
    return this.loops.some((l) => l.kind === "path" && l.segs.some((g) => g.kind === "line" && on(a, g.a, g.b) && on(b, g.a, g.b)));
  }

  /** A click (or typed point) at p in the current mode. */
  private click(p: P): void {
    const snap = JSON.stringify(this.state());
    let changed = true;
    if (this.mode === "rect" || this.mode === "circle") {
      if (!this.anchor) this.anchor = p;
      else if (this.mode === "rect") {
        const a = this.anchor;
        if (Math.abs(p[0] - a[0]) < 1e-9 || Math.abs(p[1] - a[1]) < 1e-9) return;
        const c: P[] = [a, [p[0], a[1]], p, [a[0], p[1]]];
        this.loops.push({ kind: "path", segs: c.map((q, i) => ({ kind: "line", a: q, b: c[(i + 1) % 4] }) as Seg) });
        this.anchor = null;
      } else {
        const r = dist(p, this.anchor);
        if (r < 1e-9) return;
        this.loops.push({ kind: "circle", c: this.anchor, r });
        this.anchor = null;
      }
    } else if (!this.first) {
      if (this.mode === "curve" || !this.resume(p)) this.first = p;
    } else if (this.mode === "curve") {
      changed = this.addCurvePoint(p);
    } else {
      changed = this.addSegment(p);
    }
    if (!changed) return;
    this.pushUndo(snap);
    this.version++;
    this.typed = "";
    this.update();
  }

  /**
   * A click on an end of an open path picks that path up again: drawing goes on from there (its
   * other end becomes the start point, so clicking it closes the outline).
   */
  private resume(p: P): boolean {
    for (const [i, o] of this.opens.entries()) {
      const flip = same(p, o[0].a) && !same(p, o[o.length - 1].b);
      if (!flip && !same(p, o[o.length - 1].b)) continue;
      this.path = flip ? [...o].reverse().map(revSeg) : [...o];
      this.first = this.path[0].a;
      this.opens = this.opens.filter((_, k) => k !== i);
      return true;
    }
    return false;
  }

  /** Curve: its next control point — on the start point (after 2 more), it closes into an outline. */
  private addCurvePoint(p: P): boolean {
    const first = this.first!;
    if (same(p, this.cur!)) return false;
    if (same(p, first)) {
      if (this.thru.length < 2) return false;
      this.loops.push({ kind: "path", segs: [controlCurve([first, ...this.thru], true)] });
      this.thru = [];
      this.first = null;
      return true;
    }
    this.thru.push(p);
    return true;
  }

  /** Next line / arc of the outline being drawn, to p; closes the outline at its start point. */
  private addSegment(p: P): boolean {
    const from = this.cur!;
    let g: Seg | null;
    if (this.mode === "line") {
      if (same(p, from)) return false;
      g = { kind: "line", a: from, b: p };
    } else if (!this.path.length && !this.arcEnd) {
      // First arc: its end point (with a typed radius, no further than the circle reaches).
      if (same(p, from)) return false;
      if (this.arcR && dist(p, from) > 2 * this.arcR + 2e-6) {
        this.host.hint(`Sketch: with R ${num(this.arcR)} the arc's ends can be at most ${num(2 * this.arcR)} mm apart`);
        return false;
      }
      this.arcEnd = p;
      return true;
    } else if (this.path.length === 1 && this.path[0].kind === "arc" && same(p, this.first!)) {
      // Back to the start after just one arc: close with a straight line — a half circle, not a full one.
      g = { kind: "line", a: from, b: p };
    } else {
      // (on from a segment, straight ahead with no radius typed: a line)
      g = this.arcAt(from, p) ?? (this.path.length && !this.arcR && !same(p, from) ? { kind: "line", a: from, b: p } : null);
      if (!g) return false;
      this.arcEnd = null;
      this.arcR = null;
    }
    if (!g) return false;
    const closes = same(g.b, this.first!);
    if (closes && this.path.length === 0 && g.kind === "line") return false; // straight back to the start
    // A line straight on from the last one (the straight-on lock): one longer line, no point in between
    const last = this.path[this.path.length - 1];
    if (g.kind === "line" && last?.kind === "line" && same(last.b, g.a)) {
      const u = sub(last.b, last.a), v = sub(g.b, g.a);
      if (dot(u, v) > 0 && Math.abs(cross(u, v)) <= 1e-9 * len(u) * len(v)) {
        this.path.pop();
        g = { kind: "line", a: last.a, b: g.b };
      }
    }
    this.path.push(g);
    if (closes) {
      this.loops.push({ kind: "path", segs: this.path });
      this.path = [];
      this.first = null;
    }
    return true;
  }


  /**
   * The arc a click at p adds: on from the last segment (tangent), or a first arc through p to its
   * end. With a typed radius the radius is fixed: p only picks where the arc ends (on from a
   * segment, near a quarter / half / three-quarter turn it snaps there) or which way a first arc bulges.
   */
  private arcAt(from: P, p: P): Seg | null {
    const r = this.arcR;
    if (this.path.length) {
      const t = endDir(this.path[this.path.length - 1]);
      if (!r) return tangentArc(from, t, p);
      const sd = cross(t, sub(p, from)) < 0 ? -1 : 1; // bends toward the cursor's side
      const c = add(from, mul([-t[1] * sd, t[0] * sd], r));
      const ang = (q: P) => Math.atan2(q[1] - c[1], q[0] - c[0]);
      const a0 = ang(from);
      let sweep = sd > 0 ? wrap(ang(p) - a0) : wrap(a0 - ang(p));
      const quarter = Math.round(sweep / (Math.PI / 2)) * (Math.PI / 2);
      if (!this.free && quarter > 0 && quarter < TAU && Math.abs(sweep - quarter) < (5 * Math.PI) / 180) sweep = quarter;
      if (sweep < 1e-6) return null;
      let end: P = [c[0] + r * Math.cos(a0 + sd * sweep), c[1] + r * Math.sin(a0 + sd * sweep)];
      if (this.first && dist(end, this.first) < 1e-6) end = this.first; // back at the start: close exactly
      return tangentArc(from, t, end);
    }
    if (!this.arcEnd) return null;
    if (!r) {
      // Through the cursor — within 5° of a half circle: exactly one.
      const g = threePointArc(from, p, this.arcEnd), k = g && arcGeom(g as Extract<Seg, { kind: "arc" }>);
      if (!g || !k || this.free || Math.abs(Math.abs(k.sweep) - Math.PI) > (5 * Math.PI) / 180) return g;
      const u = norm(sub(this.arcEnd, from)), sd = cross(u, sub(p, from)) < 0 ? -1 : 1, half = dist(from, this.arcEnd) / 2;
      return threePointArc(from, add(mul(add(from, this.arcEnd), 0.5), mul([-u[1] * sd, u[0] * sd], half)), this.arcEnd);
    }
    // Fixed radius through both ends, bulging toward the cursor (the shorter way round).
    const b = this.arcEnd, half = dist(from, b) / 2;
    if (r < half - 1e-6) return null;
    const u = norm(sub(b, from)), sd = cross(u, sub(p, from)) < 0 ? -1 : 1, n: P = [-u[1] * sd, u[0] * sd];
    // (R within 1e-6 of half the distance: exactly a half circle)
    const mid = mul(add(from, b), 0.5), h = Math.abs(r - half) < 1e-6 ? 0 : Math.sqrt(Math.max(0, r * r - half * half));
    return threePointArc(from, add(sub(mid, mul(n, h)), mul(n, r)), b);
  }

  // ------------------------------------------------------------ keys

  key(e: KeyboardEvent): boolean {
    const k = e.key;
    if (this.mirroring) {
      // (Esc: none; Enter: the copy shown kept; M again: none; any other key: none, then the key as usual)
      if (k === "Escape" || k === "m" || k === "M") {
        this.endMirror(false);
        return true;
      }
      if (k === "Enter") {
        this.endMirror(true);
        return true;
      }
      this.endMirror(false);
    }
    if ((k === "m" || k === "M") && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      this.startMirror();
      return true;
    }
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "z" && !e.shiftKey) {
      this.undo();
      return true;
    }
    // Ctrl+A: every outline and path selected (in Select — what was being drawn dropped, as Esc)
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && k.toLowerCase() === "a") {
      if (this.scaling) this.endScale(true);
      if (this.moving) this.endMove(true);
      if (this.mode !== "select") this.setMode("select");
      this.selected = [...this.loops.map((_, i): Item => ({ kind: "loop", i })), ...this.opens.map((_, i): Item => ({ kind: "open", i }))];
      this.update();
      return true;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    if (this.mode === "scan") {
      // Esc drops the area (nothing: back to drawing, below); Enter adds what was found; no typed numbers
      if (k === "Escape" && (this.scanFirst || this.scanArea || this.scanDrag)) {
        this.scanFirst = this.scanArea = this.scanFound = this.scanDrag = null;
        this.update();
        return true;
      }
      if (k === "Enter") {
        this.scanAdd();
        return true;
      }
      if (/^[0-9.,\-]$/.test(k)) return true;
    }
    if (k === "Escape" && this.scaling && !this.typed) {
      this.endScale(false);
      return true;
    }
    if (k === "Escape" && this.moving && !this.typed) {
      this.endMove(false);
      return true;
    }
    if ((k === "g" || k === "G") && !e.shiftKey) {
      if (this.mode === "select") this.startMove();
      else this.host.hint("Move: select outlines / paths first (Esc: Select, click them), then G");
      return true;
    }
    if (k === "Escape") {
      if (this.typed) this.typed = "";
      else if (this.roundPicks.length || this.bridge.length) (this.roundPicks = []), (this.bridge = []);
      else if (this.guideFrom) this.guideFrom = null;
      else if (this.picPts.length) this.picPts = [];
      else if (this.arcR) this.arcR = null;
      else if (this.first || this.arcEnd || this.anchor) {
        this.pushUndo(JSON.stringify(this.state()));
        this.version++;
        this.path = [];
        this.thru = [];
        this.first = this.arcEnd = this.anchor = null;
      } else if (this.mode !== "select") {
        this.setMode("select"); // nothing being drawn: Select
        return true;
      } else if (this.selected.length || this.selGuides.length) (this.selected = []), (this.selGuides = []);
      else this.host.hint("Sketch: click Exit Sketch to keep the closed outlines as faces");
      this.update();
      return true;
    }
    if ((k === "s" || k === "S") && !e.shiftKey && this.mode === "select") {
      if (!this.scaling) this.startScale();
      return true;
    }
    if ((k === "d" || k === "D") && e.shiftKey) {
      // A guide line selected (no outlines): a copy slid off it, as Guide does — move it, click / type how far
      if (this.mode === "select" && this.selGuides.length && !this.selected.length) {
        const g = this.guides[this.selGuides[this.selGuides.length - 1]];
        this.setMode("guide");
        this.guideFrom = g;
        this.cursor = this.last && this.pointAt(this.last);
        this.host.hint("Copy of the guide line: move it off and click — or type how far + Enter (Tab) · Esc: none");
        this.update();
        return true;
      }
      this.duplicateSelected();
      return true;
    }
    if ((k === "j" || k === "J") && !e.shiftKey) {
      this.join();
      return true;
    }
    if (k === "Delete" && this.mode === "picture" && this.pic) {
      this.removePicture();
      this.host.toast("Picture removed");
      this.setMode("select");
      return true;
    }
    if ((k === "Delete" || k === "Backspace") && this.mode === "select" && (this.selected.length || this.selGuides.length)) {
      if (this.selGuides.length) {
        // (selected guide lines: gone, with any outlines selected too — one undo step)
        this.pushUndo(JSON.stringify(this.state()));
        this.version++;
        const n = this.selGuides.length;
        this.guides = this.guides.filter((_, i) => !this.selGuides.includes(i));
        this.selGuides = [];
        this.hoverGuide = -1;
        if (this.selected.length) {
          const gone = (kind: Item["kind"], i: number) => this.selected.some((x) => x.kind === kind && x.i === i);
          this.loops = this.loops.filter((_, i) => !gone("loop", i));
          this.opens = this.opens.filter((_, i) => !gone("open", i));
          this.selected = [];
        }
        this.host.hint(`${n > 1 ? `${n} guide lines` : "Guide line"} removed`);
        this.update();
        return true;
      }
      this.deleteSelected();
      return true;
    }
    const inch = typedUnit(this.typed, k); // 3.34in / 3.34" = 84.836 mm
    if (inch !== null || /^[0-9.,\-]$/.test(k) || (/^[xX*]$/.test(k) && /\d$/.test(this.typed))) {
      this.typed = inch ?? this.typed + (k === "*" ? "x" : k.toLowerCase()); // 23x30 = 23,30
      this.update();
      return true;
    }
    if (k === "Backspace") {
      if (this.typed) this.typed = this.typed.slice(0, -1);
      else this.undo();
      this.update();
      return true;
    }
    if (k === "Enter") {
      if (this.typed) this.applyTyped();
      else if (this.scaling) this.endScale(true);
      else if (this.moving) this.endMove(true);
      else if (this.mode === "round") this.roundDone();
      else if ((this.mode === "arc" || this.mode === "line" || this.mode === "curve") && this.first) {
        // Nothing typed: done drawing — an arc shown (e.g. after typing its radius) is placed first.
        if (this.mode === "arc" && this.cursor && this.cur && (this.path.length || this.arcEnd) && this.arcAt(this.cur, this.cursor)) this.click(this.cursor);
        this.endLines();
      }
      return true;
    }
    if (k === "Tab") {
      this.dialog();
      return true;
    }
    if ((k === "L" || k === "l") && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      this.setMode("guide");
      return true;
    }
    // (Shift+A: the Spline's key, before the Curve took its place)
    if ((k === "C" || k === "c" || k === "A" || k === "a") && e.shiftKey) {
      this.setMode("curve");
      return true;
    }
    const mode = ({ l: "line", a: "arc", r: "rect", c: "circle", f: "round" } as Record<string, Mode>)[k.toLowerCase()];
    if (mode && !e.shiftKey) {
      this.setMode(mode);
      return true;
    }
    return false;
  }

  private setMode(mode: Mode): void {
    this.endMirror(false);
    if (this.scaling) this.endScale(false);
    if (this.moving) this.endMove(true); // (moved with the gizmo: kept)
    // (a line being drawn ends here, as with Enter — while still in its tool, so undo goes back to it)
    if (this.first && (mode === "select" || mode === "round" || mode === "scan" || (mode === "curve") !== (this.mode === "curve"))) this.endLines();
    if (mode === "picture" && this.mode !== "picture") this.prevMode = this.mode;
    // (corners picked to round: rounded on the way out, as lines being drawn end)
    if (this.mode === "round" && mode !== "round" && (this.roundPicks.length || this.bridge.length === 2)) this.roundDone();
    this.mode = mode;
    this.typed = "";
    this.arcEnd = null;
    this.arcR = null;
    if (mode !== "rect" && mode !== "circle") this.anchor = null;
    this.hoverItem = null;
    this.roundHover = null;
    this.roundPicks = [];
    this.bridge = [];
    this.roundGrip = { hover: false, drag: false };
    this.guideFrom = this.guideHover = null;
    this.selGuides = [];
    this.hoverGuide = -1;
    this.picPts = [];
    this.picDrag = null;
    this.picGrip = { hover: null, drag: null };
    if (mode !== "scan") this.scanArea = this.scanFound = null;
    this.scanFirst = this.scanDrag = null;
    if (mode === "picture" || mode === "scan") {
      this.selected = [];
      this.aligned = [];
      this.host.viewport.showSnapMarker(null);
      this.cursor = this.last && this.planeAt(this.last);
    } else if (mode === "select" || mode === "round") {
      this.cursor = null;
      this.aligned = [];
      this.host.viewport.showSnapMarker(null);
      if (mode === "round") this.selected = [];
      if (this.last && mode === "round") this.roundHover = this.roundAt(this.last);
      else if (this.last) this.hoverItem = this.itemAt(this.last);
    } else {
      this.selected = [];
      if (this.last) this.cursor = this.pointAt(this.last);
    }
    this.update();
  }

  /** Scan's box shows its settings and what was found (fields being changed left as they are). */
  private syncScanBox(): void {
    const o = SketchTool.scanOpts, f = this.scanFound, q = <T extends Element>(sel: string) => this.panel.querySelector<T>(sel);
    const set = (el: HTMLInputElement | HTMLSelectElement | null, v: string) => el && el !== document.activeElement && el.value !== v && (el.value = v);
    const dark = Math.round(100 * (o.dark ?? f?.level ?? 0.5));
    set(q("[data-scan=kind]"), o.kind);
    set(q("[data-scan=dark]"), String(dark));
    set(q("[data-scan=specks]"), String(o.specks));
    const even = q<HTMLInputElement>("[data-scan=even]"), smooth = q<HTMLInputElement>("[data-scan=smooth]");
    if (even) even.checked = o.even;
    if (smooth) smooth.checked = o.smooth;
    const out = q("[data-scan-out=dark]");
    if (out) out.textContent = `${dark}%${o.dark === null ? " auto" : ""}`;
    const auto = q<HTMLButtonElement>("[data-act=scan-auto]");
    if (auto) auto.disabled = o.dark === null;
    const found = q("[data-scan-out=found]"), n = f?.loops.length ?? 0, m = f?.opens.length ?? 0;
    if (found) found.textContent = !this.scanArea ? "drag over the picture" : n || m ? [n ? `${n} outline${n > 1 ? "s" : ""}` : "", m ? `${m} path${m > 1 ? "s" : ""}` : ""].filter(Boolean).join(" · ") : "nothing found";
    const add = q<HTMLButtonElement>("[data-act=scan-add]");
    if (add) add.disabled = !(n || m);
  }

  /**
   * Typed numbers + Enter: line length (or dx,dy); rectangle w,h (or wxh); circle radius (or diameter: File → Settings); arc radius; x,y for
   * a first point.
   */
  private applyTyped(): void {
    const vals = this.typed.split(/[,x]/).filter((s) => s !== "").map(parseLen);
    this.typed = "";
    if (!vals.length || vals.some((v) => !Number.isFinite(v))) return this.update();
    if (this.mode === "picture") {
      // A % scales the picture about its centre.
      if (this.pic && vals[0] > 0) this.placePicture(vals[0] / 100);
      return this.update();
    }
    if (this.mode === "select") {
      // Select: a % scales the selection about its centre (also without S); dx,dy moves it exactly.
      const lastEnd = this.scaling?.last;
      if (lastEnd && vals.length === 1) {
        // (after dragging a path end: how far to extend it — Shift-dragged: both ends)
        const sc = this.scaling!;
        sc.e = lastEnd.both ? [vals[0], vals[0]] : lastEnd.k ? [sc.e[0], vals[0]] : [vals[0], sc.e[1]];
        this.reshape();
        return this.endScale(true);
      }
      if (this.selected.length && vals.length === 1) {
        if (!(vals[0] > 0)) return this.update();
        if (!this.scaling) this.startScale();
        if (!this.scaling) return this.update();
        this.scaleTo(vals[0] / 100);
        return this.endScale(true);
      }
      if (this.scaling && vals.length >= 2) {
        // While scaling: x%,y%
        if (this.scaleTo(vals[0] / 100, vals[1] / 100)) this.endScale(true);
        return this.update();
      }
      if (this.scaling) return this.update();
      if (this.moving && vals.length >= 2) {
        // While moving: dx,dy from where it was when G was pressed
        this.moveTo([vals[0], vals[1]]);
        return this.endMove(true);
      }
      if (this.selected.length && vals.length >= 2) {
        this.pushUndo(JSON.stringify(this.state()));
        this.translateSelection([vals[0], vals[1]]);
      } else this.host.hint("Sketch: select outlines / paths, then type dx,dy + Enter to move them");
      return this.update();
    }
    if (this.mode === "guide") {
      // Guide: a typed distance from the picked line, on the cursor's side
      if (this.guideFrom && vals.length && vals[0] >= 0) {
        const off = this.cursor ? this.guideOffset(this.cursor) : 1;
        this.addGuide(off < 0 ? -vals[0] : vals[0]);
      } else if (!this.guideFrom) this.host.hint("Guide: click a straight line first, then type how far from it + Enter");
      return this.update();
    }
    if (this.mode === "round") {
      // Fillet: a typed number is the radius (then click the corners).
      if (vals[0] > 0 && this.setRoundR(vals[0])) this.host.toast(`Fillet: R ${num(vals[0])} is too big there — R ${num(roundR)}, the largest that fits`);
      return this.update();
    }
    const c = this.cursor;
    if ((this.mode === "rect" || this.mode === "circle") && this.anchor) {
      const a = this.anchor;
      if (this.mode === "circle") return vals[0] > 0 ? this.click([a[0] + circleSize.radius(vals[0]), a[1]]) : this.update();
      const [w, h = w] = vals;
      const sx = c && c[0] < a[0] ? -1 : 1, sy = c && c[1] < a[1] ? -1 : 1;
      return this.click([a[0] + sx * Math.abs(w), a[1] + sy * Math.abs(h)]);
    }
    const from = this.mode === "rect" || this.mode === "circle" ? null : this.cur;
    if (!from) return vals.length >= 2 ? this.click([vals[0], vals[1]]) : this.update();
    if (this.mode === "arc") {
      // Arcs: a typed number is the radius; the mouse then picks where the arc ends.
      const r = vals[0];
      if (!(r > 0)) return this.update();
      // A first arc's ends are already placed: the radius must reach between them.
      const half = this.arcEnd ? dist(from, this.arcEnd) / 2 : 0;
      if (r < half - 1e-6) {
        this.host.toast(`Arc: R ${num(r)} is too small — the ends are ${num(2 * half)} mm apart, so R must be at least ${num(half)}`, "error");
        return this.update();
      }
      this.arcR = r;
      return this.update();
    }
    if (vals.length >= 2) return this.click(add(from, [vals[0], vals[1]]));
    const dir = c && !same(c, from) ? norm(sub(c, from)) : ([1, 0] as P);
    const end = add(from, mul(dir, vals[0]));
    // Typed back onto the start point: close there exactly.
    this.click(this.first && dist(end, this.first) < 1e-6 ? this.first : end);
  }

  private state(): State {
    return { loops: this.loops, opens: this.opens, path: this.path, first: this.first, arcEnd: this.arcEnd, anchor: this.anchor, thru: this.thru, mode: this.mode, guides: this.guides, taken: this.taken };
  }

  /**
   * Tab: exact values for what is being drawn (YDDD's Tab), filled in from the preview — the first point
   * (X, Y), a line (length, angle), an arc (radius, angle; a first arc: its end, then its radius), a
   * rectangle (width, height), a circle (radius), or the selection (ΔX, ΔY, scale %, rotate °).
   */
  private dialog(): void {
    const c = this.cursor, r4 = (n: number) => +n.toFixed(4);
    const deg = (d: P) => r4((Math.atan2(d[1], d[0]) * 180) / Math.PI);
    const ask = (title: string, fields: { label: string; value: number; min?: number; more?: boolean; focus?: boolean }[], ok: (v: number[]) => void) =>
      this.host.propsDialog(title, fields.map((f) => ({ ...f, value: r4(f.value) })), ok, "OK");
    const scaleFields = (x: number, y: number) => [{ label: "Scale (%)", value: 100, min: 0 }, { label: "X (%)", value: x, min: 0 }, { label: "Y (%)", value: y, min: 0 }];
    const factors = ([s, x, y]: number[]): P | null => (s > 0 && x > 0 && y > 0 ? [(s * x) / 1e4, (s * y) / 1e4] : (this.host.toast("Scale must be greater than 0", "error"), null));
    if (this.mode === "picture") {
      if (!this.pic) return;
      return ask("Scale picture", [{ label: "Scale (%)", value: 100, min: 0 }], ([k]) => {
        if (!(k > 0)) return this.host.toast("Scale must be greater than 0", "error");
        this.placePicture(k / 100);
        this.update();
      });
    }
    const rad = (a: number) => (a * Math.PI) / 180;
    if (this.scaling) {
      // While scaling / rotating: the overall % times X % / Y % (from the size before S), the turn.
      const sc = this.scaling;
      const endFields = sc.ends ? [{ label: "Extend start (mm)", value: r4(sc.e[0]), focus: sc.last?.k === 0 }, { label: "Extend end (mm)", value: r4(sc.e[1]), focus: sc.last?.k === 1 }] : [];
      return ask(sc.ends ? "Scale / rotate / extend" : "Scale / rotate", [...scaleFields(sc.kx * 100, sc.ky * 100), { label: "Rotate (°)", value: (sc.ang * 180) / Math.PI }, ...endFields], ([s, x, y, a, e0, e1]) => {
        const k = factors([s, x, y]);
        if (!k || !this.scaling) return;
        this.scaling.ang = rad(a || 0);
        if (this.scaling.ends) this.scaling.e = [e0 || 0, e1 || 0];
        if (this.scaleTo(k[0], k[1])) this.endScale(true);
      });
    }
    if (this.moving) {
      // While moving: ΔX / ΔY from where it was when G was pressed.
      const mv = this.moving;
      // (after dragging an arrow: just its field — the other behind More…)
      const k = mv.last === "x" ? 0 : mv.last === "y" ? 1 : -1;
      return ask(k >= 0 ? `Move along ${"XY"[k]} (last drag)` : "Move", [{ label: "ΔX (mm)", value: mv.d[0], more: k === 1, focus: k === 0 }, { label: "ΔY (mm)", value: mv.d[1], more: k === 0, focus: k === 1 }], ([dx, dy]) => {
        if (!this.moving) return;
        this.moveTo([dx || 0, dy || 0]);
        this.endMove(true);
      });
    }
    if (this.mode === "select") {
      if (!this.selected.length) return this.host.hint("Sketch: select outlines / paths first, then Tab to move, scale or rotate them exactly");
      return ask("Move / scale / rotate selection", [{ label: "ΔX (mm)", value: 0 }, { label: "ΔY (mm)", value: 0 }, ...scaleFields(100, 100), { label: "Rotate (°)", value: 0 }], ([dx, dy, s, x, y, a]) => {
        const k = factors([s, x, y]);
        if (!k) return;
        const before = JSON.stringify(this.state());
        if (dx || dy) this.translateSelection([dx, dy]);
        if (Math.abs(k[0] - 1) > 1e-12 || Math.abs(k[1] - 1) > 1e-12 || a) {
          this.startScale();
          this.scaling!.ang = rad(a || 0);
          const ok = this.scaleTo(k[0], k[1]);
          this.scaling = null;
          if (!ok) return this.update();
        }
        this.pushUndo(before); // (one undo step: the move, the scale and the turn)
        this.update();
      });
    }
    if (this.mode === "guide") {
      // Guide: how far from the picked line (on the cursor's side); nothing picked yet: say what to do
      if (!this.guideFrom) return this.host.hint("Guide: click a straight line first — then Tab for how far from it");
      const off = c ? this.guideOffset(c) : 0, side = off < 0 ? -1 : 1;
      return ask("Guide line", [{ label: "Distance from the line (mm)", value: r4(Math.abs(off)), min: 0 }], ([d]) => {
        if (!(d >= 0) || !this.guideFrom) return;
        this.addGuide(side * d);
      });
    }
    if (this.mode === "round") {
      return ask("Fillet", [{ label: "Radius (mm)", value: roundR, min: 0 }], ([r]) => {
        if (!(r > 0)) return this.host.toast("Fillet: the radius must be greater than 0", "error");
        if (this.setRoundR(r)) this.host.toast(`Fillet: R ${num(r)} is too big there — R ${num(roundR)}, the largest that fits`);
        this.update();
      });
    }
    if (this.mode === "rect" || this.mode === "circle") {
      if (!this.anchor && c) this.click(c); // (anchored where the cursor is)
      const a = this.anchor;
      if (!a) return this.host.hint("Sketch: move the cursor over the sketch, then press Tab");
      if (this.mode === "circle") return ask("Circle", [{ label: `${circleSize.label} (mm)`, value: circleSize.shown(c ? dist(c, a) : 10), min: 0 }], ([r]) => (r > 0 ? this.click([a[0] + circleSize.radius(r), a[1]]) : undefined));
      const sx = c && c[0] < a[0] ? -1 : 1, sy = c && c[1] < a[1] ? -1 : 1;
      return ask("Rectangle", [{ label: "Width (mm)", value: c ? Math.abs(c[0] - a[0]) : 20, min: 0 }, { label: "Height (mm)", value: c ? Math.abs(c[1] - a[1]) : 10, min: 0 }], ([w, h]) =>
        w > 0 && h > 0 ? this.click([a[0] + sx * w, a[1] + sy * h]) : this.host.toast("Width and height must be greater than 0", "error"));
    }
    const from = this.cur;
    if (!from) return ask("First point", [{ label: "X (mm)", value: c ? c[0] : 0 }, { label: "Y (mm)", value: c ? c[1] : 0 }], ([x, y]) => this.click([x, y]));
    const end = (len: number, angle: number): P => {
      const p = add(from, [len * Math.cos((angle * Math.PI) / 180), len * Math.sin((angle * Math.PI) / 180)]);
      return this.first && dist(p, this.first) < 1e-6 ? this.first : p; // (back on the start: close there exactly)
    };
    if (this.mode === "line" || (!this.path.length && !this.arcEnd)) {
      const d = c && !same(c, from) ? sub(c, from) : ([10, 0] as P);
      return ask(this.mode === "line" ? "Line" : this.mode === "curve" ? "Curve: the next control point" : "Arc: its end", [{ label: "Length (mm)", value: len(d), min: 0 }, { label: "Angle (°)", value: deg(d) }], ([l, a]) => (l > 0 ? this.click(end(l, a)) : undefined));
    }
    if (this.arcEnd) {
      const g = c && this.arcAt(from, c), k = g && arcGeom(g as Extract<Seg, { kind: "arc" }>);
      return ask("Arc", [{ label: "Radius (mm)", value: k ? k.r : dist(from, this.arcEnd) / 2, min: 0 }], ([r]) => {
        if (!(r > 0)) return;
        if (r < dist(from, this.arcEnd!) / 2 - 1e-6) return this.host.toast(`Arc: the radius must be at least ${num(dist(from, this.arcEnd!) / 2)} mm`, "error");
        this.arcR = r;
        const arc = this.arcAt(from, c ?? add(mul(add(from, this.arcEnd!), 0.5), [0, 1]));
        if (arc && arc.kind === "arc") this.click(arc.m);
      });
    }
    // On from a segment: radius and angle, bending toward the cursor's side.
    const t = endDir(this.path[this.path.length - 1]);
    const g = c && this.arcAt(from, c), k = g && arcGeom(g as Extract<Seg, { kind: "arc" }>);
    ask("Arc", [{ label: "Radius (mm)", value: k ? k.r : 10, min: 0 }, { label: "Angle (°)", value: k ? Math.abs((k.sweep * 180) / Math.PI) : 180, min: 0 }], ([r, a]) => {
      if (!(r > 0) || !(a > 0 && a < 360)) return this.host.toast("Arc: radius > 0 and angle between 0 and 360°", "error");
      const sd = c && cross(t, sub(c, from)) < 0 ? -1 : 1;
      const center = add(from, mul([-t[1] * sd, t[0] * sd], r));
      const a1 = Math.atan2(from[1] - center[1], from[0] - center[0]) + (sd * a * Math.PI) / 180;
      const p: P = [center[0] + r * Math.cos(a1), center[1] + r * Math.sin(a1)];
      this.arcR = null;
      this.click(this.first && dist(p, this.first) < 1e-6 ? this.first : p);
    });
  }

  /** Right click: to Select (the lines being drawn are kept, as with Enter); in Select, clears the selection. */
  rightClick(): void {
    if (this.mirroring) return this.endMirror(false);
    if (this.scaling) return this.endScale(false);
    if (this.moving) return this.endMove(false);
    if (this.mode !== "select") return this.setMode("select");
    this.selected = [];
    this.update();
  }

  /** Undo the last sketch step (Ctrl+Z / Backspace). */
  undo(): void {
    if (this.mirroring) return this.endMirror(false);
    if (this.scaling) return this.endScale(false);
    if (this.moving) return this.endMove(false);
    if (this.roundPicks.length || this.bridge.length) {
      // (picked corners / circles, not rounded yet: unpicked)
      this.roundPicks = [];
      this.bridge = [];
      return this.update();
    }
    const s = this.undoStack.pop();
    if (!s) return this.host.hint("Sketch: nothing to undo");
    this.redoStack.push(JSON.stringify(this.state()));
    this.restore(JSON.parse(s) as State);
  }

  /** Redo the last step undone. */
  redo(): void {
    if (this.scaling) this.endScale(false);
    if (this.moving) this.endMove(false);
    const s = this.redoStack.pop();
    if (!s) return this.host.hint("Sketch: nothing to redo");
    this.undoStack.push(JSON.stringify(this.state()));
    this.restore(JSON.parse(s) as State);
  }

  /** The sketch as it was in `st` (Undo / Redo). */
  private restore(st: State): void {
    ({ loops: this.loops, opens: this.opens, path: this.path, first: this.first, arcEnd: this.arcEnd, anchor: this.anchor } = st);
    this.thru = st.thru ?? [];
    this.guides = st.guides ?? [];
    const was = this.taken.join();
    this.taken = st.taken ?? [];
    if (this.taken.join() !== was) this.host.sketchTakenChanged?.(this.taken);
    this.guideFrom = null;
    this.selGuides = [];
    this.hoverGuide = -1;
    // Back to something half drawn (e.g. lines a right click ended): the tool that was drawing it, to go on —
    // not Select, where its points would be left as loose dots.
    const drawing = !!(st.first || st.arcEnd || st.anchor);
    if (drawing && st.mode && st.mode !== "select" && st.mode !== "picture" && st.mode !== this.mode) {
      this.mode = st.mode;
      this.typed = "";
      this.cursor = this.last && this.pointAt(this.last);
    }
    this.arcR = null;
    this.selected = [];
    this.hoverItem = null;
    this.version++;
    this.update();
  }

  // ------------------------------------------------------------ done

  /** Done: the closed outlines become flat faces. */
  private kernelLoop(l: Loop): SketchLoop {
    return l.kind === "circle"
      ? { kind: "circle", c: this.v3(l.c), r: l.r }
      : { kind: "path", segs: l.segs.map((g) => this.kernelSeg(g)) };
  }

  private kernelSeg(g: Seg): Extract<SketchLoop, { kind: "path" }>["segs"][number] {
    if (g.kind === "line") return { kind: "line", a: this.v3(g.a), b: this.v3(g.b) };
    if (g.kind === "arc") return { kind: "arc", a: this.v3(g.a), m: this.v3(g.m), b: this.v3(g.b) };
    return { kind: "spline", pts: g.pts.map((p) => this.v3(p)), w: g.w };
  }

  /** The face(s) of the outlines joined in group g (with their holes): merged into one where they touch / overlap. */
  /**
   * nest(this.loops), worked out again only when the outlines change — it's asked on every redraw (the list is changed
   * in place too: kept by its outlines, each a new object when edited).
   */
  private nested(): { outer: number; holes: number[] }[] {
    const c = this.nestCache, L = this.loops;
    if (!c || c.loops.length !== L.length || c.loops.some((l, i) => l !== L[i])) this.nestCache = { loops: [...L], groups: nest(L) };
    return this.nestCache!.groups;
  }
  private nestCache: { loops: Loop[]; groups: { outer: number; holes: number[] }[] } | null = null;

  private groupFaces(g: number, groups = this.nested()): Shape[] {
    return regionFaces(this.groupRegion(g, groups), this.frame.z.toArray() as V3);
  }

  /** Group g as a region: the outlines joined first, then their holes cut out of that — a hole may lie across two of them (see nest). */
  private groupRegion(g: number, groups = this.nested()): SketchRegion {
    const mine = groups.filter((x) => this.loops[x.outer].g === g);
    return { cut: { join: mine.map((x) => ({ outer: this.kernelLoop(this.loops[x.outer]), holes: [] })) }, by: mine.flatMap((x) => x.holes).map((h) => this.kernelLoop(this.loops[h])) };
  }

  /** Joined outlines on screen: their merged shape (fill + outline), worked out again only when the sketch changes. */
  private groupView(g: number): { tris: THREE.BufferGeometry; lines: THREE.BufferGeometry } | null {
    if (this.groupCache?.version !== this.version) this.groupCache = { version: this.version, views: new Map() };
    const views = this.groupCache.views;
    if (!views.has(g)) {
      const view = (m: RegionMesh) => {
        const tris = new THREE.BufferGeometry();
        tris.setAttribute("position", new THREE.Float32BufferAttribute(m.pos, 3));
        tris.setIndex(Array.isArray(m.idx) ? m.idx : new THREE.Uint32BufferAttribute(m.idx, 1));
        const lines = new THREE.BufferGeometry();
        lines.setAttribute("position", new THREE.Float32BufferAttribute(m.seg, 3));
        return { tris, lines };
      };
      if (nativeRegions()) {
        // (natively: shown outline by outline until the merged mesh has come; can't be merged: stays so)
        const cache = this.groupCache;
        views.set(g, null);
        void nativeRegionMesh(this.groupRegion(g), this.frame.z.toArray() as V3).then(
          (m) => {
            if (this.gone || this.groupCache !== cache) return;
            views.set(g, view(m));
            this.update();
          },
          () => {},
        );
      } else {
        try {
          views.set(g, view(regionMesh(this.groupFaces(g))));
        } catch {
          views.set(g, null); // (can't be merged: shown outline by outline)
        }
      }
    }
    return views.get(g) ?? null;
  }

  private finish(): void {
    if (this.roundPicks.length || this.bridge.length === 2) this.roundDone();
    // (a bridge still coming from the native kernel: the sketch's Done once it's in)
    if (this.bridgeWaiting) return void (this.afterBridge = () => this.finish());
    const groups = this.nested();
    // (kernel=native: the faces and paths made in the doc kernel — native bodies)
    if (this.finishNative(groups)) return;
    try {
      const n = this.frame.z.toArray() as V3;
      // Faces of each outline (with its holes); outlines joined with J are merged into one face.
      const faces = groups.filter((x) => this.loops[x.outer].g === undefined).flatMap((x) => sketchFaces(this.kernelLoop(this.loops[x.outer]), x.holes.map((h) => this.kernelLoop(this.loops[h])), n)) as Shape[];
      for (const g of new Set(this.loops.map((l) => l.g).filter((x): x is number => x !== undefined))) faces.push(...this.groupFaces(g, groups));
      // Open lines (also the ones still being drawn) become paths.
      const opens = this.path.length ? [...this.opens, this.path] : this.opens;
      this.done(faces, opens.map((o) => sketchPath(o.map((g) => this.kernelSeg(g)))), this.guides3D());
    } catch (e) {
      this.host.toast(e instanceof Error ? e.message : String(e), "error");
    }
  }

  /** finish's faces made natively (sketchNative.ts nativeSketchFaces); false: not natively — finish makes them here. */
  private finishing = false;
  private finishNative(groups: ReturnType<SketchTool["nested"]>): boolean {
    if (this.finishing) return true;
    const n = this.frame.z.toArray() as V3;
    const outlines = groups.filter((x) => this.loops[x.outer].g === undefined).map((x) => ({ outer: this.kernelLoop(this.loops[x.outer]), holes: x.holes.map((h) => this.kernelLoop(this.loops[h])) }));
    const regions = [...new Set(this.loops.map((l) => l.g).filter((x): x is number => x !== undefined))].map((g) => this.groupRegion(g, groups));
    const made = nativeSketchFaces(outlines, regions, n);
    if (!made) return false;
    // (the open lines' paths made in the doc kernel too: native path bodies — mainNative nativePath)
    const opens = this.path.length ? [...this.opens, this.path] : this.opens;
    const paths = Promise.all(opens.map((o) => nativePath("sketchPath", [o.map((g) => this.kernelSeg(g))])));
    const guides = this.guides3D();
    this.finishing = true;
    void Promise.all([made, paths]).then(
      ([faces, paths]) => {
        this.finishing = false;
        if (!this.gone) this.done(faces, paths, guides);
      },
      (e) => {
        this.finishing = false;
        this.host.toast(e instanceof Error ? e.message : String(e), "error");
      },
    );
    return true;
  }

  // ------------------------------------------------------------ drawing

  /**
   * The closed outlines' sizes: a circle's R (Ø with diameters chosen in Settings) at its centre; a rectangle (4 straight
   * sides, square corners — turned too) W × H in its middle; an outline's arcs R at their middle — arcs of one circle
   * one after another: once (all of the outline: at the centre). Free curves: none (no one radius). And the angle inside
   * the outline at each corner where two straight sides meet — not the square ones (90°: a rectangle's, an L's).
   */
  private showSizes(): void {
    const out: { text: string; at: P; dir?: P; angle?: boolean }[] = [];
    const R = (r: number) => `${circleSize.tag} ${num(circleSize.shown(r))}`;
    const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
    const len = (v: P) => Math.hypot(v[0], v[1]);
    /** The circle through an arc's three points. */
    const circle = (a: P, m: P, b: P): { c: P; r: number } | null => {
      const d = 2 * (a[0] * (m[1] - b[1]) + m[0] * (b[1] - a[1]) + b[0] * (a[1] - m[1]));
      if (Math.abs(d) < 1e-12) return null;
      const s2 = (p: P) => p[0] * p[0] + p[1] * p[1];
      const c: P = [(s2(a) * (m[1] - b[1]) + s2(m) * (b[1] - a[1]) + s2(b) * (a[1] - m[1])) / d, (s2(a) * (b[0] - m[0]) + s2(m) * (a[0] - b[0]) + s2(b) * (m[0] - a[0])) / d];
      return { c, r: len(sub(a, c)) };
    };
    /** How much of its circle an arc goes round (degrees): from a, through m, to b. */
    const sweep = (a: P, m: P, b: P, c: P): number => {
      const ang = (p: P) => Math.atan2(p[1] - c[1], p[0] - c[0]);
      const wrap = (d: number) => ((d + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
      return (Math.abs(wrap(ang(m) - ang(a)) + wrap(ang(b) - ang(m))) * 180) / Math.PI;
    };
    const deg = (d: number) => `${num(Math.round(d * 10) / 10)}°`;
    for (const l of this.loops) {
      if (l.kind === "circle") {
        out.push({ text: R(l.r), at: l.c });
        continue;
      }
      const segs = l.segs, size = Math.max(...segs.map((g) => len(sub(g.b, g.a))), 1e-9), tol = 1e-6 * Math.max(1, size);
      // Corners of two straight sides: the angle inside (which side is inside: the way the outline runs round)
      const area = segs.reduce((t, g) => t + g.a[0] * g.b[1] - g.b[0] * g.a[1], 0), turnSign = area >= 0 ? 1 : -1;
      for (let i = 0; i < segs.length; i++) {
        const g1 = segs[i], g2 = segs[(i + 1) % segs.length];
        if (g1.kind !== "line" || g2.kind !== "line") continue;
        const d1 = sub(g1.b, g1.a), d2 = sub(g2.b, g2.a), l1 = len(d1), l2 = len(d2);
        if (l1 < tol || l2 < tol) continue;
        const turn = Math.atan2(d1[0] * d2[1] - d1[1] * d2[0], d1[0] * d2[0] + d1[1] * d2[1]) * turnSign;
        const inside = 180 - (turn * 180) / Math.PI;
        if (Math.abs(inside - 90) < 1e-6 || Math.abs(inside - 180) < 1e-6) continue;
        // into the corner: between the two sides leaving it (the way round: a reflex corner's opening)
        const u1: P = [-d1[0] / l1, -d1[1] / l1], u2: P = [d2[0] / l2, d2[1] / l2];
        let dir: P = [u1[0] + u2[0], u1[1] + u2[1]];
        if (len(dir) < 1e-9) dir = [-u2[1] * turnSign, u2[0] * turnSign];
        if (inside > 180) dir = [-dir[0], -dir[1]];
        out.push({ text: deg(inside), at: g1.b, dir, angle: true });
      }
      if (segs.length === 4 && segs.every((g) => g.kind === "line")) {
        const d = segs.map((g) => sub(g.b, g.a)), L = d.map(len);
        const square = d.every((v, i) => Math.abs(v[0] * d[(i + 1) % 4][0] + v[1] * d[(i + 1) % 4][1]) <= tol * (L[i] + L[(i + 1) % 4]));
        if (square && Math.abs(L[0] - L[2]) <= tol && Math.abs(L[1] - L[3]) <= tol) {
          const mid: P = [segs.reduce((t, g) => t + g.a[0], 0) / 4, segs.reduce((t, g) => t + g.a[1], 0) / 4];
          out.push({ text: `${num(L[0])} × ${num(L[1])}`, at: mid });
          continue;
        }
      }
      // Arcs: runs of the same circle, one label each — its R (or Ø) and how far round it goes
      const arcs = segs.map((g) => (g.kind === "arc" ? circle(g.a, g.m, g.b) : null));
      // A straight side and an arc (a D, a circle's segment): the side's length × how far the arc stands out from it
      if (segs.length === 2 && segs.some((g) => g.kind === "line") && segs.some((g) => g.kind === "arc")) {
        const ln = segs.find((g) => g.kind === "line")!, ai = segs.findIndex((g) => g.kind === "arc"), ar = segs[ai] as { kind: "arc"; a: P; m: P; b: P }, c = arcs[ai];
        if (c) {
          const chord = len(sub(ln.b, ln.a)), u: P = [(ln.b[0] - ln.a[0]) / chord, (ln.b[1] - ln.a[1]) / chord];
          const off = (p: P) => Math.abs((p[0] - ln.a[0]) * u[1] - (p[1] - ln.a[1]) * u[0]);
          const sw = sweep(ar.a, ar.m, ar.b, c.c), h = sw > 180 ? c.r + off(c.c) : c.r - off(c.c);
          // (in the middle of the shape: half way out from the side, towards the arc)
          const mid: P = [(ln.a[0] + ln.b[0]) / 2, (ln.a[1] + ln.b[1]) / 2], toArc = sub(ar.m, mid), side = Math.sign(toArc[0] * -u[1] + toArc[1] * u[0]) || 1;
          out.push({ text: `${num(chord)} × ${num(h)}`, at: [mid[0] - u[1] * side * h / 2, mid[1] + u[0] * side * h / 2] });
        }
      }
      const same = (x: { c: P; r: number } | null, y: { c: P; r: number } | null) => !!x && !!y && len(sub(x.c, y.c)) <= tol && Math.abs(x.r - y.r) <= tol;
      if (arcs.every((x) => same(x, arcs[0]))) {
        out.push({ text: R(arcs[0]!.r), at: arcs[0]!.c });
        continue;
      }
      /** The arcs i…j (one circle) together: how far round. */
      const round = (i: number, j: number, c: P) => segs.slice(i, j + 1).reduce((t, g) => t + (g.kind === "arc" ? sweep(g.a, g.m, g.b, c) : 0), 0);
      for (let i = 0; i < segs.length; i++) {
        const c = arcs[i];
        if (!c || (i > 0 && same(arcs[i - 1], c))) continue;
        let j = i;
        while (j + 1 < segs.length && same(arcs[j + 1], c)) j++;
        const g = segs[Math.floor((i + j) / 2)] as { kind: "arc"; a: P; m: P; b: P };
        // (just outside the curve: the shape's own label inside stays clear)
        const away = sub(g.m, c.c), k = len(away) || 1;
        out.push({ text: `${R(c.r)} · ${deg(round(i, j, c.c))}`, at: g.m, dir: [away[0] / k, away[1] / k] });
      }
    }
    // (sizes first, angles after: where labels would overlap on screen, the later ones are left out — see placeSizes)
    out.sort((x, y) => +!!x.angle - +!!y.angle);
    const key = JSON.stringify(out);
    if (key === this.sizeKey) return;
    this.sizeKey = key;
    this.sizeView = "";
    this.sizeBox.replaceChildren();
    this.sizes = out.map(({ text, at, dir, angle }) => {
      const el = Object.assign(document.createElement("span"), { className: angle ? "sk-size sk-angle" : "sk-size", textContent: text });
      this.sizeBox.appendChild(el);
      return { el, at: this.world(at), angle, ...(dir ? { dir: this.frame.x.clone().multiplyScalar(dir[0]).addScaledVector(this.frame.y, dir[1]).normalize() } : {}) };
    });
  }

  /** Keep the size labels on their points (each frame: the view may have been panned / zoomed). */
  private placeSizes(): void {
    const vp = this.host.viewport, c = vp.camera;
    const view = c.matrixWorld.elements.concat(c.projectionMatrix.elements).join() + this.sizeKey;
    if (view === this.sizeView || !this.sizes.length || this.sizeBox.hidden) return;
    this.sizeView = view;
    const box = this.sizeBox.getBoundingClientRect();
    for (const { el, at, dir, angle } of this.sizes) {
      const s = vp.toScreen(at);
      let [x, y] = [s.x, s.y];
      if (dir) {
        // On screen, whatever the zoom: an angle ~22 px into its corner; an arc's label clear of the curve (its edge 6 px off)
        const t = vp.toScreen(at.clone().addScaledVector(dir, vp.worldPerPixel(at) * 10)), dx = t.x - s.x, dy = t.y - s.y, d = Math.hypot(dx, dy) || 1;
        const gap = angle ? 22 : 6 + (Math.abs(dx / d) * el.offsetWidth + Math.abs(dy / d) * el.offsetHeight) / 2;
        x += (dx / d) * gap;
        y += (dy / d) * gap;
      }
      el.style.transform = `translate(${x - box.left}px, ${y - box.top}px) translate(-50%, -50%)`;
    }
    // Labels that would overlap one shown before them (zoomed out, small shapes): hidden — zoom in to see them
    const shown: DOMRect[] = [];
    for (const { el } of this.sizes) {
      el.style.visibility = "";
      const r = el.getBoundingClientRect();
      const hit = shown.some((q) => r.left < q.right + 2 && r.right > q.left - 2 && r.top < q.bottom + 1 && r.bottom > q.top - 1);
      if (hit) el.style.visibility = "hidden";
      else shown.push(r);
    }
  }

  private update(): void {
    this.showSizes();
    // (the size labels out of the way while the move / scale gizmo is up)
    this.sizeBox.style.visibility = this.moving || this.scaling ? "hidden" : "";
    const vp = this.host.viewport;
    const objs: THREE.Object3D[] = [];
    const lines = (pts: P[], mat: THREE.LineBasicMaterial, closed = false) => {
      const g = new THREE.BufferGeometry().setFromPoints(pts.map((p) => this.world(p)));
      objs.push(closed ? new THREE.LineLoop(g, mat) : new THREE.Line(g, mat));
    };
    /** Open paths: thicker than outlines (2.5 px), in the line material's colour. */
    const pathLine = (pts: P[], mat: THREE.LineBasicMaterial, width = PATH_WIDTH) => objs.push(vp.thickLine(pts.map((p) => this.world(p)), mat.color.getHex(), width, mat.opacity));
    const dot = (p: P) => {
      const w = this.world(p), m = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 6), vp.mats.cursor);
      m.position.copy(w);
      m.scale.setScalar(vp.worldPerPixel(w) * 3.5);
      objs.push(m);
    };
    // Joined outlines: their merged shape (one fill, one outline); geometry is cached, so draw clones.
    const pic = this.pic;
    if (pic) {
      const f = this.frame, m = new THREE.Mesh(new THREE.PlaneGeometry(pic.w, pic.h), pic.mat);
      m.position.copy(this.world(pic.c));
      m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(f.x, f.y, f.z)).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), pic.ang));
      m.userData.under = true; // (drawn below the sketch's lines)
      objs.push(m);
    }
    // The picture's outline, while it's being worked on (Picture mode).
    if (pic && this.mode === "picture") lines(this.picCorners(), this.mats.sel, true);
    if (this.mode === "scan") {
      // The area (being dragged / from the first corner to the cursor), and what was found in it — blue until added
      const box = (a: P, b: P) => lines([a, [b[0], a[1]], b, [a[0], b[1]]], this.mats.rubber, true);
      if (this.scanDrag?.moved) box(this.scanDrag.at, this.scanDrag.to);
      else if (this.scanFirst && this.cursor) box(this.scanFirst, this.cursor);
      if (this.scanFirst) dot(this.scanFirst);
      if (this.scanArea) box(...this.scanArea);
      const f = this.scanFound;
      if (f) {
        for (const l of f.loops) lines(loopPolygon(l), this.mats.sel, true);
        for (const o of f.opens) pathLine([...o.flatMap(segPoints), o[o.length - 1].b], this.mats.sel);
      }
    }
    if (this.mode === "picture") {
      const [a1, a2, b1] = this.picPts;
      for (const p of this.picPts) dot(p);
      if (a2) lines([a1, a2], this.mats.sel);
      if (b1) lines([a1, b1], this.mats.rubber);
    }
    const groupObj = (g: number, fill: THREE.Material | null, line: THREE.LineBasicMaterial) => {
      const v = this.groupView(g);
      if (!v) return false;
      if (fill) objs.push(new THREE.Mesh(v.tris.clone(), fill));
      objs.push(new THREE.LineSegments(v.lines.clone(), line));
      return true;
    };
    // (a bridge being previewed: the outlines it replaces left out — its result is drawn in their place)
    const bp = this.mode === "round" && this.bridge.length === 2 ? this.bridgePreview() : null;
    const dropped = new Set(bp && "loops" in bp ? bp.members.map((i) => this.loops[i]) : []);
    const merged = new Set<number>();
    for (const g of new Set(this.loops.filter((l) => !dropped.has(l)).map((l) => l.g).filter((x): x is number => x !== undefined))) if (groupObj(g, this.mats.fill, this.mats.line)) merged.add(g);
    const shown = (l: Loop) => !dropped.has(l) && (l.g === undefined || !merged.has(l.g));
    // Closed outlines: filled (holes left open) and outlined.
    const nested = this.nested();
    if (bp && "loops" in bp)
      for (const l of bp.loops) {
        const shape = new THREE.Shape(loopPolygon(l).map(([u, v]) => new THREE.Vector2(u, v)));
        for (const { outer, holes } of nested) if (dropped.has(this.loops[outer])) for (const h of holes) shape.holes.push(new THREE.Path(loopPolygon(this.loops[h]).map(([u, v]) => new THREE.Vector2(u, v))));
        const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), this.mats.fill);
        mesh.matrixAutoUpdate = false;
        mesh.matrix.makeBasis(this.frame.x, this.frame.y, this.frame.z).setPosition(this.frame.origin);
        objs.push(mesh);
      }
    for (const { outer, holes } of nested) {
      if (!shown(this.loops[outer])) continue;
      const shape = new THREE.Shape(loopPolygon(this.loops[outer]).map(([u, v]) => new THREE.Vector2(u, v)));
      for (const h of holes) shape.holes.push(new THREE.Path(loopPolygon(this.loops[h]).map(([u, v]) => new THREE.Vector2(u, v))));
      const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), this.mats.fill);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.makeBasis(this.frame.x, this.frame.y, this.frame.z).setPosition(this.frame.origin);
      objs.push(mesh);
    }
    // Select: as in the main view — the selected outlines filled gold with a blue rim, selected paths gold and wider,
    // the one under the cursor grey / white. Fills go under the outlines (a hole, an outline inside, stays seen).
    // (a joined outline: its group's merged shape, once)
    const done = new Set<string>();
    const asGroup = (it: Item, fill: THREE.Material | null, line: THREE.LineBasicMaterial) => {
      const g = it.kind === "loop" ? this.loops[it.i].g : undefined;
      if (g === undefined || !merged.has(g)) return false;
      const key = `${g}:${line.uuid}:${fill ? 1 : 0}`;
      if (!done.has(key)) {
        done.add(key);
        groupObj(g, fill, line);
      }
      return true;
    };
    const itemLines = (it: Item, mat: THREE.LineBasicMaterial, pathMat: THREE.LineBasicMaterial) => {
      if (asGroup(it, null, mat)) return;
      if (it.kind === "loop") lines(loopPolygon(this.loops[it.i]), mat, true);
      else {
        const o = this.opens[it.i];
        pathLine([...o.flatMap(segPoints), o[o.length - 1].b], pathMat, PATH_SEL_WIDTH);
      }
    };
    const itemFill = (it: Item, mat: THREE.Material) => {
      if (it.kind !== "loop" || asGroup(it, mat, this.mats.line)) return;
      const shape = new THREE.Shape(loopPolygon(this.loops[it.i]).map(([u, v]) => new THREE.Vector2(u, v)));
      for (const h of nested.find((n) => n.outer === it.i)?.holes ?? []) shape.holes.push(new THREE.Path(loopPolygon(this.loops[h]).map(([u, v]) => new THREE.Vector2(u, v))));
      const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), mat);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.makeBasis(this.frame.x, this.frame.y, this.frame.z).setPosition(this.frame.origin);
      objs.push(mesh);
    };
    const hoverOnly = this.hoverItem && !this.selected.some((s) => sameItem(s, this.hoverItem)) ? this.hoverItem : null;
    for (const it of this.selected) itemFill(it, this.mats.selFill);
    if (hoverOnly) itemFill(hoverOnly, this.mats.hoverFill);
    for (const l of this.loops) if (shown(l)) lines(loopPolygon(l), this.mats.line, true);
    // Open paths, and the lines being drawn.
    // (open lines in pink — the colour of the paths they become: not a closed outline)
    for (const o of this.opens) pathLine([...o.flatMap(segPoints), o[o.length - 1].b], this.mats.open);
    if (this.path.length) lines([...this.path.flatMap(segPoints), this.cur!], this.mats.line);
    for (const p of [this.first, this.arcEnd, this.anchor, ...this.thru]) if (p) dot(p);
    for (const it of this.selected) itemLines(it, this.mats.sel, this.mats.selPath);
    if (hoverOnly) itemLines(hoverOnly, this.mats.hover, this.mats.hoverPath);
    // Right drag: the cut line and what it would delete, in red.
    if (this.slash?.moved) {
      for (const { item, j } of this.slash.hits) {
        const l = item.kind === "loop" ? this.loops[item.i] : null;
        if (l?.kind === "circle") pathLine([...loopPolygon(l), loopPolygon(l)[0]], this.mats.slash, PATH_SEL_WIDTH);
        else {
          const g = l?.kind === "path" ? l.segs[j] : this.opens[item.i][j];
          pathLine([...segPoints(g), g.b], this.mats.slash, PATH_SEL_WIDTH);
        }
      }
      pathLine([this.slash.a, this.slash.b], this.mats.slash, 1.5);
    }
    // Select: the selected Curves' control points, to drag (the one under the cursor / dragged bigger); a Curve's control lines.
    if (this.mode === "select") {
      for (const it of this.selected) {
        const l = it.kind === "loop" ? this.loops[it.i] : null;
        for (const g of l ? (l.kind === "path" ? l.segs : []) : this.opens[it.i] ?? []) if (g.kind === "spline" && g.ctrl) lines(g.ctrl, this.mats.ctrl, !!g.closed);
      }
      for (const h of this.splineHandles()) {
        const key = `${h.item.kind}${h.item.i}:${h.seg}:${h.k}`, live = key === this.ptHover || (this.ptDrag && `${this.ptDrag.item.kind}${this.ptDrag.item.i}:${this.ptDrag.seg}:${this.ptDrag.k}` === key);
        const sz = vp.worldPerPixel(this.world(h.p)) * (live ? 6 : 4);
        const sq = ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as P[]).map(([i, j]) => add(h.p, [i * sz, j * sz]));
        const m = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(sq.map(([u, v]) => new THREE.Vector2(u, v)))), this.gizmoMat(live ? 0xffd84a : 0x4f9dff, "fill"));
        m.matrixAutoUpdate = false;
        m.matrix.makeBasis(this.frame.x, this.frame.y, this.frame.z).setPosition(this.frame.origin);
        objs.push(m);
      }
    }
    // Rubber band to the cursor.
    const c = this.cursor;
    let hud: string | null = null;
    /** The label keeps to the far side of the cursor from this (the line / arc being drawn up to it). */
    let hudAway: P | undefined;
    if (c) {
      const from = this.cur;
      if ((this.mode === "rect" || this.mode === "circle") && this.anchor) {
        const a = this.anchor;
        if (this.mode === "rect") {
          lines([a, [c[0], a[1]], c, [a[0], c[1]]], this.mats.rubber, true);
          hud = `${num(Math.abs(c[0] - a[0]))} × ${num(Math.abs(c[1] - a[1]))} mm`;
          hudAway = a;
        } else {
          lines(loopPolygon({ kind: "circle", c: a, r: dist(a, c) }), this.mats.rubber, true);
          lines([a, c], this.mats.rubber);
          hud = `${circleSize.tag} ${num(circleSize.shown(dist(a, c)))} mm`;
          hudAway = a;
        }
      } else if (this.first && this.mode === "curve") {
        // The curve so far, on to the cursor (closing: round past the start), and its control lines
        const q = [this.first, ...this.thru], closing = q.length >= 3 && same(c, this.first), qc = closing || same(c, q[q.length - 1]) ? q : [...q, c];
        const g = closing ? controlCurve(q, true) : qc.length >= 3 ? controlCurve(qc, false) : null;
        if (g) lines([...splinePoints(g), g.b], this.mats.rubber);
        lines(qc, this.mats.ctrl, closing);
        hud = `Curve · ${qc.length} control points`;
        hudAway = q[q.length - 1];
      } else if (from && this.mode === "line") {
        lines([from, c], this.mats.rubber);
        hudAway = from;
        const d = sub(c, from);
        hud = `${num(len(d))} mm${this.lock === 0 ? " · horizontal" : this.lock === 1 ? " · vertical" : this.lock === 2 ? ` · straight on · ${num((Math.atan2(d[1], d[0]) * 180) / Math.PI)}°` : ` · ${num((Math.atan2(d[1], d[0]) * 180) / Math.PI)}°`}${this.touching ? " · touching the circle" : ""}`;
      } else if (from && this.mode === "arc") {
        const g = this.path.length || this.arcEnd ? this.arcAt(from, c) : null;
        const fixed = this.arcR ? ` · R ${num(this.arcR)} (typed)` : "";
        const k = g && arcGeom(g as Extract<Seg, { kind: "arc" }>);
        hudAway = from;
        if (g && k) {
          const pts = [...segPoints(g), g.b];
          lines(pts, this.mats.rubber);
          hudAway = pts[Math.max(0, pts.length - 4)]; // (the arc's own way into the cursor, not its far start)
          hud = `Arc R ${num(k.r)} mm · ${num((Math.abs(k.sweep) * 180) / Math.PI)}°${this.arcR ? " (R typed)" : ""}`;
        } else if (!this.path.length && !this.arcEnd) {
          lines([from, c], this.mats.rubber);
          hud = `Arc: ${num(dist(from, c))} mm to its end${fixed}`;
        } else {
          if (!this.arcR) lines([from, c], this.mats.rubber);
          hud = this.arcR ? `R ${num(this.arcR)} doesn't reach here` : null;
        }
      }
      // Dashed guides from the points the cursor lines up with.
      const w = vp.worldPerPixel(this.world(c));
      this.mats.guide.dashSize = w * 5;
      this.mats.guide.gapSize = w * 4;
      for (const { ref } of this.aligned) {
        if (same(ref, c)) continue;
        const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([this.world(ref), this.world(c)]), this.mats.guide);
        l.computeLineDistances();
        objs.push(l);
      }
      dot(c);
      if (this.first && same(c, this.first) && from && !same(from, this.first)) hud = "Close the outline";
    }
    // Guide lines: dashed, right across the view; the line picked (lit) and the guide sliding off it; the line under the cursor
    if (this.guides.length || this.mode === "guide") {
      const mid = this.world([0, 0]), reach = vp.worldPerPixel(mid) * Math.max(this.host.viewport.canvas.clientWidth, this.host.viewport.canvas.clientHeight) * 3;
      const center = this.local(vp.ray(vp.canvas.clientWidth / 2 + vp.canvas.getBoundingClientRect().left, vp.canvas.clientHeight / 2 + vp.canvas.getBoundingClientRect().top).intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(this.frame.z, this.frame.origin), new THREE.Vector3()) ?? mid);
      const w = vp.worldPerPixel(this.world(center));
      for (const m of [this.mats.guideLine, this.mats.guideHover, this.mats.guideSel]) (m.dashSize = w * 8), (m.gapSize = w * 5);
      const long = (g: Guide, mat: THREE.LineDashedMaterial | THREE.LineBasicMaterial) => {
        // (through the point of it nearest the view's centre, far each way)
        const t = (center[0] - g.a[0]) * g.d[0] + (center[1] - g.a[1]) * g.d[1]; // ("dot" is the marker here)
        const at = add(g.a, mul(g.d, t));
        const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([this.world(add(at, mul(g.d, -reach))), this.world(add(at, mul(g.d, reach)))]), mat);
        if (mat instanceof THREE.LineDashedMaterial) l.computeLineDistances();
        objs.push(l);
      };
      // (Select: the one under the cursor glows; selected ones: a wider solid line)
      const ends = (g: Guide): [P, P] => {
        const t = (center[0] - g.a[0]) * g.d[0] + (center[1] - g.a[1]) * g.d[1], at = add(g.a, mul(g.d, t));
        return [add(at, mul(g.d, -reach)), add(at, mul(g.d, reach))];
      };
      this.guides.forEach((g, i) => {
        const select = this.mode === "select", sel = select && this.selGuides.includes(i), hover = select && i === this.hoverGuide;
        long(g, sel ? this.mats.guideSel : hover ? this.mats.guideHover : this.mats.guideLine);
        if (sel || hover) {
          // (soft halos under the dashed line, as the main view's selected guide; white for the one under the cursor)
          const [p, q] = ends(g);
          objs.push(vp.glowLine(this.world(p), this.world(q), sel ? 0xffd166 : 0xffffff, 2, sel ? 0.5 : 0.45));
        }
      });
      if (this.mode === "guide") {
        const f = this.guideFrom;
        if (f && this.cursor) {
          const raw = this.guideOffset(this.cursor), off = Math.abs(raw) <= 3 * vp.worldPerPixel(this.world(this.cursor)) ? 0 : raw;
          long(f, this.mats.guideSel);
          long({ a: add(f.a, mul([-f.d[1], f.d[0]], off)), d: f.d }, this.mats.guideLine);
          dot(this.cursor);
          hud = Math.abs(off) < 1e-9 ? "Guide on the line · click to put it there" : `Guide ${num(Math.abs(off))} mm off the line · click, or type how far + Enter`;
        } else if (this.guideHover) {
          long(this.guideHover, this.mats.guideHover);
          hud = "Guide along this line · click, then move it off";
        }
      }
    }
    // Fillet: the picked corners' outlines / paths as they'd be (rounded), the radius handle (yellow, on the
    // line into the last one picked; bigger under the cursor / dragged); dots on the corners under the cursor.
    const rh = this.mode === "round" ? this.roundHover : null;
    let gripAt: P | null = null;
    if (this.mode === "round") {
      for (const g of this.roundGroups()) {
        const res = roundCorners(this.segsOf(g.item).segs, g.at, roundR);
        if (typeof res === "number") continue;
        const pts = res.flatMap(segPoints);
        if (g.item.kind === "loop") lines(pts, this.mats.sel, true);
        else lines([...pts, res[res.length - 1].b], this.mats.sel);
      }
      if (rh) for (const j of rh.at) dot(this.segsOf(rh.item).segs[j].b);
      // Bridge: the picked circles lit, the circle under the cursor too; both picked: the outline it would make
      const ring = (c: P, r: number) => lines(Array.from({ length: 72 }, (_, i) => [c[0] + r * Math.cos((i * TAU) / 72), c[1] + r * Math.sin((i * TAU) / 72)] as P), this.mats.sel, true);
      const res = this.bridge.length === 2 ? this.bridgePreview() : null;
      if (!res || !("loops" in res)) for (const b of this.bridge) ring(b.c, b.r); // (a bridge shown: its outline instead)
      if (rh?.circ && this.bridge.length < 2) ring(rh.circ.c, rh.circ.r);
      if (res && !("wait" in res)) {
        if ("err" in res) hud = `Bridge: ${res.err}`;
        else {
          for (const l of res.loops) lines(l.kind === "circle" ? Array.from({ length: 72 }, (_, i) => [l.c[0] + l.r * Math.cos((i * TAU) / 72), l.c[1] + l.r * Math.sin((i * TAU) / 72)] as P) : l.segs.flatMap(segPoints), this.mats.sel, true);
          hud = this.bridgeFixed ? `Curved in, R ${num(roundR)} mm · type the radius · Enter / Done: put it in` : `Bridge R ${num(roundR)} mm · the cursor's side: which way · Enter / Done: put it in`;
        }
      }
      const gl = this.roundGripLine();
      if (gl) {
        const live = this.roundGrip.hover || this.roundGrip.drag, w = this.host.viewport.worldPerPixel(this.world(gl.at)) * (live ? 7 : 5);
        lines([gl.p, gl.at], this.gizmoMat(0xffd84a, "line") as THREE.LineBasicMaterial);
        const m = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(([[0, 1], [1, 0], [0, -1], [-1, 0]] as P[]).map(([i, j]) => new THREE.Vector2(gl.at[0] + i * w, gl.at[1] + j * w)))), this.gizmoMat(0xffd84a, "fill"));
        m.matrixAutoUpdate = false;
        m.matrix.makeBasis(this.frame.x, this.frame.y, this.frame.z).setPosition(this.frame.origin);
        objs.push(m);
        if (live) {
          hud = `R ${num(roundR)} mm${this.roundGrip.drag ? ` · ${this.host.viewport.stepTip("grid steps")}` : ""}`;
          gripAt = gl.at;
        }
      }
      if (!gripAt && rh?.side) {
        hud = `Curve this side in · R ${num(roundR)} mm, touching both arcs`;
      } else if (!gripAt && rh?.circ && this.bridge.length < 2) {
        const picked = this.bridge.some((b) => sameItem(b.item, rh.item) && same(b.c, rh.circ!.c));
        hud = picked ? "Unpick this circle" : this.bridge.length ? `Pick the second circle · bridge R ${num(roundR)} mm` : `Pick this circle · then a second one: a bridge between them, R ${num(roundR)} mm`;
      } else if (!gripAt && rh && !rh.circ) {
        const n = this.roundPicks.length;
        hud = rh.at.every((j) => this.roundPicks.some((p) => sameItem(p.item, rh.item) && p.j === j)) ? `Unpick ${rh.at.length > 1 ? `${rh.at.length} corners` : "this corner"}` : `Pick ${rh.at.length > 1 ? `${rh.at.length} corners` : "this corner"} · R ${num(roundR)} mm${n ? ` · ${n} picked` : ""}`;
      }
    }
    // Scaling / rotating: the gizmo — lines from the centre to the X (red) / Y (green) squares, the XY ring
    // (yellow), the rotate ring (blue) on a short arc round the centre; the handle under the cursor bigger.
    const sc = this.scaling;
    if (sc) {
      const w = vp.worldPerPixel(this.world(sc.c));
      dot(sc.c);
      const color = (h: Handle) => (h === "x" ? 0xe5484d : h === "y" ? 0x30a46c : h === "rot" ? 0x4f9dff : 0xffd84a);
      for (const h of ["x", "y", "xy", "rot"] as Handle[]) {
        const p = this.handlePos(h), mat = this.gizmoMat(color(h), "line") as THREE.LineBasicMaterial;
        const size = w * (sc.hover === h || sc.handle === h ? 8 : 6), ring = h === "xy" || h === "rot";
        if (!ring) lines([sc.c, p], mat);
        const shape = ring
          ? Array.from({ length: 24 }, (_, i) => [p[0] + size * Math.cos((i / 24) * TAU), p[1] + size * Math.sin((i / 24) * TAU)] as P)
          : ([[-size, -size], [size, -size], [size, size], [-size, size]] as P[]).map((d) => rotP(add(p, d), p, sc.ang));
        lines(shape, mat, true);
        if (h === "rot") {
          // (the arc it runs along: ±20° about the centre, either side of the ring)
          const r = dist(p, sc.c), a = Math.atan2(p[1] - sc.c[1], p[0] - sc.c[0]), da = Math.min(0.35, (40 * w) / Math.max(r, 1e-9));
          for (const sgn of [1, -1]) {
            const from = a + sgn * (size / Math.max(r, 1e-9));
            lines(Array.from({ length: 9 }, (_, i) => add(sc.c, [r * Math.cos(from + (sgn * da * i) / 8), r * Math.sin(from + (sgn * da * i) / 8)])), mat);
          }
        }
        if (!ring) {
          const m = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(shape.map(([u, v]) => new THREE.Vector2(u, v)))), this.gizmoMat(color(h), "fill"));
          m.matrixAutoUpdate = false;
          m.matrix.makeBasis(this.frame.x, this.frame.y, this.frame.z).setPosition(this.frame.origin);
          objs.push(m);
        }
      }
      // A lone path's ends (orange): drag one to extend it, Shift: both
      if (sc.ends) {
        for (const h of ["e0", "e1"] as Handle[]) {
          const p = this.handlePos(h), size = w * (sc.hover === h || sc.handle === h ? 8 : 6);
          const shape = ([[0, -size], [size, 0], [0, size], [-size, 0]] as P[]).map((d) => add(p, d));
          const m = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(shape.map(([u, v]) => new THREE.Vector2(u, v)))), this.gizmoMat(0xff9f40, "fill"));
          m.matrixAutoUpdate = false;
          m.matrix.makeBasis(this.frame.x, this.frame.y, this.frame.z).setPosition(this.frame.origin);
          objs.push(m);
        }
      }
      const deg = (sc.ang * 180) / Math.PI, turn = `Rotate ${num(Math.abs(deg) < 1e-9 ? 0 : deg)}°`;
      const size = Math.abs(sc.kx - sc.ky) < 1e-9 ? `Scale ${num(sc.kx * 100)}%` : `Scale X ${num(sc.kx * 100)}% · Y ${num(sc.ky * 100)}%`;
      const onEnd = (sc.handle ?? sc.hover) === "e0" || (sc.handle ?? sc.hover) === "e1";
      const ext = Math.abs(sc.e[0] - sc.e[1]) < 1e-9 ? `Extend both ends ${num(sc.e[0])} mm` : `Extend start ${num(sc.e[0])} · end ${num(sc.e[1])} mm`;
      hud = onEnd ? (sc.handle ? ext : "Drag: extend this end · Shift+drag: both ends") : (sc.handle ?? sc.hover) === "rot" ? `${turn}${sc.handle ? ` · ${vp.stepTip("15° steps")}` : ""}` : Math.abs(deg) > 1e-9 ? `${size} · ${turn}` : size;
    }
    // Moving (G): the gizmo, as the app's — X (red) / Y (green) arrows, the XY square (yellow); the part under the cursor bigger.
    const mv = this.moving;
    let moveAt: P | null = null;
    if (mv) {
      const g = this.moveGizmo(), w = g.w;
      dot(g.o);
      const color = (h: MoveHandle) => (h === "x" ? 0xe5484d : h === "y" ? 0x30a46c : 0xffd84a);
      const big = (h: MoveHandle) => (mv.hover === h || mv.handle === h ? 1.3 : 1);
      // (drawn over the outlines and the selected fill: `order` — see Viewport.setOverlay)
      const onTop = () => (objs[objs.length - 1].userData.order = 22);
      const fill = (shape: P[], h: MoveHandle) => {
        const m = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(shape.map(([u, v]) => new THREE.Vector2(u, v)))), this.gizmoMat(color(h), "fill"));
        m.matrixAutoUpdate = false;
        m.matrix.makeBasis(this.frame.x, this.frame.y, this.frame.z).setPosition(this.frame.origin);
        objs.push(m);
        onTop();
      };
      for (const h of ["x", "y"] as const) {
        const dir: P = h === "x" ? [1, 0] : [0, 1], side: P = [-dir[1], dir[0]], k = w * big(h), tip = g[h], base = add(tip, mul(dir, -14 * k));
        lines([add(g.o, mul(dir, 10 * w)), base], this.gizmoMat(color(h), "line") as THREE.LineBasicMaterial);
        onTop();
        fill([tip, add(base, mul(side, 5 * k)), add(base, mul(side, -5 * k))], h);
      }
      const r = MOVE_SQ_HALF_PX * w * big("xy"), sq: P[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => add(g.sq, [i * r, j * r]));
      fill(sq, "xy");
      lines(sq, this.gizmoMat(color("xy"), "line") as THREE.LineBasicMaterial, true);
      onTop();
      hud = `Move ${num(mv.d[0])}, ${num(mv.d[1])} mm`;
      moveAt = g.x;
    }
    // Mirror (M): a triangle beyond each side of the selection's box, pointing out (±X red, ±Y green); the one under
    // the cursor bigger, with its side drawn — the mirror line.
    const mr = this.mirroring;
    if (mr) {
      for (const m of this.mirrorMarks()) {
        const color = m.side[1] === "x" ? 0xe5484d : 0x30a46c, on = mr.hover === m.side, k = m.w * MIRROR_MARK_PX * (on ? 1.4 : 1);
        const n: P = [-m.dir[1], m.dir[0]], base = add(m.at, mul(m.dir, -k));
        const tri = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape([add(m.at, mul(m.dir, k)), add(base, mul(n, k)), add(base, mul(n, -k))].map(([u, v]) => new THREE.Vector2(u, v)))), this.gizmoMat(color, "fill"));
        tri.matrixAutoUpdate = false;
        tri.matrix.makeBasis(this.frame.x, this.frame.y, this.frame.z).setPosition(this.frame.origin);
        objs.push(tri);
        objs[objs.length - 1].userData.order = 22;
        lines([add(m.from, mul(m.dir, 4 * m.w)), base], this.gizmoMat(color, "line") as THREE.LineBasicMaterial);
        objs[objs.length - 1].userData.order = 22;
        if (on) {
          const axis = m.side[1] === "x" ? 1 : 0, a: P = [...m.from], b: P = [...m.from], pad = 12 * m.w;
          a[axis] = mr.lo[axis] - pad;
          b[axis] = mr.hi[axis] + pad;
          lines([a, b], this.gizmoMat(color, "line") as THREE.LineBasicMaterial);
          objs[objs.length - 1].userData.order = 22;
        }
      }
      const h = this.mirrorMarks().find((m) => m.side === mr.hover);
      hud = h ? `Mirror across the ${h.side.toUpperCase().replace("-", "−")} side — click` : "Mirror: click a side's mark";
      moveAt = h?.at ?? this.mirrorMarks()[0].at;
    }
    // Picture mode: its handles (the one under the cursor / dragged bigger) — the scale two-headed arrow along the
    // diagonal, the rotate curved arrow.
    if (pic && this.mode === "picture" && !this.picPts.length) {
      const pg = this.picGrip, k = this.picGripPos("scale"), w = vp.worldPerPixel(this.world(k));
      const big = (kind: "scale" | "rotate") => pg.hover === kind || pg.drag?.kind === kind;
      const tri = (pts: P[], color: number) => {
        const m = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(pts.map(([u, v]) => new THREE.Vector2(u, v)))), this.gizmoMat(color, "fill"));
        m.matrixAutoUpdate = false;
        m.matrix.makeBasis(this.frame.x, this.frame.y, this.frame.z).setPosition(this.frame.origin);
        objs.push(m);
      };
      // (a head at `tip` pointing along `d`, `hl` long, `hw` half wide)
      const head = (tip: P, d: P, hl: number, hw: number, color: number) => {
        const b = sub(tip, mul(d, hl)), n: P = [-d[1], d[0]];
        tri([tip, add(b, mul(n, hw)), sub(b, mul(n, hw))], color);
      };
      const d = norm(sub(k, pic.c)), sz = w * (big("scale") ? 15 : 12), hs = sz * 0.6;
      lines([sub(k, mul(d, sz - hs)), add(k, mul(d, sz - hs))], this.gizmoMat(0x4fd1ff, "line") as THREE.LineBasicMaterial);
      head(add(k, mul(d, sz)), d, hs, hs * 0.7, 0x4fd1ff);
      head(sub(k, mul(d, sz)), mul(d, -1), hs, hs * 0.7, 0x4fd1ff);
      const ro = this.picGripPos("rotate"), rr = w * (big("rotate") ? 11 : 9), a0 = Math.atan2(d[1], d[0]) + Math.PI / 4, span = 1.5 * Math.PI;
      const arc = Array.from({ length: 25 }, (_, i) => a0 + (i / 24) * span).map((a) => [ro[0] + rr * Math.cos(a), ro[1] + rr * Math.sin(a)] as P);
      lines(arc, this.gizmoMat(0xffd84a, "line") as THREE.LineBasicMaterial);
      const ae = a0 + span;
      head(add(arc[arc.length - 1], mul([-Math.sin(ae), Math.cos(ae)], rr * 0.55)), [-Math.sin(ae), Math.cos(ae)], rr * 0.7, rr * 0.5, 0xffd84a);
      if (pg.drag || pg.hover) {
        const deg = (((pic.turned * 180) / Math.PI + 540) % 360) - 180;
        hud = (pg.drag?.kind ?? pg.hover) === "scale" ? `${num(pic.w)} × ${num(pic.h)} mm · ${num((pic.w / pic.w0) * 100)}%` : `Rotate ${num(Math.abs(deg) < 1e-9 ? 0 : deg)}°`;
        gripAt = (pg.drag?.kind ?? pg.hover) === "rotate" ? ro : k;
      }
    }
    vp.setOverlay(objs);
    const atCursor = !sc && !moveAt && !gripAt && !!c;
    const sl = this.slash?.moved ? this.slash : null;
    if (sl) this.host.hud(sl.hits.length ? `Cut: ${sl.hits.length} ${sl.hits.length > 1 ? "lines" : "line"} — let go to delete` : "Cut: drag across lines to delete them", this.world(sl.b), this.world(sl.a));
    else this.host.hud(this.typed ? `⌨ ${this.typed}_` : hud, sc ? this.world(this.handlePos((sc.handle ?? sc.hover) === "rot" ? "rot" : "xy")) : moveAt ? this.world(moveAt) : gripAt ? this.world(gripAt) : c ? this.world(c) : rh ? this.world(rh.q) : undefined, atCursor && hudAway ? this.world(hudAway) : undefined);
    // The 3D corner view frames the model and the sketch — again after each change (moved / scaled: once let go).
    if (this.insetVersion !== this.version && !this.drag?.moved && !this.scaling?.handle && !this.moving?.handle) {
      this.insetVersion = this.version;
      vp.setInset(true, [...this.loops.flatMap((l) => loopPolygon(l)), ...this.opens.flatMap((o) => o.flatMap((g) => [...segPoints(g), g.b]))].map((p) => this.world(p)));
    }
    this.renderPanel();
  }

  /** Scale gizmo materials, one per colour (made once). */
  private gizmoMats = new Map<string, THREE.Material>();
  private gizmoMat(color: number, kind: "line" | "fill"): THREE.Material {
    const key = `${kind}:${color}`;
    let m = this.gizmoMats.get(key);
    if (!m) {
      m = kind === "line"
        ? new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true })
        : new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.85 });
      this.gizmoMats.set(key, m);
    }
    return m;
  }

  /** Redraw the panel (e.g. after switching the Pro layout). */
  refresh(): void {
    this.panelHtml = null;
    this.update();
  }

  /** The top bar's buttons: the tool in use lit (sk-on — the main toolbar's refresh clears "active"), what can't be used now greyed (Move / Scale need a selection in Select…). */
  private renderBar(nSel: number): void {
    const b = (attrs: string, label: string, title: string, on = false, off = false, cls = "") =>
      `<button type="button" class="tb-btn sk-btn${cls}${on ? " sk-on" : ""}" ${attrs} title="${title}"${off ? " disabled" : ""}>${label}</button>`;
    const group = (title: string, btns: string) => `<div class="tb-group"><div class="tb-buttons">${btns}</div><div class="tb-label">${title}</div></div>`;
    const mode = (m: Mode, label: string, key: string, title = label) => b(`data-mode="${m}"`, label, `${title} (${key})`, this.mode === m);
    /** An icon-only tool button (its name in the tooltip). */
    const iconMode = (m: Mode, icon: string, name: string, key: string) => b(`data-mode="${m}" aria-label="${name}"`, ICONS[icon], `${name} (${key})`, this.mode === m, false, " sk-icon");
    const select = this.mode === "select";
    const html =
      group("Select", mode("select", "Select", "Esc", "Select outlines and paths")) +
      group("Draw", iconMode("line", "skLine", "Line", "L") + iconMode("arc", "skArc", "Arc", "A") + iconMode("curve", "skCurve", "Curve", "Shift+C") + iconMode("rect", "skRect", "Rectangle", "R") + iconMode("circle", "circle", "Circle", "C") +
        mode("round", "Fillet", "F") + b(`data-mode="guide" aria-label="Guide line"`, ICONS.guide, "Guide line: click a straight line, move it off — a long line to snap to (Shift+L)", this.mode === "guide", false, " sk-icon") + (this.pic ? mode("scan", "Scan", "drag over the picture", "Scan the picture into outlines / paths") : "")) +
      group("Edit",
        b(`data-act="move"`, "Move", "Move the selection with the gizmo (G)", !!this.moving, !select || !nSel) +
        b(`data-act="scale"`, "Scale", "Scale or rotate the selection about its centre (S)", !!this.scaling, !select || !nSel) +
        b(`data-act="join"`, "Join", "Join the selected outlines into one face, paths end to end (J)", false, this.mode === "picture" || (select && nSel < 2))) +
      // (a pill switch: its knob right and lit when on)
      group("Show",
        b(`data-act="sizes" role="switch" aria-checked="${SketchTool.sizesOn}"`, `<span class="sw-track"><span class="sw-knob"></span></span>Sizes`,
          "Show the closed outlines' sizes, radii and corner angles — click to turn them off / on", SketchTool.sizesOn, false, " sk-switch")) +
      group("History",
        b(`data-act="undo" aria-label="Undo"`, ICONS.undo, "Undo the last sketch step (Ctrl+Z)", false, !this.undoStack.length && !this.roundPicks.length && !this.scaling && !this.moving, " sk-icon") +
        b(`data-act="redo" aria-label="Redo"`, ICONS.redo, "Redo the step undone (Ctrl+R)", false, !this.redoStack.length, " sk-icon")) +
      group("Sketch",
        b(`data-act="done"`, "Exit Sketch", "Keep the closed outlines as flat faces, open lines as paths", false, false, " sk-exit") +
        `<button type="button" data-act="cancel" hidden>Cancel</button>`);
    if (html !== this.barHtml) this.bar.innerHTML = this.barHtml = html;
  }

  private renderPanel(): void {
    // (Select: the arrow; drawing: the crosshair)
    this.host.viewport.canvas.style.cursor = this.mode === "select" ? "default" : this.mode === "guide" ? TAPE_CURSOR : this.mode === "round" ? FILLET_CURSOR : this.mode === "scan" ? SCAN_CURSOR : "crosshair";
    const nSel = this.selected.length;
    const tips: Record<Mode, string> = {
      select: this.mirroring ? "Mirror: point at a mark beyond a side (red ±X, green ±Y) to see the copy there, click to keep it · Esc / right click / a click elsewhere: cancel"
        : this.moving ? `Move: drag the red arrow (X), the green (Y) or the yellow square (free) — ${this.host.viewport.stepTip("grid steps, catches on points")} · Tab / type dx,dy + Enter: exact · Enter / click elsewhere: done · Esc / right click: cancel`
        : this.scaling ? `Scale / rotate: drag the red square (X), green (Y), the yellow ring (even)${this.scaling.curves ? " — unevenly, arcs / circles become freeform curves" : ""} or the blue ring (rotate)${this.scaling.ends ? " · drag an orange path end: extend it (Shift: both ends)" : ""} — ${this.host.viewport.stepTip("round steps, 15°")} · Tab: exact %, °${this.scaling.ends ? ", mm" : ""} · Enter / click elsewhere: apply · Esc / right click: cancel`
        : nSel ? `${nSel} selected${this.splineHandles().length ? " · drag the blue points (Curves, arcs) to reshape" : ""} · drag to move (${this.host.viewport.stepTip("grid steps, catches on points")}), G: move gizmo, or type dx,dy + Enter · S: scale / rotate (or type a % + Enter) · M: mirror · Shift+D: duplicate · J: join · Shift+click: add / remove · Del: delete` : this.selGuides.length ? `${this.selGuides.length > 1 ? `${this.selGuides.length} guide lines` : "Guide line"} selected · Del: remove · Shift+D: a copy, slid off it · Shift+click: add / remove` : "Click an outline, a path or a guide line to select it · Shift+click to add more · right drag across lines: delete them · drag a face object / path from the Bodies panel onto the view to edit it here",
      line: this.first ? "Click the next point (near a circle / arc: where the line just touches it) · click the start point to close · Enter / double-click: done (left open: a path) · type a length + Enter" : "Click the first point (corners, middles, crossings, centres snap) · type x,y + Enter",
      arc: !this.first ? "Click where the arc starts"
        : this.arcR ? `R ${num(this.arcR)} set — move the mouse to the side the arc should ${this.path.length ? "turn" : "bulge"}, then click (or Enter: place it, done) · Esc: clear R`
        : this.path.length ? "Click the arc's end (it bends on from the last segment) · Enter / double-click: done (left open: a path) · type a radius + Enter to fix it · L: back to lines" : this.arcEnd ? "Click a point the arc passes through (near a half circle it snaps to one) · Enter / double-click: done (left open: a path) · type a radius + Enter to fix it" : "Click the arc's end point · type a radius + Enter to fix it",
      curve: this.first
        ? `Click the next control point — the curve is pulled towards each, starting and ending on the first and last · click the start point to close (after 2 more) · Enter / double-click: done (left open: a path) · Esc: drop it`
        : "Click where the curve starts · then click control points that pull it (later: Select it and drag its points)",
      round: "Click the corners to round (where two straight lines meet; an outline / inside it: all its corners; again: unpick) — or a straight side between two arcs (J on two circles makes a belt): curved in, touching both, cut into what it's joined to · drag the yellow handle, or type the radius · Done (in the box, or Enter) — then pick more · Esc: unpick all",
      scan: !this.pic ? "Scan: no picture — click the picture icon (bottom left) to load one"
        : this.scanFirst ? "Scan: click the area's other corner"
        : this.scanFound ? "Scan: blue = what was found — change the settings in the box to scan again · Enter / Add: into the sketch · drag again: another area · Esc: drop it"
        : "Scan: drag over the part of the picture to trace (or click 2 corners) · Faces: dark areas become outlines (Exit Sketch: faces) · Outlines: drawn lines become paths along their middle · Esc: back",
      guide: this.guideFrom ? "Move the guide off the line (it catches on points) and click — or type how far + Enter · click without moving: on the line itself · Esc: drop it"
        : "Click a straight line (of an outline, a path, another guide or the X / Y axis): a guide line along it, right across the view — lines snap where it crosses things · guides stay in the sketch, never a face · Ctrl+Z: undo",
      rect: this.anchor ? "Click the opposite corner · type width,height (or 23x30) + Enter" : "Click the first corner",
      circle: this.anchor ? `Click a point on the circle · type the ${circleSize.word} + Enter` : "Click the centre",
      picture: !this.pic ? "No picture — click the picture icon (bottom left) to load one"
        : ["Drag the picture to move it · its corner: the two-headed arrow scales, the curved arrow rotates · type a % + Enter to scale it · Match: click a point on the picture · click off the picture: back to drawing", "Match: click a 2nd point on the picture", "Match: click where the 1st point belongs (on the model / sketch)", "Match: click where the 2nd point belongs"][this.picPts.length]
          + " · the menu by the thumbnail (bottom left): scale, rotate, opacity · thumbnail again: done · Del: remove it · L A R C: draw",
    };
    const closed = this.loops.length, open = this.opens.length;
    // Fillet: its box — the radius (typed or dragged; too big: the largest that fits), the corners picked, Done.
    const nPick = this.roundPicks.length, nCirc = this.bridge.length;
    const picks = [nPick ? `${nPick} corner${nPick > 1 ? "s" : ""}` : "", nCirc ? (nCirc === 2 ? "bridge" : "1 circle") : ""].filter(Boolean).join(" · ") || "pick corners, or a belt's straight side";
    const roundBox = this.mode === "round" ? `<div class="round-box"><b>Fillet</b><label>Radius <input type="number" data-round="r" min="0" step="0.5"> mm</label><span class="muted">${picks}</span><button type="button" class="btn primary" data-act="round-done" ${nPick || nCirc === 2 ? "" : "disabled"} title="Round the picked corners / put the bridge in (Enter) — then pick more">Done</button></div>` : "";
    // Scan: its box — what to make, Dark below (automatic until moved; Auto: back), Even out lighting, specks, Smooth, Add.
    // (no values in the HTML: a slider being dragged isn't replaced — they're set below)
    const scanBox = this.mode === "scan" ? `<div class="round-box scan-box"><b>Scan</b>
      <label><select data-scan="kind"><option value="face">Faces (edges of dark areas)</option><option value="outline">Outlines (middle of drawn lines)</option></select></label>
      <label title="Grey levels below this count as drawing — automatic until moved">Dark below <input type="range" data-scan="dark" min="1" max="99" step="1"><output data-scan-out="dark"></output></label>
      <button type="button" class="btn" data-act="scan-auto" title="Dark below: worked out from the area again">Auto</button>
      <label class="check" title="Each spot against the light round it: shadows and uneven light don't count"><input type="checkbox" data-scan="even"> Even out lighting</label>
      <label title="Dark (and light) bits smaller than this are dropped: dust, paper texture">Ignore specks under <input type="number" data-scan="specks" min="0" step="5"> px</label>
      <label class="check" title="One smooth curve each instead of straight pieces (corners come out rounded)"><input type="checkbox" data-scan="smooth"> Smooth</label>
      <span class="muted" data-scan-out="found"></span>
      <button type="button" class="btn primary" data-act="scan-add" title="Put what was found (blue) into the sketch — Enter">Add</button></div>` : "";
    const html = `<h4>Sketch on ${this.what}</h4>
      ${roundBox}${scanBox}
      <div class="tip">${tips[this.mode]}</div>
      <div class="muted">${closed ? `${closed} closed outline${closed > 1 ? "s" : ""}` : "No closed outline yet"}${open ? ` · ${open} open path${open > 1 ? "s" : ""}` : ""} · Tab: exact values · ${this.mode === "select" ? "L A Shift+C R C: draw · F: fillet" : "Esc: drop the outline being drawn, again: Select"} · Ctrl+Z: undo</div>`;
    // Pro layout: one row of modes, Exit Sketch — no tips. (Cancel: hidden, for the smoke test)
    const pro = document.body.classList.contains("pro");
    // (the tools, Undo / Redo and Exit Sketch: on the top bar — see renderBar)
    const proHtml = `${roundBox}${scanBox}`;
    const out = pro ? proHtml : html;
    this.panel.classList.toggle("compact", pro);
    if (out !== this.panelHtml) this.panel.innerHTML = this.panelHtml = out;
    this.panel.hidden = !out.trim(); // (Pro: nothing to show but a Fillet / Scan box)
    this.renderBar(nSel);
    const rf = this.panel.querySelector<HTMLInputElement>("input[data-round=r]");
    if (rf && rf !== document.activeElement && rf.value !== num(roundR)) rf.value = num(roundR);
    if (this.mode === "scan") this.syncScanBox();
    this.corner.querySelector(".pic-wrap")?.classList.toggle("on", this.mode === "picture"); // (lit, its menu open)
    this.syncPicMenu();
    if (pro && this.mode === "picture") return this.host.hint(`Sketch — picture: ${tips.picture}`);
    if (pro) return this.host.hint(this.mode === "select" ? `Sketch — select${nSel ? `: ${nSel}, Del deletes` : ""} — L A R C: draw` : "Sketch — L line, A arc, Shift+C curve, R rect, C circle, F fillet — Enter: done");
    this.host.hint(`Sketch: ${tips[this.mode]} · L line · A arc · Shift+C curve · R rectangle · C circle · F fillet · Exit Sketch on the top bar`);
  }
}
