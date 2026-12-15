/**
 * Shapes held by the native doc kernel (docs/phase3-tauri.md §3.1; rustocc crates/kernel-host doc role): the page keeps
 * a `ShapeRef` handle (the shape's id there) with its `ShapeInfo` — the cheap per-face / per-edge facts worked out once
 * natively (crates/kernel-host/src/info.rs) — and its display mesh as one YMS1 blob, viewed in place.
 *
 * The facade is replicad-shaped, so code reading replicad shapes reads these too: `ref.faces[i]` / `ref.edges[i]` have
 * `hashCode`, `geomType` (with replicad's "CYLINDRE"), `center` / `startPoint` / `endPoint` (`{x, y, z, toTuple()}`),
 * `normalAt()` (no argument: the face's normal at the middle of its UV range), `pointAt(t)` for t ∈ {0, 0.5, 1},
 * `length`, `boundingBox.bounds` (the shape's). Anything else is an explicit async call (kernelApi.gen.ts: `await
 * nearestOnEdge(ref, edge, p)`). The facade is a migration aid (Phase 6 drops it).
 *
 * Ids: in a ShapeRef a face's / edge's `hashCode` is its place (index in `faces` / `edges`, the same order as replicad's
 * lists for a shape read from the same BREP). While the app's bodies are still replicad shapes, a ShapeRef can stand
 * beside one (its "twin", kernelClient.ts) — `withIds` gives a view whose hashCodes are that replicad shape's, so ids
 * handed round the app stay the same.
 */
import type { Frame, V3 } from "./kernel";

export type { Frame, V3 };

// ---------------------------------------------------------------- ShapeInfo (crates/kernel-host/src/info.rs)

export interface FaceFacts {
  /** replicad geomType: "PLANE", "CYLINDRE", "CONE", "SPHERE", "TORUS", "BSPLINE_SURFACE", … */
  type: string;
  /** face.normalAt(): at the middle of its UV range, unit */
  normal: V3 | null;
  // full:
  /** face.center (BRepGProp) */
  center?: V3 | null;
  area?: number;
  /** curved faces: kernel.ts faceAxis — [point, normal] at the middle of its UV range */
  axis?: [V3, V3];
  /** spheres / tori: kernel.ts curvedFaceCenter; whole-turn cylinders: cylinderCenter (the middle of the axis) */
  curvedCenter?: V3;
  /** planes: kernel.ts planarFaceFrame */
  frame?: Frame;
  /** its outer wire's edges (places), and each hole's */
  outer?: number[];
  inner?: number[][];
  /** a face shape's only face: kernel.ts pointCenter */
  pointCenter?: { center: V3; normal: V3; circle?: number; corners?: V3[] };
}

export interface EdgeFacts {
  /** replicad geomType: "LINE", "CIRCLE", "BSPLINE_CURVE", …; "DEGENERATED" (a cone's tip) */
  type: string;
  start: V3 | null;
  end: V3 | null;
  /** pointAt(0.5) */
  mid: V3 | null;
  length: number;
  closed: boolean;
  /** the faces it bounds (places) */
  faces: number[];
  /** CIRCLE edges: kernel.ts circleOf (a curve that is a circle too: `await circleOf(ref, edge)`) */
  circle?: { center: V3; normal: V3; radius: number };
  /** an edge ending where it starts: the mean of pointAt(k/16), k < 16 (viewport snapping's centre) */
  loopCenter?: V3;
}

/**
 * Levels: "fast" (with every new shape — no BRepGProp integrations, no exact box: ~60 ms for ~/test10.yddd's 428 faces)
 * and "full" (`await info(ref)`: + bbox, volume, area, per face centre / area / axis / frame / outline … — ~2 s there).
 */
export interface ShapeInfo {
  level: "fast" | "full";
  /** kernel.ts kindOf: "solid" | "face"; "path" for a wire */
  kind: "solid" | "face" | "path";
  /** TopAbs type: "solid", "compound", "shell", "face", … */
  type: string;
  counts: { faces: number; edges: number; vertices: number };
  /** kernel.ts needsBackgroundMesh */
  heavy: boolean;
  faces: FaceFacts[];
  edges: EdgeFacts[];
  /** kernel.ts seamEdgeIds / nearSmoothEdgeIds, as places */
  seamEdges: number[];
  nearSmoothEdges: number[];
  // full:
  /** shape.boundingBox.bounds (quickExactBoxes) */
  bbox?: [V3, V3] | null;
  volume?: number;
  area?: number;
  /** kernel.ts smoothSurfaceFaces, as places (a click on one picks the whole solid: main.ts wholeSolidOf) */
  smoothFaces?: number[];
}

// ---------------------------------------------------------------- YMS1 meshes (crates/kernel-host/src/yms.rs)

/** A display mesh viewed in place on the reply's buffer (kernel.ts Tessellation, by place, typed arrays). */
export interface MeshView {
  flags: number;
  /** drawn from a quick stand-in (heavy: the real mesh is a background job's) */
  standIn: boolean;
  preview: boolean;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** 3 per face: start (into indices), count (indices), face place (0xFFFFFFFF: unknown) */
  faceRanges: Uint32Array;
  /** segment soup, 6 per segment (seams left out) */
  edgeLines: Float32Array;
  /** 3 per edge: start vertex, vertex count, edge place */
  edgeRanges: Uint32Array;
  /** min xyz, max xyz */
  bbox: Float32Array;
}

export function readMesh(b: Uint8Array): MeshView {
  const buf = b.buffer as ArrayBuffer, base = b.byteOffset;
  const u = new Uint32Array(buf, base, 8);
  if (u[0] !== 0x31534d59) throw new Error("not a YMS1 mesh");
  const flags = u[2], nv = u[3], ni = u[4], nf = u[5], ne = u[6], ner = u[7];
  let at = base + 32;
  const f32 = (n: number) => ((at += n * 4), new Float32Array(buf, at - n * 4, n));
  const u32 = (n: number) => ((at += n * 4), new Uint32Array(buf, at - n * 4, n));
  const positions = f32(nv * 3), normals = f32(nv * 3), indices = u32(ni), faceRanges = u32(nf * 3), edgeLines = f32(ne), edgeRanges = u32(ner * 3), bbox = f32(6);
  return { flags, standIn: !!(flags & 4), preview: !!(flags & 8), positions, normals, indices, faceRanges, edgeLines, edgeRanges, bbox };
}

/**
 * A mesh as kernel.ts's Tessellation (what viewport.ts draws), face / edge ids mapped from places (`faceId(place)`;
 * an unknown place → -1). The arrays are the typed views, not copies.
 */
export function meshTessellation(m: MeshView, faceId: (place: number) => number = (p) => p, edgeId: (place: number) => number = (p) => p) {
  const faceGroups = [], edgeGroups = [];
  for (let k = 0; k < m.faceRanges.length; k += 3) {
    const p = m.faceRanges[k + 2];
    faceGroups.push({ start: m.faceRanges[k], count: m.faceRanges[k + 1], faceId: p === 0xffffffff ? -1 : faceId(p) });
  }
  for (let k = 0; k < m.edgeRanges.length; k += 3) {
    const p = m.edgeRanges[k + 2];
    edgeGroups.push({ start: m.edgeRanges[k], count: m.edgeRanges[k + 1], edgeId: p === 0xffffffff ? -1 : edgeId(p) });
  }
  return {
    faces: { vertices: m.positions, normals: m.normals, triangles: m.indices, faceGroups },
    edges: { lines: m.edgeLines, edgeGroups },
  };
}

// ---------------------------------------------------------------- the facade

/** replicad's Point: x / y / z and toTuple(). */
export class Pnt {
  constructor(
    readonly x: number,
    readonly y: number,
    readonly z: number,
  ) {}
  toTuple(): V3 {
    return [this.x, this.y, this.z];
  }
}

const pnt = (p: V3 | null | undefined, what: string): Pnt => {
  if (!p) throw new Error(`the native kernel has no ${what} for this`);
  return new Pnt(p[0], p[1], p[2]);
};

/** A face of a ShapeRef (replicad Face-shaped, read-only facts). */
export class FaceRef {
  constructor(
    readonly shape: ShapeRef,
    readonly place: number,
    readonly hashCode: number,
  ) {}
  get facts(): FaceFacts {
    return this.shape.info.faces[this.place];
  }
  get geomType(): string {
    return this.facts.type;
  }
  /** face.center (full info: else throws — `await info(ref)` first). */
  get center(): Pnt {
    return pnt(this.facts.center, "face centre (full info)");
  }
  get area(): number {
    const a = this.facts.area;
    if (a === undefined) throw new Error("the native kernel has no face area for this (full info)");
    return a;
  }
  /** replicad normalAt(): only with no argument (at the middle of the UV range); a point → `await normalNear(…)`. */
  normalAt(at?: unknown): Pnt {
    if (at !== undefined) throw new Error("async: use kernel normalNear / normalAtUV");
    return pnt(this.facts.normal, "face normal");
  }
  get curvedCenter(): V3 | null {
    return this.facts.curvedCenter ?? null;
  }
  get frame(): Frame | null {
    return this.facts.frame ?? null;
  }
  get pointCenter(): FaceFacts["pointCenter"] | null {
    return this.facts.pointCenter ?? null;
  }
  /** Its outer wire's edges and its holes' (selectors.ts outlineEdges). */
  get outerEdges(): EdgeRef[] {
    return (this.facts.outer ?? []).map((p) => this.shape.edges[p]);
  }
  get innerEdges(): EdgeRef[][] {
    return (this.facts.inner ?? []).map((w) => w.map((p) => this.shape.edges[p]));
  }
  /** The shape's box (per-face boxes aren't kept). */
  get boundingBox(): { bounds: [V3, V3] } {
    return this.shape.boundingBox;
  }
}

/** An edge of a ShapeRef (replicad Edge-shaped, read-only facts). */
export class EdgeRef {
  constructor(
    readonly shape: ShapeRef,
    readonly place: number,
    readonly hashCode: number,
  ) {}
  get facts(): EdgeFacts {
    return this.shape.info.edges[this.place];
  }
  get geomType(): string {
    return this.facts.type;
  }
  get startPoint(): Pnt {
    return pnt(this.facts.start, "edge start");
  }
  get endPoint(): Pnt {
    return pnt(this.facts.end, "edge end");
  }
  get length(): number {
    return this.facts.length;
  }
  get closed(): boolean {
    return this.facts.closed;
  }
  /** replicad pointAt(t) for t = 0, 0.5, 1 (start, middle, end); others → `await pointAt(ref, edge, t)`. */
  pointAt(t = 0.5): Pnt {
    if (t === 0) return this.startPoint;
    if (t === 1) return pnt(this.facts.end, "edge end");
    if (t === 0.5) return pnt(this.facts.mid, "edge middle");
    throw new Error("async: use kernel pointAt for t other than 0, 0.5, 1");
  }
  get circle(): EdgeFacts["circle"] | null {
    return this.facts.circle ?? null;
  }
  get loopCenter(): V3 | null {
    return this.facts.loopCenter ?? null;
  }
  /** The faces it bounds. */
  get faces(): FaceRef[] {
    return this.facts.faces.map((p) => this.shape.faces[p]);
  }
}

/** A shape in the doc kernel (a view of one: `withIds`; info, mesh and `released` are the root's). */
export class ShapeRef {
  /** The doc kernel's ShapeId (epoch << 40 | n). */
  readonly id: number;
  private _info: ShapeInfo;
  private _mesh: MeshView | null;
  private _released = false;
  private _faces?: FaceRef[];
  private _edges?: EdgeRef[];

  constructor(
    id: number,
    info: ShapeInfo,
    mesh: MeshView | null,
    /**
     * hashCodes to hand out instead of places (a twin's view: the replicad shape's ids, by place; a native body's:
     * `base` + place — mainNative.ts — then looked up without a search)
     */
    readonly ids: { faces: ArrayLike<number>; edges: ArrayLike<number>; base?: number } | null = null,
    /** the ShapeRef this one is a view of */
    readonly of: ShapeRef | null = null,
  ) {
    this.id = id;
    this._info = info;
    this._mesh = mesh;
  }

  get info(): ShapeInfo {
    return this.of ? this.of.info : this._info;
  }
  set info(i: ShapeInfo) {
    if (this.of) this.of.info = i;
    else this._info = i;
  }
  get mesh(): MeshView | null {
    return this.of ? this.of.mesh : this._mesh;
  }
  set mesh(m: MeshView | null) {
    if (this.of) this.of.mesh = m;
    else this._mesh = m;
  }
  /** Let go of in the doc kernel (kernelClient release): calls with it fail at once. */
  get released(): boolean {
    return this.of ? this.of.released : this._released;
  }
  set released(r: boolean) {
    if (this.of) this.of.released = r;
    else this._released = r;
  }
  /** Whether its info has the full level's facts (centres, areas, box). */
  get full(): boolean {
    return this.info.level === "full";
  }

  get kind(): ShapeInfo["kind"] {
    return this.info.kind;
  }
  get faces(): FaceRef[] {
    return (this._faces ??= this.info.faces.map((_, i) => new FaceRef(this, i, this.ids ? this.ids.faces[i] : i)));
  }
  get edges(): EdgeRef[] {
    return (this._edges ??= this.info.edges.map((_, i) => new EdgeRef(this, i, this.ids ? this.ids.edges[i] : i)));
  }
  /** shape.boundingBox (full info: else throws — `await info(ref)` first). */
  get boundingBox(): { bounds: [V3, V3] } {
    if (!this.info.bbox) throw new Error(this.full ? "the shape has no box (empty)" : "the native kernel has no box for this (full info)");
    return { bounds: this.info.bbox };
  }
  /** A face / edge by its hashCode (a place, or the twin's id). */
  face(hash: number): FaceRef | undefined {
    if (!this.ids) return this.faces[hash];
    if (this.ids.base !== undefined) return this.faces[hash - this.ids.base];
    return this.faces.find((f) => f.hashCode === hash);
  }
  edge(hash: number): EdgeRef | undefined {
    if (!this.ids) return this.edges[hash];
    if (this.ids.base !== undefined) return this.edges[hash - this.ids.base];
    return this.edges.find((e) => e.hashCode === hash);
  }
  /** The places of seamEdgeIds / nearSmoothEdgeIds, as hashCodes. */
  get nearSmoothEdgeIds(): Set<number> {
    return new Set(this.info.nearSmoothEdges.map((p) => (this.ids ? this.ids.edges[p] : p)));
  }
  get seamEdgeIds(): Set<number> {
    return new Set(this.info.seamEdges.map((p) => (this.ids ? this.ids.edges[p] : p)));
  }
  /** The mesh as a Tessellation with this view's ids. */
  tessellation() {
    if (!this.mesh) return null;
    const ids = this.ids;
    return ids ? meshTessellation(this.mesh, (p) => ids.faces[p] ?? -1, (p) => ids.edges[p] ?? -1) : meshTessellation(this.mesh);
  }
  /** A view handing out other hashCodes (a twin's: the replicad shape's ids by place). Same id, info, mesh. */
  withIds(ids: { faces: ArrayLike<number>; edges: ArrayLike<number>; base?: number }): ShapeRef {
    return new ShapeRef(this.id, this.info, this.mesh, ids, this.of ?? this);
  }
  /** The ShapeRef itself (not a view). */
  get root(): ShapeRef {
    return this.of ?? this;
  }
}

export const isShapeRef = (x: unknown): x is ShapeRef => x instanceof ShapeRef;
export const isEdgeRef = (x: unknown): x is EdgeRef => x instanceof EdgeRef;
export const isFaceRef = (x: unknown): x is FaceRef => x instanceof FaceRef;
