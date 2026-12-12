/**
 * Native bodies (docs/phase3-tauri.md step 3.5, main.ts's part): with kernel=native a body's shape is held by the doc
 * kernel (rustocc crates/kernel-host, doc role) — the page keeps its ShapeRef (shapeRef.ts: info + display mesh) — and
 * the replicad shape the code not migrated yet still reads is only made when something asks for it.
 *
 * How: a body's `shape` is a stand-in (`nshape`) of the replicad class its kind has (so `instanceof Face` etc. hold)
 * whose every property is the replicad shape's, read lazily from the shape's BREP text (the file's, or the doc
 * kernel's `write`, fetched when the shape is made — so it's there when a sync reader asks) and kept. kernelClient's
 * `twinView` / `twinOf` give its ShapeRef: viewport.ts, selectors, measure, tools, sketch, agent read it natively.
 *
 * Ids: a native body's faces / edges are `base + place` (a block of ids per shape, from 2^31 — above every replicad
 * hashCode, which are < 2^31). The ShapeRef view hands those out, and once the replicad shape is made, its faces'
 * and edges' hashCodes say the same (`hashCode` on replicad's Shape answers from `alias` for them), so ids picked in the
 * viewport work with kernel.ts's functions on the replicad shape, and the other way round. A replicad shape made by an
 * op from it (moved, filleted…) keeps those ids on the faces / edges it shares with it (same TShape + location) —
 * ids stay unique in it (one block per native shape).
 *
 * kernel=wasm (and always in the Electron build) nothing here runs: bodies are replicad shapes as before.
 */
import { Compound, CompSolid, Edge, Face, Shape as OcShape, Shell, Solid, Vertex, Wire } from "replicad";
import { deserialize, reportWasm, serializeShape, takeMesh, type Geom, type Shape, type Tessellation, type V3 } from "./kernel";
import { call, infoSoon, isNative, read, release, setNative, twinOf, twinView, write, type Want } from "./kernelClient";
import { meshTessellation, Pnt, ShapeRef, type EdgeFacts, type MeshView } from "./shapeRef";

/** The native kernel is running (setting kernel=native, the Tauri build): bodies made natively. */
export const nativeBodies = (): boolean => isNative();

// ---------------------------------------------------------------- ids

/** Next free id (blocks of base + place). */
let nextBase = 2 ** 31;
/** replicad hashCodes of native shapes' faces / edges → their ids (see the top). */
const faceAlias = new Map<number, number>();
const edgeAlias = new Map<number, number>();
let hashPatched = false;
let realHash: (s: OcShape<never>) => number = () => 0;

/** replicad's Shape.hashCode answering native shapes' faces' / edges' ids (installed with the first replicad view). */
function patchHash(): void {
  if (hashPatched) return;
  hashPatched = true;
  const d = Object.getOwnPropertyDescriptor(OcShape.prototype, "hashCode");
  if (!d?.get) throw new Error("replicad Shape.hashCode not found");
  const get = d.get;
  realHash = (s) => get.call(s) as number;
  Object.defineProperty(OcShape.prototype, "hashCode", {
    configurable: true,
    get(this: OcShape<never>) {
      const h = get.call(this) as number;
      if (this instanceof Face) return faceAlias.get(h) ?? h;
      if (this instanceof Edge) return edgeAlias.get(h) ?? h;
      return h;
    },
  });
}

// ---------------------------------------------------------------- the stand-in

interface State {
  ref: ShapeRef;
  view: ShapeRef;
  text: string | null;
  real: Shape | null;
  /** read already (an open reads the file both ways): made the replicad shape — ids aliased — when first asked */
  pre: Shape | null;
  base: number;
  /** subList's stand-ins */
  faces?: unknown[];
  edges?: unknown[];
  realFaces?: unknown[];
  realEdges?: unknown[];
}

const states = new WeakMap<object, State>();
/** One stand-in per ShapeRef (its id → stand-in), while it lives. */
const byId = new Map<number, WeakRef<object>>();
const gone = new FinalizationRegistry<{ ref: ShapeRef; id: number }>(({ ref, id }) => {
  const w = byId.get(id);
  if (w && !w.deref()) byId.delete(id);
  releaseSoon(ref);
});
let toRelease: ShapeRef[] = [];
function releaseSoon(ref: ShapeRef): void {
  if (!toRelease.length) setTimeout(() => release(toRelease.splice(0)), 1000);
  toRelease.push(ref);
}

/** replicad classes by TopAbs type (kernelClient NewShape.type), as replicad's cast. */
const CLASS: Record<string, { prototype: object }> = { solid: Solid, compound: Compound, compsolid: CompSolid, shell: Shell, face: Face, wire: Wire, edge: Edge, vertex: Vertex };

/** Shapes with at most this many faces get their full facts as soon as they're made (~/test10's 428: ~0.4 s, parallel). */
export const FULL_SOON_FACES = 500;
/** Results with at most this many faces get them in the reply that makes them (bodyWant); bigger ones just after. */
export const FULL_INLINE_FACES = 200;

/** Stats: replicad views made (count, ms), stand-ins made. */
export const stats = { views: 0, viewMs: 0, made: 0, textMs: 0, texts: 0 };
/** Setting yddd.nativeTrace = 1: each replicad view made is logged with where it was asked from (finding hot paths). */
const trace = (): boolean => {
  try {
    return localStorage.getItem("yddd.nativeTrace") === "1";
  } catch {
    return false;
  }
};

/**
 * yddd.nativeTrace = 1 (kernel=native): document.ts's steps logging the solids / faces in them that are replicad shapes,
 * not native bodies — made by a path not native yet (each logged once, with where the step came from).
 */
const tracedReplicad = new WeakSet<object>();
export function traceReplicadBodies(bodies: readonly { kind: string; name: string; shape: unknown }[], label: string): void {
  if (!nativeBodies() || !trace()) return;
  for (const b of bodies) {
    if ((b.kind !== "solid" && b.kind !== "face") || !b.shape || typeof b.shape !== "object" || states.has(b.shape) || tracedReplicad.has(b.shape)) continue;
    tracedReplicad.add(b.shape);
    console.warn(`[kernel] replicad body in a native document: "${b.name}" (${label}) ${new Error().stack}`);
  }
}

/** The replicad shape of a stand-in, read now if it wasn't (see the top). */
function realOf(st: State): Shape {
  if (st.real) return st.real;
  if (st.text === null && !st.pre) throw new Error("native body: its BREP text isn't here yet");
  const t0 = performance.now();
  // (kernel=native: logged — a fallback to WASM OpenCascade; before it has loaded, deserialize throws "try again")
  if (!st.pre) reportWasm("view", `a replicad copy of a native body (${st.ref.info.counts.faces} faces)`);
  patchHash();
  const r = st.pre ?? deserialize(st.text!);
  st.pre = null;
  const faces = r.faces, edges = r.edges;
  if (faces.length !== st.ref.info.counts.faces || edges.length !== st.ref.info.counts.edges) {
    console.warn(`[kernel] native body: its replicad shape has ${faces.length}/${edges.length} faces/edges, the doc kernel's ${st.ref.info.counts.faces}/${st.ref.info.counts.edges} — ids may not match`);
  }
  faces.forEach((f, i) => faceAlias.set(realHash(f as never), st.base + i));
  edges.forEach((e, i) => edgeAlias.set(realHash(e as never), st.base + i));
  st.real = r;
  const ms = performance.now() - t0;
  stats.views++;
  stats.viewMs += ms;
  if (trace()) console.warn(`[kernel] replicad view of a native body (${faces.length} faces): ${ms.toFixed(1)} ms ${new Error().stack}`);
  return r;
}

/** Faces' / edges' ids of a ShapeRef (a block from nextBase). */
function idsFor(ref: ShapeRef): { base: number; view: ShapeRef } {
  const nf = ref.info.counts.faces, ne = ref.info.counts.edges;
  const base = nextBase;
  nextBase += Math.max(nf, ne) + 1;
  const faces = new Float64Array(nf), edges = new Float64Array(ne);
  for (let i = 0; i < nf; i++) faces[i] = base + i;
  for (let i = 0; i < ne; i++) edges[i] = base + i;
  return { base, view: ref.withIds({ faces, edges, base }) };
}

/**
 * The body shape for the doc kernel's shape `ref` (one per ref): `text` its BREP text if known (else it must be fetched
 * first: use `nshape`), `real` a replicad shape already read from that text (an open reads the file's both ways);
 * `fullSoon` false: its full facts not asked for now (a drag preview's: the doc kernel kept free for the next one).
 */
export function nshapeOf(ref: ShapeRef, text: string | null, real: Shape | null = null, fullSoon = true): Shape {
  ref = ref.root;
  const had = byId.get(ref.id)?.deref();
  if (had) {
    const st = states.get(had)!;
    if (st.text === null && text !== null) st.text = text;
    return had as Shape;
  }
  const proto = (CLASS[ref.info.type] ?? (ref.kind === "face" ? Face : Solid)).prototype, wire = ref.info.type === "wire";
  const { base, view } = idsFor(ref);
  const st: State = { ref, view, text, real: null, pre: real, base };
  const target = Object.create(proto) as object;
  const proxy = new Proxy(target, {
    get(_t, k, recv) {
      // (a promise resolved with it looks for `then`: replicad shapes have none — not a reason to read it)
      if (k === "then") return undefined;
      // (its face / edge lists before the replicad shape is made: stand-ins too, see subList)
      if ((k === "faces" || k === "edges") && !st.real) return subList(st, k);
      // (a path's box and whether it's closed: from its facts — full facts', pathFacts' — when known)
      if (wire && !st.real) {
        if (k === "boundingBox" && st.ref.info.bbox) return { bounds: st.ref.info.bbox };
        const pf = k === "isClosed" ? pathFacts.get(proxy) : undefined;
        if (pf) return pf.ends.length === 0;
      }
      return Reflect.get(realOf(st), k, recv);
    },
    set(_t, k, v) {
      return Reflect.set(realOf(st), k, v);
    },
    has(_t, k) {
      return Reflect.has(realOf(st), k);
    },
  });
  states.set(proxy, st);
  byId.set(ref.id, new WeakRef(proxy));
  gone.register(proxy, { ref, id: ref.id });
  setNative(proxy, view, fullSoon && ref.info.counts.faces <= FULL_SOON_FACES);
  stats.made++;
  giveMesh(proxy, ref);
  // (its full facts — centres, areas, box — asked for now if it's not big: the viewport's gizmo, snapping and the
  // agent read them; until they come those read the replicad shape. Big ones' take seconds in the doc kernel)
  if (fullSoon && !ref.full && ref.info.counts.faces <= FULL_SOON_FACES) infoSoon(ref);
  // (a path: its ends asked for now — snapping to them, Sweep's begin / end, Scale's end grips read them at once)
  if (wire) void pathFactsAsync(proxy).catch(() => {});
  return proxy as Shape;
}

/**
 * A stand-in's faces / edges before its replicad shape is made: each a stand-in of the replicad face / edge at that
 * place answering `hashCode` (its id) — and a face its `geomType` — from the ShapeRef, anything else from the replicad
 * one (made then). So counting them, listing their ids (kernel.ts movedIds, takeMesh), or a face's type cost nothing.
 */
function subList(st: State, k: "faces" | "edges"): unknown[] {
  let list = k === "faces" ? st.faces : st.edges;
  if (!list) {
    const n = k === "faces" ? st.ref.info.counts.faces : st.ref.info.counts.edges, proto = (k === "faces" ? Face : Edge).prototype, wire = st.ref.info.type === "wire";
    list = Array.from({ length: n }, (_, i) => {
      let real: object | null = null;
      const it = () => (real ??= ((k === "faces" ? (st.realFaces ??= realOf(st).faces) : (st.realEdges ??= realOf(st).edges)) as unknown as object[])[i]);
      // (a path's edges: their type, ends, length and middle from the ShapeRef too — main.ts reads them on paths a lot)
      const ef = k === "edges" && wire ? st.ref.info.edges[i] : undefined;
      return new Proxy(Object.create(proto) as object, {
        get(_t, p, recv) {
          if (p === "then") return undefined;
          if (p === "hashCode") return st.base + i;
          if (p === "geomType" && k === "faces") return st.ref.info.faces[i]?.type ?? Reflect.get(it(), p, recv);
          if (ef && !st.real) {
            const at = edgeFact(ef, p);
            if (at !== undefined) return at;
            // (t = 0, ½, 1 — what the facts have; others: the replicad edge's)
            if (p === "pointAt") return (t = 0) => (t === 0 ? factPoint(ef.start) : t === 1 ? factPoint(ef.end) : t === 0.5 ? factPoint(ef.mid) : undefined) ?? (it() as Edge).pointAt(t);
          }
          return Reflect.get(it(), p, recv);
        },
        set: (_t, p, v) => Reflect.set(it(), p, v),
        has: (_t, p) => Reflect.has(it(), p),
      });
    });
    if (k === "faces") st.faces = list;
    else st.edges = list;
  }
  return [...list];
}

/** replicad's Point as a path edge's facts give it (shapeRef Pnt: x / y / z, toTuple; `delete` as replicad's). */
class FactPoint extends Pnt {
  delete(): void {}
}
const factPoint = (p: V3 | null): FactPoint | undefined => (p ? new FactPoint(p[0], p[1], p[2]) : undefined);

/** What a path edge's EdgeFacts answer of replicad's Edge (undefined: not from them — its replicad edge's then). */
function edgeFact(ef: EdgeFacts, p: string | symbol): unknown {
  switch (p) {
    case "geomType":
      return ef.type;
    case "startPoint":
      return factPoint(ef.start);
    case "endPoint":
      return factPoint(ef.end);
    case "length":
      return ef.length;
    case "isClosed":
      return ef.closed;
  }
  return undefined;
}

/**
 * kernel.ts tessellate gives the doc kernel's display mesh for the stand-in (takeMesh), so nothing meshes it again in
 * WASM — the viewport's previews (ghosts), the Text tool… (a quick stand-in mesh isn't given: meshLater makes the real one).
 */
function giveMesh(proxy: object, ref: ShapeRef): void {
  const m = ref.mesh;
  if (!m || m.standIn) return;
  takeMesh(proxy as Shape, meshTessellation(m) as unknown as Tessellation);
}

/** The body shape for `ref`, its BREP text fetched from the doc kernel first if it isn't known. */
export async function nshape(ref: ShapeRef, text: string | null = null): Promise<Shape> {
  const had = byId.get(ref.root.id)?.deref();
  if (had && states.get(had)!.text !== null) return had as Shape;
  if (text === null) {
    const t0 = performance.now();
    text = await write(ref);
    stats.textMs += performance.now() - t0;
    stats.texts++;
  }
  return nshapeOf(ref, text);
}

/** Body shapes for several refs (texts fetched at once). */
export const nshapes = (refs: ShapeRef[]): Promise<Shape[]> => Promise.all(refs.map((r) => nshape(r)));

/** Whether `s` is a native body's shape (a stand-in). */
export const isNShape = (s: unknown): boolean => !!s && typeof s === "object" && states.has(s);

/** A native body shape's BREP text (save, copy, background jobs) — no replicad shape made. */
export function nativeText(s: unknown): string | undefined {
  const st = s && typeof s === "object" ? states.get(s) : undefined;
  return st?.text ?? undefined;
}

/** Its replicad shape made already (no cost to read it). */
export const hasReplicad = (s: unknown): boolean => {
  const st = s && typeof s === "object" ? states.get(s) : undefined;
  return !!(st?.real || st?.pre);
};

/** A native body shape's replicad shape (made now if it wasn't: see the top); others as they are. */
export function replicadOf<T>(s: T): T {
  const st = s && typeof s === "object" ? states.get(s) : undefined;
  return st ? (realOf(st) as T) : s;
}

/** The ShapeRef view (ids base + place) of a native body's shape; null for others. */
export function nativeView(s: unknown): ShapeRef | null {
  const st = s && typeof s === "object" ? states.get(s) : undefined;
  return st?.view ?? null;
}

/** A shape's BREP text: a native one's as kept, else replicad's (kernel.ts serializeShape). */
export const brepText = (s: Shape | Geom): string => nativeText(s) ?? serializeShape(s as Shape);

// ---------------------------------------------------------------- for native calls

/** ShapeRefs read for replicad shapes (bodies made by code not migrated yet), by shape. */
const readFor = new WeakMap<object, Promise<ShapeRef>>();

/**
 * The doc kernel's ShapeRef for a body's shape: a native one's own; a replicad shape's twin, else read into the doc
 * kernel from its BREP text (kept for next time; let go of when the shape is).
 */
export function refFor(s: Shape): Promise<ShapeRef> {
  const nat = twinOf(s);
  if (nat) return Promise.resolve(nat);
  let p = readFor.get(s);
  if (!p) {
    p = read(serializeShape(s), { mesh: "none" });
    readFor.set(s, p);
    void p.then((ref) => holdRef(s, ref), () => readFor.delete(s));
  }
  return p;
}
const holder = new FinalizationRegistry<ShapeRef>((ref) => releaseSoon(ref));
function holdRef(s: object, ref: ShapeRef): void {
  holder.register(s, ref);
}

/** A face's / edge's place in its body's shape from the id the app uses (native: base + place; replicad: hashCode). */
export function placeOf(s: Shape, kind: "face" | "edge", id: number): number {
  const v = nativeView(s);
  if (v) {
    const p = id - (v.ids?.base ?? 0);
    return p >= 0 && p < (kind === "face" ? v.info.counts.faces : v.info.counts.edges) ? p : -1;
  }
  const tv = twinView(s);
  if (tv) return (kind === "face" ? tv.face(id) : tv.edge(id))?.place ?? -1;
  return (kind === "face" ? s.faces : s.edges).findIndex((x) => x.hashCode === id);
}

/** The id the app uses for place `p` of a body shape (inverse of placeOf). */
export function idAt(s: Shape, kind: "face" | "edge", p: number): number {
  const v = nativeView(s) ?? twinView(s);
  if (v) return (kind === "face" ? v.faces[p] : v.edges[p])?.hashCode ?? -1;
  return (kind === "face" ? s.faces : s.edges)[p]?.hashCode ?? -1;
}

/** Let the doc kernel drop shapes made on the way that never became bodies (tools, pieces). */
export function drop(refs: (ShapeRef | null | undefined)[]): void {
  const keep = refs.filter((r): r is ShapeRef => !!r && !byId.get(r.root.id)?.deref());
  if (keep.length) release(keep);
}

/** Want for results that become bodies: their info + display mesh, and their BREP text in the reply (nshape needs it). */
export const BODY: Want = { mesh: "auto", info: "fast", brep: true };

/**
 * Want for a result about `faces` big (its source's): small ones' full facts at once (no second request); its BREP text
 * in the reply — not for a preview (`brep` false: only drawn; mainNativeEdit withText fetches it if it's kept).
 */
export const bodyWant = (faces: number, mesh: Want["mesh"] = "auto", brep = true): Want => ({ mesh, info: faces <= FULL_INLINE_FACES ? "full" : "fast", brep });

// ---------------------------------------------------------------- paths

/**
 * Want for a path made in the doc kernel: its full facts in the reply (a wire's are quick — its box is what main.ts
 * reads at once: Scrape's middles, Edit in sketch's matching), its display mesh (lines) and BREP text.
 */
export const PATH: Want = { mesh: "auto", info: "full", brep: true };

/**
 * A path body's shape (kernel=native): the stand-in of replicad's Wire for the doc kernel's wire `ref` — what
 * doc.makeBody(…, "path") / finish(…, "path") take (drawn from its display mesh, saved from its BREP text, handed to
 * rows by refFor / twinOf; no replicad wire made unless old code reads one).
 */
export const pathShape = (ref: ShapeRef): Promise<Wire> => nshape(ref) as unknown as Promise<Wire>;

/** A path body's shape made by the doc kernel's row `fn` (sketchPath, lineWire, extendPath…): see pathShape. */
export async function nativePath(fn: string, args: unknown[]): Promise<Wire> {
  return pathShape(await call<ShapeRef>(fn, args, PATH));
}

/** A path's ends (kernel.ts pathEnds) and Scale's end grips (extendEnds: null — closed or not sketchable). */
export type PathFacts = { ends: { point: V3; dir: V3 }[]; out: { point: V3; out: V3 }[] | null };
const pathFacts = new WeakMap<object, PathFacts>();
const pathFactsP = new WeakMap<object, Promise<PathFacts>>();

/** A native path's PathFacts, asked for once (nshapeOf asks as it's made). */
export function pathFactsAsync(s: unknown): Promise<PathFacts> {
  const st = s && typeof s === "object" ? states.get(s) : undefined;
  if (!st) return Promise.reject(new Error("not a native path"));
  let p = pathFactsP.get(s as object);
  if (!p) {
    p = Promise.all([call<PathFacts["ends"]>("pathEnds", [st.ref]), call<PathFacts["out"]>("extendEnds", [st.ref])]).then(([ends, out]) => {
      const f = { ends, out };
      pathFacts.set(s as object, f);
      return f;
    });
    pathFactsP.set(s as object, p);
    p.catch(() => pathFactsP.delete(s as object));
  }
  return p;
}

/** A native path's PathFacts if here (else null: pathFactsAsync). */
export const pathFactsNow = (s: unknown): PathFacts | null => (s && typeof s === "object" ? (pathFacts.get(s) ?? null) : null);

/** Whether `s` is a native path body's shape (a Wire stand-in). */
export const isNPath = (s: unknown): boolean => isNShape(s) && s instanceof Wire;

/** A native path's facts (its view: edges' types / ends / lengths, box once full); null for others. */
export function pathView(s: unknown): ShapeRef | null {
  return isNPath(s) ? nativeView(s) : null;
}

// ---------------------------------------------------------------- meshes moved in place

/**
 * `m` moved rigidly (p ↦ R·p + t, R row-major 3×3): a moved copy's display mesh from its source's, places unchanged —
 * no meshing in the doc kernel (moving 25 heavy solids would mesh each again).
 */
export function movedMesh(m: MeshView, R: number[], t: [number, number, number]): MeshView {
  const P = new Float32Array(m.positions.length), N = new Float32Array(m.normals.length), E = new Float32Array(m.edgeLines.length);
  const tp = (src: Float32Array, dst: Float32Array, shift: boolean) => {
    for (let i = 0; i < src.length; i += 3) {
      const x = src[i], y = src[i + 1], z = src[i + 2];
      dst[i] = R[0] * x + R[1] * y + R[2] * z + (shift ? t[0] : 0);
      dst[i + 1] = R[3] * x + R[4] * y + R[5] * z + (shift ? t[1] : 0);
      dst[i + 2] = R[6] * x + R[7] * y + R[8] * z + (shift ? t[2] : 0);
    }
  };
  tp(m.positions, P, true);
  tp(m.normals, N, false);
  tp(m.edgeLines, E, true);
  // (its box from the moved points — a path's from its lines: it has no triangles)
  const B = P.length ? P : E, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < B.length; i += 3) for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], B[i + k])), (hi[k] = Math.max(hi[k], B[i + k]));
  return { ...m, positions: P, normals: N, edgeLines: E, bbox: B.length ? Float32Array.from([...lo, ...hi]) : m.bbox };
}

/** Rotation matrix (row-major) of `deg` round unit-ish `axis`. */
export function rotation(deg: number, axis: [number, number, number]): number[] {
  const l = Math.hypot(...axis) || 1, [x, y, z] = axis.map((v) => v / l), a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), C = 1 - c;
  return [c + x * x * C, x * y * C - z * s, x * z * C + y * s, y * x * C + z * s, c + y * y * C, y * z * C - x * s, z * x * C - y * s, z * y * C + x * s, c + z * z * C];
}

(window as unknown as { ydddNative?: object }).ydddNative = { stats, isNShape, nativeText, hasReplicad };
