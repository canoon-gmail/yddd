/**
 * What agent.ts reads of a body's shape — its faces' / edges' facts by place, its box, volume, validity, holes, a
 * flat face's segments, distances — from the native doc kernel when the shape has a ShapeRef twin (setting
 * kernel=native: kernelClient twinView, its full ShapeInfo) or is a ShapeRef, else from replicad as before (kernel=wasm,
 * and shapes made this session by replicad ops). docs/phase3-tauri.md §3.1; ids: agentIds.ts.
 *
 * Everything is by place (index in shape.faces / shape.edges — the same order in both kernels for a shape read from
 * the same BREP); `hash(kind, place)` gives the replicad hashCode kernel.ts's ops still take.
 */
import type { Edge, Face } from "replicad";
import { faceSegments, isMesh, isValidShape, isWire, listHoles, meshForExport, nearestOnEdge, nearestOnFace, normalAtUV, seamEdgeIds, solidVolume, tessellate, TriMesh, type Geom, type IndexedMesh, type Shape, type Solid, type V3, type Wire } from "./kernel";
import { measureArea, measureDistanceBetween } from "replicad";
import { call, info, isNative, mesh, twinOf, twinView, whenFull } from "./kernelClient";
import { makesNatively, nativeMade, nativeMadeAll } from "./macrosNative";
import { drop, nshape, refFor } from "./mainNative";
import * as kn from "./kernelApi.gen";
import type { ShapeRef } from "./shapeRef";

export type Kind = "face" | "edge";

/** A face's / edge's description (kernel.ts ShapePrint: facePrint / edgePrint) — how a stale id finds its sub-shape again. */
export interface Print {
  type: string;
  at: V3;
  size: number;
  dir?: V3;
}

const norm = (v: V3): V3 => {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** A body's shape read by place: natively (its twin's full facts) or with replicad. */
export interface ShapeReader {
  /** read through the native kernel (a twin / ShapeRef with full facts) */
  readonly native: ShapeRef | null;
  readonly faceCount: number;
  readonly edgeCount: number;
  faceType(p: number): string;
  /** unit normal at the middle of its UV range (replicad normalAt(); = normalAtUV(f, 0.5, 0.5)) */
  faceNormal(p: number): V3;
  faceCenter(p: number): V3;
  faceArea(p: number): number;
  edgeType(p: number): string;
  edgeStart(p: number): V3;
  edgeEnd(p: number): V3;
  /** pointAt(0.5) */
  edgeMid(p: number): V3;
  edgeLength(p: number): number;
  /** seamEdgeIds, as places */
  seams(): Set<number>;
  /** the replicad hashCode at a place (what kernel.ts's ops take) */
  hash(kind: Kind, p: number): number;
  /** the place of a replicad hashCode, -1 if none */
  placeOf(kind: Kind, hash: number): number;
  print(kind: Kind, p: number): Print;
}

/** replicad's own reads (kernel=wasm; shapes without a twin). */
class ReplicadReader implements ShapeReader {
  readonly native = null;
  private _faces?: Face[];
  private _edges?: Edge[];
  private _seams?: Set<number>;
  constructor(private shape: Shape) {}
  get faces(): Face[] {
    return (this._faces ??= this.shape.faces);
  }
  get edges(): Edge[] {
    return (this._edges ??= this.shape.edges);
  }
  get faceCount() {
    return this.faces.length;
  }
  get edgeCount() {
    return this.edges.length;
  }
  faceType(p: number) {
    return this.faces[p].geomType;
  }
  faceNormal(p: number): V3 {
    const f = this.faces[p];
    return f.geomType === "PLANE" ? (f.normalAt().normalized().toTuple() as V3) : normalAtUV(f, 0.5, 0.5);
  }
  faceCenter(p: number) {
    return this.faces[p].center.toTuple() as V3;
  }
  faceArea(p: number) {
    return measureArea(this.faces[p]);
  }
  edgeType(p: number) {
    return this.edges[p].geomType;
  }
  edgeStart(p: number) {
    return this.edges[p].startPoint.toTuple() as V3;
  }
  edgeEnd(p: number) {
    return this.edges[p].endPoint.toTuple() as V3;
  }
  edgeMid(p: number) {
    return this.edges[p].pointAt(0.5).toTuple() as V3;
  }
  edgeLength(p: number) {
    return this.edges[p].length;
  }
  seams() {
    if (!this._seams) {
      const ids = seamEdgeIds(this.shape);
      this._seams = new Set(this.edges.flatMap((e, i) => (ids.has(e.hashCode) ? [i] : [])));
    }
    return this._seams;
  }
  hash(kind: Kind, p: number) {
    return (kind === "face" ? this.faces : this.edges)[p].hashCode;
  }
  placeOf(kind: Kind, hash: number) {
    return (kind === "face" ? this.faces : this.edges).findIndex((x) => x.hashCode === hash);
  }
  print(kind: Kind, p: number): Print {
    return printOf(this, kind, p);
  }
}

function printOf(r: ShapeReader, kind: Kind, p: number): Print {
  if (kind === "edge") return { type: r.edgeType(p), at: r.edgeMid(p), size: r.edgeLength(p) };
  const type = r.faceType(p);
  return { type, at: r.faceCenter(p), size: r.faceArea(p), ...(type === "PLANE" ? { dir: norm(r.faceNormal(p)) } : {}) };
}

/** The native kernel's facts (a twin view: hashCodes are the replicad shape's; a ShapeRef: places). */
class NativeReader implements ShapeReader {
  private _seams?: Set<number>;
  private _replicad?: ReplicadReader;
  constructor(
    readonly native: ShapeRef,
    private shape: Shape,
  ) {}
  /** A fact the native kernel doesn't give (a degenerated edge's points): replicad's. */
  private need<T>(v: T | null | undefined, from: (r: ReplicadReader) => T): T {
    if (v !== null && v !== undefined) return v;
    if (this.shape === (this.native as unknown)) throw new Error("the native kernel has no such fact for this");
    return from((this._replicad ??= new ReplicadReader(this.shape)));
  }
  get faceCount() {
    return this.native.info.faces.length;
  }
  get edgeCount() {
    return this.native.info.edges.length;
  }
  faceType(p: number) {
    return this.native.info.faces[p].type;
  }
  faceNormal(p: number) {
    return this.need(this.native.info.faces[p].normal, (r) => r.faceNormal(p));
  }
  faceCenter(p: number) {
    return this.need(this.native.info.faces[p].center, (r) => r.faceCenter(p));
  }
  faceArea(p: number) {
    return this.need(this.native.info.faces[p].area, (r) => r.faceArea(p));
  }
  edgeType(p: number) {
    return this.native.info.edges[p].type;
  }
  edgeStart(p: number) {
    return this.need(this.native.info.edges[p].start, (r) => r.edgeStart(p));
  }
  edgeEnd(p: number) {
    return this.need(this.native.info.edges[p].end, (r) => r.edgeEnd(p));
  }
  edgeMid(p: number) {
    return this.need(this.native.info.edges[p].mid, (r) => r.edgeMid(p));
  }
  edgeLength(p: number) {
    return this.native.info.edges[p].length;
  }
  seams() {
    return (this._seams ??= new Set(this.native.info.seamEdges));
  }
  hash(kind: Kind, p: number) {
    return (kind === "face" ? this.native.faces : this.native.edges)[p].hashCode;
  }
  placeOf(kind: Kind, hash: number) {
    const x = kind === "face" ? this.native.face(hash) : this.native.edge(hash);
    return x ? x.place : -1;
  }
  print(kind: Kind, p: number): Print {
    return printOf(this, kind, p);
  }
}

/** The native view of a shape with its full facts here, or null (read with replicad). */
function nativeOf(shape: unknown): ShapeRef | null {
  if (!isNative()) return null;
  const v = twinView(shape, true);
  return v && v.full ? v : null;
}

const readers = new WeakMap<object, ShapeReader>();
/** The reader of a body's shape (one per shape object). */
export function readerOf(shape: Shape): ShapeReader {
  let r = readers.get(shape);
  if (!r || (!r.native && nativeOf(shape))) {
    const n = nativeOf(shape);
    r = n ? new NativeReader(n, shape) : new ReplicadReader(shape);
    readers.set(shape, r);
  }
  return r;
}

/**
 * Before a command: the full native facts of these shapes (with a twin) fetched, so the reads that follow are native
 * (kernel=native; nothing with kernel=wasm). A shape whose facts can't be had is read with replicad.
 */
export async function nativeFacts(shapes: unknown[]): Promise<void> {
  if (!isNative()) return;
  await Promise.all(shapes.map((s) => whenFull(s)?.catch(() => null)));
}

/** shape.boundingBox.bounds — the twin's exact box natively. */
export function boxOf(shape: unknown): [V3, V3] {
  const n = nativeOf(shape);
  if (n?.info.bbox) return n.info.bbox;
  return (shape as { boundingBox: { bounds: [V3, V3] } }).boundingBox.bounds;
}

/** kernel.ts solidVolume. */
export function volumeOf(shape: Solid): number {
  const n = nativeOf(shape);
  return n && typeof n.info.volume === "number" ? n.info.volume : solidVolume(shape);
}

/** kernel.ts isValidShape. */
export async function validOf(shape: Shape): Promise<boolean> {
  const n = nativeOf(shape);
  return n ? kn.isValid(n) : isValidShape(shape);
}

/** kernel.ts listHoles (natively with a twin). */
export async function holesOf(shape: Solid): Promise<{ diameter: number; axis: V3; center: V3; length: number }[]> {
  const n = nativeOf(shape);
  return n ? kn.listHoles(n) : listHoles(shape);
}

/** kernel.ts faceSegments (a flat face's outline as segments) by place. */
export async function faceSegmentsAt(shape: Shape, place: number): Promise<{ normal: V3; point: V3; segs: [V3, V3][] } | null> {
  const n = nativeOf(shape);
  return n ? kn.faceSegments(n, place) : faceSegments(shape, readerOf(shape).hash("face", place));
}

/** kernel.ts nearestOnEdge by place. */
export async function nearestOnEdgeAt(shape: Shape, place: number, p: V3): Promise<V3 | null> {
  const n = nativeOf(shape);
  return n ? kn.nearestOnEdge(n, place, p) : nearestOnEdge(shape, readerOf(shape).hash("edge", place), p);
}

/** kernel.ts nearestOnFace by place. */
export async function nearestOnFaceAt(shape: Shape, place: number, p: V3, face: () => Face): Promise<V3 | null> {
  const n = nativeOf(shape);
  return n ? kn.nearestOnFace(n, place, p) : nearestOnFace(face(), p);
}

/** replicad measureDistanceBetween — natively when both have twins. */
export async function distanceOf(a: Shape, b: Shape): Promise<number> {
  const na = nativeOf(a), nb = nativeOf(b);
  return na && nb ? kn.measureDistanceBetween(na, nb) : measureDistanceBetween(a, b);
}

/**
 * The triangles of a solid's display mesh (positions xyz, indices): the twin's (not a stand-in) natively, else
 * kernel.ts tessellate — check's overhang area.
 */
export function trianglesOf(shape: Solid): { vertices: ArrayLike<number>; triangles: ArrayLike<number> } {
  const n = nativeOf(shape);
  if (n?.mesh && !n.mesh.standIn && !n.mesh.preview) return { vertices: n.mesh.positions, triangles: n.mesh.indices };
  return tessellate(shape).faces;
}

// ---------------------------------------------------------------- results made natively (kernel=native)

/**
 * A doc-kernel row's result (crates/kernel-host calls_agent.rs / calls_tools.rs / calls_macros.rs) as a native body's
 * shape, its full facts along (the agent reports boxes / volumes / faces of what it made at once).
 */
export const natShape = (fn: string, args: unknown[]): Promise<Shape> => nativeMade(fn, args, { mesh: "auto", info: "full" });
export const natShapes = (fn: string, args: unknown[]): Promise<Shape[]> => nativeMadeAll(fn, args, { mesh: "auto", info: "full" });
/** A body's shape as a row's argument (its own ShapeRef, or a replicad shape read into the doc kernel). */
export const refArg = (s: Shape): Promise<ShapeRef> => refFor(s);
/** A doc-kernel intermediate (a face to extrude…) let go of. */
export const dropRefs = (refs: (ShapeRef | null | undefined)[]): void => drop(refs);
/** A ShapeRef row result (not a body yet). */
export const natRef = (fn: string, args: unknown[]): Promise<ShapeRef> => call<ShapeRef>(fn, args, { mesh: "none", info: null });
export const natRefs = (fn: string, args: unknown[]): Promise<ShapeRef[]> => call<ShapeRef[]>(fn, args, { mesh: "none", info: null });
/** A row's result with full facts and no mesh / BREP text (an intermediate whose faces, box … are read: emboss's face). */
export const natFacts = (fn: string, args: unknown[]): Promise<ShapeRef> => call<ShapeRef>(fn, args, { mesh: "none", info: "full", brep: false });
/** A row's result holding ShapeRefs (splitByPlane's { above, below }) made as bodies would be: meshes, full facts, BREP texts. */
export const natMadeAny = <T>(fn: string, args: unknown[]): Promise<T> => call<T>(fn, args, { mesh: "auto", info: "full" });
/**
 * A doc-kernel shape made without its mesh / facts (natRef: a piece that may be thrown away) as a body's shape: its
 * display mesh and full facts asked for first, then its BREP text (mainNative nshape). A natMadeAny result: as it is.
 */
export async function asBody(ref: ShapeRef): Promise<Shape> {
  await Promise.all([ref.root.mesh ? null : mesh(ref), info(ref)]);
  return nshape(ref);
}
/** A doc-kernel shape with its full facts here. */
export const withFacts = async (ref: ShapeRef): Promise<ShapeRef> => (await info(ref), ref.root);
/** kernel.ts isValidShape of a doc-kernel shape. */
export const refValid = (ref: ShapeRef): Promise<boolean> => kn.isValid(ref);
export { makesNatively };

// ---------------------------------------------------------------- paths (kernel=native)

/**
 * A path body's shape goes to the doc kernel's rows `fns` (kernel=native with them): a native path (mainNative's Wire
 * stand-in — no replicad view made) or a replicad wire read in; the result a native path body.
 */
export const pathGoesNative = (g: unknown, ...fns: string[]): boolean => isWire(g as Geom) && makesNatively(...fns);

/**
 * replicad Wire.isClosed: a native path's from its edges' ends (fast facts) — no end left over, as kernel::sweep
 * path_ends (degenerated edges skipped, ends within 1e-6 one point); others replicad's.
 */
export function pathClosed(w: Wire): boolean {
  const v = isNative() ? twinOf(w) : null;
  if (!v) return w.isClosed;
  const pts = v.info.edges.filter((e) => e.type !== "DEGENERATED").flatMap((e) => (e.start && e.end ? [e.start, e.end] : []));
  const near = (p: V3, q: V3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-6;
  return pts.length > 0 && pts.every((p) => pts.filter((q) => near(p, q)).length !== 1);
}

// ---------------------------------------------------------------- exports / meshing solids (kernel=native)

/** kernel.ts StlQuality: tolerance (mm), angle (degrees). */
export interface ExportQuality {
  tolerance: number;
  angle: number;
}

/** The doc kernel exports and meshes solids (kernel=native; rustocc crates/kernel-host calls_export.rs). */
export const exportsNatively = (): boolean => makesNatively("exportStl", "meshForExport", "solidToMesh", "stlTriangleCount", "exportStep");

/**
 * kernel.ts exportStl natively: the solids' STL from the doc kernel (OpenCascade's bytes, as replicad's blobSTL), meshes
 * appended as kernel.ts does — the same file (bytes equal where the meshing is, calls_export.rs).
 */
export async function exportStlNative(shapes: (Solid | TriMesh)[], quality: ExportQuality): Promise<Uint8Array> {
  const solids = shapes.filter((s): s is Solid => !isMesh(s)), meshes = shapes.filter(isMesh);
  const solidStl = solids.length ? await kn.exportStl(await Promise.all(solids.map((s) => refFor(s))), quality) : null;
  if (!meshes.length) return solidStl!.slice();
  // (kernel.ts exportStl's tail, as it is)
  const nSolid = solidStl ? new DataView(solidStl.buffer, solidStl.byteOffset).getUint32(80, true) : 0;
  const n = nSolid + meshes.reduce((k, m) => k + m.triangleCount, 0);
  const out = new Uint8Array(84 + 50 * n), dv = new DataView(out.buffer);
  out.set(new TextEncoder().encode("YDDD binary STL"));
  dv.setUint32(80, n, true);
  if (solidStl) out.set(solidStl.subarray(84, 84 + 50 * nSolid), 84);
  let o = 84 + 50 * nSolid;
  for (const m of meshes) {
    const P = m.positions;
    for (let i = 0; i < P.length; i += 9, o += 50) {
      const ux = P[i + 3] - P[i], uy = P[i + 4] - P[i + 1], uz = P[i + 5] - P[i + 2];
      const vx = P[i + 6] - P[i], vy = P[i + 7] - P[i + 1], vz = P[i + 8] - P[i + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz) || 1;
      dv.setFloat32(o, nx / l, true);
      dv.setFloat32(o + 4, ny / l, true);
      dv.setFloat32(o + 8, nz / l, true);
      for (let k = 0; k < 9; k++) dv.setFloat32(o + 12 + 4 * k, P[i + k], true);
    }
  }
  return out;
}

/** kernel.ts meshForExport natively for a solid (a mesh: kernel.ts's, plain JS). */
export async function meshForExportNative(shape: Solid | TriMesh, quality: ExportQuality): Promise<IndexedMesh> {
  if (isMesh(shape)) return meshForExport(shape, quality);
  const m = await kn.meshForExport(await refFor(shape), quality);
  return { positions: m.positions.slice(), triangles: m.triangles.slice() };
}

/** kernel.ts solidToMesh natively (Convert to mesh: each triangle numbered by its face). */
export async function solidToMeshNative(shape: Solid, quality: ExportQuality): Promise<TriMesh> {
  const m = await kn.solidToMesh(await refFor(shape), quality);
  return new TriMesh(m.positions.slice(), m.faceIds.slice());
}

/** kernel.ts stlTriangleCount natively (meshes count as they are). */
export async function stlTriangleCountNative(shapes: (Solid | TriMesh)[], quality: ExportQuality): Promise<number> {
  const solids = shapes.filter((s): s is Solid => !isMesh(s));
  const n = solids.length ? await kn.stlTriangleCount(await Promise.all(solids.map((s) => refFor(s))), quality) : 0;
  return shapes.filter(isMesh).reduce((k, m) => k + m.triangleCount, n);
}

/** kernel.ts exportStep natively: named parts of one STEP file (XCAF, replicad exportSTEP's colour and settings). */
export async function exportStepNative(items: { shape: Shape; name: string }[]): Promise<Uint8Array> {
  const refs = await Promise.all(items.map((x) => refFor(x.shape)));
  return (await kn.exportStep(refs, items.map((x) => x.name))).slice();
}
