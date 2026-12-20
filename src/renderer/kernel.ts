/**
 * Geometry kernel facade. All B-rep modeling goes through this module so the
 * rest of the app never touches OpenCascade / replicad directly.
 *
 * Body geometry is either a 3D solid (`Solid`) or a flat planar face
 * (`Face`, made by the Rectangle / Circle / Polygon tools). `Shape` covers
 * both; solid-only operations (booleans, fillet, shell...) take `Solid`.
 *
 * Ownership rule: replicad's translate/rotate consume `this`, so every
 * transform here clones first. Shapes stored in the document are therefore
 * immutable and may be shared safely between undo snapshots.
 */
import opencascade from "../../vendor/occt/y3d_occt.js";
import wasmUrl from "../../vendor/occt/y3d_occt.wasm?url";
import notoSans from "../../vendor/fonts/NotoSans-Regular.ttf?url";
import notoSansBold from "../../vendor/fonts/NotoSans-Bold.ttf?url";
import notoSerif from "../../vendor/fonts/NotoSerif-Regular.ttf?url";
import notoSerifBold from "../../vendor/fonts/NotoSerif-Bold.ttf?url";
import notoThai from "../../vendor/fonts/NotoSansThai-Regular.ttf?url";
import notoThaiBold from "../../vendor/fonts/NotoSansThai-Bold.ttf?url";
import notoSymbols from "../../vendor/fonts/NotoSansSymbols-Regular.ttf?url";
import notoSymbols2 from "../../vendor/fonts/NotoSansSymbols2-Regular.ttf?url";
import pacifico from "../../vendor/fonts/Pacifico-Regular.ttf?url";
import lobster from "../../vendor/fonts/Lobster-Regular.ttf?url";
import ClipperLib from "clipper-lib";
import {
  setOC,
  Plane,
  Vector,
  drawRoundedRectangle,
  drawPolysides,
  loadFont,
  getFont,
  textBlueprints,
  BlueprintSketcher,
  Blueprints,
  makeSphere,
  makeCylinder as occCylinder,
  makeCircle,
  assembleWire,
  makeFace,
  makeLine,
  makeThreePointArc,
  makeEllipseArc,
  makeBSplineApproximation,
  makeSolid,
  makeVertex,
  measureArea,
  measureDistanceBetween,
  measureLength,
  measureVolume,
  basicFaceExtrusion,
  revolution,
  genericSweep,
  makeHelix,
  BoundingBox,
  deserializeShape,
  exportSTEP,
  importSTEP,
  makeCompound,
  makePolygon,
  iterTopo,
  cast,
  Shape as OcShape,
  Face,
  Wire,
  Edge,
  type AnyShape,
  type Sketch,
  type Shape3D,
  type ShapeEdgeMesh,
  type ShapeMesh,
} from "replicad";

/** A closed 3D solid. */
export type Solid = Shape3D;
/** Any body geometry: a solid or a flat face. */
export type Shape = Shape3D | Face;
export type BodyKind = "solid" | "face" | "mesh" | "path";
/** An open path: lines / arcs end to end. */
export type { Wire };

export function isFaceShape(shape: Shape): shape is Face {
  return shape instanceof Face;
}

export function kindOf(shape: Shape): "solid" | "face" {
  return isFaceShape(shape) ? "face" : "solid";
}
/** A path's shape (a wire: lines only). */
export function isWire(g: Geom): g is Wire {
  return g instanceof Wire;
}
export type V3 = [number, number, number];

/**
 * A triangle mesh (from STL): shown, moved, rotated, scaled, copied and exported, but not edited —
 * it has no faces or edges. Immutable, like shapes: transforms return a new mesh.
 */
export class TriMesh {
  private box: [V3, V3] | null = null;
  private b64: string | null = null;
  /**
   * 9 floats per triangle (its 3 corners, counter-clockwise seen from outside), in mm; and each triangle's face number
   * (1, 2, 3…: Convert to mesh keeps the solid's faces, the mesh tools carry them on — see meshops.ts), or none (an STL).
   */
  constructor(readonly positions: Float32Array, readonly faceIds: Uint32Array | null = null) {}

  get triangleCount(): number {
    return this.positions.length / 9;
  }

  /** Same shape as a B-rep's `boundingBox.bounds`, so sizes and pivots work the same for both. */
  get boundingBox(): { bounds: [V3, V3] } {
    if (!this.box) {
      const P = this.positions, lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < P.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          if (P[i + k] < lo[k]) lo[k] = P[i + k];
          if (P[i + k] > hi[k]) hi[k] = P[i + k];
        }
      }
      this.box = P.length ? [lo, hi] : [[0, 0, 0], [0, 0, 0]];
    }
    return { bounds: this.box };
  }

  /** p ↦ M·p + t, with M row-major 3×3. A mirroring M would turn the triangles inside out, so it flips their winding. */
  transformed(M: number[], t: V3): TriMesh {
    const P = this.positions, out = new Float32Array(P.length);
    for (let i = 0; i < P.length; i += 3) {
      const x = P[i], y = P[i + 1], z = P[i + 2];
      out[i] = M[0] * x + M[1] * y + M[2] * z + t[0];
      out[i + 1] = M[3] * x + M[4] * y + M[5] * z + t[1];
      out[i + 2] = M[6] * x + M[7] * y + M[8] * z + t[2];
    }
    const det = M[0] * (M[4] * M[8] - M[5] * M[7]) - M[1] * (M[3] * M[8] - M[5] * M[6]) + M[2] * (M[3] * M[7] - M[4] * M[6]);
    if (det < 0) {
      for (let i = 0; i < out.length; i += 9) {
        for (let k = 3; k < 6; k++) [out[i + k], out[i + k + 3]] = [out[i + k + 3], out[i + k]];
      }
    }
    return new TriMesh(out, this.faceIds);
  }

  /** Positions as base64 (little-endian float32) for the .yddd file — then "|" and the face numbers' (uint32), if any; cached, the mesh never changes. */
  toBase64(): string {
    if (this.b64 === null) {
      const enc = (a: Float32Array | Uint32Array) => {
        const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength), parts: string[] = [];
        for (let i = 0; i < bytes.length; i += 0x8000) parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
        return btoa(parts.join(""));
      };
      this.b64 = enc(this.positions) + (this.faceIds ? "|" + enc(this.faceIds) : "");
    }
    return this.b64;
  }

  static fromBase64(text: string): TriMesh {
    const dec = (t: string) => {
      const bin = atob(t), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes.buffer;
    };
    const [pos, faces] = text.split("|");
    const m = new TriMesh(new Float32Array(dec(pos)), faces ? new Uint32Array(dec(faces)) : null);
    m.b64 = text;
    return m;
  }
}

/** Body geometry: a B-rep shape, or an imported triangle mesh. */
export type Geom = Shape | TriMesh | Wire;

export function isMesh(g: Geom): g is TriMesh {
  return g instanceof TriMesh;
}

/** Orthonormal frame describing a sketch plane. */
export interface Frame {
  origin: V3;
  x: V3;
  y: V3;
  z: V3;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let oc: any;

/** OpenCascade's own threads (the threaded build, a cross-origin isolated page): booleans split across them. */
let parallel = false;
/** How many threads this kernel works with (1: just its own). */
let threadCount = 1;
export const kernelThreads = (): number => threadCount;
/**
 * The threaded build's workers, made when it loads (one can't be started while the kernel is busy): the background
 * kernel (kernel.worker.ts, the slow jobs) BG_THREADS, the window's own none — each holds
 * its own copy of the compiled code (both kernels with 16: ~510 MB more). OpenCascade's pool as many (the caller only
 * waits: one less, 2 threads did nearly nothing — a 20-tool cut 3.5 s, with 2 in the pool 2.1 s).
 */
// (0 for now, while the kernel's speed work goes on)
const BG_THREADS = 0;

export async function initKernel(): Promise<void> {
  const inWorker = typeof (globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope !== "undefined";
  // (a count set at start: in the worker's name — see kernelWorker.ts)
  const asked = Number(/threads=(\d+)/.exec((globalThis as { name?: string }).name ?? "")?.[1] ?? NaN);
  const want = Number.isFinite(asked) ? Math.min(asked, 64) : BG_THREADS;
  const threads = inWorker && globalThis.crossOriginIsolated ? Math.min(want, navigator.hardwareConcurrency || 1) : 0;
  (globalThis as { y3dOccThreads?: number }).y3dOccThreads = threads; // (read by the build as it loads)
  oc = await opencascade({ locateFile: () => wasmUrl });
  setOC(oc);
  if (oc.OSD_ThreadPool) {
    // (made first with this many threads, not one per logical processor — without workers just 1: the mesher asks for the
    // default pool and meshes in parallel if it has more, and a thread it can't start would hang the window)
    oc.OSD_ThreadPool.DefaultPool(threads >= 2 ? threads : 1);
    parallel = threads >= 2;
    threadCount = parallel ? threads : 1;
  }
  fastSubShapes();
  quickExactBoxes();
  // (loaded on demand beside the native kernel: each use from now on reported — see lazyKernel)
  if (wasmWatch) {
    oc = watched(oc, wasmWatch);
    setOC(oc);
  }
  wasmUp = true;
}

// ---------------------------------------------------------------- WASM OpenCascade on demand (kernel=native)

/** Told of each WASM OpenCascade event beside the native kernel (main.ts: the console and the operations log). */
export type WasmReport = (event: "loading" | "loaded" | "needed" | "used" | "view", what: string) => void;
let wasmWatch: WasmReport | null = null;
let wasmUp = false;
let wasmLoad: Promise<void> | null = null;

/** WASM OpenCascade is loaded (kernel=wasm: from the start; kernel=native: once something needed it). */
export const wasmReady = (): boolean => wasmUp;

/** Thrown by a synchronous use of WASM OpenCascade before it has loaded (kernel=native): it's loading by then. */
export class WasmNotLoaded extends Error {}

/**
 * kernel=native (main.ts boot): WASM OpenCascade not loaded at start — a stand-in until something needs it. A
 * synchronous use before it has loaded reports `needed`, starts loading it and throws WasmNotLoaded ("try again in a
 * moment"); `ensureWasm` loads it for callers that can wait. Once loaded, each use is reported (`used`).
 */
export function lazyKernel(report: WasmReport): void {
  wasmWatch = report;
  // (loaded already — a selftest asked first: its uses reported from now on; loading: initKernel wraps it when done)
  if (wasmUp) {
    oc = watched(oc, report);
    setOC(oc);
    return;
  }
  if (wasmLoad) return;
  const stub = new Proxy(
    {},
    {
      get(_t, k) {
        if (typeof k === "symbol" || k === "then") return undefined;
        report("needed", `OpenCascade.${k}`);
        void ensureWasm("needed synchronously");
        throw new WasmNotLoaded("this needs the old (WASM) kernel, which is loading now — try again in a moment");
      },
    },
  );
  oc = stub;
  setOC(stub as never);
}

/** A WASM OpenCascade event of a caller's own (mainNative.ts: a replicad view of a native body) — kernel=native only. */
export const reportWasm = (event: "view", what: string): void => wasmWatch?.(event, what);

/** WASM OpenCascade loaded (once; at once if it is): `why` reported (kernel=native — the fallback's reason). */
export function ensureWasm(why: string): Promise<void> {
  if (wasmUp) return Promise.resolve();
  if (!wasmLoad) {
    const t0 = performance.now();
    wasmWatch?.("loading", why);
    wasmLoad = initKernel().then(() => wasmWatch?.("loaded", `${Math.round(performance.now() - t0)} ms`));
  }
  return wasmLoad;
}

/** `real` with its uses reported (`used`, once per task: a single call reads many of its classes). */
function watched(real: object, report: WasmReport): typeof oc {
  let quiet = false;
  return new Proxy(real, {
    get(t, k) {
      if (!quiet && typeof k === "string") {
        quiet = true;
        setTimeout(() => (quiet = false));
        report("used", `OpenCascade.${k}`);
      }
      return (t as Record<string | symbol, unknown>)[k];
    },
  });
}

/**
 * replicad's `shape.boundingBox` (OpenCascade's exact box, BRepBndLib::AddOptimal) searches each free-form face whole:
 * on a long twisted face — a bolt's thread — its time grows with the square of its turns (1 turn 37 ms, 16 turns
 * 2.5 s; Scale / Move / Fit waited that long before opening). Same box, worked out quickly: such a face (a B-spline
 * of many spans) sampled across each span, the best point on each side polished with Newton steps on the surface;
 * every other face, and the edges, as before.
 */
function quickExactBoxes(): void {
  const optimal = (s: unknown, box: unknown) => oc.BRepBndLib.AddOptimal(s as never, box as never, false, false);
  Object.defineProperty(OcShape.prototype, "boundingBox", {
    configurable: true,
    get(this: OcShape<never>) {
      const box = new oc.Bnd_Box();
      try {
        const faces = [...iterTopo(this.wrapped, "face")];
        const slow = faces.map((f) => manySpans(f));
        if (!slow.some(Boolean)) optimal(this.wrapped, box);
        else {
          faces.forEach((f, i) => {
            const b = slow[i] ? splineFaceBox(f, slow[i]!) : null;
            if (b) box.Update(b[0][0], b[0][1], b[0][2], b[1][0], b[1][1], b[1][2]);
            else optimal(f, box);
          });
          for (const e of iterTopo(this.wrapped, "edge")) optimal(e, box);
        }
        if (box.IsVoid()) return new BoundingBox();
        const lo = box.CornerMin(), hi = box.CornerMax();
        const out = BoundingBox.fromBounds([lo.X(), lo.Y(), lo.Z()], [hi.X(), hi.Y(), hi.Z()]);
        lo.delete();
        hi.delete();
        return out;
      } finally {
        box.delete();
      }
    },
  });
}

/** OpenCascade's own exact box (as replicad's boundingBox was): to check quickExactBoxes against. */
export function optimalBounds(shape: Shape): [V3, V3] {
  const box = new oc.Bnd_Box();
  try {
    oc.BRepBndLib.AddOptimal(shape.wrapped, box, false, false);
    const lo = box.CornerMin(), hi = box.CornerMax();
    const r: [V3, V3] = [[lo.X(), lo.Y(), lo.Z()], [hi.X(), hi.Y(), hi.Z()]];
    lo.delete();
    hi.delete();
    return r;
  } finally {
    box.delete();
  }
}

/** A face's surface if it's a B-spline of many spans (see quickExactBoxes), else null. */
function manySpans(face: unknown): { ad: any; nu: number; nv: number } | null {
  const ad = new oc.BRepAdaptor_Surface(oc.TopoDS.Face(face as never), true);
  if (ad.GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_BSplineSurface) {
    ad.delete();
    return null;
  }
  const nu = ad.NbUKnots() - 1, nv = ad.NbVKnots() - 1;
  if (nu * nv < 8) {
    ad.delete();
    return null;
  }
  return { ad, nu, nv };
}

/**
 * The exact box of a B-spline face: its surface over the face's parameter range sampled (6 points a span each way, at
 * least 13, at most ~40,000 in all), then on each of the 6 sides the best sample polished — Newton steps along u and v in
 * turn (backing off when one doesn't help), kept in range — to the surface's true extreme there.
 */
function splineFaceBox(_face: unknown, { ad, nu, nv }: { ad: any; nu: number; nv: number }): [V3, V3] | null {
  const P = new oc.gp_Pnt(), Du = new oc.gp_Vec(), Dv = new oc.gp_Vec(), Duu = new oc.gp_Vec(), Dvv = new oc.gp_Vec(), Duv = new oc.gp_Vec();
  try {
    const u0 = ad.FirstUParameter(), u1 = ad.LastUParameter(), v0 = ad.FirstVParameter(), v1 = ad.LastVParameter();
    let su = Math.max(13, 6 * nu + 1), sv = Math.max(13, 6 * nv + 1);
    while (su * sv > 40000) (su > sv ? (su = Math.ceil(su / 2)) : (sv = Math.ceil(sv / 2)));
    const coord = (k: number) => (k === 0 ? P.X() : k === 1 ? P.Y() : P.Z());
    // best[side]: side 2k → the most along axis k, 2k + 1 → the least
    const best = [0, 1, 2, 3, 4, 5].map(() => ({ f: -Infinity, u: u0, v: v0 }));
    for (let i = 0; i < su; i++) {
      const u = u0 + ((u1 - u0) * i) / (su - 1);
      for (let j = 0; j < sv; j++) {
        const v = v0 + ((v1 - v0) * j) / (sv - 1);
        ad.D0(u, v, P);
        for (let k = 0; k < 3; k++) {
          const c = coord(k);
          if (c > best[2 * k].f) best[2 * k] = { f: c, u, v };
          if (-c > best[2 * k + 1].f) best[2 * k + 1] = { f: -c, u, v };
        }
      }
    }
    const value = (side: number, u: number, v: number) => {
      ad.D0(u, v, P);
      return (side % 2 ? -1 : 1) * coord(side >> 1);
    };
    const hu = (u1 - u0) / (su - 1), hv = (v1 - v0) / (sv - 1);
    for (let side = 0; side < 6; side++) {
      const k = side >> 1, sign = side % 2 ? -1 : 1, b = best[side];
      const comp = (w: any) => sign * (k === 0 ? w.X() : k === 1 ? w.Y() : w.Z());
      for (let iter = 0; iter < 30; iter++) {
        let moved = 0;
        for (const along of ["u", "v"] as const) {
          ad.D2(b.u, b.v, P, Du, Dv, Duu, Dvv, Duv);
          const g = comp(along === "u" ? Du : Dv), h = comp(along === "u" ? Duu : Dvv), span = along === "u" ? hu : hv;
          if (Math.abs(g) < 1e-14) continue;
          // Newton where the side curves away (h < 0); else a step of a sample's width the way it rises
          let step = h < 0 ? -g / h : Math.sign(g) * span;
          step = Math.max(-span, Math.min(span, step));
          for (let tries = 0; tries < 8; tries++, step /= 2) {
            const lo = along === "u" ? u0 : v0, hi = along === "u" ? u1 : v1;
            const t = Math.max(lo, Math.min(hi, (along === "u" ? b.u : b.v) + step));
            const nu2 = along === "u" ? t : b.u, nv2 = along === "u" ? b.v : t;
            const f = value(side, nu2, nv2);
            if (f > b.f) {
              moved = Math.max(moved, Math.abs(t - (along === "u" ? b.u : b.v)) / span);
              b.f = f;
              b.u = nu2;
              b.v = nv2;
              break;
            }
          }
        }
        if (moved < 1e-9) break;
      }
    }
    return [[-best[1].f, -best[3].f, -best[5].f], [best[0].f, best[2].f, best[4].f]];
  } finally {
    for (const o of [P, Du, Dv, Duu, Dvv, Duv, ad]) o.delete();
  }
}

/**
 * replicad's `shape.edges` / `shape.faces` skip repeats by comparing each one found with every one
 * before it: n² calls into the kernel (~40 ms for the ~450 edges of a plate with 36 holes, on every
 * Properties refresh and tessellation). Bucketed by hash code, only same-hash ones are compared —
 * same items, same order.
 */
function fastSubShapes(): void {
  type Topo = { IsSame(o: unknown): boolean; delete(): void };
  const unique = <T>(shape: unknown, kind: "TopAbs_EDGE" | "TopAbs_FACE", wrap: (s: Topo) => T): T[] => {
    const ex = new oc.TopExp_Explorer(shape as never, oc.TopAbs_ShapeEnum[kind], oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
    const seen = new Map<number, Topo[]>();
    const out: T[] = [];
    try {
      for (; ex.More(); ex.Next()) {
        const item = ex.Current() as unknown as Topo;
        const h = oc.ReplicadShapeHasher.HashCode(item as never, 2147483647); // (replicad's bound: same codes as .hashCode)
        const bucket = seen.get(h);
        if (bucket?.some((s) => s.IsSame(item))) {
          item.delete();
          continue;
        }
        if (bucket) bucket.push(item);
        else seen.set(h, [item]);
        out.push(wrap(item));
      }
    } finally {
      ex.delete();
    }
    return out;
  };
  Object.defineProperties(OcShape.prototype, {
    edges: { configurable: true, get(this: OcShape<never>) { return unique(this.wrapped, "TopAbs_EDGE", (e) => new Edge(oc.TopoDS.Edge(e as never))); } },
    faces: { configurable: true, get(this: OcShape<never>) { return unique(this.wrapped, "TopAbs_FACE", (f) => new Face(oc.TopoDS.Face(f as never))); } },
  });
}

/**
 * Boolean fuse / cut / common. Unlike replicad's fuse/cut/intersect this runs in
 * non-destructive mode: by default OpenCascade's boolean edits its arguments in
 * place (e.g. the document solid during a live push/pull preview), which leaves
 * them invalid so the next operation on them fails.
 */
function boolean(kind: "fuse" | "cut" | "common", a: Shape3D, b: Shape3D | Shape3D[]): Shape3D {
  const tools = Array.isArray(b) ? b : [b];
  if (previewing) {
    try {
      // Glue edits its arguments in place even in non-destructive mode: give it deep copies,
      // never the document's own solid.
      const r = booleanOnce(kind, deepCopy(a), tools.map(deepCopy), "shift");
      if (isValidShape(r as Shape)) return r;
    } catch {
      // glue not applicable: the normal boolean below
    }
  }
  return booleanOnce(kind, a, tools, "off");
}

/**
 * While a preview is computed: booleans use OpenCascade's "glue" mode, many times faster when
 * the arguments share coinciding faces (as push/pull blocks do — notably on B-spline faces after
 * a per-axis scale). Glue assumes faces otherwise don't cross, so the result applied to the
 * document is always computed again without it.
 */
let previewing = false;

/** A copy that shares no geometry or topology with `s` (identity transform with copying on). */
function deepCopy(s: Shape3D): Shape3D {
  const t = new oc.gp_Trsf();
  const mk = new oc.BRepBuilderAPI_Transform(s.wrapped, t, true);
  try {
    return cast(mk.Shape()) as Shape3D;
  } finally {
    mk.delete();
    t.delete();
  }
}

export function asPreview<T>(fn: () => T): T {
  previewing = true;
  try {
    return fn();
  } finally {
    previewing = false;
  }
}

/** Distance (mm) below which booleans treat faces and edges as coinciding. */
const BOOLEAN_FUZZ = 1e-5;
/** The fuzz booleans use now: BOOLEAN_FUZZ, larger while booleanOp tries again (see missedOverlap). */
let booleanFuzz = BOOLEAN_FUZZ;

function booleanOnce(kind: "fuse" | "cut" | "common", a: Shape3D, b: Shape3D[], glue: "off" | "shift" | "full", merge = true): Shape3D {
  const builder =
    kind === "fuse" ? new oc.BRepAlgoAPI_Fuse() : kind === "cut" ? new oc.BRepAlgoAPI_Cut() : new oc.BRepAlgoAPI_Common();
  const args = new oc.NCollection_List_TopoDS_Shape();
  const tools = new oc.NCollection_List_TopoDS_Shape();
  try {
    args.Append(a.wrapped);
    for (const t of b) tools.Append(t.wrapped);
    builder.SetArguments(args);
    builder.SetTools(tools);
    builder.SetNonDestructive(true);
    // Faces / edges this close count as touching: e.g. a face pushed up to another's height
    // through a display-mesh (float32) point is off by ~1e-6 mm, which would leave a hairline step.
    builder.SetFuzzyValue(booleanFuzz);
    // Oriented bounding boxes to rule out face pairs that can't touch: axis-aligned ones of solids
    // turned off X / Y / Z (e.g. a circular copy's sweeps round a cylinder) all overlap — 7 s → 1 s.
    builder.SetUseOBB(true);
    builder.SetRunParallel(parallel);
    if (glue !== "off") builder.SetGlue(glue === "full" ? oc.BOPAlgo_GlueEnum.BOPAlgo_GlueFull : oc.BOPAlgo_GlueEnum.BOPAlgo_GlueShift);
    builder.Build();
    if (builder.HasErrors()) throw new Error(`boolean ${kind} failed`);
    if (!merge) return cast(builder.Shape()) as Shape3D;
    // Faces / edges on the same surface merged — checked if it merged any: a half sphere fused with a solid whose side
    // lay on the sphere's flat face, and two mirrored halves meeting exactly on the mirror plane, came back broken
    // (28 → 23 faces), the plain result valid. That result is spoilt by the merge too (its shapes changed in place):
    // the boolean run again without it.
    const before = cast(builder.Shape()) as Shape3D, nf = before.faces.length, ne = before.edges.length;
    builder.SimplifyResult(true, true, 1e-3);
    const merged = cast(builder.Shape()) as Shape3D;
    if ((merged.faces.length === nf && merged.edges.length === ne) || isValidShape(merged)) return merged;
    const plain = booleanOnce(kind, a, b, glue, false);
    return isValidShape(plain) ? plain : merged;
  } finally {
    args.delete();
    tools.delete();
    builder.delete();
  }
}

/** OpenCascade's BRepCheck: false if the shape is broken (bad topology / geometry). */
export function isValidShape(shape: Shape): boolean {
  const valid = (s: typeof shape.wrapped) => {
    const check = new oc.BRepCheck_Analyzer(s, true, false);
    const ok = check.IsValid();
    check.delete();
    return ok;
  };
  if (valid(shape.wrapped)) return true;
  // (failing: again on a copy without the display mesh — the check takes the mesh's polygons in too, and on a solid
  // made at a larger fuzz they can stray past an edge's tolerance though the solid is sound: a pipe elbow's bores (993)
  // refused once meshed; the copy is what's saved)
  const t = new oc.gp_Trsf(), mk = new oc.BRepBuilderAPI_Transform(shape.wrapped, t, true);
  try {
    return valid(mk.Shape());
  } catch {
    return false;
  } finally {
    mk.delete();
    t.delete();
  }
}

/** Human-readable message for errors thrown by JS or by the wasm kernel. */
export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  const kernel = "geometry kernel could not compute this";
  if (typeof e === "number") return `${kernel} (OpenCascade exception)`;
  if (typeof WebAssembly !== "undefined" && e instanceof WebAssembly.Exception) {
    // (OpenCascade's C++ exception: its type and message, e.g. "StdFail_NotDone: BRep_API: command not done")
    let what = "";
    try {
      const [type, msg] = oc.getExceptionMessage(e) as [string, string | undefined];
      what = [type, msg].filter(Boolean).join(": ");
    } catch {
      // (no details available)
    }
    return `${kernel} (OpenCascade${what ? ": " + what : " exception"})`;
  }
  return String(e);
}

// ---------------------------------------------------------------- tessellation

export interface Tessellation {
  faces: ShapeMesh;
  edges: ShapeEdgeMesh;
}

/** Above this many faces a shape is drawn with coarser round edges (see `tessellate`). */
export const BUSY_FACES = 30;

export function tessellate(shape: Shape | Wire, preview = false): Tessellation {
  const given = meshedElsewhere.get(shape);
  if (given) return given;
  const opts = displayOpts(shape, preview);
  if (shape instanceof Wire) return { faces: shape.mesh(opts), edges: shape.meshEdges(opts) }; // a path: lines only
  const { mesh, whole } = meshFaces(shape, opts);
  // Edge lines come from the shape's triangulation; meshed in parts it has none as a whole
  // (OpenCascade would mesh it all again, stand-ins' faces too): from the edges alone then.
  const edgeLines = whole ? shape.meshEdges(opts) : (makeCompound(shape.edges) as unknown as Shape).meshEdges(opts);
  return { faces: mesh, edges: withoutSeams(edgeLines, seamEdgeIds(shape)) };
}

/** The display mesh's settings for `shape` (see tessellate). */
function displayOpts(shape: Shape | Wire, preview: boolean): { tolerance: number; angularTolerance: number } {
  // Size from points along the edges (a bounding box of B-spline faces is slow to compute — tens
  // of ms); midpoints too, for a whole circle whose one edge starts and ends at the same point.
  const ends = shape.edges.flatMap((e) => [0, 0.5, 1].map((t) => e.pointAt(t).toTuple() as V3));
  const span = (k: number) => Math.max(...ends.map((p) => p[k])) - Math.min(...ends.map((p) => p[k]));
  const diag = (ends.length ? Math.hypot(span(0), span(1), span(2)) : 0) || 1;
  // (at least 0.01 mm: finer only made small round things, e.g. a 5 mm ball, ~12 000 triangles — ~0.1 s each to mesh —
  // where the angle already keeps them smooth; export meshes on its own, see meshForExport)
  const tolerance = Math.min(0.1, Math.max(0.01, diag * 2e-4));
  // A live preview is redrawn on every change: 4x coarser (about a quarter of the triangles,
  // several times faster to mesh), still smooth on screen. Bodies get the full quality — except
  // busy ones (e.g. a plate with 36 round holes): a coarser angle, so small round edges (radius
  // under ~10 mm) get about a third fewer segments; larger curves are set by `tolerance` anyway.
  // (~2.5× faster to mesh)
  const angle = !(shape instanceof Wire) && shape.faces.length > BUSY_FACES ? 0.3 : 0.15;
  return preview ? { tolerance: tolerance * 4, angularTolerance: 0.3 } : { tolerance, angularTolerance: angle };
}

const heavyShapes = new WeakMap<object, boolean>();

/**
 * Whether drawing `shape` is best left to the background kernel: it has B-spline faces heavy to mesh (a thread's: ~5 s;
 * a wavy one, see heavyToMesh)
 * and no display mesh yet (see standInTessellation) — remembered.
 */
export function needsBackgroundMesh(shape: Geom): boolean {
  if (isMesh(shape) || shape instanceof Wire || meshedElsewhere.has(shape)) return false;
  let known = heavyShapes.get(shape);
  if (known === undefined) {
    try {
      const opts = displayOpts(shape as Shape, false);
      known = (shape as Shape).faces.some((f) => heavyToMesh(f, opts));
    } catch {
      known = false;
    }
    heavyShapes.set(shape, known);
  }
  return known;
}

/**
 * A quick stand-in for a shape's display mesh while the real one is made in the background (needsBackgroundMesh):
 * its other faces meshed as usual, each heavy B-spline face as a grid of points on its surface (across its whole
 * parameter range: trims not followed) — tens of ms where meshing a thread takes seconds. Its edges as usual.
 */
export function standInTessellation(shape: Shape): Tessellation {
  const opts = displayOpts(shape, false), faces = shape.faces;
  const heavy = faces.map((f) => heavyToMesh(f, opts)), light = faces.filter((_, i) => !heavy[i]);
  const out: ShapeMesh = { vertices: [], normals: [], triangles: [], faceGroups: [] };
  const append = (m: ShapeMesh, id?: number) => {
    const v0 = out.vertices.length / 3, t0 = out.triangles.length;
    for (const x of m.vertices) out.vertices.push(x);
    for (const x of m.normals) out.normals.push(x);
    for (const x of m.triangles) out.triangles.push(x + v0);
    for (const g of m.faceGroups) out.faceGroups.push({ start: g.start + t0, count: g.count, faceId: id ?? g.faceId });
  };
  if (light.length) append(extractMesh((makeCompound(light) as unknown as Shape).wrapped, opts));
  faces.forEach((f, i) => heavy[i] && append(gridMesh(f), f.hashCode));
  const edgeLines = (makeCompound(shape.edges) as unknown as Shape).meshEdges(opts);
  return { faces: out, edges: withoutSeams(edgeLines, seamEdgeIds(shape)) };
}

/** A B-spline face as a grid of points on its surface (about two a control point each way), facing its way out. */
function gridMesh(face: Face): ShapeMesh {
  const ad = new oc.BRepAdaptor_Surface(face.wrapped, true);
  try {
    const bs = ad.BSpline();
    const nu = Math.min(64, Math.max(4, bs.NbUPoles() * 2)), nv = Math.min(4000, Math.max(4, bs.NbVPoles() * 2));
    bs.delete();
    const u0 = ad.FirstUParameter(), u1 = ad.LastUParameter(), v0 = ad.FirstVParameter(), v1 = ad.LastVParameter();
    const P: number[] = [];
    for (let j = 0; j <= nv; j++) {
      for (let i = 0; i <= nu; i++) {
        const p = ad.Value(u0 + ((u1 - u0) * i) / nu, v0 + ((v1 - v0) * j) / nv);
        P.push(p.X(), p.Y(), p.Z());
        p.delete();
      }
    }
    const flip = face.wrapped.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
    const at = (i: number, j: number) => j * (nu + 1) + i;
    const T: number[] = [];
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1);
        if (flip) T.push(a, c, b, a, d, c);
        else T.push(a, b, c, a, c, d);
      }
    }
    // Normals from the triangles round each point
    const N = new Array<number>(P.length).fill(0);
    for (let k = 0; k < T.length; k += 3) {
      const [a, b, c] = [T[k] * 3, T[k + 1] * 3, T[k + 2] * 3];
      const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
      const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      for (const q of [a, b, c]) for (let r = 0; r < 3; r++) N[q + r] += n[r];
    }
    for (let q = 0; q < N.length; q += 3) {
      const l = Math.hypot(N[q], N[q + 1], N[q + 2]) || 1;
      N[q] /= l;
      N[q + 1] /= l;
      N[q + 2] /= l;
    }
    return { vertices: P, normals: N, triangles: T, faceGroups: [{ start: 0, count: T.length, faceId: 0 }] };
  } finally {
    ad.delete();
  }
}

/** Display meshes made in the background kernel for shapes read back here (see takeMesh): tessellate uses them. */
const meshedElsewhere = new WeakMap<object, Tessellation>();

/**
 * The display mesh (full quality) with its faces and edges by place in `shape.faces` / `shape.edges` instead of by
 * id — ids differ between the two kernels; places don't for a shape read from the same BREP text.
 */
export function meshByPlace(shape: Shape): Tessellation {
  const t = tessellate(shape);
  const fi = new Map(shape.faces.map((f, i) => [f.hashCode, i])), ei = new Map(shape.edges.map((e, i) => [e.hashCode, i]));
  return {
    faces: { ...t.faces, faceGroups: t.faces.faceGroups.map((g) => ({ ...g, faceId: fi.get(g.faceId) ?? -1 })) },
    edges: { ...t.edges, edgeGroups: t.edges.edgeGroups.map((g) => ({ ...g, edgeId: ei.get(g.edgeId) ?? -1 })) },
  };
}

/** Give `shape` (read here from the background kernel's BREP text) the display mesh it made (meshByPlace). */
export function takeMesh(shape: Shape, byPlace: Tessellation): void {
  const faces = shape.faces, edges = shape.edges;
  meshedElsewhere.set(shape, {
    faces: { ...byPlace.faces, faceGroups: byPlace.faces.faceGroups.map((g) => ({ ...g, faceId: faces[g.faceId]?.hashCode ?? -1 })) },
    edges: { ...byPlace.edges, edgeGroups: byPlace.edges.edgeGroups.map((g) => ({ ...g, edgeId: edges[g.edgeId]?.hashCode ?? -1 })) },
  });
}

/**
 * Triangles of a shape's faces. A linear-extrusion face (the side of a pushed free-form or
 * stretched outline) is meshed as its exact B-spline instead: OpenCascade meshes the extrusion
 * form ~60× finer than it needs (24,600 triangles for the side of a pushed stretched circle,
 * against 400 — 170 ms, against 10), just as close. Display only: the face keeps its id. A
 * trimmed one (e.g. with a hole) is meshed as it is. `whole` false: meshed in parts.
 */
/** A B-spline face with more control points than this is heavy to mesh (see heavyMeshOpts). */
const HEAVY_POLES = 400;
/**
 * A B-spline face estimated at more triangles than this (splineCost) is heavy to mesh too, whatever its control points:
 * a wavy loft face (248 poles, estimated 3 M) meshed to 1.1 M triangles in 90 s, the window frozen — the most of any
 * other face in the test models 47 k.
 */
const HEAVY_COST = 5e5;

/**
 * About how many triangles OpenCascade makes of a B-spline face at these display settings: its parameter range sampled
 * on a grid (a point a pole span each way, 4 to 100), each cell's area × curvature turned into the triangles a chord
 * (s²κ/8 = tolerance) and an angle (sκ = angle) limit need. 0 if not a B-spline. (The native kernel has the same sums:
 * rustocc occt-sys tess.cpp splineCost.)
 */
function splineCost(f: Face, opts: { tolerance: number; angularTolerance: number }): number {
  if (f.geomType !== "BSPLINE_SURFACE") return 0;
  const ad = new oc.BRepAdaptor_Surface(f.wrapped, true);
  try {
    const bs = ad.BSpline();
    const nu = Math.min(100, Math.max(4, bs.NbUPoles())), nv = Math.min(100, Math.max(4, bs.NbVPoles()));
    bs.delete();
    const u0 = ad.FirstUParameter(), v0 = ad.FirstVParameter();
    const du = (ad.LastUParameter() - u0) / nu, dv = (ad.LastVParameter() - v0) / nv;
    const xyz = (v: { X(): number; Y(): number; Z(): number }): V3 => [v.X(), v.Y(), v.Z()];
    let n = 0;
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        const r = ad.EvalD2(u0 + (i + 0.5) * du, v0 + (j + 0.5) * dv);
        const su = xyz(r.D1U), sv = xyz(r.D1V), suu = xyz(r.D2U), svv = xyz(r.D2V), suv = xyz(r.D2UV);
        for (const v of [r.Point, r.D1U, r.D1V, r.D2U, r.D2V, r.D2UV]) v.delete();
        // (principal curvatures from the fundamental forms)
        const e = dot3(su, su), ff = dot3(su, sv), g = dot3(sv, sv), w = e * g - ff * ff;
        if (!(w > 1e-24)) continue;
        const nn = cross3(su, sv).map((x) => x / Math.sqrt(w)) as V3;
        const l = dot3(suu, nn), m = dot3(suv, nn), q = dot3(svv, nn);
        const h = (e * q - 2 * ff * m + g * l) / (2 * w), k = (l * q - m * m) / w;
        const kmax = Math.abs(h) + Math.sqrt(Math.max(0, h * h - k));
        n += Math.sqrt(w) * du * dv * Math.max(kmax / (4 * opts.tolerance), (2 * kmax * kmax) / (opts.angularTolerance * opts.angularTolerance));
      }
    }
    return n;
  } catch {
    return 0;
  } finally {
    ad.delete();
  }
}

/** Heavy to mesh at these display settings: many control points (heavySpline), or wavy (splineCost). */
function heavyToMesh(f: Face, opts: { tolerance: number; angularTolerance: number }): boolean {
  return heavySpline(f) || splineCost(f, opts) > HEAVY_COST;
}

/**
 * Coarser display-mesh settings for a heavy B-spline face — e.g. a profile swept along a long freeform path
 * (degree 6 × 9, 217 × 6 control points: 410 000 triangles, 6 s, at the usual settings for a 3 × 25 mm tube), or a
 * wavy one (splineCost) —
 * to 0.3% of its size; null for any other face. Only what is drawn: the
 * solid, STEP and the STL / 3MF quality stay as they are.
 */
function heavyMeshOpts(f: Face, opts: { tolerance: number; angularTolerance: number }): { tolerance: number; angularTolerance: number } | null {
  if (f.geomType !== "BSPLINE_SURFACE") return null;
  let poles = 0;
  const ad = new oc.BRepAdaptor_Surface(f.wrapped, true);
  try {
    const bs = ad.BSpline();
    poles = bs.NbUPoles() * bs.NbVPoles();
    bs.delete();
  } catch {
    return null;
  } finally {
    ad.delete();
  }
  if (poles <= HEAVY_POLES && !(splineCost(f, opts) > HEAVY_COST)) return null;
  const ends = f.edges.flatMap((e) => [0, 0.5, 1].map((t) => e.pointAt(t).toTuple() as V3));
  const span = (k: number) => Math.max(...ends.map((p) => p[k])) - Math.min(...ends.map((p) => p[k]));
  const size = Math.hypot(span(0), span(1), span(2)) || 1;
  // (0.3% and 17°: was 0.8% and 29°, faceted on a fat tapered tube — a spout's 13 facets round; that long tube: 16 000)
  const tolerance = Math.max(opts.tolerance, size * 3e-3);
  return tolerance > opts.tolerance ? { tolerance, angularTolerance: Math.max(opts.angularTolerance, 0.3) } : null;
}

function meshFaces(shape: Shape, opts: { tolerance: number; angularTolerance: number }): { mesh: ShapeMesh; whole: boolean } {
  const r = meshFacesOnce(shape, opts);
  return { mesh: filledIn(shape, r.mesh, opts), whole: r.whole };
}

/**
 * The faces OpenCascade left without triangles at the display's coarser settings (a wrapped strip's groove bottom with
 * curved borders — the bottle's rings drawn with holes, the STL at export quality whole): meshed again alone, on a copy,
 * at export quality, and added.
 */
function filledIn(shape: Shape, mesh: ShapeMesh, opts: { tolerance: number; angularTolerance: number }): ShapeMesh {
  const drawn = new Set(mesh.faceGroups.filter((g) => g.count > 0).map((g) => g.faceId));
  const empty = shape.faces.filter((f) => !drawn.has(f.hashCode));
  if (!empty.length) return mesh;
  const finer = { tolerance: Math.min(opts.tolerance, 0.02), angularTolerance: Math.min(opts.angularTolerance, (8 * Math.PI) / 180) };
  const ids = new Set(empty.map((f) => f.hashCode));
  const out: ShapeMesh = { vertices: [...mesh.vertices], normals: [...mesh.normals], triangles: [...mesh.triangles], faceGroups: mesh.faceGroups.filter((g) => !ids.has(g.faceId)) };
  for (const f of empty) {
    let m: ShapeMesh;
    try {
      m = extractMesh(deepCopy(f as unknown as Shape3D).wrapped, finer); // (deepCopy only copies the TopoDS shape)
    } catch {
      continue;
    }
    const v0 = out.vertices.length / 3, t0 = out.triangles.length;
    for (const x of m.vertices) out.vertices.push(x);
    for (const x of m.normals) out.normals.push(x);
    for (const x of m.triangles) out.triangles.push(x + v0);
    const count = m.faceGroups.reduce((n, g) => n + g.count, 0);
    if (count) out.faceGroups.push({ start: t0, count, faceId: f.hashCode });
  }
  return out;
}

function meshFacesOnce(shape: Shape, opts: { tolerance: number; angularTolerance: number }): { mesh: ShapeMesh; whole: boolean } {
  const faces = shape.faces;
  const stand = faces.map((f) => (f.geomType === "EXTRUSION_SURFACE" ? extrusionStandIn(f) : null));
  const heavy = faces.map((f, i) => (stand[i] ? null : heavyMeshOpts(f, opts)));
  if (!stand.some(Boolean) && !heavy.some(Boolean)) return { mesh: extractMesh(shape.wrapped, opts), whole: true };
  const rest = faces.filter((_, i) => !stand[i] && !heavy[i]);
  const parts: { mesh: ShapeMesh; id?: number }[] = rest.length ? [{ mesh: extractMesh((makeCompound(rest) as unknown as Shape).wrapped, opts) }] : [];
  // (a straight wall: triangles between its two outlines lie on it exactly — no surface control, no inside points: a
  // pushed-up name plate's wall ~52 000 triangles, 0.7 s → ~3 000)
  stand.forEach((f, i) => f && parts.push({ mesh: extractMesh(f.wrapped, opts, 0), id: faces[i].hashCode }));
  heavy.forEach((o, i) => o && parts.push({ mesh: extractMesh(faces[i].wrapped, o), id: faces[i].hashCode }));
  const out: ShapeMesh = { vertices: [], normals: [], triangles: [], faceGroups: [] };
  for (const { mesh, id } of parts) {
    const v0 = out.vertices.length / 3, t0 = out.triangles.length;
    for (const x of mesh.vertices) out.vertices.push(x);
    for (const x of mesh.normals) out.normals.push(x);
    for (const x of mesh.triangles) out.triangles.push(x + v0);
    for (const g of mesh.faceGroups) out.faceGroups.push({ start: g.start + t0, count: g.count, faceId: id ?? g.faceId });
  }
  return { mesh: out, whole: false };
}

/**
 * The exact B-spline stand-in of a linear-extrusion face, facing the same way — only for a face
 * that is the whole of its parameter rectangle (same area: not trimmed or holed); null otherwise.
 */
function extrusionStandIn(face: Face): Face | null {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const bs = extrudedSurface(face, keep);
    if (!bs) return null;
    const ad = keep(new oc.BRepAdaptor_Surface(face.wrapped, true));
    const mk = keep(new oc.BRepBuilderAPI_MakeFace(bs as never, ad.FirstUParameter(), ad.LastUParameter(), ad.FirstVParameter(), ad.LastVParameter(), 1e-7));
    if (!mk.IsDone()) return null;
    const made = mk.Face();
    const out = new Face(face.wrapped.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED ? oc.TopoDS.Face(made.Reversed()) : made);
    // (the whole of its parameter rectangle: one loop, round the same length — the same curves. Not the areas: their quick
    // estimate is ~1 % off on a long fitted curve, a name plate's one-curve wall, which then meshed into ~52 000 triangles)
    const round = (f: Face) => f.edges.reduce((n, e) => n + measureLength(e), 0), L = round(face);
    return face.wires.length === 1 && out.wires.length === 1 && Math.abs(round(out) - L) <= 1e-6 * Math.max(1, L) ? out : null;
  } catch {
    return null;
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/**
 * BRepMesh options for display meshes (flags of yddd's ReplicadMeshExtractor.extractWith): its
 * defaults — surface control on (refine inside curved faces until within the tolerance), internal
 * vertices on. (Surface control off looks cheap but isn't close: 2.5 mm off on a pushed oval's
 * side, 6 mm on a stretched dome.)
 */
const MESH_FLAGS = 5;

/** Mesh `shape` (MESH_FLAGS, or the flags given) and read the triangles out. */
function extractMesh(shape: unknown, opts: { tolerance: number; angularTolerance: number }, flags = MESH_FLAGS): ShapeMesh {
  const raw = oc.ReplicadMeshExtractor.extractWith(shape, opts.tolerance, opts.angularTolerance, -1, -1, 0, flags, false);
  try {
    // (read after meshing: the wasm memory may have grown)
    const buf = oc.wasmMemory.buffer;
    const read = <A extends Float32Array | Uint32Array | Int32Array>(Kind: new (b: ArrayBuffer, o: number, n: number) => A, ptr: number, n: number) => Array.from(new Kind(buf, ptr >>> 0, n));
    const groups = read(Int32Array, raw.getFaceGroupsPtr(), raw.getFaceGroupsSize());
    const faceGroups: ShapeMesh["faceGroups"] = [];
    for (let i = 0; i < groups.length; i += 3) faceGroups.push({ start: groups[i], count: groups[i + 1], faceId: groups[i + 2] });
    return {
      vertices: read(Float32Array, raw.getVerticesPtr(), raw.getVerticesSize()),
      normals: read(Float32Array, raw.getNormalsPtr(), raw.getNormalsSize()),
      triangles: read(Uint32Array, raw.getTrianglesPtr(), raw.getTrianglesSize()),
      faceGroups,
    };
  } finally {
    raw.delete();
  }
}

/**
 * Seam edges of a solid: edges used by only ONE face. On a closed solid every
 * real edge separates two faces; an edge with a single face is either the seam
 * where a periodic surface (sphere, cylinder, torus...) wraps onto itself, or a
 * zero-length "degenerate" edge at a pole. Also an edge where two curved faces meet
 * smoothly (e.g. the rings between the arc pieces of a tube swept along a Spline, or two
 * half cylinders). None is a visible crease, so they are not drawn, not pickable and
 * skipped by "fillet all edges". (A flat face meeting a curved one smoothly — a fillet's
 * edge — stays: it shows where the rounding starts; but not on a side wall, both faces between
 * the same two flat caps: a pushed-up outline's straight runs and curves.)
 * Flat face bodies have no seams (their single-face edges are the real outline).
 */
export function seamEdgeIds(shape: Shape): Set<number> {
  if (isFaceShape(shape)) return new Set();
  const facesOf = new Map<number, Face[]>();
  for (const face of shape.faces) {
    // A seam appears twice in its face (once per orientation): count each face once.
    for (const id of new Set(face.edges.map((e) => e.hashCode))) {
      const list = facesOf.get(id);
      if (list) list.push(face);
      else facesOf.set(id, [face]);
    }
  }
  const seams = new Set<number>();
  let edges: Map<number, Edge> | null = null;
  // (each face's flat neighbours — for the side walls below)
  let flatNext: Map<number, Set<number>> | null = null;
  const flatNeighbours = () => {
    if (flatNext) return flatNext;
    flatNext = new Map();
    for (const two of facesOf.values()) {
      if (two.length !== 2) continue;
      for (const [a, b] of [[two[0], two[1]], [two[1], two[0]]]) {
        if (b.geomType !== "PLANE") continue;
        const set = flatNext.get(a.hashCode) ?? new Set<number>();
        set.add(b.hashCode);
        flatNext.set(a.hashCode, set);
      }
    }
    return flatNext;
  };
  for (const [id, faces] of facesOf) {
    if (faces.length === 1) seams.add(id);
    else if (faces.length === 2) {
      const flat = faces.filter((f) => f.geomType === "PLANE").length;
      // A flat face meeting a curved one smoothly: a fillet's edge (it shows where the rounding starts) — kept, but on a
      // side wall: both faces running between the same two flat caps (the side of a pushed-up outline — a letter's or a
      // keychain plate's straight runs and curves, ~100 of them, each join drawn: a striped side)
      if (flat === 2) continue;
      if (flat === 1) {
        const nb = flatNeighbours(), a = nb.get(faces[0].hashCode), b = nb.get(faces[1].hashCode);
        let shared = 0;
        if (a && b) for (const f of a) if (b.has(f)) shared++;
        if (shared < 2) continue;
      }
      edges ??= new Map(shape.edges.map((e) => [e.hashCode, e]));
      const e = edges.get(id);
      if (e && smoothJoin(e, faces[0], faces[1])) seams.add(id);
    }
  }
  return seams;
}

/**
 * Faces of a tube-like surface made of smoothly joined pieces — a profile swept along a Spline (its arc pieces) or
 * revolved: a chain of curved faces meeting smoothly (hidden joins, see seamEdgeIds) with a torus in it and running
 * smoothly into no flat face (that would be a fillet: a rounded box, a cylinder's rounded top) and meeting no other
 * curved face at a sharp edge (then it isn't a bare tube: e.g. a revolved ring end with a rounded rim on a swept
 * tube, or a tube joined to a ball). A click on one picks the whole solid — one slice of a tube is no use on its own.
 * Cached per shape.
 */
export function smoothSurfaceFaces(shape: Shape): Set<number> {
  const known = smoothSurfaceCache.get(shape);
  if (known) return known;
  const out = new Set<number>();
  smoothSurfaceCache.set(shape, out);
  if (isFaceShape(shape)) return out;
  const seams = seamEdgeIds(shape);
  const faces = shape.faces, edges = new Map(shape.edges.map((e) => [e.hashCode, e]));
  const facesOf = new Map<number, Face[]>();
  for (const f of faces) for (const id of new Set(f.edges.map((e) => e.hashCode))) facesOf.set(id, [...(facesOf.get(id) ?? []), f]);
  const seen = new Set<number>();
  for (const start of faces) {
    if (seen.has(start.hashCode) || start.geomType === "PLANE") continue;
    // The chain: curved faces reached across hidden joins
    const chain: Face[] = [start];
    seen.add(start.hashCode);
    let tangentFlat = false, sharpCurved = false;
    for (let i = 0; i < chain.length; i++) {
      for (const id of new Set(chain[i].edges.map((e) => e.hashCode))) {
        const two = facesOf.get(id);
        if (!two || two.length !== 2) continue;
        const other = two[0].hashCode === chain[i].hashCode ? two[1] : two[0];
        if (other.geomType === "PLANE") {
          const e = edges.get(id);
          if (!tangentFlat && e && smoothJoin(e, chain[i], other)) tangentFlat = true;
        } else if (!seams.has(id)) sharpCurved = true;
        else if (!seen.has(other.hashCode)) {
          seen.add(other.hashCode);
          chain.push(other);
        }
      }
    }
    if (chain.length > 1 && !tangentFlat && !sharpCurved && chain.some((f) => f.geomType === "TORUS")) for (const f of chain) out.add(f.hashCode);
  }
  return out;
}

const smoothSurfaceCache = new WeakMap<object, Set<number>>();

/** Whether two faces meet smoothly along `e` (the same outward normal at a few points along it). */
function smoothJoin(e: Edge, a: Face, b: Face): boolean {
  try {
    return [0.2, 0.5, 0.8].every((t) => {
      const p = e.pointAt(t).toTuple() as V3;
      return dot3(normalOnEdge(e, a, t) ?? normalNear(a, p), normalOnEdge(e, b, t) ?? normalNear(b, p)) > 1 - 1e-6;
    });
  } catch {
    return false;
  }
}

/**
 * Near-smooth joins of a solid: edges where two faces (not both flat) meet at under `maxDeg` degrees and aren't hidden
 * as seams (see seamEdgeIds) — e.g. ~/test17.yddd's mirrored halves, a 1.3° V down the middle, or a round's border on a
 * flat face. Drawn soft, as Ctrl+H draws edges (in the solid's colour), still picked.
 */
export function nearSmoothEdgeIds(shape: Shape, maxDeg = 2): Set<number> {
  const known = nearSmoothCache.get(shape);
  if (known) return known;
  const out = new Set<number>();
  nearSmoothCache.set(shape, out);
  if (isFaceShape(shape)) return out;
  const seams = seamEdgeIds(shape);
  const facesOf = new Map<number, Face[]>();
  for (const f of shape.faces) for (const id of new Set(f.edges.map((e) => e.hashCode))) facesOf.set(id, [...(facesOf.get(id) ?? []), f]);
  const min = Math.cos((maxDeg * Math.PI) / 180);
  for (const e of shape.edges) {
    const two = facesOf.get(e.hashCode);
    // (two flat faces never meet smoothly; a flat one and a curved one may — a round's border: drawn soft too, user
    // decision 2026-12-12, so a round on a shallow crease doesn't look like the edge it replaced)
    if (seams.has(e.hashCode) || !two || two.length !== 2 || two.every((f) => f.geomType === "PLANE")) continue;
    try {
      // (the middle first: most edges are sharp there already)
      const near = [0.5, 0.2, 0.8].every((t) => {
        const na = normalOnEdge(e, two[0], t), nb = normalOnEdge(e, two[1], t);
        return !!na && !!nb && dot3(na, nb) > min;
      });
      if (near) out.add(e.hashCode);
    } catch {
      // (drawn as usual)
    }
  }
  return out;
}
const nearSmoothCache = new WeakMap<object, Set<number>>();

/**
 * A face's unit normal at a point of one of its edges (`t`: 0…1 along the edge), from the edge's own place on the face
 * (its pcurve) — exact and quick, unlike searching the surface for the point (normalNear: a grid of samples on an
 * extruded Bézier, e.g. a letter's sides — ~1 ms each); null if the edge has none on it.
 */
function normalOnEdge(e: Edge, face: Face, t: number): V3 | null {
  let c: InstanceType<typeof oc.BRepAdaptor_Curve2d> | null = null, uv: { X(): number; Y(): number; delete(): void } | null = null;
  try {
    c = new oc.BRepAdaptor_Curve2d(e.wrapped, face.wrapped);
    const u0 = c.FirstParameter(), u1 = c.LastParameter();
    if (!Number.isFinite(u0) || !Number.isFinite(u1)) return null;
    const at = c.Value(u0 + (u1 - u0) * t);
    uv = at;
    return normalAtParams(face, at.X(), at.Y());
  } catch {
    return null;
  } finally {
    uv?.delete();
    c?.delete();
  }
}

/** Drop the given edges from an edge mesh, re-packing the line buffer. */
function withoutSeams(mesh: ShapeEdgeMesh, seams: Set<number>): ShapeEdgeMesh {
  if (seams.size === 0) return mesh;
  const lines: number[] = [];
  const edgeGroups: ShapeEdgeMesh["edgeGroups"] = [];
  for (const g of mesh.edgeGroups) {
    if (seams.has(g.edgeId)) continue;
    const start = lines.length / 3;
    for (let k = g.start * 3; k < (g.start + g.count) * 3; k++) lines.push(mesh.lines[k]);
    edgeGroups.push({ start, count: g.count, edgeId: g.edgeId });
  }
  return { lines, edgeGroups };
}

// ---------------------------------------------------------------- primitives

const neg = (v: V3): V3 => [-v[0], -v[1], -v[2]];

/** Rectangle of size w×d centered at `center` on the frame's plane, extruded by signed `h`. */
export function makeBox(frame: Frame, center: V3, w: number, d: number, h: number): Solid {
  const plane = new Plane(center, frame.x, h >= 0 ? frame.z : neg(frame.z));
  return drawRoundedRectangle(w, d).sketchOnPlane(plane).extrude(Math.abs(h)) as Solid;
}

/**
 * A helix from a table, as a drawing gives it (SolidWorks' "Helix and Spiral" table): rows [height, diameter, turns]
 * along `axis` from `center`, each two rows one exact piece — the same diameter a helix on a cylinder, a changing one on
 * a cone (a groove fading out where it widens) — joined into one path. Turns count from `startDeg` (degrees from the
 * axis' x: +X for an upright axis, else square to it); negative turns: left-handed. A straight line in the surface's
 * own (angle, height) parameters, as replicad's makeHelix — exact curves, not points fitted (a spline through points
 * wobbled, and a Scrape along it left one groove open).
 */
export function helixFromRows(center: V3, axis: V3, rows: [number, number, number][], startDeg = 0): Wire {
  const len = Math.hypot(...axis);
  if (!(len > 1e-9)) throw new Error("helix: axis of no length");
  const z: V3 = [axis[0] / len, axis[1] / len, axis[2] / len];
  const ref: V3 = Math.abs(z[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  const d = ref[0] * z[0] + ref[1] * z[1] + ref[2] * z[2], xr: V3 = [ref[0] - d * z[0], ref[1] - d * z[1], ref[2] - d * z[2]];
  const xl = Math.hypot(...xr), x: V3 = [xr[0] / xl, xr[1] / xl, xr[2] / xl];
  if (rows.length < 2) throw new Error("helix: 2 rows or more — [height, diameter, turns] each");
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const mw = keep(new oc.BRepBuilderAPI_MakeWire());
    const a0 = (startDeg * Math.PI) / 180;
    for (let i = 1; i < rows.length; i++) {
      const [h0, d0, n0] = rows[i - 1], [h1, d1, n1] = rows[i];
      const dh = h1 - h0, r0 = d0 / 2, r1 = d1 / 2;
      if (!(dh > 1e-9)) throw new Error(`helix: rows ${i}–${i + 1}: the height must rise (${h0} → ${h1})`);
      if (!(r0 > 0 && r1 > 0)) throw new Error(`helix: rows ${i}–${i + 1}: diameters > 0`);
      if (Math.abs(n1 - n0) < 1e-9) throw new Error(`helix: rows ${i}–${i + 1}: the turns must change (a straight line up isn't a helix)`);
      const o: V3 = [center[0] + z[0] * h0, center[1] + z[1] * h0, center[2] + z[2] * h0];
      const ax3 = keep(new oc.gp_Ax3(keep(new oc.gp_Ax2(keep(new oc.gp_Pnt(...o)), keep(new oc.gp_Dir(...z)), keep(new oc.gp_Dir(...x))))));
      // (a cylinder's v is the height; a cone's runs along its slant, the radius r0 + v sin(ang))
      const ang = Math.abs(r1 - r0) < 1e-9 ? 0 : Math.atan((r1 - r0) / dh), v1 = ang ? dh / Math.cos(ang) : dh;
      const surf = ang ? new oc.Geom_ConicalSurface(ax3, ang, r0) : new oc.Geom_CylindricalSurface(ax3, r0);
      const seg = keep(new oc.GC_MakeSegment2d(keep(new oc.gp_Pnt2d(a0 + 2 * Math.PI * n0, 0)), keep(new oc.gp_Pnt2d(a0 + 2 * Math.PI * n1, v1))));
      const mk = keep(new oc.BRepBuilderAPI_MakeEdge(seg.Value() as never, surf as never));
      if (!mk.IsDone()) throw new Error(`helix: rows ${i}–${i + 1}: OpenCascade made no curve`);
      const e = mk.Edge();
      oc.BRepLib.BuildCurves3d(e as never);
      mw.Add(e);
    }
    if (!mw.IsDone()) throw new Error("helix: its pieces didn't join");
    const w = mw.Wire();
    oc.BRepLib.BuildCurves3d(w as never);
    return new Wire(w);
  } finally {
    for (const t of tmp) t.delete();
  }
}

export function makeCylinder(frame: Frame, center: V3, r: number, h: number): Solid {
  // Built from one full circle (drawCircle uses two half-arcs, which would split the
  // side into two half-cylinder faces with extra edges).
  return occCylinder(r, Math.abs(h), center, h >= 0 ? frame.z : neg(frame.z));
}

export function makeSphereAt(center: V3, r: number): Solid {
  return makeSphere(r).translate(center);
}

/**
 * Cone on the frame's plane: base radius `r1` at `center`, top radius `r2` (0: a sharp tip; > 0: a cut-off
 * cone) at signed height `h`. (No cone primitive in the wasm build: its side profile, revolved a full turn.)
 */
export function makeCone(frame: Frame, center: V3, r1: number, r2: number, h: number): Solid {
  if (!(r1 > 0) || r2 < 0 || Math.abs(h) < 1e-9) throw new Error("Cone: radius must be > 0 and height not 0");
  const up = h >= 0 ? frame.z : neg(frame.z), H = Math.abs(h);
  const at = (rad: number, ax: number): V3 => [0, 1, 2].map((k) => center[k] + rad * frame.x[k] + ax * up[k]) as V3;
  const profile = r2 > 1e-9 ? [at(0, 0), at(r1, 0), at(r2, H), at(0, H)] : [at(0, 0), at(r1, 0), at(0, H)];
  return revolution(makePolygon(profile), center, up, 360) as Solid;
}

/**
 * Regular polygon prism: `sides` corners on a circle of radius `r` (circumradius)
 * centered at `center`, first corner at `angleDeg` measured in the frame's
 * plane from frame.x toward frame.y, extruded by signed `h`.
 */
export function makePolygonPrism(frame: Frame, center: V3, r: number, sides: number, angleDeg: number, h: number): Solid {
  const flipped = h < 0;
  const plane = new Plane(center, frame.x, flipped ? neg(frame.z) : frame.z);
  // drawPolysides puts its first corner at +90°; a flipped plane mirrors local Y.
  const localAngle = flipped ? -angleDeg : angleDeg;
  return drawPolysides(r, sides).rotate(localAngle - 90, [0, 0]).sketchOnPlane(plane).extrude(Math.abs(h)) as Solid;
}

// ---------------------------------------------------------------- flat faces (regions)

const facePlane = (frame: Frame, center: V3) => new Plane(center, frame.x, frame.z);

/**
 * Make the face normal point along the frame normal (the side it was drawn on).
 * replicad is not consistent here (e.g. circles come out reversed), and Push/Pull
 * uses the face normal as its positive direction.
 */
/**
 * A text's outlines (contours) straight from the font, each running the way the font draws it — replicad's
 * textBlueprints, without its grouping into faces (organiseBlueprints turns each outline to suit how it grouped them).
 * The same path, points and mirroring as textBlueprints, so the outlines lie exactly where its would.
 */
function textOutlines(text: string, size: number, family: string): Blueprints {
  const font = getFont(family) ?? getFont();
  const cmds = font!.getPath(text, 0, 0, size).commands as { type: string; x: number; y: number; x1: number; y1: number; x2: number; y2: number }[];
  const out: ReturnType<BlueprintSketcher["done"]>[] = [];
  let sk: BlueprintSketcher | null = null, last: [number, number] | null = null;
  for (const c of cmds) {
    if (c.type === "Z") {
      if (sk) out.push(sk.close());
      sk = null;
      continue;
    }
    const p: [number, number] = [-c.x, c.y];
    if (c.type === "M") {
      if (sk) out.push(sk.done());
      sk = new BlueprintSketcher();
      sk.movePointerTo(p);
      last = p;
      continue;
    }
    if (last && Math.abs(p[0] - last[0]) < 1e-9 && Math.abs(p[1] - last[1]) < 1e-9) continue;
    if (c.type === "L") sk?.lineTo(p);
    if (c.type === "C") sk?.cubicBezierCurveTo(p, [-c.x1, c.y1], [-c.x2, c.y2]);
    if (c.type === "Q") sk?.quadraticBezierCurveTo(p, [-c.x1, c.y1]);
    last = p;
  }
  return new Blueprints(out as never).mirror([0, 0]) as Blueprints;
}

/**
 * A run of text's faces as the font draws them: every outline (contour) of its letters on its own — filled ones run one
 * way round, holes the other (the largest outline is filled) — the filled ones joined, the holes cut out. Not replicad's
 * own grouping of outlines into faces (by which lies inside which): it lost letters where a script font tucks one under
 * the next (Pacifico's "e" after a "T": gone in "Text", in "Tex" taken for a hole of the "x"). Its way if this fails.
 */
function runFaces(raw: Blueprints, bp: ReturnType<typeof textBlueprints>, plane: Plane, frame: Frame): Face[] {
  const old = () => bp.sketchOnPlane(plane).sketches.flatMap((sk) => glyphFaces(orientFace(sk.face(), frame), frame));
  try {
    type Contour = { orientation: "clockwise" | "counterClockwise"; boundingBox: { width: number; height: number }; sketchOnPlane(p: Plane): { face(): Face } };
    const contours = raw.blueprints as unknown as Contour[];
    if (!contours.length) return [];
    const boxArea = (c: Contour) => c.boundingBox.width * c.boundingBox.height;
    const filledWay = contours.reduce((a, c) => (boxArea(c) > boxArea(a) ? c : a)).orientation;
    const toFace = (c: Contour) => orientFace(c.sketchOnPlane(plane).face(), frame);
    const fills = contours.filter((c) => c.orientation === filledWay).map(toFace), holes = contours.filter((c) => c.orientation !== filledWay).map(toFace);
    // (replicad's own faces when they are right — the same area: most fonts, unchanged; ours only where it lost something)
    const theirs = old(), area = (fs: Face[]) => fs.reduce((a, f) => a + measureArea(f), 0);
    const holesArea = holes.reduce((a, f) => a + measureArea(f), 0), fillsArea = fills.reduce((a, f) => a + measureArea(f), 0);
    // (no overlaps among the outlines — each a letter's own, holes inside — and theirs add up: theirs)
    if (theirs.every((f) => isValidShape(f)) && Math.abs(area(theirs) - (fillsArea - holesArea)) <= 1e-3 * Math.max(1, fillsArea)) return theirs;
    let r = fills.length > 1 ? mended(boolean("fuse", fills[0] as unknown as Shape3D, fills.slice(1) as unknown as Shape3D[]).simplify()).faces : fills;
    if (holes.length) r = r.flatMap((f) => mended(boolean("cut", f as unknown as Shape3D, holes as unknown as Shape3D[]).simplify()).faces);
    if (!r.length || !r.every((f) => isValidShape(f))) return theirs;
    return r.map((f) => orientFace(f, frame));
  } catch {
    return old();
  }
}

/**
 * A letter's face as the font means it. Each outline inside the outermost one was taken for a hole — but script fonts
 * (Pacifico) draw some letters as filled outlines overlapping each other: that "hole" crosses the outline round it and
 * the face is broken (Push/Pull failed, or cut a hole where the letter is solid; a keychain plate's outline came apart).
 * A broken face: the outlines that cross or touch the outermost (or another filled one) filled and joined, the rest
 * holes cut out. As it was if it's fine, or that doesn't make valid faces.
 */
function glyphFaces(face: Face, frame: Frame): Face[] {
  if (isValidShape(face)) return [face];
  try {
    const size = (w: Wire) => {
      const b = w.boundingBox;
      return b.width * b.height + b.height * b.depth + b.depth * b.width;
    };
    const wires = [...face.wires].sort((a, b) => size(b) - size(a));
    const filled = [wires[0]], rest = wires.slice(1);
    for (let grew = true; grew; ) {
      grew = false;
      for (let i = rest.length - 1; i >= 0; i--) {
        if (filled.some((f) => measureDistanceBetween(f as never, rest[i] as never) < BOOLEAN_FUZZ)) {
          filled.push(rest[i]);
          rest.splice(i, 1);
          grew = true;
        }
      }
    }
    const fill = filled.map((w) => orientFace(makeFace(w), frame)), holes = rest.map((w) => orientFace(makeFace(w), frame));
    let r = fill.length > 1 ? mended(boolean("fuse", fill[0] as unknown as Shape3D, fill.slice(1) as unknown as Shape3D[]).simplify()).faces : fill;
    if (holes.length) r = r.flatMap((f) => mended(boolean("cut", f as unknown as Shape3D, holes as unknown as Shape3D[]).simplify()).faces);
    return r.length && r.every((f) => isValidShape(f)) ? r.map((f) => orientFace(f, frame)) : [face];
  } catch {
    return [face];
  }
}

function orientFace(face: Face, frame: Frame): Face {
  const n = face.normalAt(face.center).toTuple();
  const dot = n[0] * frame.z[0] + n[1] * frame.z[1] + n[2] * frame.z[2];
  return dot < 0 ? face.flipOrientation() : face;
}

/**
 * A closed sketch outline on a plane: straight lines / arcs (through `m`) / freeform curves end to
 * end, or a full circle. A freeform curve: rational quadratic pieces — `pts` 2n+1 control points
 * (the first / last are its ends), `w` their weights.
 */
export type SketchLoop =
  | { kind: "path"; segs: ({ kind: "line"; a: V3; b: V3 } | { kind: "arc"; a: V3; m: V3; b: V3 } | { kind: "spline"; pts: V3[]; w: number[] })[] }
  | { kind: "circle"; c: V3; r: number };
export type SketchSeg = Extract<SketchLoop, { kind: "path" }>["segs"][number];

/** A sketch freeform curve as one B-spline edge (degree 2, rational). */
function sketchSplineEdge(pts: V3[], w: number[]): Edge {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const n = (pts.length - 1) / 2;
    const poles = keep(new oc.NCollection_Array1_gp_Pnt(1, pts.length)), weights = keep(new oc.NCollection_Array1_double(1, pts.length));
    pts.forEach((p, i) => {
      poles.SetValue(i + 1, keep(new oc.gp_Pnt(...p)));
      weights.SetValue(i + 1, w[i]);
    });
    const knots = keep(new oc.NCollection_Array1_double(1, n + 1)), mults = keep(new oc.NCollection_Array1_int(1, n + 1));
    for (let i = 0; i <= n; i++) {
      knots.SetValue(i + 1, i);
      mults.SetValue(i + 1, i === 0 || i === n ? 3 : 2);
    }
    const bs = new oc.Geom_BSplineCurve(poles, weights, knots, mults, 2, false, true);
    const mk = keep(new oc.BRepBuilderAPI_MakeEdge(bs as never));
    return cast(mk.Edge()) as Edge;
  } finally {
    tmp.forEach((o) => o.delete());
  }
}

const sketchEdge = (g: SketchSeg): Edge => (g.kind === "line" ? makeLine(g.a, g.b) : g.kind === "arc" ? makeThreePointArc(g.a, g.m, g.b) : sketchSplineEdge(g.pts, g.w));

/** An open sketch path (lines / arcs / freeform curves end to end) as a wire. */
export function sketchPath(segs: SketchSeg[]): Wire {
  return assembleWire(segs.map(sketchEdge));
}

/**
 * Back into the sketch (select face objects / paths, K): a face's outlines (outer and holes) or a path's
 * edges as sketch outlines / open paths, in 3D — lines, arcs, whole circles, and freeform curves as the
 * sketch's degree-2 rational pieces. Throws on a curve the sketch can't hold (e.g. a degree-3 spline).
 */
export function sketchOfShape(shape: Shape | Wire, name: string): { loops: SketchLoop[]; opens: SketchSeg[][] } {
  const loops: SketchLoop[] = [], opens: SketchSeg[][] = [];
  const wires = shape instanceof Wire ? [shape] : (shape as Shape).wires;
  for (const w of wires) {
    const edges = w.edges;
    // A whole circle: one closed circle edge.
    if (edges.length === 1 && edges[0].geomType === "CIRCLE" && near3(edges[0].startPoint.toTuple() as V3, edges[0].endPoint.toTuple() as V3)) {
      const e = edges[0], [p0, p1, p2] = [0, 1 / 3, 2 / 3].map((t) => e.pointAt(t).toTuple() as V3);
      const c = circumcentre(p0, p1, p2);
      loops.push({ kind: "circle", c, r: Math.hypot(...sub3(p0, c)) });
      continue;
    }
    // Edges end to end (in wire order or not), each turned to run on from the last.
    const segs: SketchSeg[] = [];
    const left = edges.map((e) => sketchSegsOfEdge(e, name));
    let end: V3 | null = null;
    while (left.length) {
      let i = end ? left.findIndex((g) => near3(segStart(g[0]), end!) || near3(segEnd(g[g.length - 1]), end!)) : 0;
      if (i < 0) i = 0; // (not connected: start a new run — shouldn't happen in one wire)
      let g = left.splice(i, 1)[0];
      if (end && !near3(segStart(g[0]), end)) g = g.map(revSketchSeg).reverse();
      segs.push(...g);
      end = segEnd(g[g.length - 1]);
    }
    const closed = segs.length > 0 && near3(segStart(segs[0]), segEnd(segs[segs.length - 1]));
    if (closed) loops.push({ kind: "path", segs });
    else opens.push(segs);
  }
  return { loops, opens };
}

const near3 = (a: V3, b: V3) => Math.hypot(...sub3(a, b)) < 1e-6;
const segStart = (g: SketchSeg): V3 => (g.kind === "spline" ? g.pts[0] : g.a);
const segEnd = (g: SketchSeg): V3 => (g.kind === "spline" ? g.pts[g.pts.length - 1] : g.b);
const revSketchSeg = (g: SketchSeg): SketchSeg =>
  g.kind === "line" ? { kind: "line", a: g.b, b: g.a } : g.kind === "arc" ? { kind: "arc", a: g.b, m: g.m, b: g.a } : { kind: "spline", pts: [...g.pts].reverse(), w: [...g.w].reverse() };

/** Centre of the circle through three points. */
function circumcentre(a: V3, b: V3, c: V3): V3 {
  const ab = sub3(b, a), ac = sub3(c, a), n = cross3(ab, ac), n2 = dot3(n, n);
  const t = add3(cross3(n, ab).map((k) => k * dot3(ac, ac)) as V3, cross3(ac, n).map((k) => k * dot3(ab, ab)) as V3);
  return add3(a, t.map((k) => k / (2 * n2)) as V3);
}

/** Distance from `p` to the segment a–b. */
function distToSegment(p: V3, a: V3, b: V3): number {
  const ab = sub3(b, a), l2 = dot3(ab, ab), t = l2 > 0 ? Math.max(0, Math.min(1, dot3(sub3(p, a), ab) / l2)) : 0;
  return Math.hypot(...sub3(p, [a[0] + t * ab[0], a[1] + t * ab[1], a[2] + t * ab[2]]));
}

/** How close (mm) a curve of higher degree fitted as degree 2 for the sketch stays to it (see quadraticFit). */
const SKETCH_FIT_TOL = 1e-3;

/**
 * A B-spline curve of degree 3 or more as one of degree 2 (what the sketch edits), through points along it: within
 * SKETCH_FIT_TOL of it (checked between the points too), its ends where it ends. Null if it can't be got that close.
 */
function quadraticFit(bs: { FirstParameter(): number; LastParameter(): number; NbKnots(): number; Value(u: number): { X(): number; Y(): number; Z(): number; delete(): void } }, keep: <T>(o: T) => T): ReturnType<typeof oc.GeomConvert.CurveToBSplineCurve> | null {
  const u0 = bs.FirstParameter(), u1 = bs.LastParameter();
  const at = (u: number): V3 => {
    const p = bs.Value(u);
    const out: V3 = [p.X(), p.Y(), p.Z()];
    p.delete();
    return out;
  };
  for (const n of [Math.max(60, 20 * bs.NbKnots()), 400]) {
    const arr = keep(new oc.NCollection_Array1_gp_Pnt(1, n + 1));
    for (let i = 0; i <= n; i++) arr.SetValue(i + 1, keep(new oc.gp_Pnt(...at(u0 + ((u1 - u0) * i) / n))));
    try {
      const fit = keep(new oc.GeomAPI_PointsToBSpline(arr, 2, 2, oc.GeomAbs_Shape.GeomAbs_C1, SKETCH_FIT_TOL / 2));
      if (!fit.IsDone()) continue;
      const q = keep(fit.Curve());
      // (between the points it went through too: each one's distance to the fitted curve, finely sampled)
      const m = 8 * n, fine: V3[] = [];
      for (let i = 0; i <= m; i++) {
        const p = q.Value(q.FirstParameter() + ((q.LastParameter() - q.FirstParameter()) * i) / m);
        fine.push([p.X(), p.Y(), p.Z()]);
        p.delete();
      }
      let worst = 0;
      for (let i = 0; i < 2 * n && worst <= SKETCH_FIT_TOL; i++) {
        const p = at(u0 + ((u1 - u0) * (i + 0.5)) / (2 * n));
        let best = Infinity;
        for (let j = 0; j < m; j++) best = Math.min(best, distToSegment(p, fine[j], fine[j + 1]));
        worst = Math.max(worst, best);
      }
      if (worst <= SKETCH_FIT_TOL) return q as never;
    } catch {
      // (not fitted: more points, or none)
    }
  }
  return null;
}

/** One edge as sketch segments (a degree-1 spline: its straight pieces). */
function sketchSegsOfEdge(e: Edge, name: string): SketchSeg[] {
  const a = e.startPoint.toTuple() as V3, b = e.endPoint.toTuple() as V3;
  if (e.geomType === "LINE") return [{ kind: "line", a, b }];
  if (e.geomType === "CIRCLE") return [{ kind: "arc", a, m: e.pointAt(0.5).toTuple() as V3, b }];
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const c = oc.BRep_Tool.Curve(e.wrapped, 0, 0);
    // (an edge with no 3D curve — test11's "Face 2": the WASM call below crashed on the null curve)
    if (!c.returnValue) throw new Error(`Sketch: "${name}" has an edge with no curve the sketch can't edit`);
    let bs = keep(oc.GeomConvert.CurveToBSplineCurve(keep(new oc.Geom_TrimmedCurve(c.returnValue, c.First, c.Last, true, true)) as never));
    if (bs.IsPeriodic()) bs.SetNotPeriodic();
    const pole = (i: number): V3 => {
      const p = keep(bs.Pole(i));
      return [p.X(), p.Y(), p.Z()];
    };
    let deg = bs.Degree();
    if (deg === 1) return Array.from({ length: bs.NbPoles() - 1 }, (_, i) => ({ kind: "line", a: pole(i + 1), b: pole(i + 2) }) as SketchSeg);
    if (deg > 2) {
      // A higher degree (an edge copied off a solid — Duplicate edge: degree 5): fitted again as degree 2 through points
      // along it, SKETCH_FIT_TOL close
      const fit = quadraticFit(bs, keep);
      if (!fit) throw new Error(`Sketch: "${name}" has a freeform curve the sketch can't edit (degree ${deg})`);
      bs = fit;
      deg = 2;
    }
    // Pieces end to end: every inside knot twice (2n + 1 control points, every 2nd one on the curve).
    for (let i = 2; i < bs.NbKnots(); i++) if (bs.Multiplicity(i) < 2) bs.IncreaseMultiplicity(i, 2);
    const n = bs.NbPoles();
    const pts = Array.from({ length: n }, (_, i) => pole(i + 1));
    const w = Array.from({ length: n }, (_, i) => bs.Weight(i + 1));
    return [{ kind: "spline", pts, w }];
  } finally {
    tmp.forEach((o) => o.delete());
  }
}

/**
 * Flat face(s) of a sketch outline with the outlines inside it cut out as holes, facing `normal`.
 * Usually one face; a hole touching the outline can split it into several.
 */
export function sketchFaces(outer: SketchLoop, holes: SketchLoop[], normal: V3): Face[] {
  const face = (loop: SketchLoop): Face => {
    const wire = loop.kind === "circle"
      ? assembleWire([makeCircle(loop.r, loop.c, normal)])
      : assembleWire(loop.segs.map(sketchEdge));
    let f = makeFace(wire);
    if (dot3(f.normalAt().toTuple() as V3, normal) < 0) f = f.flipOrientation();
    if (!isValidShape(f)) throw new Error("Sketch: an outline crosses itself");
    return f;
  };
  const f = face(outer);
  if (!holes.length) return [f];
  const faces = boolean("cut", f as unknown as Shape3D, holes.map((h) => face(h) as unknown as Shape3D)).faces;
  if (!faces.length || faces.some((x) => !isValidShape(x))) throw new Error("Sketch: could not cut the inner outlines out");
  return faces.map((x) => (dot3(x.normalAt().toTuple() as V3, normal) < 0 ? x.flipOrientation() : x));
}

/** A flat face with flat faces inside it cut out as holes (as sketchFaces does), facing `normal` — an AI agent's outline. */
export function faceWithHoles(face: Face, holes: Face[], normal: V3): Face[] {
  if (!holes.length) return [face];
  const faces = boolean("cut", face as unknown as Shape3D, holes as unknown as Shape3D[]).faces;
  if (!faces.length || faces.some((x) => !isValidShape(x))) throw new Error("Sketch: could not cut the holes out");
  return faces.map((x) => (dot3(x.normalAt().toTuple() as V3, normal) < 0 ? x.flipOrientation() : x));
}

/** Flat faces on one plane joined into one (where they touch or overlap), facing `normal`. */
export function joinFlatFaces(faces: Face[], normal: V3): Face[] {
  if (faces.length < 2) return faces;
  const joined = boolean("fuse", faces[0] as unknown as Shape3D, faces.slice(1) as unknown as Shape3D[]).simplify().faces;
  if (!joined.length || joined.some((f) => !isValidShape(f))) throw new Error("Sketch: could not join the outlines");
  return joined.map((f) => (dot3(f.normalAt().toTuple() as V3, normal) < 0 ? f.flipOrientation() : f));
}

/** Flat w×d rectangle face centered at `center` on the frame's plane. */
export function makeRectFace(frame: Frame, center: V3, w: number, d: number): Face {
  return orientFace((drawRoundedRectangle(w, d).sketchOnPlane(facePlane(frame, center)) as Sketch).face(), frame);
}

export function makeCircleFace(frame: Frame, center: V3, r: number): Face {
  // One full circle edge (not drawCircle's two half-arcs) → clean 1-edge face.
  return orientFace(makeFace(assembleWire([makeCircle(r, center, frame.z)])), frame);
}

/** Flat regular polygon face; first corner at `angleDeg` (from frame.x toward frame.y). */
export function makePolygonFace(frame: Frame, center: V3, r: number, sides: number, angleDeg: number): Face {
  // drawPolysides puts its first corner at +90°.
  return orientFace((drawPolysides(r, sides).rotate(angleDeg - 90, [0, 0]).sketchOnPlane(facePlane(frame, center)) as Sketch).face(), frame);
}

// ---------------------------------------------------------------- text

export type TextAlign = "left" | "center" | "right";

export interface TextOptions {
  /** Height of a capital letter (H), mm. */
  height: number;
  align: TextAlign;
  /** Line spacing, × the font's own line height. */
  lineSpacing: number;
  /** Extra space between letters, mm (negative: closer). */
  letterSpacing?: number;
  /** A font loaded with loadTextFont (its name: a built-in one's key or a font file); "" / none: Noto Sans. */
  font?: string;
}

/** The fonts that come with YDDD (vendor/fonts): `key` is the name they're loaded under ("" = the default). */
export const BUILT_IN_FONTS: { family: string; style: string; key: string; url: string }[] = [
  { family: "Noto Sans", style: "Regular", key: "", url: notoSans },
  { family: "Noto Sans", style: "Bold", key: "builtin:NotoSans-Bold", url: notoSansBold },
  { family: "Noto Serif", style: "Regular", key: "builtin:NotoSerif-Regular", url: notoSerif },
  { family: "Noto Serif", style: "Bold", key: "builtin:NotoSerif-Bold", url: notoSerifBold },
  { family: "Noto Sans Thai", style: "Regular", key: "builtin:NotoSansThai-Regular", url: notoThai },
  { family: "Noto Sans Thai", style: "Bold", key: "builtin:NotoSansThai-Bold", url: notoThaiBold },
  { family: "Noto Sans Symbols", style: "Regular", key: "builtin:NotoSansSymbols-Regular", url: notoSymbols },
  { family: "Noto Sans Symbols 2", style: "Regular", key: "builtin:NotoSansSymbols2-Regular", url: notoSymbols2 },
  // (script fonts whose letters join up — a name keychain in one piece)
  { family: "Pacifico", style: "Regular", key: "builtin:Pacifico-Regular", url: pacifico },
  { family: "Lobster", style: "Regular", key: "builtin:Lobster-Regular", url: lobster },
];

/**
 * Load a font for Text under `name` — a font file's contents, or a built-in one's key. The built-in fonts
 * (the default, and the fallbacks for letters a font hasn't got) are all loaded first.
 */
export async function loadTextFont(name?: string, data?: Uint8Array): Promise<void> {
  if (!getFont()) await loadFont(notoSans);
  for (const f of BUILT_IN_FONTS) if (f.key && !getFont(f.key)) await loadFont(f.url, f.key);
  if (name && data && !getFont(name)) await loadFont(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer, name);
}

export function textFontReady(name?: string): boolean {
  return !!getFont(name || "default") && BUILT_IN_FONTS.every((f) => !!getFont(f.key || "default"));
}

type OtFont = NonNullable<ReturnType<typeof getFont>>;

/**
 * Split a line into runs, each in one font: the chosen one, or — for letters it hasn't got — the built-in
 * Noto Sans, then Noto Sans Thai (bold ones for a bold font), then Noto Sans Symbols 2 / Symbols (♥ ★ ☺ ♪...). So Thai
 * and symbols show in any font, and Latin in the Thai one.
 */
function fontRuns(line: string, family: string, font: OtFont): { text: string; family: string }[] {
  const os2 = font.tables.os2 as { usWeightClass?: number } | undefined;
  const bold = (os2?.usWeightClass ?? 400) >= 600;
  const fallbacks = [bold ? "builtin:NotoSans-Bold" : "default", bold ? "builtin:NotoSansThai-Bold" : "builtin:NotoSansThai-Regular", "builtin:NotoSansSymbols2-Regular", "builtin:NotoSansSymbols-Regular"];
  const runs: { text: string; family: string }[] = [];
  for (const ch of line) {
    const has = (f: string) => {
      const ft = getFont(f);
      return !!ft && ft.charToGlyph(ch).index > 0;
    };
    const fam = /\s/.test(ch) || has(family) ? family : (fallbacks.find(has) ?? family);
    const last = runs[runs.length - 1];
    if (last && last.family === fam) last.text += ch;
    else runs.push({ text: ch, family: fam });
  }
  return runs;
}

/**
 * Flat faces of `text` (one per letter outline, with its holes: o, A, B...) on the frame's plane. `anchor` is
 * on the first line's baseline — its start (left), middle (center) or end (right); more lines go down frame.y.
 * Empty / spaces only → [].
 */
export function makeTextFaces(frame: Frame, anchor: V3, text: string, o: TextOptions, keepTiny = false): Face[] {
  const family = o.font || "default";
  const font = getFont(family);
  if (!font) throw new Error("the text font isn't loaded yet");
  if (!(o.height > 0)) throw new Error("text height must be > 0");
  const em = font.unitsPerEm;
  // Capital height: the font's own H (not every font states it — older OS/2 tables have no sCapHeight)
  const h = font.charToGlyph("H"), hTop = h.index ? h.getBoundingBox().y2 : 0;
  const cap = hTop > 0 ? hTop : (font.tables.os2 as { sCapHeight?: number } | undefined)?.sCapHeight || em * 0.7;
  // (one size for every run: a fallback font's letters keep their own proportions to its em)
  const size = (o.height * em) / cap;
  const lineH = ((font.ascender - font.descender) / em) * size * (o.lineSpacing || 1);
  const plane = facePlane(frame, anchor);
  const gap = o.letterSpacing || 0;
  const opts = { kerning: true, letterSpacing: gap / size }; // (opentype.js: a fraction of the font size)
  // textBlueprints draws with font.getPath(text, x, y, size) — no options: these are passed in for these calls.
  type GetPath = (t: string, x: number, y: number, s: number, op?: object) => unknown;
  const patched: { getPath: GetPath }[] = [];
  const patch = (f: OtFont) => {
    const own = f as unknown as { getPath: GetPath };
    if (patched.includes(own)) return;
    const proto = own.getPath;
    own.getPath = (t, x, y, s) => proto.call(f, t, x, y, s, opts);
    patched.push(own);
  };
  const faces: Face[] = [];
  try {
    text.split(/\r?\n/).forEach((line, k) => {
      if (!line.trim()) return;
      const runs = fontRuns(line, family, font).map((r) => ({ ...r, w: getFont(r.family)!.getAdvanceWidth(r.text, size, opts) }));
      const w = runs.reduce((a, r) => a + r.w, 0) - gap; // (no gap after the last letter)
      let x = o.align === "center" ? -w / 2 : o.align === "right" ? -w : 0;
      for (const r of runs) {
        if (r.text.trim()) {
          patch(getFont(r.family)!);
          const bp = textBlueprints(r.text, { fontSize: size, fontFamily: r.family }).translate(x, -k * lineH);
          faces.push(...runFaces(textOutlines(r.text, size, r.family).translate(x, -k * lineH), bp, plane, frame).map((f) => (keepTiny ? f : tinyEdgesDropped(f, frame.z))));
        }
        x += r.w;
      }
    });
  } finally {
    for (const own of patched) delete (own as Partial<typeof own>).getPath; // (back to the prototype's)
  }
  return faces;
}

/**
 * Outline pieces shorter than this (mm) left out of a flat face — a text's letters, a face pushed up into a solid —
 * their neighbours meet in its middle instead (the outline moves at most half of it). A font's own tiny pieces
 * (Pacifico's "e": a 0.04 mm straight one) push up into walls far thinner than any rounding: a fillet rolled across one
 * for minutes ("Kritsanee": a fillet of all its edges never finished).
 */
const TINY_EDGE = 0.1;

/**
 * A flat face with its outlines' tiny pieces left out (see TINY_EDGE): each run of pieces end to end under TINY_EDGE in
 * all — a longer run of short ones (a scanned outline's dense straight pieces) stays. Facing along `n`. As it was if
 * none, or no valid face comes of it.
 */
function tinyEdgesDropped(face: Face, n: V3): Face {
  // (by the face itself — a new wrapper of it each time it's looked up: a Push/Pull panel's every preview)
  const known = tinyDropped.get(face.hashCode);
  if (known && known.from.isSame(face)) return known.out;
  const out = tinyEdgesDroppedOnce(face, n);
  tinyDropped.set(face.hashCode, { from: face, out });
  if (tinyDropped.size > 64) tinyDropped.delete(tinyDropped.keys().next().value!);
  return out;
}
const tinyDropped = new Map<number, { from: Face; out: Face }>();

function tinyEdgesDroppedOnce(face: Face, n: V3): Face {
  const lens = new Map(face.edges.map((e) => [e.hashCode, measureLength(e)]));
  if (![...lens.values()].some((l) => l < TINY_EDGE)) return face;
  const made: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (made.push(o as unknown as { delete(): void }), o);
  try {
    const pole = (bs: { Pole(i: number): { X(): number; Y(): number; Z(): number } }, i: number): V3 => {
      const p = keep(bs.Pole(i));
      return [p.X(), p.Y(), p.Z()];
    };
    const wireWithout = (w: Wire): Wire => {
      // (each piece as a B-spline with its ends, then end to end, each running on from the last)
      type Piece = { bs: ReturnType<typeof oc.GeomConvert.CurveToBSplineCurve>; len: number; a: V3; b: V3 };
      const all: Piece[] = w.edges.map((e) => {
        const c = oc.BRep_Tool.Curve(e.wrapped, 0, 0);
        const bs = oc.GeomConvert.CurveToBSplineCurve(keep(new oc.Geom_TrimmedCurve(c.returnValue, c.First, c.Last, true, true)) as never);
        if (bs.IsPeriodic()) bs.SetNotPeriodic();
        return { bs, len: lens.get(e.hashCode) ?? measureLength(e), a: pole(bs, 1), b: pole(bs, bs.NbPoles()) };
      });
      if (!all.some((x) => x.len < TINY_EDGE)) return w;
      const before = all.length;
      const key = (p: V3) => p.map((x) => Math.round(x * 1e4)).join(",");
      const at = new Map<string, Piece[]>();
      for (const x of all) for (const p of [x.a, x.b]) (at.get(key(p)) ?? at.set(key(p), []).get(key(p))!).push(x);
      const chain = [all[0]], used = new Set([all[0]]);
      while (chain.length < all.length) {
        const last = chain[chain.length - 1].b, next = (at.get(key(last)) ?? []).find((x) => !used.has(x));
        if (!next) throw new Error("outline not end to end");
        if (key(next.a) !== key(last)) {
          next.bs.Reverse();
          [next.a, next.b] = [next.b, next.a];
        }
        chain.push(next);
        used.add(next);
      }
      // (a run of tiny pieces: gone, the pieces on either side meeting in its middle — or the one piece left closed there:
      // an "e"'s eye of a curve and a 0.04 mm line)
      for (;;) {
        const m = chain.length;
        let k = chain.findIndex((x) => x.len < TINY_EDGE);
        if (k < 0 || m < 2) break;
        for (let back = 0; back < m && chain[(k + m - 1) % m].len < TINY_EDGE; back++) k = (k + m - 1) % m; // (the run's start)
        let run = 0, total = 0;
        while (run < m && chain[(k + run) % m].len < TINY_EDGE) total += chain[(k + run++) % m].len;
        // (a long run of short pieces — or all of them: kept)
        if (total >= TINY_EDGE || run === m) {
          for (let i = 0; i < run; i++) chain[(k + i) % m].len = Infinity;
          continue;
        }
        const a = chain[k].a, b = chain[(k + run - 1) % m].b, mid = keep(new oc.gp_Pnt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2));
        const prev = chain[(k + m - 1) % m], next = chain[(k + run) % m];
        prev.bs.SetPole(prev.bs.NbPoles(), mid);
        next.bs.SetPole(1, mid);
        for (let i = 0; i < run; i++) chain.splice(k < chain.length ? k : 0, 1);
      }
      if (chain.length === before) return w;
      dropped = true;
      return assembleWire(chain.map(({ bs }) => {
        const mk = keep(new oc.BRepBuilderAPI_MakeEdge(bs as never));
        return cast(mk.Edge()) as Edge;
      }));
    };
    const size = (w: Wire) => w.boundingBox.width * w.boundingBox.height + w.boundingBox.height * w.boundingBox.depth + w.boundingBox.depth * w.boundingBox.width;
    let dropped = false;
    const [outer, ...holes] = [...face.wires].sort((a, b) => size(b) - size(a)).map(wireWithout);
    if (!dropped) return face;
    // (the holes then run whichever way their first piece did: set right by ShapeFix)
    let out = mended(makeFace(outer, holes) as unknown as Shape3D) as unknown as Face;
    if (dot3(out.normalAt().toTuple() as V3, n) < 0) out = out.flipOrientation();
    return isValidShape(out) ? out : face;
  } catch {
    return face;
  } finally {
    for (const o of made) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/** A text as the Text tool made it: its settings, and the plane it was written on (`origin` on the first baseline). */
export interface TextSource extends TextOptions {
  text: string;
  frame: Frame;
}

/** Where a text's letters are now (see textPlacement). */
export interface TextPlacement {
  /** The plane they're on now (origin on the first baseline; x along it, y up the letters). */
  frame: Frame;
  /** How much bigger than they were made. */
  scale: number;
  /** Pushed into solids: how far, along frame.z (negative: the other way); flat letters: null. */
  push: number | null;
  /** Flat letters facing −frame.z (turned over by a mirror). */
  flip: boolean;
}

/**
 * Where the letters of a text are now — moved, turned, scaled evenly, mirrored or pushed into solids (all
 * the same way) since `src` made them: its letters made again, and the move that puts each one's edges on the
 * current ones' (edges keep their order through those). Null if they don't line up: letters deleted, cut,
 * filleted... or the font is missing.
 */
export function textPlacement(src: TextSource, letters: Shape[]): TextPlacement | null {
  if (!letters.length) return null;
  const flat = letters.every(isFaceShape), solid = letters.every((l) => !isFaceShape(l));
  if (!flat && !solid) return null;
  // (letters made before tiny pieces were left out of texts — see TINY_EDGE — line up with ones made keeping them)
  for (const keepTiny of [false, true]) {
    let made: Face[];
    try {
      made = makeTextFaces(src.frame, src.frame.origin, src.text, src, keepTiny);
    } catch {
      return null;
    }
    const got = placedAs(src, letters, made, flat, solid);
    if (got) return got;
  }
  return null;
}

/** Where `letters` are now if they're `made` (the same text made again) moved / scaled / pushed; null if not. */
function placedAs(src: TextSource, letters: Shape[], made: Face[], flat: boolean, solid: boolean): TextPlacement | null {
  if (made.length !== letters.length) return null;
  // Pushed letters: compared with the made ones pushed 1 mm (the fit then finds how far they really went).
  const refs: Shape[] = solid ? made.map((f) => extrudeFace(f, f.hashCode, 1)) : made;
  const P: V3[] = [], Q: V3[] = [];
  const mids = (sh: Shape) => sh.edges.map((e) => e.pointAt(0.5).toTuple() as V3);
  for (let i = 0; i < refs.length; i++) {
    const p = mids(refs[i]), q = mids(letters[i]);
    if (p.length !== q.length) return null;
    P.push(...p);
    Q.push(...q);
  }
  if (flat) {
    // Flat letters lie in one plane: points off it (along the normals, scaled alike) fix the rest of the move.
    const areaOf = (fs: Shape[]) => fs.reduce((a, f) => a + measureArea(f), 0);
    const s = Math.sqrt(areaOf(letters) / areaOf(refs));
    const nNow = norm3((letters[0] as Face).normalAt().toTuple() as V3), n0 = src.frame.z, L = src.height;
    const k = P.length;
    for (let i = 0; i < k; i++) {
      P.push([P[i][0] + n0[0] * L, P[i][1] + n0[1] * L, P[i][2] + n0[2] * L]);
      Q.push([Q[i][0] + nNow[0] * L * s, Q[i][1] + nNow[1] * L * s, Q[i][2] + nNow[2] * L * s]);
    }
  }
  const fit = fitAffine(P, Q);
  if (!fit) return null;
  const { A, t } = fit;
  const map = (p: V3): V3 => [0, 1, 2].map((i) => A[i * 3] * p[0] + A[i * 3 + 1] * p[1] + A[i * 3 + 2] * p[2] + t[i]) as V3;
  const lin = (v: V3): V3 => [0, 1, 2].map((i) => A[i * 3] * v[0] + A[i * 3 + 1] * v[1] + A[i * 3 + 2] * v[2]) as V3;
  const size = Math.max(...[0, 1, 2].map((k) => Math.max(...Q.map((q) => q[k])) - Math.min(...Q.map((q) => q[k]))));
  if (P.some((p, i) => Math.hypot(...map(p).map((x, k) => x - Q[i][k])) > 1e-4 + 1e-5 * size)) return null;
  const ax = lin(src.frame.x), ay = lin(src.frame.y);
  const x = norm3(ax), yRaw = [0, 1, 2].map((k) => ay[k] - dot3(ay, x) * x[k]) as V3, y = norm3(yRaw), z = cross3(x, y);
  const scale = (Math.hypot(...ax) + Math.hypot(...ay)) / 2;
  const frame: Frame = { origin: map(src.frame.origin), x, y, z };
  if (solid) return { frame, scale, push: dot3(lin(src.frame.z), z), flip: false };
  return { frame, scale, push: null, flip: dot3(norm3((letters[0] as Face).normalAt().toTuple() as V3), z) < 0 };
}

/** The affine map q ≈ A·p + t (A row by row) that fits the point pairs best (least squares); null if they're too few / flat. */
function fitAffine(P: V3[], Q: V3[]): { A: number[]; t: V3 } | null {
  const n = P.length;
  if (n < 4) return null;
  const mean = (X: V3[]) => [0, 1, 2].map((k) => X.reduce((a, p) => a + p[k], 0) / n) as V3;
  const pm = mean(P), qm = mean(Q);
  // C = Σ dp·dpᵀ, B = Σ dq·dpᵀ; A = B·C⁻¹
  const C = new Array(9).fill(0), B = new Array(9).fill(0);
  for (let i = 0; i < n; i++) {
    const dp = [0, 1, 2].map((k) => P[i][k] - pm[k]), dq = [0, 1, 2].map((k) => Q[i][k] - qm[k]);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      C[r * 3 + c] += dp[r] * dp[c];
      B[r * 3 + c] += dq[r] * dp[c];
    }
  }
  const det = C[0] * (C[4] * C[8] - C[5] * C[7]) - C[1] * (C[3] * C[8] - C[5] * C[6]) + C[2] * (C[3] * C[7] - C[4] * C[6]);
  const tr = C[0] + C[4] + C[8];
  if (!(Math.abs(det) > 1e-12 * tr * tr * tr)) return null;
  const inv = [
    C[4] * C[8] - C[5] * C[7], C[2] * C[7] - C[1] * C[8], C[1] * C[5] - C[2] * C[4],
    C[5] * C[6] - C[3] * C[8], C[0] * C[8] - C[2] * C[6], C[2] * C[3] - C[0] * C[5],
    C[3] * C[7] - C[4] * C[6], C[1] * C[6] - C[0] * C[7], C[0] * C[4] - C[1] * C[3],
  ].map((v) => v / det);
  const A = [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => B[r * 3] * inv[c] + B[r * 3 + 1] * inv[3 + c] + B[r * 3 + 2] * inv[6 + c]));
  const t = [0, 1, 2].map((r) => qm[r] - (A[r * 3] * pm[0] + A[r * 3 + 1] * pm[1] + A[r * 3 + 2] * pm[2])) as V3;
  return { A, t };
}

/** A text's letters as textPlacement found them: flat (turned over if `flip`), or pushed `push` along frame.z. */
export function textLetters(src: TextSource, push: number | null, flip: boolean): Shape[] {
  const faces = makeTextFaces(src.frame, src.frame.origin, src.text, src).map((f) => (flip ? f.flipOrientation() : f));
  return push === null ? faces : faces.map((f) => extrudeFace(f, f.hashCode, push));
}

/**
 * Extrude one face (of a flat face body or of a solid) into a NEW solid,
 * `distance` along the face normal (negative = opposite side).
 * The source shape is not modified.
 */
export function extrudeFace(shape: Shape, faceId: number, distance: number): Solid {
  let face = findFace(shape, faceId);
  if (!face) throw new Error("face not found");
  // (a flat face object: its outline's tiny pieces left out first — walls no fillet fits on; a solid's own face stays)
  if (isFaceShape(shape) && face.geomType === "PLANE") face = tinyEdgesDropped(face, norm3(face.normalAt().toTuple() as V3));
  if (Math.abs(distance) < 1e-9) throw new Error("distance must not be 0");
  const n = face.geomType === "PLANE" ? norm3(face.normalAt().toTuple() as V3) : normalAtUV(face, 0.5, 0.5);
  const along = (d: number) => new Vector([n[0] * d, n[1] * d, n[2] * d]);
  if (distance > 0) return basicFaceExtrusion(face, along(distance)).simplify();
  // Extrude the other way by moving a copy back first and prisming along the normal,
  // which keeps the solid's orientation (positive volume).
  const moved = face.clone().translate([n[0] * distance, n[1] * distance, n[2] * distance]);
  return basicFaceExtrusion(moved, along(-distance)).simplify();
}

/**
 * A flat face pushed / pulled straight out along its normal, its profile growing / shrinking evenly to `endScale`
 * (1 = as drawn, a plain prism) at the far end, about the face's centre: a circle → a cone with a flat top, a square →
 * a flat-topped pyramid; holes taper with it.
 */
export function extrudeFaceScaled(shape: Shape, faceId: number, distance: number, endScale: number): Solid {
  if (Math.abs(endScale - 1) < 1e-9) return extrudeFace(shape, faceId, distance);
  let face = findFace(shape, faceId);
  if (!face) throw new Error("face not found");
  if (face.geomType !== "PLANE") throw new Error("Scale profile: only a flat face");
  if (!(endScale > 0)) throw new Error("Scale profile must be more than 0%");
  if (Math.abs(distance) < 1e-9) throw new Error("distance must not be 0");
  const n = norm3(face.normalAt().toTuple() as V3);
  if (isFaceShape(shape)) face = tinyEdgesDropped(face, n);
  const c = face.center.toTuple() as V3;
  return twistedSweep(face.clone().outerWire(), face.clone().innerWires(), c, [c[0] + n[0] * distance, c[1] + n[1] * distance, c[2] + n[2] * distance], 0, endScale);
}

// ---------------------------------------------------------------- topology lookup

export function findFace(shape: Shape, faceId: number): Face | undefined {
  return shape.faces.find((f) => f.hashCode === faceId);
}

/** Ids of the edges bounding a face (empty if the face is not found). */
export function faceEdgeIds(shape: Shape, faceId: number): Set<number> {
  const face = findFace(shape, faceId);
  return new Set(face ? face.edges.map((e) => e.hashCode) : []);
}

/**
 * If the face is planar, return a sketch frame on it. The origin is the
 * projection of the world origin so grid snapping stays world-aligned.
 */
export function planarFaceFrame(shape: Shape, faceId: number): Frame | null {
  const face = findFace(shape, faceId);
  if (!face || face.geomType !== "PLANE") return null;
  return frameOnPlane(face.center.toTuple() as V3, face.normalAt(face.center).normalized().toTuple() as V3);
}

/**
 * A sketch frame on the plane touching a curved face — at `near` (a point on the face, e.g. under
 * the cursor) or else its middle — facing out. Anything drawn on it is flat: it touches the face
 * there, it doesn't follow the curve.
 */
export function tangentFaceFrame(shape: Shape, faceId: number, near?: V3): { frame: Frame; at: V3 } | null {
  const face = findFace(shape, faceId);
  if (!face) return null;
  const at = near ?? (pointOnFace(face).toTuple() as V3);
  return { frame: frameOnPlane(at, near ? normalNear(face, near) : normalAtUV(face, 0.5, 0.5)), at };
}

/** A frame on the plane through `c` with normal `z`: x level (world X on top / bottom faces), origin the world origin's projection. */
export function frameOnPlane(c: V3, z: V3): Frame {
  const ref: V3 = Math.abs(z[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  // x = normalize(ref - (ref·z) z)  (for top/bottom faces this is world X)
  const rd = ref[0] * z[0] + ref[1] * z[1] + ref[2] * z[2];
  let x: V3 = [ref[0] - rd * z[0], ref[1] - rd * z[1], ref[2] - rd * z[2]];
  const xl = Math.hypot(...x);
  x = [x[0] / xl, x[1] / xl, x[2] / xl];
  const y: V3 = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  const dist = c[0] * z[0] + c[1] * z[1] + c[2] * z[2];
  return { origin: [z[0] * dist, z[1] * dist, z[2] * dist], x, y, z };
}

/** Centre point and (outward) normal of a face, e.g. as a drag axis for push/pull. */
export function faceAxis(shape: Shape, faceId: number): { center: V3; normal: V3 } | null {
  const face = findFace(shape, faceId);
  if (!face) return null;
  const p = pointOnFace(face);
  return { center: p.toTuple() as V3, normal: face.geomType === "PLANE" ? norm3(face.normalAt().toTuple() as V3) : normalAtUV(face, 0.5, 0.5) };
}

/**
 * How far a flat face of a solid can be pushed in until it meets the solid's flat face straight behind it (facing the
 * other way, under a point of the face: e.g. a face divided by a guide on both sides) — pushed that far, the part between
 * them is gone. null: none behind it (or not flat).
 */
export function throughDepth(shape: Shape, faceId: number): number | null {
  const face = findFace(shape, faceId);
  if (!face || face.geomType !== "PLANE") return null;
  const [lo, hi] = shape.boundingBox.bounds;
  const tol = Math.max(1e-5, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 1e-6);
  const p = pointOnFace(face).toTuple() as V3, n = norm3(face.normalAt().toTuple() as V3);
  let best: number | null = null;
  for (const g of shape.faces) {
    if (g.geomType !== "PLANE" || dot3(norm3(g.normalAt().toTuple() as V3), n) > -1 + 1e-9) continue;
    const k = dot3(sub3(p, g.center.toTuple() as V3), n);
    if (k <= tol || (best !== null && k >= best)) continue;
    if (distToFace(g, [p[0] - n[0] * k, p[1] - n[1] * k, p[2] - n[2] * k]) < tol * 10) best = k;
  }
  return best;
}

/** Whether flat face `flat` lies on a flat face of `solid`: in its plane and touching it (e.g. a window drawn on a wall). */
export function liesOnSolid(flat: Shape, solid: Shape): boolean {
  const f = flat.faces[0];
  if (!f || f.geomType !== "PLANE") return false;
  const c = f.center.toTuple() as V3, n = norm3(f.normalAt().toTuple() as V3);
  return solid.faces.some((g) => {
    if (g.geomType !== "PLANE") return false;
    const m = norm3(g.normalAt().toTuple() as V3), gc = g.center.toTuple() as V3;
    if (Math.abs(n[0] * m[0] + n[1] * m[1] + n[2] * m[2]) < 1 - 1e-6) return false;
    if (Math.abs((c[0] - gc[0]) * n[0] + (c[1] - gc[1]) * n[1] + (c[2] - gc[2]) * n[2]) > 1e-4) return false;
    return measureDistanceBetween(f, g) < 1e-4;
  });
}

/**
 * Punch (Shift+P): flat faces lying on flat faces of `solid` (see liesOnSolid) cut straight in until each comes out the
 * other side of the wall it is on — however that side is shaped (curved, sloped) — and no further: a hollow box's far
 * wall stays. A long cutter both ways through the face, what of the solid it holds kept only where it touches the face.
 */
export function punchHoles(solid: Solid, flats: Shape[]): Solid {
  const [lo, hi] = roughBounds(solid);
  const len = 2 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) + 10;
  const cuts: Solid[] = [];
  for (const flat of flats) {
    const faceId = flat.faces[0].hashCode;
    for (const d of [-len, len]) {
      const inside = booleanOp("intersect", solid, [extrudeFace(flat, faceId, d)]);
      if (inside.faces.length) cuts.push(...solidPieces(inside).filter((p) => liesOnSolid(flat, p)));
    }
  }
  if (!cuts.length) throw new Error("Punch: nothing of the solid behind these faces to cut");
  return booleanOp("subtract", solid, cuts);
}

/** The point of edge `edgeId` of `shape` nearest `p` (exact B-rep curve), or null. */
/**
 * Where the line through `origin` along world axis k (0 = X, 1 = Y, 2 = Z) meets an edge: the
 * point on the edge nearest that line, or null if the line passes it by (more than 1e-6 mm).
 */
export function axisCrossEdge(shape: Shape, edgeId: number, origin: V3, k: number): V3 | null {
  const edge = shape.edges.find((e) => e.hashCode === edgeId);
  if (!edge) return null;
  const a: V3 = [...origin], b: V3 = [...origin];
  a[k] -= 1e5;
  b[k] += 1e5;
  const line = makeLine(a, b);
  const d = new oc.BRepExtrema_DistShapeShape(line.wrapped, edge.wrapped);
  try {
    if (!d.IsDone() || d.NbSolution() < 1 || d.Value() > 1e-6) return null;
    const q = d.PointOnShape2(1);
    const out: V3 = [q.X(), q.Y(), q.Z()];
    q.delete();
    return out;
  } catch {
    return null;
  } finally {
    d.delete();
    line.delete();
  }
}

export function nearestOnEdge(shape: Shape | Wire, edgeId: number, p: V3): V3 | null {
  const edge = shape.edges.find((e) => e.hashCode === edgeId);
  if (!edge) return null;
  const v = makeVertex(p);
  const d = new oc.BRepExtrema_DistShapeShape(v.wrapped, edge.wrapped);
  try {
    if (!d.IsDone() || d.NbSolution() < 1) return null;
    const q = d.PointOnShape2(1);
    const out: V3 = [q.X(), q.Y(), q.Z()];
    q.delete();
    return out;
  } catch {
    return null;
  } finally {
    d.delete();
    v.delete();
  }
}

/**
 * The cone of a CONE face, placed where the face is. Not `BRepAdaptor_Surface.Cone()`: gp_Cone isn't
 * in this wasm build — the face's Geom_ConicalSurface (under any trimming) has the same Position /
 * RefRadius / SemiAngle.
 */
function coneOf(face: Face): { Position(): any; RefRadius(): number; SemiAngle(): number; delete(): void } {
  let s = oc.BRep_Tool.Surface(face.wrapped); // (with the face's location applied)
  while (typeof s.SemiAngle !== "function" && typeof s.BasisSurface === "function") {
    const basis = s.BasisSurface();
    s.delete();
    s = basis;
  }
  if (typeof s.SemiAngle !== "function") {
    s.delete();
    throw new Error("not a cone");
  }
  return s;
}

/**
 * A middle point of a face, on the face: its centre if flat; for a curved face the middle of its
 * (u, v) range — its centre of mass can be off the surface, even on the axis of a cylinder,
 * where the normal is undefined.
 */
function pointOnFace(face: Face): Vector {
  return face.geomType === "PLANE" ? face.center : face.pointOnSurface(0.5, 0.5);
}

/** Unit normal of a face (facing the way the face does) at surface parameters (u, v). */
function normalAtParams(face: Face, u: number, v: number): V3 {
  const g = new oc.BRepGProp_Face(face.wrapped, false), p = new oc.gp_Pnt(), n = new oc.gp_Vec();
  try {
    g.Normal(u, v, p, n);
    return norm3([n.X(), n.Y(), n.Z()]);
  } finally {
    g.delete();
    p.delete();
    n.delete();
  }
}

/** Unit normal of a face at (s, t), each 0..1 across its parameter range — no point projection involved. */
export function normalAtUV(face: Face, s: number, t: number): V3 {
  const ad = new oc.BRepAdaptor_Surface(face.wrapped, true);
  try {
    const u0 = ad.FirstUParameter(), u1 = ad.LastUParameter(), v0 = ad.FirstVParameter(), v1 = ad.LastVParameter();
    return normalAtParams(face, u0 + (u1 - u0) * s, v0 + (v1 - v0) * t);
  } finally {
    ad.delete();
  }
}

/**
 * Unit normal of a face at the point of it nearest `p`. Instead of replicad's normalAt(p): that
 * projects `p` with OpenCascade's point-on-surface search, which reads out of bounds on a
 * linear-extrusion surface and can crash the whole renderer. So a flat face uses its one normal,
 * an extrusion is searched on its exact B-spline (same parameters), anything else as usual.
 */
function normalNear(face: Face, p: V3): V3 {
  if (face.geomType === "PLANE") return norm3(face.normalAt().toTuple() as V3);
  if (face.geomType !== "EXTRUSION_SURFACE") return norm3(face.normalAt(p).toTuple() as V3);
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const bs = extrudedSurface(face, keep);
    if (bs) {
      const pr = keep(new oc.GeomAPI_ProjectPointOnSurf(keep(new oc.gp_Pnt(...p)), bs as never));
      if (pr.IsDone() && pr.NbPoints() > 0) {
        const { U, V } = pr.LowerDistanceParameters(0, 0);
        return normalAtParams(face, U, V);
      }
    }
    // Not a B-spline sweep: the nearest of a grid of parameter samples.
    let best = { d: Infinity, s: 0.5, t: 0.5 };
    for (let i = 0; i <= 16; i++) for (let j = 0; j <= 16; j++) {
      const q = face.pointOnSurface(i / 16, j / 16).toTuple() as V3, d = Math.hypot(...sub3(q, p));
      if (d < best.d) best = { d, s: i / 16, t: j / 16 };
    }
    return normalAtUV(face, best.s, best.t);
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

// ---------------------------------------------------------------- modeling ops

/**
 * Edges of a solid running in one direction: "vertical" = straight edges along Z;
 * "horizontal" = edges lying at one height (straight or curved, e.g. a rounded rim).
 */
export function edgesAlong(shape: Shape, which: "vertical" | "horizontal"): Set<number> {
  const out = new Set<number>();
  const [lo, hi] = shape.boundingBox.bounds;
  const tol = 1e-6 * Math.max(1, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
  for (const e of shape.edges) {
    const a = e.startPoint.toTuple(), b = e.endPoint.toTuple();
    if (which === "vertical") {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      if (len > tol && Math.abs(b[2] - a[2]) / len > 1 - 1e-9 && isStraightEdge(e)) out.add(e.hashCode);
    } else if ([0.25, 0.5, 0.75, 1].every((t) => Math.abs(e.pointAt(t).toTuple()[2] - a[2]) < tol)) {
      out.add(e.hashCode);
    }
  }
  return out;
}

/** Fillet the given edges, or (null) every real edge — seams are never filleted. */
export function filletEdges(shape: Solid, edgeIds: Set<number> | null, radius: number): Solid {
  const seams = seamEdgeIds(shape);
  return shape.fillet((e) => (!seams.has(e.hashCode) && (!edgeIds || edgeIds.has(e.hashCode)) ? radius : null));
}

/** A fillet / chamfer that could only round some of the edges asked for (see roundSome). */
export interface RoundResult {
  shape: Solid;
  /** Edges (ids on the input) left sharp: they can't be done at this size. Empty: all done. */
  skipped: number[];
  /** Asked for, all told. */
  asked: number;
  /** When not all could be done: about the largest size that does them all (null: none found in time / not tried). */
  largest: number | null;
  /**
   * The shallowest crease asked for: of each edge the largest angle between its two faces' normals along it, in
   * degrees — the smallest of those (null: over CREASE_EDGES edges, or one not between two faces). A round on a shallow
   * crease is a thin strip: the panel says so.
   */
  crease: number | null;
}

/** roundSome's creases looked at for this many edges at most (each: 5 points' normals). */
const CREASE_EDGES = 12;
/** An edge whose faces' normals are closer than this all along it already meets smoothly (a round's border, a tangent join): nothing to round. */
const SMOOTH_DEG = 0.5;

/** The largest angle between edge `e`'s two faces' normals at 5 points along it (degrees); null: not between two faces (a seam). */
function creaseDeg(shape: Shape, e: Edge): number | null {
  const fs = edgeFaceIds(shape, e.hashCode);
  if (fs.length !== 2) return null;
  const [a, b] = fs.map((id) => findFace(shape, id)!);
  let max = 0;
  for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    const p = e.pointAt(t).toTuple() as V3;
    max = Math.max(max, (Math.acos(Math.min(1, Math.max(-1, dot3(normalNear(a, p), normalNear(b, p))))) * 180) / Math.PI);
  }
  return max;
}

/** Rounding loop by loop (roundSome) may take this many times its budget, if the loops done so far say it'll all fit. */
const LOOPS_BUDGET = 4;

/** The smallest size roundSome's search for the largest that works tries (mm): far below what a printer makes, and
 * OpenCascade may never finish a fillet much smaller (a curved edge's blend walked in tiny steps). */
const ROUND_MIN = 0.05;

/**
 * Fillet (or chamfer) `edgeIds` (null: every real edge) at `size` — and when OpenCascade can't do them all, the most
 * it can: the edges halved again and again, what works in each half put together (each try a real fillet, kept only
 * if the solid comes out valid). Then, time allowing, the largest size that does them all (halving the size range).
 * Edges in separate loops (top and bottom rims) go a loop at a time first. Throws only if none of them can be done.
 * `budgetMs` caps the tries (a fillet round a gear takes ~1 s).
 */
export function roundSome(kind: "fillet" | "chamfer", shape: Solid, edgeIds: Set<number> | null, size: number, budgetMs = 2500): RoundResult {
  const seams = seamEdgeIds(shape);
  const ids = shape.edges.map((e) => e.hashCode).filter((id) => !seams.has(id) && (!edgeIds || edgeIds.has(id)));
  // (only seams asked for — dropped above: the search below would halve an empty list for good)
  if (!ids.length) throw new Error(`nothing to ${kind === "fillet" ? "round" : "chamfer"}: a round face's seam isn't an edge between two faces`);
  // (each edge's crease, a few edges only: all already smooth — refused; the shallowest for the panel's note)
  const byHash = new Map(shape.edges.map((e) => [e.hashCode, e]));
  const creases = ids.length <= CREASE_EDGES ? ids.map((id) => creaseDeg(shape, byHash.get(id)!)) : null;
  if (creases?.every((c) => c !== null && c < SMOOTH_DEG)) throw new Error(`nothing to ${kind === "fillet" ? "round" : "chamfer"}: the faces already meet smoothly along ${ids.length > 1 ? "these edges" : "this edge"} (a round's border, or a tangent join)`);
  const crease = creases?.every((c) => c !== null) ? Math.min(...(creases as number[])) : null;
  const attemptOn = (on: Solid, set: Set<number>, r: number): Solid | null => {
    try {
      const out = kind === "fillet" ? filletEdges(on, set, r) : chamferEdges(on, set, r);
      return isValidShape(out) && solidVolume(out) > 1e-9 ? out : null;
    } catch {
      return null;
    }
  };
  const attempt = (set: Set<number>, r: number) => attemptOn(shape, set, r);
  const start = performance.now();
  // Edges in separate loops (a keychain plate's top and bottom rims: OpenCascade won't round both in one go, but will one
  // after the other) — a loop at a time, its edges found again on the shape so far by their middle points
  const loops = edgeLoops(shape, ids);
  if (loops.length > 1) {
    const mid = (e: Edge) => e.pointAt(0.5).toTuple() as V3, byId = new Map(shape.edges.map((e) => [e.hashCode, e]));
    let cur: Solid | null = shape;
    for (const [k, loop] of loops.entries()) {
      // (not all of them in time — the loops done so far took (k of them) — then not this way: a text's letters' many rims)
      if (k && ((performance.now() - start) / k) * loops.length > LOOPS_BUDGET * budgetMs) {
        cur = null;
        break;
      }
      const want = loop.map((id) => mid(byId.get(id)!));
      const set: Set<number> = new Set(cur.edges.filter((e) => want.some((w) => Math.hypot(...sub3(mid(e), w)) < 1e-4)).map((e) => e.hashCode));
      cur = set.size === loop.length ? attemptOn(cur, set, size) : null;
      if (!cur) break;
    }
    if (cur) return { shape: cur, skipped: [], asked: ids.length, largest: null, crease };
  }
  const whole = attempt(new Set(ids), size);
  if (whole) return { shape: whole, skipped: [], asked: ids.length, largest: null, crease };
  // How many more tries fit in the budget, at what the first one took (a failed fillet round a gear's 170 edges:
  // ~2 s — then hardly any: an answer soon rather than a long freeze)
  const each = Math.max(20, performance.now() - start);
  let tries = Math.floor((budgetMs - each) / each);
  // (some kept for the largest size that does them all: up to 7, a third at most)
  let keep = Math.min(7, Math.floor(tries / 3));
  const late = () => tries <= keep || performance.now() - start > budgetMs;
  const tried = (set: Set<number>, r: number) => (tries--, attempt(set, r));
  // The most edges that work together: each half's, then both halves' together if that works too
  const best = (list: number[]): { set: number[]; shape: Solid | null } => {
    if (late()) return { set: [], shape: null };
    if (list.length === 1) {
      const one = tried(new Set(list), size);
      return one ? { set: list, shape: one } : { set: [], shape: null };
    }
    const mid = list.length >> 1;
    const a = best(list.slice(0, mid)), b = best(list.slice(mid));
    if (!a.set.length || !b.set.length) return a.set.length >= b.set.length ? a : b;
    const both = [...a.set, ...b.set], joint = late() ? null : tried(new Set(both), size);
    return joint ? { set: both, shape: joint } : a.set.length >= b.set.length ? a : b;
  };
  const got = best(ids);
  // The largest size that does them all: halve the range (7 tries: within 1/128 of the size asked)
  let largest: number | null = null;
  keep = 0;
  let lo = 0, hi = size;
  for (let k = 0; k < 7 && !late(); k++) {
    const mid = (lo + hi) / 2;
    // (none below ROUND_MIN: OpenCascade can stay in a tiny fillet for good — test26's crossing cylinders at 1/64 mm)
    if (mid < ROUND_MIN) break;
    if (tried(new Set(ids), mid)) [lo, largest] = [mid, mid];
    else hi = mid;
  }
  if (!got.shape) {
    const what = kind === "fillet" ? "round" : "chamfer";
    throw new Error(`can't ${what} ${ids.length > 1 ? "these edges" : "this edge"} at ${+size.toFixed(3)} mm${largest ? ` — the largest that works is about ${floorNice(largest)} mm` : " — try a smaller size"}`);
  }
  const done = new Set(got.set);
  return { shape: got.shape, skipped: ids.filter((id) => !done.has(id)), asked: ids.length, largest: largest && floorNice(largest), crease };
}

/** The edges in groups that meet end to end (ids on `shape`): a rim, a loop round a hole. */
function edgeLoops(shape: Shape, ids: number[]): number[][] {
  const want = new Set(ids), key = (p: V3) => p.map((x) => Math.round(x * 1e4)).join(",");
  const at = new Map<string, number[]>(), ends = new Map<number, string[]>();
  for (const e of shape.edges) {
    if (!want.has(e.hashCode)) continue;
    const ks = [key(e.startPoint.toTuple() as V3), key(e.endPoint.toTuple() as V3)];
    ends.set(e.hashCode, ks);
    for (const k of ks) (at.get(k) ?? at.set(k, []).get(k)!).push(e.hashCode);
  }
  const seen = new Set<number>(), out: number[][] = [];
  for (const id of ends.keys()) {
    if (seen.has(id)) continue;
    const group = [id];
    seen.add(id);
    for (let i = 0; i < group.length; i++)
      for (const k of ends.get(group[i])!) for (const n of at.get(k)!) if (!seen.has(n)) (seen.add(n), group.push(n));
    out.push(group);
  }
  return out;
}

/** A size rounded down to a tidy step (2 significant figures): 2.734 → 2.7, 0.4689 → 0.46. */
function floorNice(v: number): number {
  const step = 10 ** (Math.floor(Math.log10(v)) - 1);
  return +(Math.floor(v / step) * step).toFixed(6);
}

/**
 * Drag axis for Fillet / Chamfer: from the middle of an edge (the given ones, or the highest real
 * edge of the solid), across an adjacent face — flat and most upward-facing first — away from the
 * edge. The handle at distance r then sits where a fillet of radius r (or chamfer r) meets that face.
 */
export function filletDragAxis(shape: Shape, edgeIds: Set<number> | null): { origin: V3; dir: V3 } | null {
  const seams = seamEdgeIds(shape);
  const edges = shape.edges.filter((e) => !seams.has(e.hashCode) && (!edgeIds || edgeIds.has(e.hashCode)));
  if (!edgeIds) edges.sort((a, b) => b.pointAt(0.5).z - a.pointAt(0.5).z);
  const edge = edges[0];
  if (!edge) return null;
  const P = edge.pointAt(0.5).toTuple() as V3, T = norm3(edge.tangentAt(0.5).toTuple() as V3);
  const faces = shape.faces.filter((f) => f.edges.some((e) => e.hashCode === edge.hashCode));
  const rank = (f: Face) => (f.geomType === "PLANE" ? 2 : 0) + normalNear(f, P)[2];
  faces.sort((a, b) => rank(b) - rank(a));
  const [lo, hi] = shape.boundingBox.bounds;
  const eps = 1e-3 * Math.max(1, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
  for (const face of faces) {
    const d = cross3(T, normalNear(face, P));
    if (Math.hypot(...d) < 1e-9) continue;
    const dir = norm3(d);
    // Into the face: the side where a point just off the edge is still on it.
    const probe = makeVertex(add3(P, [dir[0] * eps, dir[1] * eps, dir[2] * eps]));
    const into = measureDistanceBetween(face, probe) < eps / 10;
    return { origin: P, dir: into ? dir : [-dir[0], -dir[1], -dir[2]] };
  }
  return null;
}

/** Chamfer the given edges, or (null) every real edge — seams are never chamfered. */
export function chamferEdges(shape: Solid, edgeIds: Set<number> | null, distance: number): Solid {
  const seams = seamEdgeIds(shape);
  return shape.chamfer((e) => (!seams.has(e.hashCode) && (!edgeIds || edgeIds.has(e.hashCode)) ? distance : null));
}

/**
 * Curved faces that blend smoothly into `face` (fillets around its rim), found
 * across tangent edges. Push/Pull moves them with the face so a filleted corner
 * stays rounded instead of leaving a step. Faces whose normal runs across `n`
 * (side walls, fillets along the push direction) or away from it are not taken.
 */
function tangentChain(shape: Solid, face: Face, n: V3): Face[] {
  const faces = shape.faces;
  const seen = new Set([face.hashCode]);
  const chain: Face[] = [];
  const queue = [face];
  while (queue.length) {
    const f = queue.shift()!;
    for (const e of f.edges) {
      for (const g of faces) {
        if (seen.has(g.hashCode) || g.geomType === "PLANE") continue;
        if (!g.edges.some((x) => x.isSame(e))) continue;
        try {
          // UV-centre normal: `center` of a revolved face lies on its axis, off the surface.
          if (dot3(g.normalAt().normalized().toTuple() as V3, n) < 0.01) continue;
          const p = e.pointAt(0.5);
          const q = p.toTuple() as V3;
          if (dot3(normalNear(f, q), normalNear(g, q)) < 0.999) continue;
        } catch {
          continue;
        }
        seen.add(g.hashCode);
        chain.push(g);
        queue.push(g);
      }
    }
  }
  return chain;
}

/**
 * Fuse (pull) or cut (push) prisms of `faces` swept by `distance` along `n`.
 * `radial` faces that are cylinders sweep along their own normals instead (a fillet stays round).
 */
function sweepFaces(shape: Solid, faces: { face: Face; n: V3; radial?: boolean }[], distance: number): Solid {
  let result: Shape3D = shape;
  const tools = [
    ...faces.map(({ face, n, radial }) =>
      (radial && (cylinderSweep(face, distance) || wallSweep(face, distance))) ||
      basicFaceExtrusion(face, new Vector([n[0] * distance, n[1] * distance, n[2] * distance]))),
    ...cornerFills(faces, distance),
  ];
  const kind = distance > 0 ? "fuse" : "cut";
  // All blocks in one boolean (much faster than one by one); one by one if that fails.
  if (tools.length > 1) {
    try {
      const r = boolean(kind, shape, tools);
      if (isValidShape(r as Shape)) return r.simplify();
    } catch {
      // fall back below
    }
  }
  for (const tool of tools) result = boolean(kind, result, tool);
  result = result.simplify();
  // OpenCascade gives up on some booleans by returning nothing: never pass that on as a solid.
  if (!result.faces.length) throw new Error("Push/Pull: the geometry kernel could not compute this — try a smaller distance");
  return result;
}

/** Whether a face runs straight along `n` (square to it all over: a box's side, a pocket's wall, a letter's sides). */
function wallAlong(f: Face, n: V3): boolean {
  return f.geomType === "PLANE"
    ? Math.abs(dot3(norm3(f.normalAt().toTuple() as V3), n)) < 1e-9
    : [0, 0.5, 1].every((u) => [0, 0.5, 1].every((v) => Math.abs(dot3(normalAtUV(f, u, v), n)) < 1e-7));
}

/**
 * Push/pull as a stretch, without sweeping the faces: where everything beyond a plane just inside
 * the moved faces is those faces plus walls running straight along `n`, cut the solid there, shift
 * the outer piece by `distance` and (pulling) fill the gap with the cut section extruded. The
 * pieces only meet on flat faces, so joining them is quick — sweeping blocks that start exactly
 * on B-spline faces (stretched fillets) makes OpenCascade's boolean take seconds. Null if the
 * solid isn't like that there (then the caller sweeps the faces as usual).
 */
function stretchPushPull(shape: Solid, moved: Face[], n: V3, distance: number): Solid | null {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const h = (p: { x: number; y: number; z: number }) => p.x * n[0] + p.y * n[1] + p.z * n[2];
    const heights = (f: Face) => [
      ...f.edges.flatMap((e) => [0, 0.25, 0.5, 0.75, 1].map((t) => h(e.pointAt(t)))),
      ...[0, 0.5, 1].flatMap((u) => [0, 0.5, 1].map((v) => h(f.pointOnSurface(u, v)))),
    ];
    const capLow = Math.min(...moved.flatMap(heights));
    const solidLow = Math.min(...shape.edges.flatMap((e) => [h(e.startPoint), h(e.endPoint)]));
    const depth = capLow - solidLow;
    if (!(depth > 1e-6)) return null;
    // Cut just inside the moved faces (pushing: also |distance| further in — that slab goes).
    const top = capLow - Math.min(0.1 * depth, 1);
    const bottom = distance < 0 ? top + distance : top;
    if (bottom <= solidLow + 1e-6) return null;
    // Plane size from the edge ends (a bounding box of B-spline faces is slow to compute).
    const ends = shape.edges.flatMap((e) => [e.startPoint.toTuple() as V3, e.endPoint.toTuple() as V3]);
    const lo = [0, 1, 2].map((k) => Math.min(...ends.map((p) => p[k]))), hi = [0, 1, 2].map((k) => Math.max(...ends.map((p) => p[k])));
    const R = 2 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) + 10;
    const c: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const tol = 1e-6 * Math.max(1, R);
    const straight = (f: Face) => wallAlong(f, n);
    // Beyond the cut, every other face must be a straight wall (else the outer piece below isn't just the moved faces
    // and walls): told before the split, which takes a while on free-form faces — e.g. the floor of a letter cut into
    // a gear's top, the top beside it (~0.4 s saved).
    if (shape.faces.some((f) => !moved.some((m) => m.isSame(f)) && Math.max(...heights(f)) > top + tol && !straight(f))) return null;
    const planeAt = (k: number) => {
      const o = add3(c, [n[0] * (k - dot3(c, n)), n[1] * (k - dot3(c, n)), n[2] * (k - dot3(c, n))]);
      const pln = keep(new oc.gp_Pln(keep(new oc.gp_Pnt(...o)), keep(new oc.gp_Dir(...n))));
      return keep(new oc.BRepBuilderAPI_MakeFace(pln, -R, R, -R, R)).Face();
    };
    const split = keep(new oc.BRepAlgoAPI_Splitter());
    const args = keep(new oc.NCollection_List_TopoDS_Shape()), tools = keep(new oc.NCollection_List_TopoDS_Shape());
    args.Append(shape.wrapped);
    tools.Append(planeAt(top));
    if (bottom < top) tools.Append(planeAt(bottom));
    split.SetArguments(args);
    split.SetTools(tools);
    split.SetNonDestructive(true);
    split.Build(keep(new oc.Message_ProgressRange()));
    if (split.HasErrors()) return null;
    const pieces = [...iterTopo(split.Shape(), "solid")].map((x) => withoutInternalFaces(cast(x) as Solid));
    // Which side of the cuts a piece is: the middle of its edge ends' heights.
    const mid = (p: Solid) => { const hs = p.edges.flatMap((e) => [h(e.startPoint), h(e.endPoint)]); return (Math.min(...hs) + Math.max(...hs)) / 2; };
    const outer = pieces.filter((p) => mid(p) > top), inner = pieces.filter((p) => mid(p) < bottom), slab = pieces.filter((p) => mid(p) > bottom && mid(p) < top);
    if (outer.length !== 1 || !inner.length) return null;
    const flatAt = (f: Face, k: number) => f.geomType === "PLANE" && heights(f).every((x) => Math.abs(x - k) < tol);
    // A moved face lies wholly beyond the cut, so the split leaves it as it was (the same face).
    const matches = (f: Face) => moved.findIndex((m) => m.isSame(f));
    // The outer piece: the moved faces, walls straight along n, and the cut — nothing else moves.
    const found = new Set<number>();
    for (const f of outer[0].faces) {
      if (straight(f) || flatAt(f, top)) continue;
      const i = matches(f);
      if (i < 0) return null;
      found.add(i);
    }
    if (found.size !== moved.length) return null;
    // Pushing: the slab removed must be straight walls only, or the stretch is not the push/pull.
    if (slab.some((p) => !p.faces.every((f) => flatAt(f, top) || flatAt(f, bottom) || straight(f)))) return null;
    const shift: V3 = [n[0] * distance, n[1] * distance, n[2] * distance];
    const parts: Shape3D[] = [...inner.slice(1), translateShape(outer[0], shift)];
    if (distance > 0) for (const f of outer[0].faces.filter((g) => flatAt(g, top))) parts.push(basicFaceExtrusion(f, new Vector(shift)));
    const good = (s: Shape3D) => isValidShape(s) && [...iterTopo(s.wrapped, "solid")].length === 1;
    // Walls cut at the stretch and not made whole again by simplify (free-form ones): merged — only the faces
    // meeting at the cut lines are compared (all neighbours: 142 pairs, 1.4 s on a 90-face lettered plate; ~0.1 s)
    const seams = [top, top + distance];
    const atSeam = (e: Edge) => [0, 0.5, 1].every((t) => { const k = h(e.pointAt(t)); return seams.some((s) => Math.abs(k - s) < tol); });
    const done = (s: Solid) => (s.faces.length > shape.faces.length ? mergeCoincidentFaces(s, atSeam) : s);
    // The pieces only touch on their cut faces, which lie exactly on each other: full glue first (pulling a lettered
    // plate's top: 0.26 s, against 2.1 s with shift glue); checked once, after simplify.
    for (const glue of ["full", "shift"] as const) {
      try {
        // Glue edits its arguments in place, and the split pieces share faces with `shape`: copies.
        const out = booleanOnce("fuse", deepCopy(inner[0]), parts.map(deepCopy), glue).simplify();
        if (good(out)) return done(out as Solid);
      } catch {
        // the next glue / without glue below
      }
    }
    const out = booleanOnce("fuse", inner[0], parts, "off").simplify();
    return good(out) ? done(out as Solid) : null;
  } catch {
    return null;
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/**
 * A curved wall: a face swept straight along an axis `Z` (all its normals square to it). Its
 * section is measured in the frame (X, Y, Z): `edge` is the end edge at height z0 (along Z), the
 * wall runs to z1, and that edge lies on the ellipse with centre (cx, cy), axis angle th and
 * semi-axes a, b (in X, Y coordinates).
 */
type WallSection = { edge: Face["edges"][number]; X: V3; Y: V3; Z: V3; z0: number; z1: number; cx: number; cy: number; th: number; a: number; b: number };

/**
 * The section of a curved wall whose end edge is an ellipse arc (or a whole ellipse) — e.g. a
 * stretched circle or cylinder, standing or tilted any way. `axis`: the wall's direction if known
 * (to measure a neighbouring piece in the same frame). Null for any other face.
 */
function wallSection(face: Face, axis?: V3): WallSection | null {
  if (face.geomType === "PLANE") return null;
  try {
    const ns: V3[] = [];
    for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) ns.push(normalAtUV(face, i / 4, j / 4));
    // The wall's axis: square to two normals that differ most (the normals of a wall turn about it).
    let Z = axis;
    if (!Z) {
      const c = ns.map((n) => cross3(ns[0], n)).reduce((best, v) => (Math.hypot(...v) > Math.hypot(...best) ? v : best));
      const len = Math.hypot(...c);
      if (len < 1e-3) return null; // (nearly) flat
      Z = [c[0] / len, c[1] / len, c[2] / len];
      // Same frame for the same axis either way round, and +Z for an upright wall.
      if (Z[2] < -1e-9 || (Math.abs(Z[2]) <= 1e-9 && (Z[1] < -1e-9 || (Math.abs(Z[1]) <= 1e-9 && Z[0] < 0)))) Z = [-Z[0], -Z[1], -Z[2]];
    }
    if (ns.some((n) => Math.abs(dot3(n, Z!)) > 1e-6)) return null;
    const ref: V3 = Math.abs(Z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const x0 = cross3(ref, Z), xl = Math.hypot(...x0);
    const X: V3 = Math.abs(Z[2]) > 1 - 1e-12 ? [1, 0, 0] : [x0[0] / xl, x0[1] / xl, x0[2] / xl];
    const Y = cross3(Z, X);
    const loc = (p: { x: number; y: number; z: number }): V3 => { const v: V3 = [p.x, p.y, p.z]; return [dot3(v, X), dot3(v, Y), dot3(v, Z!)]; };
    // Exact heights from the edge ends (the bounding box is padded a little).
    const zs = face.edges.flatMap((e) => [loc(e.startPoint)[2], loc(e.endPoint)[2]]);
    const z0 = Math.min(...zs), z1 = Math.max(...zs);
    if (z1 - z0 < 1e-6) return null;
    const bottom = face.edges.filter((e) => !oc.BRep_Tool.Degenerated(e.wrapped) && [0, 0.25, 0.5, 0.75, 1].every((t) => Math.abs(loc(e.pointAt(t))[2] - z0) < 1e-7));
    if (bottom.length !== 1) return null;
    const edge = bottom[0];
    // Fit a conic A x² + B xy + C y² + D x + E y + F = 0 (A + C = 1, fine for an ellipse) to the section.
    const pts = Array.from({ length: 17 }, (_, i) => loc(edge.pointAt(i / 16)));
    const rows = pts.map(([x, y]) => [y * y - x * x, x * y, x, y, 1, -x * x]);
    const M = [0, 1, 2, 3, 4].map((r) => [0, 1, 2, 3, 4, 5].map((c) => rows.reduce((sum, row) => sum + row[r] * row[c], 0)));
    for (let c = 0; c < 5; c++) {
      const piv = M.slice(c).reduce((best, row, k) => (Math.abs(row[c]) > Math.abs(M[best][c]) ? c + k : best), c);
      [M[c], M[piv]] = [M[piv], M[c]];
      if (Math.abs(M[c][c]) < 1e-300) return null;
      for (let r = 0; r < 5; r++) if (r !== c) { const k = M[r][c] / M[c][c]; for (let q = c; q < 6; q++) M[r][q] -= k * M[c][q]; }
    }
    const [C, B, D, E, F] = M.map((row, i) => row[5] / row[i]);
    const A = 1 - C;
    if (B * B - 4 * A * C >= 0) return null; // not an ellipse
    const cx = (B * E - 2 * C * D) / (4 * A * C - B * B), cy = (B * D - 2 * A * E) / (4 * A * C - B * B);
    const th = 0.5 * Math.atan2(B, A - C), co = Math.cos(th), si = Math.sin(th);
    const Ar = A * co * co + B * co * si + C * si * si, Cr = A * si * si - B * co * si + C * co * co;
    const Fc = A * cx * cx + B * cx * cy + C * cy * cy + D * cx + E * cy + F;
    const a = Math.sqrt(-Fc / Ar), b = Math.sqrt(-Fc / Cr);
    if (!(a > 0 && b > 0)) return null;
    // The section really is that ellipse (not some other curve the fit only approximates).
    const w = { edge, X, Y, Z, z0, z1, cx, cy, th, a, b };
    return Array.from({ length: 41 }, (_, i) => edge.pointAt(i / 40)).every((p) => onEllipse(w, p)) ? w : null;
  } catch {
    return null;
  }
}

/** True if point `p` lies on the section's ellipse (seen along the wall's axis). */
function onEllipse(w: WallSection, p: { x: number; y: number; z: number }): boolean {
  const v: V3 = [p.x, p.y, p.z], x = dot3(v, w.X), y = dot3(v, w.Y);
  const co = Math.cos(w.th), si = Math.sin(w.th);
  const u = (x - w.cx) * co + (y - w.cy) * si, t = -(x - w.cx) * si + (y - w.cy) * co;
  return Math.abs(Math.hypot(u / w.a, t / w.b) - 1) < 1e-7;
}

/**
 * The other walls on the same ellipse and height, connected to `face` (e.g. the second half of a
 * stretched cylinder's side, which is split in two): pushed/pulled with it so no step is left.
 */
function sameWallFaces(shape: Solid, face: Face): Face[] {
  const w = wallSection(face);
  if (!w) return [];
  const seen = new Set([face.hashCode]);
  const out: Face[] = [];
  const queue = [face];
  while (queue.length) {
    const f = queue.shift()!;
    for (const g of shape.faces) {
      if (seen.has(g.hashCode) || g.geomType === "PLANE" || !g.edges.some((e) => f.edges.some((x) => x.isSame(e)))) continue;
      const v = wallSection(g, w.Z);
      if (!v || Math.abs(v.z0 - w.z0) > 1e-7 || Math.abs(v.z1 - w.z1) > 1e-7) continue;
      if (![0, 0.5, 1].every((t) => onEllipse(w, v.edge.pointAt(t)))) continue;
      seen.add(g.hashCode);
      out.push(g);
      queue.push(g);
    }
  }
  return out;
}

/**
 * A curved wall (e.g. half an elliptic cylinder from a stretched circle) pushed/pulled so it keeps
 * its shape: its section across the wall's axis — an ellipse — scaled about its centre so
 * each semi-axis grows by `distance` (exact for a circle), the strip between old and new section
 * swept along the wall. Null if the face is not such a wall (then the caller sweeps it straight).
 */
function wallSweep(face: Face, distance: number): Shape3D | null {
  const w = wallSection(face);
  if (!w) return null;
  const { edge, X, Y, Z, z0, z1, cx, cy, th, a, b } = w;
  const co = Math.cos(th), si = Math.sin(th);
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    // Which way is out: the wall's normal points away from the centre where it is convex.
    const q = face.pointOnSurface(0.5, 0.5).toTuple() as V3, n = normalAtUV(face, 0.5, 0.5);
    const qx = dot3(q, X) - cx, qy = dot3(q, Y) - cy;
    const d = dot3(n, [X[0] * qx + Y[0] * qy, X[1] * qx + Y[1] * qy, X[2] * qx + Y[2] * qy]) > 0 ? distance : -distance;
    const fa = (a + d) / a, fb = (b + d) / b;
    if (!(fa > 1e-6 && fb > 1e-6)) return null;
    // Scale the section about its centre along its own axes, keeping the height along the wall.
    const map = (p: V3): V3 => {
      const x = dot3(p, X) - cx, y = dot3(p, Y) - cy, h = dot3(p, Z);
      const u = (x * co + y * si) * fa, v = (-x * si + y * co) * fb;
      const x2 = cx + u * co - v * si, y2 = cy + u * si + v * co;
      return [X[0] * x2 + Y[0] * y2 + Z[0] * h, X[1] * x2 + Y[1] * y2 + Z[1] * h, X[2] * x2 + Y[2] * y2 + Z[2] * h];
    };
    // The scaled section: the edge's B-spline with its control points mapped (exact: the map is affine).
    const c = oc.BRep_Tool.Curve(edge.wrapped, 0, 0);
    const bs = oc.GeomConvert.CurveToBSplineCurve(keep(new oc.Geom_TrimmedCurve(c.returnValue, c.First, c.Last, true, true)) as never);
    for (let i = 1; i <= bs.NbPoles(); i++) {
      const pole = keep(bs.Pole(i));
      bs.SetPole(i, keep(new oc.gp_Pnt(...map([pole.X(), pole.Y(), pole.Z()]))));
    }
    const scaled = cast(keep(new oc.BRepBuilderAPI_MakeEdge(bs as never)).Edge()) as unknown as typeof edge;
    const prism = (wire: Wire) => basicFaceExtrusion(makeFace(wire), new Vector([Z[0] * (z1 - z0), Z[1] * (z1 - z0), Z[2] * (z1 - z0)]));
    let tool: Shape3D;
    if (Math.hypot(...sub3(edge.startPoint.toTuple() as V3, edge.endPoint.toTuple() as V3)) < 1e-7) {
      // A whole ellipse: the ring between the two.
      const [outer, inner] = d > 0 ? [scaled, edge] : [edge, scaled];
      tool = boolean("cut", prism(assembleWire([outer])), prism(assembleWire([inner])));
    } else {
      // An arc: the strip between it, its scaled copy and the two straight ends.
      const s0 = edge.startPoint.toTuple() as V3, s1 = edge.endPoint.toTuple() as V3;
      const t0 = scaled.startPoint.toTuple() as V3, t1 = scaled.endPoint.toTuple() as V3;
      tool = prism(assembleWire([edge, makeLine(s1, t1), scaled, makeLine(t0, s0)]));
    }
    return isValidShape(tool as Shape) ? tool : null;
  } catch {
    return null;
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/**
 * A cylindrical face swept along its own normals by `distance`: the ring sector between radius
 * r and r ± distance over the face's angle and height, so a fillet stays a concentric fillet.
 * Null if the face is not a whole rectangle of its cylinder (e.g. trimmed by another fillet).
 */
function cylinderSweep(face: Face, distance: number): Shape3D | null {
  if (face.geomType !== "CYLINDRE") return null; // (replicad's spelling)
  const ad = new oc.BRepAdaptor_Surface(face.wrapped, true);
  const tmp: { delete(): void }[] = [ad];
  const keep = <T extends { delete(): void }>(o: T) => (tmp.push(o), o);
  const v3 = (d: { X(): number; Y(): number; Z(): number }): V3 => [d.X(), d.Y(), d.Z()];
  try {
    const cyl = keep(ad.Cylinder()), ax = keep(cyl.Position());
    const r = cyl.Radius();
    const O = v3(keep(ax.Location())), N = v3(keep(ax.Direction())), X = v3(keep(ax.XDirection())), Y = v3(keep(ax.YDirection()));
    const u0 = ad.FirstUParameter(), u1 = ad.LastUParameter(), v0 = ad.FirstVParameter(), v1 = ad.LastVParameter();
    const full = r * (u1 - u0) * (v1 - v0);
    if (!(full > 1e-9) || Math.abs(measureArea(face) - full) > 1e-4 * full) return null;
    const radial = (u: number): V3 => [X[0] * Math.cos(u) + Y[0] * Math.sin(u), X[1] * Math.cos(u) + Y[1] * Math.sin(u), X[2] * Math.cos(u) + Y[2] * Math.sin(u)];
    // Normal away from the axis (convex fillet) → pulling grows the radius; toward it (concave) → shrinks it.
    const s = dot3(face.normalAt().toTuple() as V3, radial((u0 + u1) / 2)) > 0 ? 1 : -1;
    const lo = Math.min(r, r + s * distance), hi = Math.max(r, r + s * distance);
    if (hi < 1e-9) return null;
    // MakeCylinder sweeps counter-clockwise about its axis: flip the axis for a left-handed frame.
    const right = dot3(cross3(X, Y), N) > 0;
    const axis: V3 = right ? N : [-N[0], -N[1], -N[2]];
    const v = right ? v0 : v1;
    const base: V3 = [O[0] + N[0] * v, O[1] + N[1] * v, O[2] + N[2] * v];
    const sector = (R: number) => {
      const a2 = keep(new oc.gp_Ax2(keep(new oc.gp_Pnt(...base)), keep(new oc.gp_Dir(...axis)), keep(new oc.gp_Dir(...radial(u0)))));
      const mk = keep(new oc.BRepPrimAPI_MakeCylinder(a2, R, v1 - v0, u1 - u0));
      return cast(mk.Shape()) as Shape3D;
    };
    return lo > 1e-9 ? boolean("cut", sector(hi), sector(lo)) : sector(hi);
  } catch {
    return null;
  } finally {
    for (const o of tmp) o.delete();
  }
}

// ---------------------------------------------------------------- measure (hover info)

/** What the Measure tool shows for an edge: its length, and for a circle / arc its radius, centre and angle. */
export interface EdgeInfo {
  type: "line" | "circle" | "arc" | "curve";
  length: number;
  radius?: number;
  center?: V3;
  /** Arc angle in degrees. */
  angle?: number;
}

/** Bounding box [lo, hi] of one edge, or with no `edgeId` of the whole shape (e.g. a path). */
export function curveBounds(shape: Shape | Wire, edgeId?: number): [V3, V3] | null {
  const e = edgeId === undefined ? shape : shape.edges.find((x) => x.hashCode === edgeId);
  return e ? (e.boundingBox.bounds as [V3, V3]) : null;
}

export function edgeInfo(shape: Shape, edgeId: number): EdgeInfo | null {
  const e = shape.edges.find((x) => x.hashCode === edgeId);
  if (!e) return null;
  const length = measureLength(e);
  if (isStraightEdge(e)) return { type: "line", length };
  if (e.geomType !== "CIRCLE") {
    const c = curveCircle(e);
    if (!c) return { type: "curve", length };
    return c.angle > 359.999 ? { type: "circle", length, radius: c.radius, center: c.center } : { type: "arc", length, radius: c.radius, center: c.center, angle: c.angle };
  }
  const ad = new oc.BRepAdaptor_Curve(e.wrapped);
  try {
    const c = ad.Circle(), loc = c.Location();
    const radius = c.Radius(), center: V3 = [loc.X(), loc.Y(), loc.Z()];
    const angle = ((ad.LastParameter() - ad.FirstParameter()) * 180) / Math.PI;
    c.delete();
    loc.delete();
    return angle > 359.999 ? { type: "circle", length, radius, center } : { type: "arc", length, radius, center, angle };
  } finally {
    ad.delete();
  }
}

/**
 * A curve edge that is a circle or an arc all the same — e.g. a B-spline a revolve or a boolean left where an exact
 * circle would do: its centre, axis, radius and angle (degrees; 360 closed); null if it isn't one (24 points along
 * it all on one circle, within a millionth of the curve's size).
 */
function curveCircle(e: Edge): { center: V3; normal: V3; radius: number; angle: number } | null {
  try {
    const N = 24, pts = Array.from({ length: N + 1 }, (_, i) => e.pointAt(i / N).toTuple() as V3);
    const [p, q, w] = [pts[0], pts[N / 3], pts[(2 * N) / 3]];
    const a = sub3(q, p), b = sub3(w, p), n = cross3(a, b), nn = dot3(n, n);
    if (nn < 1e-18) return null;
    const k1 = cross3(n, a), k2 = cross3(b, n), aa = dot3(a, a), bb = dot3(b, b);
    const center = [0, 1, 2].map((i) => p[i] + (bb * k1[i] + aa * k2[i]) / (2 * nn)) as V3;
    const normal = norm3(n), radius = Math.hypot(...sub3(p, center));
    // (tight, by the curve's own size: a nearly straight curve fits a huge circle loosely — a twisted sweep's seam)
    const span = Math.max(...[0, 1, 2].map((k) => Math.max(...pts.map((x) => x[k])) - Math.min(...pts.map((x) => x[k]))));
    const tol = Math.max(1e-7, span * 1e-6);
    if (!pts.every((x) => Math.abs(Math.hypot(...sub3(x, center)) - radius) < tol && Math.abs(dot3(sub3(x, center), normal)) < tol)) return null;
    let angle = 0;
    for (let i = 0; i < N; i++) {
      const u = norm3(sub3(pts[i], center)), v = norm3(sub3(pts[i + 1], center));
      angle += Math.acos(Math.max(-1, Math.min(1, dot3(u, v))));
    }
    return { center, normal, radius, angle: (angle * 180) / Math.PI };
  } catch {
    return null;
  }
}

/**
 * The straight edge of `shape` that an edge a–b of `old` (the same body before an edit) became, as
 * [new a, new b] with a's end first; null if none fits. In order: the same edge; the edge moved with
 * the whole body (same size, shifted); the edge on the same line sharing an end (an end face was
 * pushed / pulled); the nearest parallel edge within the body's size (a side face moved, scaling).
 */
export function matchStraightEdge(shape: Shape, old: Shape, a: V3, b: V3): [V3, V3] | null {
  const [lo, hi] = shape.boundingBox.bounds, [olo, ohi] = old.boundingBox.bounds;
  const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const tol = 1e-6 * Math.max(1, diag);
  const same = (p: V3, q: V3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < tol;
  const u = norm3(sub3(b, a)), len = Math.hypot(...sub3(b, a));
  const lines = shape.edges.filter(isStraightEdge).map((e) => [e.startPoint.toTuple() as V3, e.endPoint.toTuple() as V3] as [V3, V3]);
  /** The edge as [a-side, b-side] (oriented like a→b), if it runs between p and q. */
  const between = (p: V3, q: V3) => {
    const e = lines.find(([s, t]) => (same(s, p) && same(t, q)) || (same(s, q) && same(t, p)));
    return e ? ([p, q] as [V3, V3]) : null;
  };
  const exact = between(a, b);
  if (exact) return exact;
  // Moved as a whole (G / Shift+G / Tab move): same size, shifted bounding box.
  const size = (l: number[], h: number[]) => [0, 1, 2].map((k) => h[k] - l[k]);
  if (size(lo, hi).every((v, k) => Math.abs(v - size(olo, ohi)[k]) < tol)) {
    const v: V3 = [lo[0] - olo[0], lo[1] - olo[1], lo[2] - olo[2]];
    const moved = between([a[0] + v[0], a[1] + v[1], a[2] + v[2]], [b[0] + v[0], b[1] + v[1], b[2] + v[2]]);
    if (moved) return moved;
  }
  const parallel = lines
    .map(([s, t]): [V3, V3] => (dot3(sub3(t, s), u) >= 0 ? [s, t] : [t, s]))
    .filter(([s, t]) => {
      const l = Math.hypot(...sub3(t, s));
      return l > tol && Math.abs(dot3(sub3(t, s), u) / l) > 1 - 1e-9;
    });
  const onLine = (p: V3) => {
    const d = sub3(p, a), along = dot3(d, u);
    return Math.hypot(d[0] - u[0] * along, d[1] - u[1] * along, d[2] - u[2] * along) < tol;
  };
  // Longer / shorter along its own line, one end kept.
  const stretched = parallel.find(([s, t]) => onLine(s) && onLine(t) && (same(s, a) || same(t, b)));
  if (stretched) return stretched;
  // Nearest parallel edge (prefer one of the old length), not further away than the body is big.
  const mid = (s: V3, t: V3): V3 => [(s[0] + t[0]) / 2, (s[1] + t[1]) / 2, (s[2] + t[2]) / 2];
  const m0 = mid(a, b);
  let best: { e: [V3, V3]; score: number } | null = null;
  for (const e of parallel) {
    const d = Math.hypot(...sub3(mid(...e), m0));
    if (d > diag) continue;
    const score = d + Math.abs(Math.hypot(...sub3(e[1], e[0])) - len);
    if (!best || score < best.score) best = { e, score };
  }
  return best?.e ?? null;
}

/** A circle or arc edge's centre, unit normal (its axis) and radius; null for other edges. */
export function circleOf(shape: Shape, edgeId: number): { center: V3; normal: V3; radius: number } | null {
  const e = shape.edges.find((x) => x.hashCode === edgeId);
  if (!e || e.geomType === "LINE") return null;
  if (e.geomType !== "CIRCLE") return curveCircle(e);
  const ad = new oc.BRepAdaptor_Curve(e.wrapped);
  const c = ad.Circle(), loc = c.Location(), ax = c.Axis(), dir = ax.Direction();
  try {
    return { center: [loc.X(), loc.Y(), loc.Z()], normal: [dir.X(), dir.Y(), dir.Z()], radius: c.Radius() };
  } finally {
    for (const o of [dir, ax, loc, c, ad]) o.delete();
  }
}

/**
 * A round hole or pin of a solid, found from a rim edge (a circle edge of its round wall): its
 * diameter, axis (`center` on the rim's plane, unit `axis`) and a point on the rim. `key`: the same
 * for every rim of one hole (top, bottom, a wall split in halves).
 */
export interface RoundRim {
  kind: "hole" | "pin";
  diameter: number;
  center: V3;
  axis: V3;
  rim: V3;
  key: string;
}

/**
 * The round hole or pin whose wall edge `edgeId` is a rim of; null if it isn't one (not a circle,
 * no round wall on it, or the rim doesn't go all the way round — a slot's round end).
 */
export function roundRim(shape: Shape, edgeId: number): RoundRim | null {
  // (exact circles only: the turn below adds up CIRCLE edges)
  const c = shape.edges.find((e) => e.hashCode === edgeId)?.geomType === "CIRCLE" ? circleOf(shape, edgeId) : null;
  if (!c) return slantedRim(shape, edgeId);
  const edge = shape.edges.find((e) => e.hashCode === edgeId)!;
  // All the way round: the arcs of this circle (a rim can be in pieces) add up to a full turn.
  const tol = 1e-6 * Math.max(1, c.radius);
  let turn = 0;
  for (const e of shape.edges) {
    if (e.geomType !== "CIRCLE") continue;
    const o = circleOf(shape, e.hashCode)!;
    if (Math.abs(o.radius - c.radius) > tol || Math.hypot(...sub3(o.center, c.center)) > tol || Math.hypot(...cross3(o.normal, c.normal)) > 1e-7) continue;
    const ad = new oc.BRepAdaptor_Curve(e.wrapped);
    turn += Math.abs(ad.LastParameter() - ad.FirstParameter());
    ad.delete();
  }
  if (turn < 2 * Math.PI - 1e-6) return null;
  for (const f of shape.faces) {
    if (f.geomType !== "CYLINDRE" || !f.edges.some((e) => e.isSame(edge))) continue;
    const w = cylinderOf(f);
    if (!w || !sameRound(w, c.center, c.normal, c.radius)) continue;
    return { kind: w.hole ? "hole" : "pin", diameter: 2 * w.radius, center: c.center, axis: w.axis, rim: edge.pointAt(0).toTuple() as V3, key: roundKey(w) };
  }
  return null;
}

/**
 * A rim that isn't a circle — a hole drilled at a slant (an ellipse on a flat face) or coming out
 * through a curved face — of a round wall that goes all the way round; `center`: the rim's start
 * point brought onto the axis.
 */
function slantedRim(shape: Shape, edgeId: number): RoundRim | null {
  const edge = shape.edges.find((e) => e.hashCode === edgeId);
  if (!edge || edge.geomType === "LINE") return null;
  for (const f of shape.faces) {
    if (f.geomType !== "CYLINDRE" || !f.edges.some((e) => e.isSame(edge))) continue;
    const w = cylinderOf(f);
    if (!w) continue;
    const p = edge.pointAt(0).toTuple() as V3, h = dot3(sub3(p, w.origin), w.axis);
    const center: V3 = [w.origin[0] + h * w.axis[0], w.origin[1] + h * w.axis[1], w.origin[2] + h * w.axis[2]];
    // All the way round: the round wall's faces (it can be in pieces) add up to a full turn.
    let turn = 0;
    for (const g of shape.faces) {
      const o = cylinderOf(g);
      if (!o || o.hole !== w.hole || !sameRound(o, center, w.axis, w.radius)) continue;
      const ad = new oc.BRepAdaptor_Surface(g.wrapped, true);
      turn += ad.LastUParameter() - ad.FirstUParameter();
      ad.delete();
    }
    if (turn < 2 * Math.PI - 1e-6) continue;
    return { kind: w.hole ? "hole" : "pin", diameter: 2 * w.radius, center, axis: w.axis, rim: p, key: roundKey(w) };
  }
  return null;
}

/** A cylinder face's axis (through `origin`, unit `axis`, one way round for either), radius, and whether it is a hole's wall (its normal toward the axis). */
function cylinderOf(face: Face): { origin: V3; axis: V3; radius: number; hole: boolean } | null {
  if (face.geomType !== "CYLINDRE") return null;
  const ad = new oc.BRepAdaptor_Surface(face.wrapped, true);
  const tmp: { delete(): void }[] = [ad];
  const keep = <T extends { delete(): void }>(o: T) => (tmp.push(o), o);
  const v3 = (d: { X(): number; Y(): number; Z(): number }): V3 => [d.X(), d.Y(), d.Z()];
  try {
    const cyl = keep(ad.Cylinder()), ax = keep(cyl.Position());
    let axis = v3(keep(ax.Direction()));
    if (axis[2] < -1e-9 || (Math.abs(axis[2]) <= 1e-9 && (axis[1] < -1e-9 || (Math.abs(axis[1]) <= 1e-9 && axis[0] < 0)))) axis = [-axis[0], -axis[1], -axis[2]];
    const origin = v3(keep(ax.Location()));
    const p = face.pointOnSurface(0.5, 0.5).toTuple() as V3, n = normalAtUV(face, 0.5, 0.5);
    const rel = sub3(p, origin), h = dot3(rel, axis);
    const radial: V3 = [rel[0] - h * axis[0], rel[1] - h * axis[1], rel[2] - h * axis[2]];
    return { origin, axis, radius: cyl.Radius(), hole: dot3(n, radial) < 0 };
  } catch {
    return null;
  } finally {
    for (const o of tmp) o.delete();
  }
}

/** A cylinder on the line through `center` along `axis`, of `radius`? */
function sameRound(w: { origin: V3; axis: V3; radius: number }, center: V3, axis: V3, radius: number): boolean {
  const tol = 1e-6 * Math.max(1, radius);
  if (Math.abs(w.radius - radius) > tol || Math.hypot(...cross3(w.axis, norm3(axis))) > 1e-7) return false;
  const rel = sub3(center, w.origin), h = dot3(rel, w.axis);
  return Math.hypot(rel[0] - h * w.axis[0], rel[1] - h * w.axis[1], rel[2] - h * w.axis[2]) < tol;
}

/** One key per round wall: its axis line (where it crosses the plane through the origin) and radius. */
function roundKey(w: { origin: V3; axis: V3; radius: number }): string {
  const h = dot3(w.origin, w.axis), foot = [0, 1, 2].map((i) => w.origin[i] - h * w.axis[i]);
  const r = (x: number) => (Math.abs(x) < 5e-7 ? 0 : +x.toFixed(6));
  return [...foot, ...w.axis, w.radius].map(r).join(",");
}

/**
 * The round holes of a solid — for checking against a drawing: each a wall all the way round (its pieces on one axis
 * line, of one radius — a hole is often two half cylinders), its diameter, axis (one way round), the middle of its
 * length on the axis, and that length; concave part-rounds (a fillet, a pocket's corner) left out.
 */
export function listHoles(shape: Shape): { diameter: number; axis: V3; center: V3; length: number }[] {
  // (per axis line and radius: its wall, and each face's turn and range along the line from the first face's origin —
  // each piece's own origin mixed the ranges up: two half-round arches on one axis came out a 25 mm hole where neither was)
  const groups = new Map<string, { w: { origin: V3; axis: V3; radius: number }; pieces: { turn: number; lo: number; hi: number }[] }>();
  for (const f of shape.faces) {
    const w = cylinderOf(f);
    if (!w || !w.hole) continue;
    const ad = new oc.BRepAdaptor_Surface(f.wrapped, true);
    const turn = ad.LastUParameter() - ad.FirstUParameter();
    ad.delete();
    const k = roundKey(w), g = groups.get(k) ?? { w, pieces: [] };
    let lo = Infinity, hi = -Infinity;
    for (const e of f.edges)
      for (const t of [0, 0.5, 1]) {
        const h = dot3(sub3(e.pointAt(t).toTuple() as V3, g.w.origin), g.w.axis);
        lo = Math.min(lo, h), hi = Math.max(hi, h);
      }
    g.pieces.push({ turn, lo, hi });
    groups.set(k, g);
  }
  // (pieces on one axis with a gap between them along it are holes of their own — two ports facing across a pump's
  // chamber, a pin's bore through both cheeks of a clevis — joined only where they overlap or meet; a run all the way
  // round is a hole)
  const out: { diameter: number; axis: V3; center: V3; length: number }[] = [];
  for (const { w, pieces } of groups.values()) {
    const runs: { turn: number; lo: number; hi: number }[] = [];
    for (const p of pieces.sort((a, b) => a.lo - b.lo)) {
      const r = runs[runs.length - 1];
      if (r && p.lo <= r.hi + 1e-6) (r.turn += p.turn), (r.hi = Math.max(r.hi, p.hi));
      else runs.push({ ...p });
    }
    for (const { turn, lo, hi } of runs) {
      if (turn < 2 * Math.PI - 1e-3) continue;
      const m = (lo + hi) / 2;
      out.push({ diameter: 2 * w.radius, axis: w.axis, center: [w.origin[0] + m * w.axis[0], w.origin[1] + m * w.axis[1], w.origin[2] + m * w.axis[2]], length: hi - lo });
    }
  }
  return out;
}

/**
 * Resize round holes / pins of a solid: each diameter `change` mm bigger (smaller if negative) —
 * its wall pushed / pulled round its axis (walls found afresh on the shape as it is, so a hole and
 * a pin can both change). Throws if a hole would close, or the kernel can't do it.
 */
export function resizeRounds(shape: Solid, rims: RoundRim[], change: number): Solid {
  if (Math.abs(change) < 1e-9) return shape;
  let out = shape;
  for (const kind of ["hole", "pin"] as const) {
    const these = rims.filter((r) => r.kind === kind);
    if (!these.length) continue;
    if (these.some((r) => r.diameter + change < 1e-3)) throw new Error(`Resize: that would close the ${kind === "hole" ? "hole" : "pin"} (Ø ${+these[0].diameter.toFixed(3)} mm ${change < 0 ? "−" : "+"} ${+Math.abs(change).toFixed(3)} mm)`);
    const faces = out.faces.filter((f) => {
      const w = cylinderOf(f);
      return !!w && w.hole === (kind === "hole") && these.some((r) => sameRound(w, r.center, r.axis, r.diameter / 2));
    });
    if (!faces.length) throw new Error("Resize: the round wall was not found");
    // (pulling a hole's wall — along its normal, toward the axis — makes it smaller)
    // A hole at a slant through a curved face can come back unchanged or wrong: then a hole that goes
    // right through is filled and drilled again at its new size (remembered for the next drag step).
    const memo = kind === "hole" && redrillMemo?.shape === out && redrillMemo.key === roundsKey(these) ? redrillMemo : null;
    let moved: Solid | null = null;
    if (!memo) {
      try {
        moved = pushPullMany(out, faces.map((f) => f.hashCode), kind === "hole" ? -change / 2 : change / 2);
      } catch (e) {
        if (kind === "pin") throw e;
      }
    }
    if (kind === "hole" && (!moved || !roundsMoved(out, moved, faces, change))) out = redrill(out, these, change);
    else out = moved!;
  }
  return out;
}

/** The volume a resize took away (a hole) as it should, to within half: the walls' area × how far they moved. */
function roundsMoved(before: Solid, after: Solid, walls: Face[], change: number): boolean {
  if (!isValidShape(after)) return false;
  const want = walls.reduce((a, f) => a + measureArea(f), 0) * change / 2, got = measureVolume(before) - measureVolume(after);
  return got / want > 0.5 && got / want < 2;
}

/** The last holes redrilled: on that shape, push/pull doesn't do; `filled`: the shape with them filled. */
let redrillMemo: { shape: Solid; key: string; filled: Solid } | null = null;

const roundsKey = (rims: RoundRim[]) => [...new Set(rims.map((r) => r.key))].sort().join(";");

/** Round holes that go right through filled and drilled again, each `change` mm bigger across. */
function redrill(shape: Solid, rims: RoundRim[], change: number): Solid {
  const key = roundsKey(rims);
  let filled: Solid;
  if (redrillMemo?.shape === shape && redrillMemo.key === key) filled = redrillMemo.filled;
  else {
    const faces = roundFaces(shape, rims);
    if (faces.some((f) => f.geomType !== "CYLINDRE")) throw new Error("Resize: the geometry kernel could not compute this");
    filled = defeature(shape, faces, rims.length === 1 ? "fill the hole" : "fill the holes");
    redrillMemo = { shape, key, filled };
  }
  // Drills longer than the whole solid, centred where each hole's axis passes nearest the solid's middle.
  const [lo, hi] = shape.boundingBox.bounds, len = 2 * Math.hypot(...sub3(hi, lo)) + 1;
  const mid: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const seen = new Set<string>();
  const drills = rims.filter((r) => !seen.has(r.key) && seen.add(r.key)).map((r) => {
    const h = dot3(sub3(mid, r.center), r.axis) - len / 2;
    return occCylinder((r.diameter + change) / 2, len, [r.center[0] + h * r.axis[0], r.center[1] + h * r.axis[1], r.center[2] + h * r.axis[2]], r.axis) as Solid;
  });
  // (never as a preview: glue assumes faces don't cross, and a drill crosses them)
  const was0 = previewing;
  previewing = false;
  let out: Solid;
  try {
    out = booleanOp("subtract", filled, drills);
  } finally {
    previewing = was0;
  }
  if (!isValidShape(out)) throw new Error("Resize: the result is not a valid solid");
  // The drill only took the holes' place (it didn't run on into another part of the solid): the
  // volume taken away grew with the area across, give or take the rims' slant.
  const d = rims[0].diameter, was = measureVolume(filled) - measureVolume(shape), now = measureVolume(filled) - measureVolume(out);
  const k = now / (was * ((d + change) / d) ** 2);
  if (!(k > 0.8 && k < 1.25)) throw new Error("Resize: the geometry kernel could not compute this");
  return out;
}

/**
 * Fill round holes / take off round pins (Delete with their rims selected): their walls, and the
 * faces inside them (a blind hole's bottom, a drill tip, a pin's top), removed and the gap closed
 * by the faces around (OpenCascade's defeaturing). Throws if it can't (e.g. a hole running into another).
 */
export function fillRounds(shape: Solid, rims: RoundRim[]): Solid {
  const what = rims.every((r) => r.kind === "hole") ? "fill the hole" : rims.every((r) => r.kind === "pin") ? "take off the pin" : "fill the hole / take off the pin";
  return defeature(shape, roundFaces(shape, rims), what);
}

/** The faces of round holes / pins: their walls, and the faces inside them (a blind hole's bottom, a drill tip, a pin's top). */
function roundFaces(shape: Solid, rims: RoundRim[]): Face[] {
  const [lo, hi] = shape.boundingBox.bounds;
  const tol = 1e-6 * Math.max(1, Math.hypot(...sub3(hi, lo)));
  const remove: Face[] = [];
  const has = (f: Face) => remove.some((g) => g.isSame(f));
  for (const r of rims) {
    const walls = shape.faces.filter((f) => {
      const w = cylinderOf(f);
      return !!w && w.hole === (r.kind === "hole") && sameRound(w, r.center, r.axis, r.diameter / 2);
    });
    if (!walls.length) throw new Error("Delete: the round wall was not found");
    // Inside the round: every edge point within its radius of the axis (not the face it opens into).
    const inside = (f: Face) =>
      f.edges.every((e) => [0, 0.25, 0.5, 0.75, 1].every((t) => {
        const rel = sub3(e.pointAt(t).toTuple() as V3, r.center), h = dot3(rel, r.axis);
        return Math.hypot(rel[0] - h * r.axis[0], rel[1] - h * r.axis[1], rel[2] - h * r.axis[2]) <= r.diameter / 2 + tol;
      }));
    const queue = [...walls];
    for (const w of walls) if (!has(w)) remove.push(w);
    while (queue.length) {
      const f = queue.shift()!;
      for (const g of shape.faces) {
        if (has(g) || !g.edges.some((e) => f.edges.some((x) => x.isSame(e))) || !inside(g)) continue;
        remove.push(g);
        queue.push(g);
      }
    }
  }
  return remove;
}

/** `faces` of a solid taken away and the gap closed by the faces around (OpenCascade's defeaturing); `what` for the error. */
function defeature(shape: Solid, faces: Face[], what: string): Solid {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const df = keep(new oc.BRepAlgoAPI_Defeaturing());
    df.SetShape(shape.wrapped);
    for (const f of faces) df.AddFaceToRemove(f.wrapped);
    df.SetRunParallel(false);
    df.Build(keep(new oc.Message_ProgressRange()));
    if (!df.IsDone() || df.HasErrors()) throw new Error(`Delete: the geometry kernel could not ${what} (does it run into another one?)`);
    const solids = [...iterTopo(df.Shape(), "solid")].map((x) => cast(x) as Solid);
    if (solids.length !== 1) throw new Error(`Delete: the geometry kernel could not ${what}`);
    const out = solids[0].simplify() as Solid;
    if (!isValidShape(out)) throw new Error(`Delete: the result is not a valid solid`);
    return out;
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/**
 * A hole of any shape (rectangle, slot, a sketched outline...) found from an edge of its rim: the
 * rim is an inner outline of a face (a notch at its border is not a hole). `faces`: all of the
 * hole — its walls, a pocket's floor, fillets in it; `walls`: the ones that meet a face it opens
 * into (moved to resize it); `key`: the same for any edge of one hole.
 */
export interface HoleLoop {
  faces: number[];
  walls: number[];
  key: string;
  /** The edges of the rim the edge is on (that inner outline). */
  rim: number[];
}

/**
 * The edge and the edges running on from it smoothly, end to end (a tangent chain): at each end the one edge that
 * carries on in the same direction (within ~10°) — e.g. all the short pieces of a curve where a spout meets a pot, or
 * a loop of lines and arcs round a rounded corner. Stops at a corner or where it's back at the start. Seams (hidden,
 * not pickable) are left out. Ids in order along the chain.
 */
export function edgeChain(shape: Shape, edgeId: number): number[] {
  const seams = seamEdgeIds(shape);
  const edges = shape.edges.filter((e) => e.hashCode === edgeId || !seams.has(e.hashCode));
  const first = edges.find((e) => e.hashCode === edgeId);
  if (!first) return [];
  const ends = new Map(edges.map((e) => [e.hashCode, {
    a: e.startPoint.toTuple() as V3, b: e.endPoint.toTuple() as V3,
    // Directions leaving the edge at its start / end (out of it, along the curve's tangent)
    ta: norm3(e.tangentAt(0).toTuple().map((v) => -v) as V3), tb: norm3(e.tangentAt(1).toTuple() as V3),
  }]));
  const size = Math.max(1, ...[...ends.values()].flatMap((x) => [...x.a, ...x.b].map(Math.abs)));
  const tol = 1e-6 * size, same = (p: V3, q: V3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < tol;
  const COS = Math.cos((10 * Math.PI) / 180);
  const chain = [edgeId], used = new Set(chain);
  // From one end of the edge `id` (its point `p`, leaving along `dir`): the next edge, or null.
  const next = (p: V3, dir: V3): { id: number; p: V3; dir: V3 } | null => {
    let best: { id: number; p: V3; dir: V3 } | null = null, bestDot = COS;
    for (const [id, x] of ends) {
      if (used.has(id)) continue;
      // Entering it at its start, it runs on along −ta (= its tangent there) and leaves at its end; and the other way.
      for (const [at, into, leaveP, leaveDir] of [[x.a, x.ta, x.b, x.tb], [x.b, x.tb, x.a, x.ta]] as const) {
        if (!same(at, p)) continue;
        const d = -dot3(dir, into);
        if (d > bestDot) (bestDot = d), (best = { id, p: leaveP, dir: leaveDir });
      }
    }
    return best;
  };
  const f = ends.get(edgeId)!;
  for (const [p0, d0, add] of [[f.b, f.tb, (id: number) => chain.push(id)], [f.a, f.ta, (id: number) => chain.unshift(id)]] as const) {
    let at: { p: V3; dir: V3 } | null = { p: p0, dir: d0 };
    while (at) {
      const n = next(at.p, at.dir);
      if (!n) break;
      used.add(n.id);
      add(n.id);
      at = n;
    }
  }
  return chain;
}

export function holeAt(shape: Shape, edgeId: number): HoleLoop | null {
  const edge = shape.edges.find((e) => e.hashCode === edgeId);
  if (!edge) return null;
  const all = shape.faces;
  const innerLoops = new Map<Face, Edge[][]>();
  const inner = (f: Face) => {
    if (!innerLoops.has(f)) innerLoops.set(f, f.clone().innerWires().map((w) => w.edges));
    return innerLoops.get(f)!;
  };
  const on = (es: Edge[], e: Edge) => es.some((x) => x.isSame(e));
  const host = all.find((f) => inner(f).some((es) => on(es, edge)));
  if (!host) return null;
  const loop = inner(host).find((es) => on(es, edge))!;
  const shares = (f: Face, es: Edge[]) => f.edges.some((e) => on(es, e));
  const feature = all.filter((f) => !f.isSame(host) && shares(f, loop));
  if (!feature.length) return null;
  const has = (f: Face) => feature.some((x) => x.isSame(f));
  // Spread through the hole; stop at faces it opens into (its edges there are an inner outline of them).
  const opens: Edge[][] = [loop];
  for (let i = 0; i < feature.length; i++) {
    const f = feature[i];
    for (const g of all) {
      if (g.isSame(host) || has(g)) continue;
      const shared = g.edges.filter((e) => on(f.edges, e));
      if (!shared.length) continue;
      const far = inner(g).find((es) => shared.every((e) => on(es, e)));
      if (far) {
        opens.push(far);
        continue;
      }
      feature.push(g);
    }
  }
  const border = host.clone().outerWire().edges;
  if (feature.some((f) => shares(f, border)) || feature.length >= all.length - 1) return null;
  const walls = feature.filter((f) => opens.some((es) => shares(f, es)));
  return { faces: feature.map((f) => f.hashCode), walls: walls.map((f) => f.hashCode), key: feature.map((f) => f.hashCode).sort((a, b) => a - b).join(","), rim: loop.map((e) => e.hashCode) };
}

/** Fill holes of any shape (Delete with an edge of each rim selected). Throws if it can't. */
export function fillHoles(shape: Solid, holes: HoleLoop[]): Solid {
  const ids = new Set(holes.flatMap((h) => h.faces));
  return defeature(shape, shape.faces.filter((f) => ids.has(f.hashCode)), holes.length === 1 ? "fill the hole" : "fill the holes");
}

/** Delete on a solid's faces (a fillet / chamfer: the sharp edge back): taken off, the gap closed by the faces around. */
export function removeFaces(shape: Solid, faceIds: number[]): Solid {
  const ids = new Set(faceIds);
  return defeature(shape, shape.faces.filter((f) => ids.has(f.hashCode)), faceIds.length === 1 ? "take off the face" : "take off the faces");
}

/**
 * Holes of any shape `change` mm wider (narrower if negative) across, all round: each wall moved
 * out by half of it — straight walls along their normals (corners stay sharp), round ones round
 * their axis. Throws if the kernel can't, or the result isn't a valid solid.
 */
export function resizeHoles(shape: Solid, holes: HoleLoop[], change: number): Solid {
  if (Math.abs(change) < 1e-9) return shape;
  // (a hole's walls face into it: pulling them in, along their normals, makes it smaller)
  const out = pushPullMany(shape, holes.flatMap((h) => h.walls), -change / 2);
  if (!previewing && !isValidShape(out)) throw new Error("Resize: the result is not a valid solid — try a smaller change");
  return out;
}

/**
 * The circle / arc of `shape` that a circle edge of `old` (centre `center`, through `rim`, axis
 * `normal`) became, as [new centre, new rim point] — the rim kept in the same direction from the
 * centre (on an arc: the nearest point of it). In order: the same circle; moved with the whole body
 * (same size, shifted); the nearest circle on a parallel axis (pushed / pulled, resized, scaled).
 */
export function matchCircleEdge(shape: Shape, old: Shape, center: V3, rim: V3, normal: V3): [V3, V3] | null {
  const [lo, hi] = shape.boundingBox.bounds, [olo, ohi] = old.boundingBox.bounds;
  const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const tol = 1e-6 * Math.max(1, diag);
  const r0 = Math.hypot(...sub3(rim, center)), dir = norm3(sub3(rim, center));
  const circles = shape.edges.flatMap((e) => {
    const c = e.geomType !== "LINE" ? circleOf(shape, e.hashCode) : null;
    return c && Math.abs(dot3(c.normal, normal)) > 1 - 1e-9 ? [{ id: e.hashCode, ...c }] : [];
  });
  const at = (c: (typeof circles)[number]): [V3, V3] => {
    const p = add3(c.center, [dir[0] * c.radius, dir[1] * c.radius, dir[2] * c.radius]);
    return [c.center, nearestOnEdge(shape, c.id, p) ?? p];
  };
  const find = (p: V3, r: number) => circles.find((c) => Math.hypot(...sub3(c.center, p)) < tol && Math.abs(c.radius - r) < tol);
  const exact = find(center, r0);
  if (exact) return at(exact);
  const size = (l: number[], h: number[]) => [0, 1, 2].map((k) => h[k] - l[k]);
  if (size(lo, hi).every((v, k) => Math.abs(v - size(olo, ohi)[k]) < tol)) {
    const moved = find(add3(center, sub3(lo as V3, olo as V3)), r0);
    if (moved) return at(moved);
  }
  let best: { c: (typeof circles)[number]; score: number } | null = null;
  for (const c of circles) {
    const d = Math.hypot(...sub3(c.center, center));
    if (d > diag) continue;
    const score = d + Math.abs(c.radius - r0);
    if (!best || score < best.score) best = { c, score };
  }
  return best ? at(best.c) : null;
}

/** What the Measure tool shows for a face: its area, plus the sizes that describe its kind. */
export interface FaceInfo {
  type: "flat" | "cylinder" | "cone" | "sphere" | "torus" | "curved";
  area: number;
  /** Flat rectangle: its two side lengths. */
  rect?: [number, number];
  radius?: number;
  /** Torus: the tube radius. */
  minorRadius?: number;
  /** Cylinder: length along the axis. */
  height?: number;
  /** Cylinder / cone part of a turn (fillets), in degrees; absent for a full turn. */
  angle?: number;
  /** Cone: half-angle in degrees. */
  halfAngle?: number;
}

/**
 * A face's or edge's description — its kind, middle, size (area / length) and, flat, its direction — to find the same
 * one in another OpenCascade's copy of the shape (the background kernel's: ids differ there, so it's sent by its place
 * in the list, and this checks the place still holds it).
 */
export interface ShapePrint {
  type: string;
  at: V3;
  size: number;
  dir?: V3;
}

export function facePrint(f: Face): ShapePrint {
  return { type: f.geomType, at: f.center.toTuple() as V3, size: measureArea(f), ...(f.geomType === "PLANE" ? { dir: norm3(f.normalAt().toTuple() as V3) } : {}) };
}

export function edgePrint(e: Edge): ShapePrint {
  return { type: e.geomType, at: e.pointAt(0.5).toTuple() as V3, size: measureLength(e) };
}

/** Does this face / edge fit the description (to a hair: the BREP text round trip)? */
function fitsPrint(x: Face | Edge, p: ShapePrint): boolean {
  if (x.geomType !== p.type) return false;
  const q = x instanceof Face ? facePrint(x) : edgePrint(x as Edge);
  const tol = 1e-5 * Math.max(1, p.size, Math.hypot(...p.at));
  return Math.hypot(q.at[0] - p.at[0], q.at[1] - p.at[1], q.at[2] - p.at[2]) < tol && Math.abs(q.size - p.size) < tol &&
    (!p.dir || (!!q.dir && dot3(q.dir, p.dir) > 1 - 1e-9));
}

/**
 * The face / edge at `place` in `list` — checked against its description; if the place holds another one, the one that
 * fits (the only one); none: an error, rather than working on the wrong face (nothing changes).
 */
export function placeOf<T extends Face | Edge>(list: T[], place: number, print: ShapePrint | undefined, what: string): T {
  const x = list[place];
  if (!print) {
    if (!x) throw new Error(`the ${what} isn't there any more`);
    return x;
  }
  if (x && fitsPrint(x, print)) return x;
  const fits = list.filter((y) => fitsPrint(y, print));
  if (fits.length === 1) return fits[0];
  throw new Error(`the background kernel couldn't find the same ${what} (its list came out in another order) — nothing changed`);
}

export function faceInfo(shape: Shape, faceId: number): FaceInfo | null {
  const f = findFace(shape, faceId);
  if (!f) return null;
  const area = measureArea(f);
  if (f.geomType === "PLANE") {
    const edges = f.edges;
    if (edges.length === 4 && edges.every(isStraightEdge)) {
      const len = edges.map((e) => measureLength(e)).sort((a, b) => a - b);
      const tol = 1e-6 * Math.max(1, len[3]);
      // Two pairs of equal sides with area = side × side: a rectangle (not a rhombus / parallelogram).
      if (Math.abs(len[0] - len[1]) < tol && Math.abs(len[2] - len[3]) < tol && Math.abs(len[0] * len[2] - area) < 1e-6 * Math.max(1, area)) {
        return { type: "flat", area, rect: [len[3], len[0]] };
      }
    }
    return { type: "flat", area };
  }
  const ad = new oc.BRepAdaptor_Surface(f.wrapped, true);
  const tmp: { delete(): void }[] = [ad];
  const keep = <T extends { delete(): void }>(o: T) => (tmp.push(o), o);
  try {
    const turn = ((ad.LastUParameter() - ad.FirstUParameter()) * 180) / Math.PI;
    const angle = turn < 359.999 ? turn : undefined;
    switch (f.geomType) {
      case "CYLINDRE":
        return { type: "cylinder", area, radius: keep(ad.Cylinder()).Radius(), height: ad.LastVParameter() - ad.FirstVParameter(), angle };
      case "CONE": {
        const cone = keep(coneOf(f));
        return { type: "cone", area, radius: cone.RefRadius(), halfAngle: (Math.abs(cone.SemiAngle()) * 180) / Math.PI, angle };
      }
      case "SPHERE":
        return { type: "sphere", area, radius: keep(ad.Sphere()).Radius() };
      case "TORUS": {
        const t = keep(ad.Torus());
        return { type: "torus", area, radius: t.MajorRadius(), minorRadius: t.MinorRadius() };
      }
      default:
        return { type: "curved", area };
    }
  } catch {
    return { type: "curved", area };
  } finally {
    for (const o of tmp) o.delete();
  }
}

/** Centre of a spherical or toroidal face (inside the solid, so it has no edge or flat face to snap to), else null. */
export function curvedFaceCenter(face: Face): V3 | null {
  if (face.geomType !== "SPHERE" && face.geomType !== "TORUS") return null;
  const ad = new oc.BRepAdaptor_Surface(face.wrapped, true);
  try {
    const surf = face.geomType === "SPHERE" ? ad.Sphere() : ad.Torus();
    const loc = surf.Location();
    const c: V3 = [loc.X(), loc.Y(), loc.Z()];
    loc.delete();
    surf.delete();
    return c;
  } catch {
    return null;
  } finally {
    ad.delete();
  }
}

/**
 * A whole-turn cylindrical face's centre: the middle of its axis between the face's ends (a cylinder's, a round hole's
 * — a snap point); null for part of one (a rounded corner) or another kind of face. (rustocc geom::cylinder_center)
 */
export function cylinderCenter(face: Face): V3 | null {
  if (face.geomType !== "CYLINDRE") return null;
  const ad = new oc.BRepAdaptor_Surface(face.wrapped, true);
  try {
    if (ad.LastUParameter() - ad.FirstUParameter() < 2 * Math.PI - 1e-6) return null;
    const cyl = ad.Cylinder(), ax = cyl.Position(), loc = ax.Location(), dir = ax.Direction();
    const m = (ad.FirstVParameter() + ad.LastVParameter()) / 2;
    const c: V3 = [loc.X() + dir.X() * m, loc.Y() + dir.Y() * m, loc.Z() + dir.Z() * m];
    for (const o of [dir, loc, ax, cyl]) o.delete();
    return c;
  } catch {
    return null;
  } finally {
    ad.delete();
  }
}

/** Flat polygon `base` swept along `v`. */
function prism(base: V3[], v: V3): Shape3D {
  let f = makeFace(polyWire(base));
  if (dot3(f.normalAt().toTuple() as V3, v) < 0) f = f.flipOrientation();
  return basicFaceExtrusion(f, new Vector(v));
}

/**
 * Where two swept flat faces meet at a straight edge, their prisms leave a wedge between them
 * (a notch when pulling an outside corner, a leftover post when pushing an inside one).
 * These pieces fill it: the mitred wedge along each shared edge, and the corner block where
 * three mutually square faces meet. Where the prisms already overlap they change nothing.
 */
function cornerFills(faces: { face: Face; n: V3 }[], distance: number): Shape3D[] {
  const flat = faces.filter(({ face }) => face.geomType === "PLANE");
  const at = (p: V3, ...vs: V3[]) => vs.reduce((q, v) => add3(q, [v[0] * distance, v[1] * distance, v[2] * distance]), p);
  const fills: Shape3D[] = [];
  for (let i = 0; i < flat.length; i++) {
    for (let j = i + 1; j < flat.length; j++) {
      const n1 = flat[i].n, n2 = flat[j].n;
      const c = 1 + dot3(n1, n2);
      if (c < 1e-3 || c > 2 - 1e-3) continue; // opposite or coplanar faces
      const m: V3 = [(n1[0] + n2[0]) / c, (n1[1] + n2[1]) / c, (n1[2] + n2[2]) / c]; // mitre: m·n1 = m·n2 = 1
      for (const e of flat[i].face.edges) {
        if (!isStraightEdge(e) || !flat[j].face.edges.some((x) => x.isSame(e))) continue;
        const p = e.startPoint.toTuple() as V3;
        try {
          fills.push(prism([p, at(p, n1), at(p, m), at(p, n2)], sub3(e.endPoint.toTuple() as V3, p)));
        } catch {
          // degenerate wedge: skip it
        }
      }
    }
  }
  // Corners shared by three square-on faces (e.g. the top and two sides of a box).
  const corners = new Map<string, { p: V3; ns: V3[] }>();
  for (const { face, n } of flat) {
    const seen = new Set<string>();
    for (const e of face.edges) {
      for (const p of [e.startPoint.toTuple() as V3, e.endPoint.toTuple() as V3]) {
        const k = ptKey(p);
        if (seen.has(k)) continue;
        seen.add(k);
        const entry = corners.get(k) ?? { p, ns: [] };
        entry.ns.push(n);
        corners.set(k, entry);
      }
    }
  }
  for (const { p, ns } of corners.values()) {
    if (ns.length !== 3) continue;
    const [a, b, c] = ns;
    if (Math.abs(dot3(a, b)) > 1e-6 || Math.abs(dot3(b, c)) > 1e-6 || Math.abs(dot3(a, c)) > 1e-6) continue;
    try {
      fills.push(prism([p, at(p, a), at(p, a, b), at(p, b)], [c[0] * distance, c[1] * distance, c[2] * distance]));
    } catch {
      // degenerate corner: skip it
    }
  }
  return fills;
}

/**
 * Push/pull faces with their tangent fillet chains; if that fails or gives an
 * invalid solid, fall back to moving just the faces themselves.
 */
/**
 * `rim`: the faces' rim fillets (flat faces carry them along) — "auto": moved with them if that works, else left;
 * "must": moved with them, else it throws; "none": left where they are (the plain push/pull).
 */
function pushPullFaces(shape: Solid, picked: { face: Face; n: V3 }[], distance: number, rim: "auto" | "must" | "none" = "auto"): Solid {
  // A curved wall split in pieces (a stretched cylinder's side) moves as a whole.
  const walls = picked.flatMap(({ face, n }) => sameWallFaces(shape, face).map((g) => ({ face: g, n })));
  const extra = walls.filter((w, i) => !picked.some((p) => p.face.isSame(w.face)) && walls.findIndex((x) => x.face.isSame(w.face)) === i);
  const faces = [...picked, ...extra].map((f) => ({ ...f, radial: true }));
  const selected = new Set(faces.map(({ face }) => face.hashCode));
  // A fillet between two selected faces would be swept twice in different directions: leave it.
  // A selected fillet sweeps on its own (radially), so it is not part of any face's chain.
  const owner = new Map<number, number>();
  const chains = faces.map(({ face, n }, i) => {
    // Only flat faces carry their rim fillets along; a selected curved face moves on its own.
    const chain = face.geomType === "PLANE" ? tangentChain(shape, face, n).filter((g) => !selected.has(g.hashCode)) : [];
    for (const g of chain) owner.set(g.hashCode, owner.has(g.hashCode) && owner.get(g.hashCode) !== i ? -1 : i);
    return chain;
  });
  const withChains = rim === "none" ? faces : faces.flatMap((f, i) => [f, ...chains[i].filter((g) => owner.get(g.hashCode) === i).map((g) => ({ face: g, n: f.n }))]);
  // Flat faces all moving one way on a solid with free-form faces (where sweeping them makes the
  // boolean slow): try it as a stretch first.
  if (shape.faces.some((f) => !ANALYTIC.has(f.geomType)) && faces.every(({ face, n }) => face.geomType === "PLANE" && dot3(n, faces[0].n) > 1 - 1e-9)) {
    const r = stretchPushPull(shape, withChains.map(({ face }) => face), faces[0].n, distance);
    if (r) return r; // (its cut walls merged already)
  }
  // A free-form rim (not round fillets) moved less than its own height lands nearly on itself: OpenCascade then takes
  // minutes and fails (0.2 mm on a shell's top: 103 s) — the flat faces only, at once (a step that small hardly shows)
  const rims = withChains.filter(({ face }) => !selected.has(face.hashCode));
  const rimHeight = () => Math.max(...rims.map(({ face, n }) => {
    const hs = face.edges.flatMap((e) => [0, 0.5, 1].map((t) => dot3(e.pointAt(t).toTuple() as V3, n)));
    return Math.max(...hs) - Math.min(...hs);
  }));
  const tinyForRim = rim === "auto" && rims.some(({ face }) => !ANALYTIC.has(face.geomType)) && Math.abs(distance) < rimHeight();
  if (withChains.length > faces.length && !tinyForRim) {
    try {
      const r = sweepFaces(shape, withChains, distance);
      if (isValidShape(r)) return mergeCoincidentFaces(r);
    } catch {
      // fall through to the plain push/pull
    }
    if (rim === "must") throw new Error("Push/Pull: the face's rounded rim couldn't move with it");
  }
  return mergeCoincidentFaces(sweepFaces(shape, faces, distance));
}

/** Surfaces simplify() already merges by their parameters (it only merges others if they are the same object). */
const ANALYTIC = new Set(["PLANE", "CYLINDRE", "CONE", "SPHERE", "TORUS"]);

/**
 * Neighbouring faces that lie on one free-form surface but carry different copies of it — e.g. a
 * stretched (B-spline) fillet and the piece a push/pull extruded from its end — stay separate after
 * simplify(), leaving a seam. Rebuild each such group on one surface object so they merge.
 * Returns `shape` unchanged if nothing matches or the merge does not give a valid solid.
 */
function mergeCoincidentFaces(shape: Solid, seam?: (e: Edge) => boolean): Solid {
  if (previewing) return shape; // seams don't matter in a drag preview: keep it fast
  const faces = shape.faces.filter((f) => !ANALYTIC.has(f.geomType));
  if (faces.length < 2) return shape;
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    // Does face `b` lie on the surface of face `a`? (A grid of points over b's (u, v) bounds.)
    // Points are found on B-splines only: OpenCascade's projection onto a linear extrusion can crash,
    // so an extrusion is replaced by its exact B-spline, long enough to reach b.
    const known = new Map<string, boolean>();
    const liesOn = (b: Face, a: Face): boolean => {
      const k = `${faces.indexOf(b)}:${faces.indexOf(a)}`;
      if (!known.has(k)) known.set(k, liesOnUncached(b, a));
      return known.get(k)!;
    };
    const ends = shape.edges.flatMap((e) => [e.startPoint.toTuple() as V3, e.endPoint.toTuple() as V3]);
    const reach = Math.hypot(...[0, 1, 2].map((k) => Math.max(...ends.map((p) => p[k])) - Math.min(...ends.map((p) => p[k]))));
    // Each face's surface made once (per pair: ~8 ms a check) with its point finder (ShapeAnalysis_Surface: its search grid made once — a
    // GeomAPI_ProjectPointOnSurf per point grew OpenCascade's memory ~100 MB a face on a lettered plate's walls, ~1.9 GB a
    // push / pull, and the third one ran out of it and crashed). An extrusion's B-spline reaches across the whole solid.
    const finders = new Map<Face, { distance(p: unknown): number } | null>();
    const finderOf = (a: Face) => {
      if (finders.has(a)) return finders.get(a)!;
      let s: unknown = null;
      if (a.geomType === "BSPLINE_SURFACE") s = keep(oc.BRep_Tool.Surface(a.wrapped));
      else if (a.geomType === "EXTRUSION_SURFACE") {
        const fa = keep(new oc.BRepAdaptor_Surface(a.wrapped, true));
        s = extrudedSurface(a, keep, [fa.FirstVParameter() - reach, fa.LastVParameter() + reach]);
      }
      const sas = s ? keep(new oc.ShapeAnalysis_Surface(s as never)) : null;
      const finder = sas && {
        distance: (p: unknown) => {
          sas.ValueOfUV(p as never, 1e-7).delete();
          return sas.Gap();
        },
      };
      finders.set(a, finder);
      return finder;
    };
    const liesOnUncached = (b: Face, a: Face): boolean => {
      const finder = finderOf(a);
      if (!finder) return false;
      const ad = keep(new oc.BRepAdaptor_Surface(b.wrapped, true));
      const u0 = ad.FirstUParameter(), u1 = ad.LastUParameter(), v0 = ad.FirstVParameter(), v1 = ad.LastVParameter();
      for (let i = 0; i <= 4; i++) {
        for (let j = 0; j <= 4; j++) {
          const p = ad.Value(u0 + ((u1 - u0) * i) / 4, v0 + ((v1 - v0) * j) / 4);
          const off = finder.distance(p);
          p.delete();
          if (!(off <= 1e-6)) return false;
        }
      }
      return true;
    };
    // Groups of neighbours on a common surface (union-find).
    const parent = faces.map((_, i) => i);
    const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
    for (let i = 0; i < faces.length; i++) {
      for (let j = i + 1; j < faces.length; j++) {
        if (!faces[i].edges.some((e) => (!seam || seam(e)) && faces[j].edges.some((x) => x.isSame(e)))) continue;
        try {
          if (liesOn(faces[j], faces[i]) || liesOn(faces[i], faces[j])) parent[root(j)] = root(i);
        } catch {
          // projection failed: leave them apart
        }
      }
    }
    const groups = new Map<number, Face[]>();
    faces.forEach((f, i) => groups.set(root(i), [...(groups.get(root(i)) ?? []), f]));
    const replaced = new Map<Face, unknown>();
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      // The host: a face whose surface carries the whole group (an unbounded extrusion over a bounded patch).
      const host = group.find((h) => (h.wrapped as unknown as { Location(): { IsIdentity(): boolean } }).Location().IsIdentity() && group.every((f) => f === h || liesOn(f, h)));
      if (!host) continue;
      const s = keep(oc.BRep_Tool.Surface(host.wrapped));
      for (const f of group) {
        if (f === host) continue;
        const nf = rebuildOnSurface(f, s, keep);
        if (!nf) return shape;
        replaced.set(f, nf);
      }
    }
    if (!replaced.size) return shape;
    // Reassemble the solid: the rebuilt faces keep their neighbours' edges, so it closes up as before.
    const b = keep(new oc.TopoDS_Builder());
    const shell = keep(new oc.TopoDS_Shell());
    b.MakeShell(shell);
    for (const f of shape.faces) b.Add(shell, [...replaced].find(([g]) => g.isSame(f))?.[1] ?? f.wrapped);
    const solid = keep(new oc.TopoDS_Solid());
    b.MakeSolid(solid);
    b.Add(solid, shell);
    const assembled = cast(solid) as Solid;
    if (!isValidShape(assembled)) return shape;
    const merged = assembled.simplify();
    return isValidShape(merged) && merged.faces.length < shape.faces.length ? merged : shape;
  } catch {
    return shape;
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/**
 * `face` with its own outlines (same edges) on surface `s`, facing the same way; null if it fails.
 * The edges get trimming curves on `s` (ShapeFix_Wire); `s` must contain the whole face.
 */
function rebuildOnSurface(face: Face, s: unknown, keep: <T>(o: T) => T): unknown {
  const fwd = (face.wrapped as unknown as { Oriented(o: unknown): unknown }).Oriented(oc.TopAbs_Orientation.TopAbs_FORWARD);
  const wires: unknown[] = [];
  const ex = keep(new oc.TopExp_Explorer(fwd as never, oc.TopAbs_ShapeEnum.TopAbs_WIRE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
  for (; ex.More(); ex.Next()) wires.push(oc.TopoDS.Wire(ex.Current()));
  // The outer outline first (OpenCascade's own pick), the holes after it.
  const outer = oc.BRepTools.OuterWire(oc.TopoDS.Face(fwd));
  const holes = wires.filter((w) => !(w as { IsSame(o: unknown): boolean }).IsSame(outer));
  let mk = keep(new oc.BRepBuilderAPI_MakeFace(s as never, outer, true));
  for (const h of holes) mk.Add(h);
  if (!mk.IsDone()) return null;
  const raw = mk.Face();
  const fixed = [outer, ...holes].map((w) => {
    const sfw = keep(new oc.ShapeFix_Wire(w, raw, 1e-6));
    sfw.FixEdgeCurves();
    return sfw.Wire();
  });
  mk = keep(new oc.BRepBuilderAPI_MakeFace(s as never, fixed[0], true));
  for (const w of fixed.slice(1)) mk.Add(w);
  if (!mk.IsDone()) return null;
  let nf = mk.Face();
  // Face the same way as the original (its surface may be parameterised the other way round):
  // then each edge runs the same way round it. (Compared on the edges, not by normals at a
  // point — finding that point on `s` can crash OpenCascade if `s` is a linear extrusion.)
  const use = (f: unknown) => {
    const ex = new oc.TopExp_Explorer(f as never, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
    const out: { IsSame(o: unknown): boolean; Orientation(): unknown }[] = [];
    for (; ex.More(); ex.Next()) out.push(ex.Current());
    ex.delete();
    return out;
  };
  const before = use(face.wrapped), after = use(nf);
  const e = before.find((x) => after.some((y) => y.IsSame(x)));
  if (!e) return null;
  if (after.find((y) => y.IsSame(e))!.Orientation() !== e.Orientation()) nf = oc.TopoDS.Face(nf.Reversed());
  return nf;
}

function faceWithNormal(shape: Solid, faceId: number): { face: Face; n: V3 } {
  const face = findFace(shape, faceId);
  if (!face) throw new Error("face not found");
  return { face, n: face.geomType === "PLANE" ? norm3(face.normalAt().toTuple() as V3) : normalAtUV(face, 0.5, 0.5) };
}

/**
 * The faces a push/pull of `faceIds` moves, each with its direction: the faces themselves and,
 * for flat ones, the fillets they carry along. Used for an instant (mesh) preview while dragging;
 * throws for a curved wall, which doesn't move that way (the real preview is shown instead).
 * `prism`: the faces round them aren't all walls straight along the way they move — the preview
 * stretching them (Viewport.showGhostDeformed) would be wrong: show the faces' prisms instead.
 */
export function pushPullMoves(shape: Solid, faceIds: number[]): { moves: Map<number, V3>; prism: boolean } {
  const out = new Map<number, V3>();
  const selected = new Set(faceIds);
  for (const id of faceIds) {
    const { face, n } = faceWithNormal(shape, id);
    // A curved wall grows round its section rather than sliding one way: no instant preview.
    if (wallSection(face)) throw new Error("curved wall: no instant preview");
    out.set(id, n);
    if (face.geomType === "PLANE") for (const g of tangentChain(shape, face, n)) if (!selected.has(g.hashCode) && !out.has(g.hashCode)) out.set(g.hashCode, n);
  }
  // (stretching anything else — a heart's curved lobes round a small flat face on its top — dragged a whole lobe out
  // while Apply cut a slot)
  const moved = shape.faces.filter((f) => out.has(f.hashCode));
  const prism = shape.faces.some((g) => !out.has(g.hashCode) && moved.some((f) => f.edges.some((e) => g.edges.some((x) => x.isSame(e))) && !wallAlong(g, out.get(f.hashCode)!)));
  return { moves: out, prism };
}

/**
 * Where each of `pts` goes per mm of a push/pull of `faceIds` (see pushPullMoves): the way of a moved face it lies on,
 * none ([0, 0, 0]) if it is on none — e.g. a linked dimension's ends, for its preview. Throws as pushPullMoves.
 */
export function pushPullPointMoves(shape: Solid, faceIds: number[], pts: V3[]): V3[] {
  const moves = [...pushPullMoves(shape, faceIds).moves].map(([id, n]) => ({ face: findFace(shape, id), n }));
  const [lo, hi] = shape.boundingBox.bounds;
  const tol = 1e-5 * Math.max(1, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
  return pts.map((p) => moves.find((m) => m.face && distToFace(m.face, p) < tol)?.n ?? [0, 0, 0]);
}

/** Push (negative) or pull (positive) a face of a solid along its normal, modifying that solid. */
export function pushPull(shape: Solid, faceId: number, distance: number): Solid {
  const f = faceWithNormal(shape, faceId);
  if (distance === 0) return shape;
  return pushPullOrSplit(shape, [f], distance);
}

/** Push/pull several faces of one solid by the same distance (each along its own normal). */
export function pushPullMany(shape: Solid, faceIds: number[], distance: number): Solid {
  // Faces are all looked up on the original shape so face ids stay valid.
  const faces = faceIds.map((id) => faceWithNormal(shape, id));
  if (distance === 0) return shape;
  return pushPullOrSplit(shape, faces, distance);
}

/**
 * Push/pull, checked (checkedPushPull); if OpenCascade gets it wrong or fails, flat faces all facing one way are tried
 * again on the solid cut in 4 (splitPushPull) — a shell's inside face pulled out: 2 pieces and less volume at once,
 * right this way (9 s). Throws the first error if that doesn't work either.
 */
function pushPullOrSplit(shape: Solid, picked: { face: Face; n: V3 }[], distance: number): Solid {
  let first: unknown;
  try {
    return checkedPushPull(shape, pushPullFaces(shape, picked, distance), distance);
  } catch (e) {
    first = e;
  }
  // A preview's booleans glue (see `previewing`), which assumes faces don't cross: pushed on past the solid's far side
  // (a groove run out through the back of a plate) it gained volume — the drag said "wrong" where Apply works. Again
  // without it.
  if (previewing) {
    previewing = false;
    try {
      return checkedPushPull(shape, pushPullFaces(shape, picked, distance), distance);
    } catch {
      // (wrong this way too: the split below, as a preview)
    } finally {
      previewing = true;
    }
  }
  const r = splitPushPull(shape, picked, distance);
  if (r) return r;
  throw first;
}

/**
 * Push/pull on the solid cut in 4 — two cuts through the middle of the faces, both along their normal — each piece's
 * parts of the faces pushed (a quarter of a hollow, rounded solid is a much simpler job for OpenCascade), the pieces
 * joined again and the cut lines merged away on free-form faces. Flat faces facing one way only; null if it can't.
 */
function splitPushPull(shape: Solid, picked: { face: Face; n: V3 }[], distance: number): Solid | null {
  const n = picked[0].n;
  if (!picked.every(({ face, n: m }) => face.geomType === "PLANE" && dot3(m, n) > 1 - 1e-9)) return null;
  try {
    // Where the faces are: their box (a part of one after the cuts lies inside it, on its plane)
    const boxes = picked.map(({ face }) => face.boundingBox.bounds as [V3, V3]);
    const lo = [0, 1, 2].map((k) => Math.min(...boxes.map((b) => b[0][k]))), hi = [0, 1, 2].map((k) => Math.max(...boxes.map((b) => b[1][k])));
    const c: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const levels = picked.map(({ face }) => dot3(face.center.toTuple() as V3, n));
    const a1 = norm3(cross3(Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], n)), a2 = norm3(cross3(n, a1));
    const cut = (s: Solid, a: V3) => Object.values(splitByPlane(s, c, a)).flatMap((h) => (h ? solidPieces(h) : []));
    const pieces = cut(shape, a1).flatMap((h) => cut(h, a2));
    if (pieces.length < 2) return null;
    const tol = 1e-4;
    const part = (f: Face) => {
      if (f.geomType !== "PLANE" || dot3(norm3(f.normalAt().toTuple() as V3), n) < 1 - 1e-9) return false;
      const p = f.center.toTuple() as V3;
      return levels.some((l) => Math.abs(dot3(p, n) - l) < tol) && [0, 1, 2].every((k) => p[k] > lo[k] - tol && p[k] < hi[k] + tol);
    };
    if (!pieces.some((q) => q.faces.some(part))) return null;
    // Every piece the same way, else they don't match (a step, a sharp corner beside a rounded one): the rim moved with
    // the faces on all of them — or, if one can't, on none (square edges; fillet them afterwards)
    const pushAll = (rim: "must" | "none") => pieces.map((q) => {
      const parts = q.faces.filter(part);
      return parts.length ? checkedPushPull(q, pushPullFaces(q, parts.map((face) => ({ face, n })), distance, rim), distance) : q;
    });
    let pushed: Solid[];
    try {
      pushed = pushAll("must");
    } catch {
      pushed = pushAll("none");
    }
    const joined = booleanOp("union", pushed[0], pushed.slice(1));
    // The cut lines left on free-form faces (an analytic face is whole again already): merged
    const h = (p: V3, a: V3) => Math.abs(dot3(sub3(p, c), a));
    const onCut = (e: Edge) => [0, 0.5, 1].every((t) => { const p = e.pointAt(t).toTuple() as V3; return h(p, a1) < tol || h(p, a2) < tol; });
    return checkedPushPull(shape, mergeCoincidentFaces(joined, onCut), distance);
  } catch {
    return null;
  }
}

/**
 * A push/pull's result, refused if it's plainly wrong — OpenCascade sometimes gives a solid its check calls valid that
 * isn't the push/pull at all (a shell's inside face pulled out: two pieces, less volume; others: nothing left).
 * Pulled out (+) it must have more volume and no more pieces; pushed in (−) less volume (it may come apart: a slot
 * cut right across a plate).
 */
function checkedPushPull(before: Solid, after: Solid, distance: number): Solid {
  const n0 = solidPieces(before).length, n1 = solidPieces(after).length;
  const dv = solidVolume(after) - solidVolume(before), tiny = 1e-9 * Math.max(1, Math.abs(solidVolume(before)));
  const why = !n1 ? "nothing was left"
    : distance > 0 && n1 > n0 ? "it came apart in pieces"
    : distance > 0 ? (dv > tiny ? "" : "it lost volume instead of gaining it")
    : dv < -tiny ? "" : "it gained volume instead of losing it";
  if (why) throw new Error(`Push/Pull: OpenCascade got this one wrong (${why}) — nothing changed; try a smaller distance, or divide the face first`);
  return after;
}

// ---------------------------------------------------------------- split face

/** A straight edge of a planar face usable as a reference for a guide line. */
export interface RefEdge {
  id: number;
  a: V3;
  b: V3;
  /** Unit direction inside the face plane, perpendicular to the edge, pointing into the face. */
  inward: V3;
  /** Extent of the face measured from this edge along `inward`. */
  width: number;
}

const sub3 = (p: V3, q: V3): V3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const dot3 = (p: V3, q: V3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const cross3 = (p: V3, q: V3): V3 => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
const norm3 = (p: V3): V3 => {
  const l = Math.hypot(...p) || 1;
  return [p[0] / l, p[1] / l, p[2] / l];
};

const edgeFacesCache = new WeakMap<object, Map<number, number[]>>();
/** Ids of the faces an edge bounds (usually two) — from a table made once per shape (thousands of faces: not each face asked each time). */
export function edgeFaceIds(shape: Shape, edgeId: number): number[] {
  let table = edgeFacesCache.get(shape);
  if (!table) {
    table = new Map();
    for (const f of shape.faces) {
      const fid = f.hashCode;
      for (const e of f.edges) {
        const l = table.get(e.hashCode) ?? table.set(e.hashCode, []).get(e.hashCode)!;
        if (!l.includes(fid)) l.push(fid);
      }
    }
    edgeFacesCache.set(shape, table);
  }
  return table.get(edgeId) ?? [];
}

/**
 * The side wall a face is part of (double-click in Face mode): the faces joined to it edge to edge that all run between
 * the same two parallel flat faces it touches (its caps) — a pushed-up outline's strips (a keychain plate's ~30), a
 * prism's sides. Null when there's nothing more to it: no such pair of caps (a sphere, a sweep), more than one pair (a
 * box's side lies between two pairs: which wall is meant can't be told), or the face alone.
 */
export function sideWallFaceIds(shape: Shape, faceId: number): number[] | null {
  const faces = new Map(shape.faces.map((f) => [f.hashCode, f]));
  const nearCache = new Map<number, Set<number>>();
  const near = (id: number) => {
    let n = nearCache.get(id);
    if (!n) {
      n = new Set((faces.get(id)?.edges ?? []).flatMap((e) => edgeFaceIds(shape, e.hashCode)));
      n.delete(id);
      nearCache.set(id, n);
    }
    return n;
  };
  if (!faces.has(faceId)) return null;
  const flat = [...near(faceId)].flatMap((id) => {
    const f = faces.get(id)!;
    return f.geomType === "PLANE" ? [{ id, n: norm3(f.normalAt().toTuple() as V3), c: f.center.toTuple() as V3 }] : [];
  });
  const pairs: [number, number][] = [];
  for (let i = 0; i < flat.length; i++)
    for (let j = i + 1; j < flat.length; j++) {
      const [a, b] = [flat[i], flat[j]];
      if (Math.abs(Math.abs(dot3(a.n, b.n)) - 1) < 1e-6 && Math.abs(dot3(sub3(b.c, a.c), a.n)) > 1e-6) pairs.push([a.id, b.id]);
    }
  if (pairs.length !== 1) return null;
  const [a, b] = pairs[0], wall = [faceId], seen = new Set([faceId, a, b]);
  for (let k = 0; k < wall.length; k++)
    for (const id of near(wall[k]))
      if (!seen.has(id)) {
        seen.add(id);
        if (near(id).has(a) && near(id).has(b)) wall.push(id);
      }
  return wall.length > 1 ? wall : null;
}

/** The edges round a set of faces of a solid: each edge of theirs that also bounds a face not in the set (a side wall's top and bottom rims). */
export function facesBorderEdgeIds(shape: Shape, faceIds: Set<number>): Set<number> {
  const out = new Set<number>();
  for (const f of shape.faces)
    if (faceIds.has(f.hashCode)) for (const e of f.edges) if (edgeFaceIds(shape, e.hashCode).some((id) => !faceIds.has(id))) out.add(e.hashCode);
  return out;
}

/** Straight edges of a planar face (with the face normal), or null if the face is not planar. */
/** A straight edge: a line, or a spline that runs straight (a solid stretched per axis before, an imported STEP...). */
function isStraightEdge(e: Edge): boolean {
  if (e.geomType === "LINE") return true;
  if (e.geomType !== "BSPLINE_CURVE" && e.geomType !== "BEZIER_CURVE") return false;
  const a = e.startPoint.toTuple() as V3, b = e.endPoint.toTuple() as V3, len = Math.hypot(...sub3(b, a));
  if (len < 1e-9) return false;
  const u = norm3(sub3(b, a)), tol = 1e-6 * Math.max(1, len);
  return [0.13, 0.31, 0.5, 0.69, 0.87].every((t) => {
    const w = sub3(e.pointAt(t).toTuple() as V3, a), along = dot3(w, u);
    return Math.hypot(w[0] - u[0] * along, w[1] - u[1] * along, w[2] - u[2] * along) < tol;
  });
}

export function faceRefEdges(shape: Shape, faceId: number): { normal: V3; edges: RefEdge[] } | null {
  const face = findFace(shape, faceId);
  if (!face || face.geomType !== "PLANE") return null;
  const n = face.normalAt(face.center).normalized().toTuple() as V3;
  const c = face.center.toTuple() as V3;
  const pts = face.edges.flatMap((e) => [e.startPoint.toTuple() as V3, e.endPoint.toTuple() as V3]);
  const edges: RefEdge[] = [];
  for (const e of face.edges) {
    if (!isStraightEdge(e)) continue;
    const a = e.startPoint.toTuple() as V3;
    const b = e.endPoint.toTuple() as V3;
    let p = norm3(cross3(n, norm3(sub3(b, a))));
    if (dot3(sub3(c, a), p) < 0) p = [-p[0], -p[1], -p[2]];
    const width = Math.max(...pts.map((q) => dot3(sub3(q, a), p)));
    edges.push({ id: e.hashCode, a, b, inward: p, width });
  }
  return { normal: n, edges };
}

// ---------------------------------------------------------------- move edges

/** End points of an edge, or null if there is no such edge. */
export function edgeEnds(shape: Shape, edgeId: number): [V3, V3] | null {
  const e = shape.edges.find((x) => x.hashCode === edgeId);
  return e ? [e.startPoint.toTuple() as V3, e.endPoint.toTuple() as V3] : null;
}

/** End points of a straight edge; null for any other edge. */
export function lineOfEdge(shape: Shape, edgeId: number): [V3, V3] | null {
  const e = shape.edges.find((x) => x.hashCode === edgeId);
  return e && isStraightEdge(e) ? [e.startPoint.toTuple() as V3, e.endPoint.toTuple() as V3] : null;
}

/** Centre, axis (unit, either way round) and radius of a circle / arc edge; null for any other edge. */
export function circleOfEdge(shape: Shape, edgeId: number): { center: V3; normal: V3; r: number } | null {
  const e = shape.edges.find((x) => x.hashCode === edgeId);
  if (!e || e.geomType !== "CIRCLE") return null;
  // (three points on it: the centre of the circle through them, exact for a circle)
  const [p, q, s] = [0, 1 / 3, 2 / 3].map((t) => e.pointAt(t).toTuple() as V3);
  const a = sub3(q, p), b = sub3(s, p), n = cross3(a, b), nn = dot3(n, n);
  if (nn < 1e-18) return null;
  const k1 = cross3(n, a), k2 = cross3(b, n), aa = dot3(a, a), bb = dot3(b, b);
  const center: V3 = [0, 1, 2].map((i) => p[i] + (bb * k1[i] + aa * k2[i]) / (2 * nn)) as V3;
  const len = Math.sqrt(nn);
  return { center, normal: n.map((x) => x / len) as V3, r: Math.hypot(...sub3(p, center)) };
}

/**
 * Fit to paths: each circle (a flat face of one circle edge) sized and moved in its own plane to touch both paths — where
 * its plane crosses each path (the crossing nearest its centre), its diameter the distance between the two points, its
 * centre their middle; facing as it did. A belt (two circles' arcs joined by their outside tangent lines — J in the
 * sketch; a slot, a capsule): each end circle keeps its size, moved to touch the path crossing on its side — the belt
 * only longer or shorter, along the line between the two crossings (an even-thickness strap between two outlines).
 * Null for a face whose plane misses a path, a belt too short for its ends, or another face.
 * (Each path walked in 200 steps an edge, a crossing then found by halving: exact to ~1e-12 of the edge, instant.)
 */
export function fitCirclesToPaths(circles: Face[], paths: [Wire, Wire]): (Face | null)[] {
  const crossings = (w: Wire, c: V3, n: V3): V3[] => {
    const out: V3[] = [];
    for (const e of w.edges) {
      const at = (t: number) => e.pointAt(t).toTuple() as V3;
      const side = (p: V3) => dot3(sub3(p, c), n);
      let t0 = 0, s0 = side(at(0));
      if (s0 === 0) out.push(at(0));
      for (let i = 1; i <= 200; i++) {
        const t1 = i / 200, p1 = at(t1), s1 = side(p1);
        if (s1 === 0) out.push(p1);
        else if (s0 !== 0 && s0 < 0 !== s1 < 0) {
          let a = t0, b = t1;
          for (let k = 0; k < 40; k++) {
            const m = (a + b) / 2;
            if (side(at(m)) < 0 === s0 < 0) a = m;
            else b = m;
          }
          out.push(at((a + b) / 2));
        }
        t0 = t1;
        s0 = s1;
      }
    }
    return out;
  };
  return circles.map((f) => {
    const belt = beltOf(f);
    if (belt) {
      const n = norm3(f.normalAt().toTuple() as V3), mid: V3 = [0, 1, 2].map((k) => (belt[0].center[k] + belt[1].center[k]) / 2) as V3;
      const nearest = (ps: V3[]) => ps.reduce<V3 | null>((b, p) => (!b || Math.hypot(...sub3(p, mid)) < Math.hypot(...sub3(b, mid)) ? p : b), null);
      const p = nearest(crossings(paths[0], mid, n)), q = nearest(crossings(paths[1], mid, n));
      if (!p || !q) return null;
      // (each end to the crossing on its side: the pairing with the ends nearer)
      const d = (c: { center: V3 }, x: V3) => Math.hypot(...sub3(c.center, x));
      const [A, B] = d(belt[0], p) + d(belt[1], q) <= d(belt[0], q) + d(belt[1], p) ? belt : [belt[1], belt[0]];
      const u = norm3(sub3(q, p));
      const cA: V3 = [p[0] + u[0] * A.r, p[1] + u[1] * A.r, p[2] + u[2] * A.r], cB: V3 = [q[0] - u[0] * B.r, q[1] - u[1] * B.r, q[2] - u[2] * B.r];
      const made = beltFace(cA, A.r, cB, B.r, n);
      return made && (dot3(made.normalAt().toTuple() as V3, n) < 0 ? made.flipOrientation() : made);
    }
    if (f.edges.length !== 1 || f.edges[0].geomType !== "CIRCLE") return null;
    const circle = circleOfEdge(f as unknown as Shape, f.edges[0].hashCode);
    if (!circle) return null;
    const n = f.normalAt().toTuple() as V3;
    const nearest = (ps: V3[]) => ps.reduce<V3 | null>((b, p) => (!b || Math.hypot(...sub3(p, circle.center)) < Math.hypot(...sub3(b, circle.center)) ? p : b), null);
    const a = nearest(crossings(paths[0], circle.center, n)), b = nearest(crossings(paths[1], circle.center, n));
    if (!a || !b) return null;
    const r = Math.hypot(...sub3(a, b)) / 2;
    if (!(r > 1e-6)) return null;
    const mid: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    return makeCircleFace({ origin: mid, x: [1, 0, 0], y: [0, 1, 0], z: n }, mid, r);
  });
}

/**
 * A flat face's belt: two circle arcs joined by two straight lines, each touching both arcs (their outside tangents —
 * J in the sketch, a slot, a capsule): its two circles. Null for any other face.
 */
/** Whether a flat face is a belt (see beltOf). */
export function isBeltFace(f: Face): boolean {
  return !!beltOf(f);
}

function beltOf(f: Face): [{ center: V3; r: number }, { center: V3; r: number }] | null {
  const arcs = f.edges.filter((e) => e.geomType === "CIRCLE"), lines = f.edges.filter((e) => e.geomType === "LINE");
  if (f.edges.length !== 4 || arcs.length !== 2 || lines.length !== 2) return null;
  const cs = arcs.map((e) => circleOfEdge(f as unknown as Shape, e.hashCode));
  if (cs.some((c) => !c)) return null;
  const [c1, c2] = cs as { center: V3; r: number }[];
  // (each line touching both circles: square to the radius at its ends)
  const touches = (l: Edge) => [l.startPoint.toTuple() as V3, l.endPoint.toTuple() as V3].every((p) => {
    const t = norm3(sub3(l.endPoint.toTuple() as V3, l.startPoint.toTuple() as V3));
    return [c1, c2].some((c) => Math.abs(Math.hypot(...sub3(p, c.center)) - c.r) < 1e-6 * Math.max(1, c.r) && Math.abs(dot3(norm3(sub3(p, c.center)), t)) < 1e-6);
  });
  return lines.every(touches) && Math.hypot(...sub3(c1.center, c2.center)) > Math.abs(c1.r - c2.r) + 1e-9 ? [{ center: c1.center, r: c1.r }, { center: c2.center, r: c2.r }] : null;
}

/** The belt round two circles (centres a, b; radii ra, rb) in the plane square to `n` through them: each circle's far arc and the two outside tangent lines. Null if one circle would hold the other. */
export function beltFace(a: V3, ra: number, b: V3, rb: number, n: V3): Face | null {
  const d = Math.hypot(...sub3(b, a));
  if (!(d > Math.abs(ra - rb) + 1e-6)) return null;
  const x = norm3(sub3(b, a)), y = norm3(cross3(n, x));
  const at = (c: V3, r: number, ang: number): V3 => [0, 1, 2].map((k) => c[k] + r * (Math.cos(ang) * x[k] + Math.sin(ang) * y[k])) as V3;
  // (the tangent points: at ±phi from the line between the centres, phi = acos((ra − rb) / d))
  const phi = Math.acos((ra - rb) / d);
  const a1 = at(a, ra, phi), a2 = at(a, ra, -phi), b1 = at(b, rb, phi), b2 = at(b, rb, -phi);
  const V = (p: V3) => new Vector(p);
  const edges = [
    makeThreePointArc(V(a1), V(at(a, ra, Math.PI)), V(a2)),
    makeLine(V(a2), V(b2)),
    makeThreePointArc(V(b2), V(at(b, rb, 0)), V(b1)),
    makeLine(V(b1), V(a1)),
  ];
  const face = makeFace(assembleWire(edges));
  return isValidShape(face) ? face : null;
}

/** Id of the edge running between `a` and `b` (either direction), if any. */
export function edgeBetween(shape: Shape, a: V3, b: V3, tol = 1e-5): number | null {
  const near = (p: V3, q: V3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < tol;
  for (const e of shape.edges) {
    const s = e.startPoint.toTuple() as V3, t = e.endPoint.toTuple() as V3;
    if ((near(s, a) && near(t, b)) || (near(s, b) && near(t, a))) return e.hashCode;
  }
  return null;
}

/** The straight edges lying along the segment a–b (it whole, or the pieces of it a later split left). */
export function edgesOnSegment(shape: Shape, a: V3, b: V3, tol = 1e-5): number[] {
  const ab = sub3(b, a), len2 = dot3(ab, ab);
  const on = (p: V3) => {
    const t = len2 > 0 ? Math.max(0, Math.min(1, dot3(sub3(p, a), ab) / len2)) : 0;
    return Math.hypot(...sub3(p, [a[0] + t * ab[0], a[1] + t * ab[1], a[2] + t * ab[2]])) < tol;
  };
  return shape.edges.filter((e) => on(e.startPoint.toTuple() as V3) && on(e.endPoint.toTuple() as V3) && isStraightEdge(e)).map((e) => e.hashCode);
}

export const MOVE_EDGE_REFUSED = "Move edge: the edge must be straight, and the faces at its ends flat with straight edges meeting its ends (no curves or fillets there)";

/**
 * Whether these edges of a shape form one closed loop (a single closed edge — a circle — or edges
 * end to end back to the start): each corner shared by exactly two of them, all connected.
 */
export function isEdgeLoop(shape: Shape, edgeIds: number[]): boolean {
  const edges = shape.edges.filter((e) => edgeIds.includes(e.hashCode));
  if (!edges.length || edges.length !== new Set(edgeIds).size) return false;
  const count = new Map<string, number>();
  for (const e of edges) for (const p of [e.startPoint, e.endPoint]) count.set(ptKey(p.toTuple() as V3), (count.get(ptKey(p.toTuple() as V3)) ?? 0) + 1);
  if ([...count.values()].some((n) => n !== 2)) return false;
  try {
    return chainEdges(edges).length === edges.length;
  } catch {
    return false; // (two separate loops)
  }
}

/** A flat face filling a closed loop of a shape's edges (see isEdgeLoop); throws if the loop isn't flat. */
/** edgeLoopFace's faces (or its refusal) by solid and loop, for Offset: it asks again for each value while dragging. */
const loopFaces = new WeakMap<object, Map<string, Face | Error>>();

export function edgeLoopFace(shape: Shape, edgeIds: number[], onFace?: number, seamless = false): Face {
  // (remembered only for Offset — it passes `onFace` and only reads the face; Duplicate makes an object of it: its own)
  if (onFace === undefined) return edgeLoopFaceOnce(shape, edgeIds, onFace, seamless);
  const key = `${onFace}|${seamless}|${[...edgeIds].sort((a, b) => a - b).join(",")}`;
  let known = loopFaces.get(shape.wrapped);
  if (!known) loopFaces.set(shape.wrapped, (known = new Map()));
  let got = known.get(key);
  if (got === undefined) {
    try {
      got = edgeLoopFaceOnce(shape, edgeIds, onFace, seamless);
    } catch (e) {
      got = e instanceof Error ? e : new Error(String(e));
    }
    known.set(key, got);
  }
  if (got instanceof Error) throw got;
  return got;
}

function edgeLoopFaceOnce(shape: Shape, edgeIds: number[], onFace?: number, seamless = false): Face {
  // Each edge made again from its curve where it is (a solid's edges can carry a placement — e.g. a part moved — which
  // Offset would apply a second time, the grown face landing off its plane), keeping its kind (a circle stays one).
  const edges = chainEdges(shape.edges.filter((e) => edgeIds.includes(e.hashCode))).map((e) => {
    const c = oc.BRep_Tool.Curve(e.wrapped, 0, 0);
    const mk = new oc.BRepBuilderAPI_MakeEdge(c.returnValue as never, c.First as never, c.Last as never);
    try {
      const ne = mk.Edge();
      return cast(e.wrapped.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED ? ne.Reversed() : ne) as Edge;
    } finally {
      mk.delete();
    }
  });
  const notFlat = "Duplicate: the loop isn't flat — only a flat loop becomes a face";
  const host = onFace === undefined ? undefined : findFace(shape, onFace);
  const build = (w: Wire): Face => {
    try {
      const f = makeFace(w);
      if (f.geomType === "PLANE" && isValidShape(f)) return f;
    } catch {
      // (on the face it lies on, below)
    }
    if (!host || host.geomType !== "PLANE") throw new Error(notFlat);
    // With `onFace`: on the plane of the flat face the loop lies on — an outline fitted by an older Scale stands a hair
    // off a plane of its own (Offset on the top oval of a stretched cylinder pushed up: refused as not flat)
    const mk = new oc.BRepBuilderAPI_MakeFace(oc.BRep_Tool.Surface(host.wrapped) as never, w.wrapped, true);
    try {
      if (!mk.IsDone()) throw new Error(notFlat);
      const f = mended(cast(mk.Face()) as unknown as Shape3D) as unknown as Face;
      if (!isValidShape(f)) throw new Error(notFlat);
      return f;
    } finally {
      mk.delete();
    }
  };
  let wire = assembleWire(edges);
  if (seamless) {
    // (`seamless`: the loop as one periodic curve — see seamlessEdge)
    const tmp: { delete(): void }[] = [];
    try {
      const plane = host?.geomType === "PLANE" ? { o: host.center.toTuple() as V3, n: norm3(host.normalAt(host.center).toTuple() as V3) } : undefined;
      const one = seamlessEdge(wire, <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o), plane);
      if (one) wire = assembleWire([one]);
    } finally {
      for (const o of tmp) o.delete();
    }
  }
  let face = build(wire);
  // A hole's edges run the other way round: its face would shrink when Offset grows it — then the wire turned round
  try {
    const area = measureArea(face), grown = measureArea(offsetPlanar(face, 1e-3 * Math.sqrt(area), true));
    if (grown < area) face = build(cast(wire.wrapped.Reversed()) as Wire);
  } catch {
    // (no grown copy to tell by: as it is)
  }
  if (face.geomType !== "PLANE" || !isValidShape(face)) throw new Error(notFlat);
  return face;
}

/**
 * Close (Shift+H): faces that leave openings — a cylinder's side copied off it (a tube), an open box, several face
 * objects together — sewn, each opening (a loop of edges only one face has) filled: a hole in a face with that face's
 * own surface (a sphere with a hole: whole again), any other with a flat face; made a solid, outside out. Throws (a
 * message) if such an opening isn't flat, the faces don't sew into one piece, or there's no inside.
 */
export function closeShapes(shapes: Shape[]): Solid {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const sew = keep(new oc.BRepBuilderAPI_Sewing(1e-4, true, true, true, false));
    for (const sh of shapes) for (const f of sh.faces) sew.Add(f.wrapped);
    sew.Perform(keep(new oc.Message_ProgressRange()));
    // The openings: the free edges, grouped into loops by their shared ends
    const free: Edge[] = [];
    for (let i = 1; i <= sew.NbFreeEdges(); i++) free.push(cast(sew.FreeEdge(i)) as Edge);
    if (!free.length) throw new Error("Close: it has no openings — it's closed already");
    // A hole in a face (all its edges free) is filled with the face's own surface — a sphere's, a cylinder's, curved
    // or flat: the face rebuilt without that loop
    const isFree = (e: unknown) => free.some((f) => f.wrapped.IsSame(e as never));
    const faces: unknown[] = [];
    let left = [...free];
    const fx = keep(new oc.TopExp_Explorer(keep(sew.SewedShape()), oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
    for (; fx.More(); fx.Next()) {
      const face = oc.TopoDS.Face(fx.Current());
      const fwd = oc.TopoDS.Face((face as unknown as { Oriented(o: unknown): unknown }).Oriented(oc.TopAbs_Orientation.TopAbs_FORWARD) as never);
      // A sphere / torus whose only edges are openings, its seam and poles (a hole running over the seam: OpenCascade
      // makes it part of the outline) — filled, it's the whole surface
      const kind = new Face(face).geomType;
      if (kind === "SPHERE" || kind === "TORUS") {
        const own: unknown[] = [];
        const ex = keep(new oc.TopExp_Explorer(face, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
        for (; ex.More(); ex.Next()) own.push(ex.Current());
        const edge = (e: unknown) => oc.TopoDS.Edge(e as never);
        const open = own.filter((e) => isFree(e));
        if (open.length && own.every((e) => isFree(e) || oc.BRep_Tool.Degenerated(edge(e)) || oc.BRep_Tool.IsClosed(edge(e), face))) {
          const v = kind === "SPHERE" ? Math.PI / 2 : Math.PI;
          const mk = keep(new oc.BRepBuilderAPI_MakeFace(keep(oc.BRep_Tool.Surface(face)) as never, 0, 2 * Math.PI, kind === "SPHERE" ? -v : 0, kind === "SPHERE" ? v : 2 * Math.PI, 1e-7));
          const whole = mk.IsDone() ? mk.Face() : null;
          if (whole && isValidShape(new Face(whole))) {
            faces.push(face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED ? oc.TopoDS.Face(whole.Reversed()) : whole);
            left = left.filter((e) => !open.some((m) => (m as { IsSame(o: unknown): boolean }).IsSame(e.wrapped)));
            continue;
          }
        }
      }
      const outer = oc.BRepTools.OuterWire(fwd);
      const wires: { w: unknown; edges: unknown[]; filled: boolean }[] = [];
      const wx = keep(new oc.TopExp_Explorer(fwd, oc.TopAbs_ShapeEnum.TopAbs_WIRE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
      for (; wx.More(); wx.Next()) {
        const w = oc.TopoDS.Wire(wx.Current());
        const edges: unknown[] = [];
        const ex = keep(new oc.TopExp_Explorer(w, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
        for (; ex.More(); ex.Next()) edges.push(ex.Current());
        wires.push({ w, edges, filled: !w.IsSame(outer) && edges.length > 0 && edges.every(isFree) });
      }
      if (!wires.some((x) => x.filled)) { faces.push(face); continue; }
      const nf = fwd.EmptyCopied();
      const b = keep(new oc.TopoDS_Builder());
      for (const x of wires) if (!x.filled) b.Add(nf, x.w as never);
      const made = oc.TopoDS.Face((nf as unknown as { Oriented(o: unknown): unknown }).Oriented(face.Orientation()) as never);
      if (!isValidShape(new Face(made))) { faces.push(face); continue; } // (left open: tried as a flat opening below)
      faces.push(made);
      const filled = wires.filter((x) => x.filled).flatMap((x) => x.edges) as { IsSame(o: unknown): boolean }[];
      left = left.filter((e) => !filled.some((m) => m.IsSame(e.wrapped)));
    }
    const loops: Edge[][] = [];
    while (left.length) {
      const loop = [left.shift()!];
      const keys = new Set(loop.flatMap((e) => [ptKey(e.startPoint.toTuple() as V3), ptKey(e.endPoint.toTuple() as V3)]));
      for (let grew = true; grew; ) {
        grew = false;
        for (let i = left.length - 1; i >= 0; i--) {
          const e = left[i], a = ptKey(e.startPoint.toTuple() as V3), b = ptKey(e.endPoint.toTuple() as V3);
          if (!keys.has(a) && !keys.has(b)) continue;
          loop.push(e);
          keys.add(a).add(b);
          left.splice(i, 1);
          grew = true;
        }
      }
      loops.push(loop);
    }
    const caps = loops.map((loop) => {
      let face: Face;
      try {
        face = makeFace(assembleWire(chainEdges(loop)));
      } catch {
        throw new Error("Close: an opening isn't a flat, closed loop — only flat openings and holes in a face can be filled");
      }
      if (face.geomType !== "PLANE" || !isValidShape(face)) throw new Error("Close: an opening isn't flat — only flat openings and holes in a face can be filled");
      return face;
    });
    const sew2 = keep(new oc.BRepBuilderAPI_Sewing(1e-4, true, true, true, false));
    for (const f of faces) sew2.Add(f as never);
    for (const c of caps) sew2.Add(c.wrapped);
    sew2.Perform(keep(new oc.Message_ProgressRange()));
    const sewn = keep(sew2.SewedShape());
    const shells: unknown[] = [...iterTopo(sewn, "shell")];
    // (one face — a sphere with its hole filled — comes back from the sewing as just the face: put in a shell)
    const lone = [...iterTopo(sewn, "face")];
    if (!shells.length && lone.length === 1) {
      const sb = keep(new oc.TopoDS_Builder());
      const sh = keep(new oc.TopoDS_Shell());
      sb.MakeShell(sh);
      sb.Add(sh, lone[0] as never);
      shells.push(sh);
    }
    if (shells.length !== 1) throw new Error("Close: the faces don't join into one piece — select faces that meet edge to edge");
    const shell = keep(oc.TopoDS.Shell(shells[0] as never));
    if (!oc.BRep_Tool.IsClosed(shell)) throw new Error("Close: some openings are left — the faces don't meet edge to edge");
    const made = keep(new oc.BRepBuilderAPI_MakeSolid(shell)).Solid();
    oc.BRepLib.OrientClosedSolid(made);
    const solid = (cast(made) as Solid).simplify() as Solid;
    if (!isValidShape(solid) || !(solidVolume(solid) > 1e-9)) throw new Error("Close: the result has no inside (a flat face? Push/Pull it instead)");
    return solid;
  } finally {
    for (const o of tmp) o.delete();
  }
}

/** True if every face is flat and every edge straight. */
export function isPolyhedral(shape: Shape): boolean {
  return shape.faces.every((f) => f.geomType === "PLANE") && shape.edges.every((e) => e.geomType === "LINE");
}

const add3 = (p: V3, q: V3): V3 => [p[0] + q[0], p[1] + q[1], p[2] + q[2]];
const ptKey = (p: V3) => p.map((x) => Math.round(x * 1e5)).join();

/** The corners (point keys) moved with the given edges; null unless they're all straight. */
function movedCorners(shape: Shape, edgeIds: Set<number>): Set<string> | null {
  const moved = new Set<string>();
  for (const e of shape.edges) {
    if (!edgeIds.has(e.hashCode)) continue;
    if (e.geomType !== "LINE") return null;
    moved.add(ptKey(e.startPoint.toTuple() as V3));
    moved.add(ptKey(e.endPoint.toTuple() as V3));
  }
  return moved.size ? moved : null;
}

/** Whether a face has one of these corners. */
const hasCorner = (f: Face, moved: Set<string>) => f.edges.some((e) => moved.has(ptKey(e.startPoint.toTuple() as V3)) || moved.has(ptKey(e.endPoint.toTuple() as V3)));

/** Whether an edge starts or ends at one of these corners. */
const edgeAtCorner = (e: Face["edges"][number], moved: Set<string>) => moved.has(ptKey(e.startPoint.toTuple() as V3)) || moved.has(ptKey(e.endPoint.toTuple() as V3));

/**
 * Whether `moveEdges` can move these edges: they're straight, the faces round their corners are flat
 * and the edges meeting those corners straight (curved edges elsewhere on those faces, and curved
 * faces elsewhere on the solid, stay as they are).
 */
export function canMoveEdges(shape: Shape, edgeIds: Set<number>): boolean {
  const moved = movedCorners(shape, edgeIds);
  return !!moved && shape.faces.filter((f) => hasCorner(f, moved)).every((f) => f.geomType === "PLANE" && f.edges.every((e) => e.geomType === "LINE" || !edgeAtCorner(e, moved)));
}

/** Edges put in order end to end (for a wire). */
function chainEdges<E extends { startPoint: { toTuple(): number[] }; endPoint: { toTuple(): number[] } }>(edges: E[]): E[] {
  const ends = (e: E) => [ptKey(e.startPoint.toTuple() as V3), ptKey(e.endPoint.toTuple() as V3)];
  const left = [...edges], out = [left.shift()!];
  let [head, tail] = ends(out[0]);
  while (left.length) {
    const i = left.findIndex((e) => ends(e).includes(tail));
    if (i >= 0) {
      const [a, b] = ends(left[i]);
      tail = a === tail ? b : a;
      out.push(left.splice(i, 1)[0]);
      continue;
    }
    const j = left.findIndex((e) => ends(e).includes(head));
    if (j < 0) throw new Error("Move edge: a face boundary is not a closed loop");
    const [a, b] = ends(left[j]);
    head = a === head ? b : a;
    out.unshift(left.splice(j, 1)[0]);
  }
  return out;
}

/**
 * Copies of edges as paths (Shift+D on edges): the edges in runs joined end to end, one path each, in order along it
 * (any edges — straight, arcs, curves). A run that branches (three edges at a corner) can't be one line: its edges a
 * path each.
 */
export function edgePaths(shape: Shape | Wire, edgeIds: number[]): Wire[] {
  const picked = [...new Set(edgeIds)].map((id) => shape.edges.find((e) => e.hashCode === id)).filter((e): e is Edge => !!e);
  const ends = (e: Edge) => [ptKey(e.startPoint.toTuple() as V3), ptKey(e.endPoint.toTuple() as V3)];
  // Runs: edges sharing an end point, joined (union–find)
  const root = picked.map((_, i) => i);
  const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i])));
  const at = new Map<string, number>();
  picked.forEach((e, i) => {
    for (const k of ends(e)) {
      const j = at.get(k);
      if (j === undefined) at.set(k, i);
      else root[find(i)] = find(j);
    }
  });
  const runs = new Map<number, Edge[]>();
  picked.forEach((e, i) => runs.set(find(i), [...(runs.get(find(i)) ?? []), e]));
  return [...runs.values()].flatMap((run) => {
    const uses = new Map<string, number>();
    for (const e of run) for (const k of ends(e)) uses.set(k, (uses.get(k) ?? 0) + 1);
    const branched = [...uses.values()].some((n) => n > 2);
    const pieces = branched ? run.map((e) => [e]) : [chainEdges(run)];
    return pieces.map((es) => assembleWire(es.map((e) => e.clone())));
  });
}

/** Wire edges chained into an ordered loop of corner points. */
function loopPoints(edges: { startPoint: { toTuple(): number[] }; endPoint: { toTuple(): number[] } }[]): V3[] {
  const segs = edges.map((e) => [e.startPoint.toTuple() as V3, e.endPoint.toTuple() as V3]);
  const pts: V3[] = [segs[0][0], segs[0][1]];
  segs.splice(0, 1);
  while (segs.length) {
    const end = ptKey(pts[pts.length - 1]);
    const i = segs.findIndex((sg) => ptKey(sg[0]) === end || ptKey(sg[1]) === end);
    if (i < 0) throw new Error("Move edge: a face boundary is not a closed loop");
    const [a, b] = segs.splice(i, 1)[0];
    pts.push(ptKey(a) === end ? b : a);
  }
  if (ptKey(pts[0]) === ptKey(pts[pts.length - 1])) pts.pop();
  return pts;
}

/** Newell normal of a polygon (not normalised; zero for degenerate loops). */
function newell(pts: V3[]): V3 {
  const n: V3 = [0, 0, 0];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    n[0] += (p[1] - q[1]) * (p[2] + q[2]);
    n[1] += (p[2] - q[2]) * (p[0] + q[0]);
    n[2] += (p[0] - q[0]) * (p[1] + q[1]);
  }
  return n;
}

/** Ear-clipping triangulation of a simple polygon; returns index triples. */
function triangulate(pts: V3[], normal: V3): [number, number, number][] {
  // Project onto the polygon plane.
  const n = norm3(normal);
  const u = norm3(Math.abs(n[0]) < 0.9 ? cross3(n, [1, 0, 0]) : cross3(n, [0, 1, 0]));
  const w = cross3(n, u);
  const p2 = pts.map((p) => [dot3(p, u), dot3(p, w)]);
  const area = (a: number[], b: number[], c: number[]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const idx = pts.map((_, i) => i);
  const tris: [number, number, number][] = [];
  let guard = 0;
  while (idx.length > 3 && guard++ < 10000) {
    let clipped = false;
    for (let k = 0; k < idx.length; k++) {
      const i0 = idx[(k + idx.length - 1) % idx.length], i1 = idx[k], i2 = idx[(k + 1) % idx.length];
      const a = p2[i0], b = p2[i1], c = p2[i2];
      if (area(a, b, c) <= 1e-12) continue; // reflex or flat corner
      const inside = idx.some((j) => j !== i0 && j !== i1 && j !== i2 &&
        area(a, b, p2[j]) >= 0 && area(b, c, p2[j]) >= 0 && area(c, a, p2[j]) >= 0);
      if (inside) continue;
      tris.push([i0, i1, i2]);
      idx.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) throw new Error("Move edge: could not split a bent face into triangles");
  }
  if (idx.length === 3) tris.push([idx[0], idx[1], idx[2]]);
  return tris;
}

function polyWire(pts: V3[]) {
  return assembleWire(pts.map((p, i) => makeLine(p, pts[(i + 1) % pts.length])));
}

/**
 * Move the given straight edges of a solid by `v`, reshaping the faces around them (those must be
 * flat with straight edges; the rest — curved faces too — stay as they are). Faces that stay flat
 * stay single faces; faces that bend are split into triangles. Coplanar neighbours are merged again afterwards.
 */
export function moveEdges(shape: Solid, edgeIds: Set<number>, v: V3): Solid {
  if (!canMoveEdges(shape, edgeIds)) throw new Error(MOVE_EDGE_REFUSED);
  const moved = movedCorners(shape, edgeIds)!;
  const mv = (p: V3): V3 => (moved.has(ptKey(p)) ? add3(p, v) : p);
  // Drop corners that collapse onto their neighbour.
  const clean = (pts: V3[]) => pts.filter((p, i) => ptKey(p) !== ptKey(pts[(i + 1) % pts.length]));

  const [lo, hi] = shape.boundingBox.bounds;
  const tol = 1e-6 * Math.max(1, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) + Math.hypot(...v));
  const faces: Face[] = [];
  for (const f of shape.faces) {
    if (!hasCorner(f, moved)) {
      faces.push(f);
      continue;
    }
    if (f.edges.some((e) => e.geomType !== "LINE")) {
      // A face with curved edges (away from the moved corners): rebuilt with its straight edges
      // moved and the curved ones as they are — it must stay flat.
      const n = norm3(f.normalAt().toTuple() as V3), c = f.center.toTuple() as V3;
      if (f.edges.some((e) => [e.startPoint, e.endPoint].some((q) => Math.abs(dot3(sub3(mv(q.toTuple() as V3), c), n)) > tol)))
        throw new Error("Move edge: this would bend a face that has curved edges (move the edge along that face instead)");
      const wire = (w: Wire) =>
        assembleWire(chainEdges(w.edges.flatMap((e) => {
          if (e.geomType !== "LINE") return [e];
          const a = mv(e.startPoint.toTuple() as V3), b = mv(e.endPoint.toTuple() as V3);
          return ptKey(a) === ptKey(b) ? [] : [makeLine(a, b)];
        })));
      faces.push(makeFace(wire(f.clone().outerWire()), f.clone().innerWires().map(wire)));
      continue;
    }
    // outerWire / innerWires delete the face they are called on.
    const loops = [f.clone().outerWire(), ...f.clone().innerWires()].map((w) => loopPoints(w.edges));
    const outer0 = loops[0];
    const outer = clean(outer0.map(mv));
    const holes = loops.slice(1).map((l) => clean(l.map(mv)));
    if (outer.length < 3) continue; // face collapsed to a line
    const n = norm3(newell(outer));
    const flat = Math.hypot(...newell(outer)) > 1e-12 &&
      [outer, ...holes].every((l) => l.every((p) => Math.abs(dot3(sub3(p, outer[0]), n)) < tol));
    if (flat) {
      for (const h of holes) if (dot3(newell(h), n) > 0) h.reverse(); // (against the outline, as in scaleShape)
      faces.push(makeFace(polyWire(outer), holes.filter((h) => h.length >= 3).map(polyWire)));
      continue;
    }
    if (holes.length) throw new Error("Move edge: this would bend a face that has a hole");
    // Split along the original (flat) layout so the triangles never overlap.
    for (const [a, b, c] of triangulate(outer0, newell(outer0))) {
      const t = [mv(outer0[a]), mv(outer0[b]), mv(outer0[c])];
      if (Math.hypot(...cross3(sub3(t[1], t[0]), sub3(t[2], t[0]))) < 1e-12) continue;
      faces.push(makeFace(polyWire(t)));
    }
  }
  const solid = makeSolid(faces).simplify();
  if (!isValidShape(solid)) throw new Error("Move edge: the result is not a valid solid (faces would cross)");
  return solid;
}

// ---------------------------------------------------------------- divide face (split a face by a line)

/** Distance from `p` to the segment a–b. */
function segDist(p: V3, a: V3, b: V3): number {
  const ab = sub3(b, a);
  const len2 = dot3(ab, ab);
  const t = len2 > 0 ? Math.min(1, Math.max(0, dot3(sub3(p, a), ab) / len2)) : 0;
  return Math.hypot(...sub3(p, [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]));
}

/** How far a point is from a face (0 inside it), or Infinity if that can't be worked out. */
function distToFace(face: Face, p: V3): number {
  const v = makeVertex(p);
  const d = new oc.BRepExtrema_DistShapeShape(v.wrapped, face.wrapped);
  try {
    return d.IsDone() && d.NbSolution() >= 1 ? d.Value() : Infinity;
  } catch {
    return Infinity;
  } finally {
    d.delete();
    v.delete();
  }
}

/**
 * Split flat faces of a solid along the straight line a–b. Both points must lie on the (straight)
 * boundary edges of flat faces in one plane, and the line on those faces all the way — it may cross
 * edges between them (an earlier divide line): each face it crosses is split. The neighbouring faces
 * gain the new corner points, so the new edges can be moved.
 */
export function splitFaceByLine(shape: Solid, a: V3, b: V3): Solid {
  const [lo, hi] = shape.boundingBox.bounds;
  const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const tol = Math.max(1e-5, diag * 1e-7);
  const len = Math.hypot(...sub3(b, a));
  if (len < tol * 10) throw new Error("Divide face: the two points are the same");
  const onBoundary = (f: Face, p: V3) =>
    f.edges.some((e) => segDist(p, e.startPoint.toTuple() as V3, e.endPoint.toTuple() as V3) < tol * 10 && isStraightEdge(e));
  const along = (k: number): V3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
  const samples = [0.13, 0.29, 0.41, 0.5, 0.58, 0.71, 0.87].map(along);
  // The flat faces in the line's plane, facing one way (the plane of a face the line starts on)
  const flat = shape.faces.filter((f) => f.geomType === "PLANE");
  const normal = (f: Face) => f.normalAt(f.center).normalized().toTuple() as V3;
  const inPlane = (f: Face, n: V3) => {
    const c = f.center.toTuple() as V3;
    return dot3(normal(f), n) > 1 - 1e-9 && Math.abs(dot3(sub3(a, c), n)) < tol * 10 && Math.abs(dot3(sub3(b, c), n)) < tol * 10;
  };
  let faces: Face[] = [];
  for (const start of flat) {
    if (!onBoundary(start, a)) continue;
    const n = normal(start);
    const set = flat.filter((f) => inPlane(f, n));
    if (!set.length || !set.some((f) => onBoundary(f, b))) continue;
    // On those faces all the way (not out over a hole or past the outline), and not just along existing edges
    if (!samples.every((p) => set.some((f) => distToFace(f, p) < tol * 10))) continue;
    if (samples.every((p) => set.some((f) => onBoundary(f, p)))) continue;
    faces = set;
    break;
  }
  if (!faces.length) throw new Error("Divide face: start and end on the edges of flat faces in one plane, the line on them all the way (corners, midpoints or anywhere along an edge)");
  const face = faces.find((f) => onBoundary(f, a))!;
  // Clicked points carry float32 snap error: make them exact corners / midpoints / points on the edge.
  const exact = (p: V3): V3 => {
    let best: V3 = p, bestD = Infinity;
    for (const e of faces.flatMap((x) => x.edges)) {
      if (!isStraightEdge(e)) continue;
      const s = e.startPoint.toTuple() as V3, f = e.endPoint.toTuple() as V3;
      if (segDist(p, s, f) >= tol * 10) continue;
      const m: V3 = [(s[0] + f[0]) / 2, (s[1] + f[1]) / 2, (s[2] + f[2]) / 2];
      for (const q of [s, f, m]) {
        const d = Math.hypot(...sub3(p, q));
        if (d < tol * 100 && d < bestD) { best = q; bestD = d; }
      }
      if (bestD === Infinity) {
        const ab = sub3(f, s);
        const k = dot3(sub3(p, s), ab) / dot3(ab, ab);
        best = [s[0] + ab[0] * k, s[1] + ab[1] * k, s[2] + ab[2] * k];
      }
    }
    return best;
  };
  a = exact(a);
  b = exact(b);
  const n = face.normalAt(face.center).normalized().toTuple() as V3;
  const t = norm3(sub3(b, a));
  const at = (o: V3, v: V3, k: number): V3 => [o[0] + v[0] * k, o[1] + v[1] * k, o[2] + v[2] * k];
  // A thin wall standing on the face (outside the solid), meeting it exactly on the line;
  // a little longer than a–b so it cleanly crosses the boundary edges.
  const ext = Math.max(tol * 100, len * 1e-3);
  const h = Math.max(1e-3, diag * 1e-3);
  const s0 = at(a, t, -ext), s1 = at(b, t, ext);
  const args = new oc.NCollection_List_TopoDS_Shape();
  args.Append(shape.wrapped);
  const tools = new oc.NCollection_List_TopoDS_Shape();
  tools.Append(makePolygon([s0, s1, at(s1, n, h), at(s0, n, h)]).wrapped);
  const builder = new oc.BRepAlgoAPI_Splitter();
  builder.SetArguments(args);
  builder.SetTools(tools);
  builder.Build(new oc.Message_ProgressRange());
  if (builder.HasErrors()) {
    builder.delete();
    throw new Error("Divide face: the geometry kernel could not divide this face");
  }
  const solids = [...iterTopo(builder.Shape(), "solid")].map((x) => cast(x) as Solid);
  builder.delete();
  if (solids.length !== 1 || !isValidShape(solids[0])) throw new Error("Divide face: dividing this face did not give a valid solid");
  return solids[0];
}

/**
 * Where the line through a–b (a guide: as long as it needs to be) runs across a solid's flat faces: the pieces from one
 * straight edge to another, each on those faces all the way (over a hole or a notch: a gap, two pieces) — for
 * splitFaceByLine — each with the normal of the faces it's on. Not along an edge already there, nor on a face it only
 * touches. [] if none.
 */
export function guideSpans(shape: Solid, a: V3, b: V3): [V3, V3, V3][] {
  const [lo, hi] = shape.boundingBox.bounds;
  const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const tol = Math.max(1e-5, diag * 1e-7);
  const len = Math.hypot(...sub3(b, a));
  if (len < tol) return [];
  const d = norm3(sub3(b, a));
  const at = (t: number): V3 => [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t];
  const spans: [V3, V3, V3][] = [];
  // The flat faces the line lies in, by plane (one way round)
  const planes: { n: V3; faces: Face[] }[] = [];
  for (const f of shape.faces) {
    if (f.geomType !== "PLANE") continue;
    const n = f.normalAt(f.center).normalized().toTuple() as V3, c = f.center.toTuple() as V3;
    if (Math.abs(dot3(n, d)) > 1e-9 || Math.abs(dot3(sub3(a, c), n)) > tol * 10) continue;
    const p = planes.find((x) => dot3(x.n, n) > 1 - 1e-9);
    if (p) p.faces.push(f);
    else planes.push({ n, faces: [f] });
  }
  for (const { n, faces } of planes) {
    // Where it crosses their straight edges (one along it: its ends)
    const ts: number[] = [];
    for (const e of faces.flatMap((f) => f.edges)) {
      if (!isStraightEdge(e)) continue;
      const p = e.startPoint.toTuple() as V3, q = e.endPoint.toTuple() as V3, r = sub3(q, p), x = cross3(d, r), xx = dot3(x, x);
      if (xx < 1e-18 * dot3(r, r)) {
        if (Math.hypot(...cross3(sub3(p, a), d)) < tol * 10) ts.push(dot3(sub3(p, a), d), dot3(sub3(q, a), d)); // (on the line)
        continue;
      }
      const w = sub3(p, a), t = dot3(cross3(w, r), x) / xx, s = dot3(cross3(w, d), x) / xx;
      if (s > -1e-9 && s < 1 + 1e-9) ts.push(t);
    }
    ts.sort((u, v) => u - v);
    const cuts = ts.filter((t, i) => i === 0 || t - ts[i - 1] > tol * 10);
    const onFaces = (p: V3) => faces.some((f) => distToFace(f, p) < tol * 10);
    const onEdge = (p: V3) => faces.some((f) => f.edges.some((e) => segDist(p, e.startPoint.toTuple() as V3, e.endPoint.toTuple() as V3) < tol * 10 && isStraightEdge(e)));
    // Runs of pieces across the faces (not along an edge): one span each
    let start: number | null = null;
    for (let i = 0; i + 1 < cuts.length; i++) {
      const m = at((cuts[i] + cuts[i + 1]) / 2), across = onFaces(m) && !onEdge(m);
      if (across && start === null) start = cuts[i];
      if (!across && start !== null) {
        spans.push([at(start), at(cuts[i]), n]);
        start = null;
      }
    }
    if (start !== null) spans.push([at(start), at(cuts[cuts.length - 1]), n]);
  }
  return spans;
}

/** Most walls (faces kept) Shell's slabs are tried on when two of them meet at a sharp edge (see shellSolid). */
const SLAB_SHELL_MAX_WALLS = 16;

/** The last shellSolid's tries, each with its time (shown with YDDD_TIMING). */
export let shellSteps: string[] = [];

/** Hollow the solid inward, removing the given (open) faces, walls of `thickness`. */
export function shellSolid(shape: Solid, faceIds: Set<number>, thickness: number): Solid {
  // OpenCascade's shell offsets every wall surface. It fails on some walls (e.g. a stretched cylinder's
  // B-splines) — and on others (a cylinder cut by a plane) it "succeeds" giving the solid back
  // unchanged. A straight extrusion can be hollowed without it; otherwise its intersection mode, slower
  // but it copes with more.
  shellSteps = [];
  let first: unknown = null;
  // Sharp edges between the walls, on more than SLAB_SHELL_MAX_WALLS walls: neither the sections nor the slabs are tried
  // — the sections never made such a solid (none of 624 tries over ~/*.yddd's solids, 2026-12-12) and took up to 53 s
  // doing so (~/bottle.yddd: refused after 40 s); asked first — 5 ms
  const sharp = hasSharpWallEdges(shape, faceIds), many = sharp && shape.faces.length - faceIds.size > SLAB_SHELL_MAX_WALLS;
  // (the quick ways; the slabs, slow — seconds on curved solids — only after the spheres were made again below)
  const run = (shape: Solid, faceIds: Set<number>, slabs: boolean): Solid | null => {
    const tries: [string, () => Solid | null][] = slabs ? [["slabs", () => slabShell(shape, faceIds, thickness)]] : [
      ["cone", () => coneShell(shape, faceIds, thickness)],
      ["shell", () => thickSolid(shape, faceIds, thickness, false)],
      ["extrusion", () => prismShell(shape, faceIds, thickness)],
      ["shell (intersection)", () => thickSolid(shape, faceIds, thickness, true)],
      ["sewn walls", () => sewnShell(shape, faceIds, thickness)],
      ["sections", () => (many ? (shellSteps.push("sections skipped (sharp edges, many walls)"), null) : sectionShell(shape, faceIds, thickness))],
      ["shell (sharp joins)", () => thickSolid(shape, faceIds, thickness, false, true)],
    ];
    for (const [name, t] of tries) {
      const t0 = performance.now();
      let r: Solid | null = null;
      try {
        r = t();
      } catch (e) {
        first ??= e;
        shellSteps.push(`  threw: ${e instanceof Error ? e.message : String(e)}`);
      }
      shellSteps.push(`${name} ${Math.round(performance.now() - t0)} ms${r ? "" : " ✗"}`);
      if (r) return r;
    }
    return null;
  };
  const r = run(shape, faceIds, false);
  if (r) return r;
  // Part of a sphere with its pole off at an odd place (a sphere turned — as booleanOp turns them — then cut; a dome
  // with a spout: every way failed, OpenCascade's shell gave it back unchanged): its spheres made again, upright to the
  // opening, and the quick ways again — made so, the shell took 12 ms.
  // (the open faces found again by their middles: the faces are new)
  // (upright to the opening: a dome cut flat — its pole on top, its seam down to the rim — as the Sphere tool makes them)
  const open = shape.faces.find((f) => faceIds.has(f.hashCode) && f.geomType === "PLANE");
  const remade = (open && spheresRemade(shape, open.normalAt().toTuple() as V3)) || spheresRemade(shape);
  if (remade) {
    shellSteps.push("spheres made again:");
    const [lo, hi] = shape.boundingBox.bounds, tol = 1e-6 * Math.max(1, Math.hypot(...sub3(hi as V3, lo as V3)));
    const ids = new Set<number>();
    for (const f of shape.faces) {
      if (!faceIds.has(f.hashCode)) continue;
      const c = f.center.toTuple() as V3, g = remade.faces.find((g) => g.geomType === f.geomType && Math.hypot(...sub3(g.center.toTuple() as V3, c)) < tol);
      if (g) ids.add(g.hashCode);
    }
    if (ids.size === faceIds.size) {
      const r2 = run(remade, ids, false);
      if (r2) return r2;
    }
  }
  // Sharp edges between the walls: rounded, the walls can be thickened as one (see sewnShell) — said so. With many walls
  // the slabs aren't tried: their union takes minutes (~/test.yddd's bottle, 33 faces: over 2.5 min, the app looking
  // frozen; a bottle loft, its slabs' union 25 s then refused) — the few walls of a loft between rounded rectangles or a
  // capsule cut flat, which only the slabs hollow, still are
  const r3 = many ? (shellSteps.push(`slabs skipped (sharp edges, over ${SLAB_SHELL_MAX_WALLS} walls)`), null) : run(shape, faceIds, true);
  if (r3) return r3;
  // (sharp edges between the walls — or the open face's rim sharp: round them, Shell again — main.ts selects them)
  if (sharp || openRimSharpEdges(shape, faceIds).length) throw new Error("Shell: the geometry kernel could not hollow this solid — round its sharp edges first (F, e.g. R3 — the open face's rim too where it's sharp), then Shell again: its walls are then thickened as one; or try a smaller thickness");
  // (OpenCascade's own exception — "NCollection_DataMap::Find" on a ruled loft joined to a cone — says nothing useful)
  throw first instanceof Error ? first : new Error("Shell: the geometry kernel could not hollow this solid — try a smaller thickness; for a print, the slicer's 0% infill gives the same hollow walls");
}

/**
 * Shell by thickening the kept faces inward as one surface (OpenCascade's simple thicken of their shell — as Thicken of
 * faces sharing edges, see thickenFaces): exact walls where every join between them is smooth. ~/test.yddd's bottle (an
 * 8-sided body, a loft shoulder into a neck) with its neck and bottom rim rounded R3: walls 2.000 mm everywhere, ~4 s —
 * every other way failed. At a sharp join its offset faces run through each other unchecked — "valid", walls the right
 * thickness where measured, but part of it inside out (bottom rim left sharp: 69104 mm³ of 97485, slices of it
 * nonsense): kept only if one closed solid whose volume is within 2 % of each face thickened apart (each that face's
 * exact offset: at smooth joins they add up to it), then — trimmed at the openings — inside the solid's box.
 */
function sewnShell(shape: Solid, faceIds: Set<number>, thickness: number): Solid | null {
  const kept = shape.faces.filter((f) => !faceIds.has(f.hashCode));
  if (kept.length < 2 || kept.length === shape.faces.length) return null;
  const b = new oc.TopoDS_Builder(), shell = new oc.TopoDS_Shell();
  let r: Solid;
  try {
    b.MakeShell(shell);
    for (const f of kept) b.Add(shell, f.wrapped);
    r = thickenFace(cast(shell) as Shape, thickness, 1);
  } catch {
    return null;
  } finally {
    b.delete();
  }
  const v = solidVolume(r);
  if (solidPieces(r).length !== 1 || hasOpenEdges(r) || !(v < solidVolume(shape))) return null;
  let want = 0;
  try {
    for (const f of kept) want += solidVolume(thickenFace(f, thickness, 1));
  } catch {
    return null;
  }
  if (Math.abs(v - want) > 0.02 * want) return null;
  // Trimmed at the openings: a wall leaning there pokes out past it — as the slabs are (see slabShell). (A Tube through a
  // loft from a stretched circle, ~/b5.yddd: 0.83 mm below its base — every cut there, split, subtract or intersect,
  // lost the walls' piece: refused, the sections hollow it.)
  // (only where it does poke out: the cut along a wall's rim lying in the opening's plane — a bottle's upright neck — is
  // slow, and nothing to take)
  const whole = (x: Solid | null): x is Solid => !!x && isValidShape(x) && !hasOpenEdges(x) && solidPieces(x).length === 1;
  const pokes = shape.faces.some((f) => {
    if (!faceIds.has(f.hashCode)) return false;
    if (f.geomType !== "PLANE") return true;
    const n = norm3(f.normalAt().toTuple() as V3), p = f.center.toTuple() as V3;
    return r.edges.some((e) => [0, 0.25, 0.5, 0.75, 1].some((t) => dot3(sub3(e.pointAt(t).toTuple() as V3, p), n) > 1e-6));
  });
  if (pokes) {
    try {
      const cut = trimAtOpenPlanes(r, shape, faceIds);
      r = whole(cut) ? cut : booleanOp("intersect", r, [shape]);
    } catch {
      return null;
    }
    if (!whole(r)) return null;
  }
  // (inside the solid: thickened the wrong way it pokes out of its box by the thickness)
  const [lo, hi] = shape.boundingBox.bounds, [a, c] = r.boundingBox.bounds, tol = Math.max(1e-3, thickness * 0.05);
  if ([0, 1, 2].some((k) => a[k] < lo[k] - tol || c[k] > hi[k] + tol)) return null;
  // (and one later booleans can work on — see cutsCleanly)
  return cutsCleanly(r) ? r : null;
}

/**
 * The sharp edges between a solid's walls (faces not in `openIds`) a Shell needs rounded first (see sewnShell): over
 * `minAngle` degrees between the faces (the bottle's 8.5° / 19.6° shoulder joins hollowed fine left sharp — its neck,
 * 55°, and bottom rim, 90°, didn't); none so sharp: every one over 2°. `convex`: a ridge (a box's rim) — its round, the
 * walls thickened inward, has to be bigger than the thickness (inside it r − thickness); a valley: any round.
 */
export function shellSharpEdges(shape: Solid, openIds: Set<number>, minAngle = 30): { id: number; angle: number; convex: boolean }[] {
  const seams = seamEdgeIds(shape), byId = new Map(shape.faces.map((f) => [f.hashCode, f]));
  const all: { id: number; angle: number; convex: boolean }[] = [];
  for (const e of shape.edges) {
    if (seams.has(e.hashCode)) continue;
    const fs = edgeFaceIds(shape, e.hashCode).map((id) => byId.get(id));
    if (fs.length !== 2 || fs.some((f) => !f || openIds.has(f.hashCode))) continue;
    const [a, b] = fs as Face[];
    try {
      const p = e.pointAt(0.5).toTuple() as V3, na = normalOnEdge(e, a, 0.5) ?? normalNear(a, p), nb = normalOnEdge(e, b, 0.5) ?? normalNear(b, p);
      const angle = (Math.acos(Math.max(-1, Math.min(1, dot3(na, nb)))) * 180) / Math.PI;
      if (!(angle > 2)) continue;
      // Into face b from the edge (square to it, along b): a ridge if that runs away from a's outside
      const into = norm3(cross3(nb, norm3(e.tangentAt(0.5).toTuple() as V3)));
      const step = (k: number): V3 => [p[0] + k * into[0], p[1] + k * into[1], p[2] + k * into[2]];
      const d = Math.min(0.05, 0.01 * Math.max(1e-3, e.length));
      const sign = distToFace(b, step(d)) <= distToFace(b, step(-d)) ? 1 : -1;
      all.push({ id: e.hashCode, angle, convex: sign * dot3(into, na) < 0 });
    } catch {
      // (left out)
    }
  }
  const sharp = all.filter((x) => x.angle > minAngle);
  return sharp.length ? sharp : all;
}

/**
 * The open faces' rim edges where they meet a wall at a sharp edge (over `minAngle`°) — ~/test28.yddd (a bottle opened at
 * its bottom): its walls rounded, Shell still failed with the rim sharp (each way, the slabs' union empty) and worked once
 * it was rounded too.
 */
export function openRimSharpEdges(shape: Solid, openIds: Set<number>, minAngle = 30): { id: number; angle: number; convex: boolean }[] {
  return shellSharpEdges(shape, new Set(), 0).filter((x) => x.angle > minAngle && edgeFaceIds(shape, x.id).filter((f) => openIds.has(f)).length === 1);
}

/** Whether two of the walls (faces not in `openIds`) meet at a sharp edge — the ones Shell then shows (shellSharpEdges). */
function hasSharpWallEdges(shape: Solid, openIds: Set<number>): boolean {
  try {
    return shellSharpEdges(shape, openIds).length > 0;
  } catch {
    return false;
  }
}

/** A whole sphere (one spherical face): its centre and radius, else null. */
export function sphereOf(x: Geom): { center: V3; r: number } | null {
  if (isMesh(x) || !(x instanceof OcShape)) return null;
  const f = (x as Shape).faces;
  const center = f.length === 1 && f[0].geomType === "SPHERE" ? curvedFaceCenter(f[0]) : null;
  if (!center) return null;
  const [lo, hi] = x.boundingBox.bounds;
  return { center, r: Math.max(...[0, 1, 2].map((i) => hi[i] - lo[i])) / 2 };
}

/**
 * Hull of two spheres: the skin pulled tight round both — each sphere's far side, joined by the cone touching both
 * (an ice-cream cone; a tiny sphere at the tip: its point, as round as that sphere). Its side profile revolved about
 * the line through the centres. One inside the other: the bigger one.
 */
export function hullSpheres(a: { center: V3; r: number }, b: { center: V3; r: number }): Solid {
  const d = Math.hypot(...sub3(b.center, a.center));
  if (d + Math.min(a.r, b.r) <= Math.max(a.r, b.r) + 1e-9) {
    const big = a.r >= b.r ? a : b;
    return makeSphereAt(big.center, big.r);
  }
  const u = norm3(sub3(b.center, a.center));
  // (any direction square to the axis: the profile's plane)
  const w = norm3(cross3(u, Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
  // where the cone touches: at angle phi from the axis on both spheres (from a's centre towards b: 90° − asin((ra − rb) / d))
  const phi = Math.PI / 2 - Math.asin((a.r - b.r) / d);
  const on = (s: { center: V3; r: number }, t: number): V3 =>
    [0, 1, 2].map((k) => s.center[k] + s.r * (Math.cos(t) * u[k] + Math.sin(t) * w[k])) as V3;
  const back = on(a, Math.PI), ta = on(a, phi), tb = on(b, phi), front = on(b, 0);
  const edges = [
    makeThreePointArc(new Vector(back), new Vector(on(a, (Math.PI + phi) / 2)), new Vector(ta)),
    makeLine(new Vector(ta), new Vector(tb)),
    makeThreePointArc(new Vector(tb), new Vector(on(b, phi / 2)), new Vector(front)),
    makeLine(new Vector(front), new Vector(back)),
  ];
  const solid = revolution(makeFace(assembleWire(edges)), a.center, u, 360) as Solid;
  if (!isValidShape(solid) || solidVolume(solid) <= 1e-9) throw new Error("Hull: the result is not a valid solid");
  return solid;
}

/** The point of a face nearest `p` (null: not worked out). */
export function nearestOnFace(face: Face, p: V3): V3 | null {
  const v = makeVertex(p);
  const d = new oc.BRepExtrema_DistShapeShape(v.wrapped, face.wrapped);
  try {
    if (!d.IsDone() || d.NbSolution() < 1) return null;
    const q = d.PointOnShape2(1);
    const out: V3 = [q.X(), q.Y(), q.Z()];
    q.delete();
    return out;
  } catch {
    return null;
  } finally {
    d.delete();
    v.delete();
  }
}

/** The pieces of a solid split by another shape (OpenCascade's Splitter, as Scrape's): all of them, any order. */
function splitSolid(shape: Solid, tool: Shape): Solid[] {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const split = keep(new oc.BRepAlgoAPI_Splitter());
    const args = keep(new oc.NCollection_List_TopoDS_Shape()), tools = keep(new oc.NCollection_List_TopoDS_Shape());
    args.Append(shape.wrapped);
    tools.Append(tool.wrapped);
    split.SetArguments(args);
    split.SetTools(tools);
    split.SetNonDestructive(true);
    split.Build(keep(new oc.Message_ProgressRange()));
    if (split.HasErrors()) throw new Error("Emboss: the geometry kernel could not split the solid");
    return [...iterTopo(split.Shape(), "solid")].map((x) => withoutInternalFaces(cast(x) as Solid));
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/**
 * Emboss by projection: the flat outline `face` pushed straight along `dir` onto `target`'s surface — seen along `dir`
 * it has exactly the outline's shape (a window traced off a side view) — as a panel `height` thick square to the
 * surface: standing out of it, or (`cut`) the recess to cut into it. The layer between the surface and its offset,
 * within the outline's prism; `near`: only the side the outline looks at (the pieces nearer than the target's middle
 * along `dir`), else every side the prism passes (both of a car's sides). The panel pieces, not joined to the target;
 * a raised one reaches as far into it as it stands out.
 */
export function embossProject(target: Solid, face: Face, dir: V3, height: number, cut: boolean, near = true): Solid[] {
  if (!(height > 0)) throw new Error("Emboss: the height must be more than 0");
  if (face.geomType !== "PLANE") throw new Error("Emboss: the outline must be a flat face");
  const d = norm3(dir), [lo, hi] = target.boundingBox.bounds, size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) + 10 * height + 10;
  const prism = basicFaceExtrusion(face.clone().translate([-d[0] * size, -d[1] * size, -d[2] * size]) as Face, new Vector([d[0] * 2 * size, d[1] * 2 * size, d[2] * 2 * size])) as Solid;
  // The surface itself within the outline, made a panel (no offsets of the whole solid, no booleans — they failed on
  // a body of many traced curved faces): the solid split by the outline's prism (Scrape's Splitter); of the pieces
  // within the outline (across, their boxes inside its box — the rest of the solid spans far wider), the faces of the
  // solid's own surface (not the prism's walls, which run along `dir`) thickened: raised — both ways, `height` out and
  // as far in (its back inside: lying exactly on the surface it showed through a see-through body in specks, and faces
  // exactly on each other don't union); cut — in, `height` deep, to be subtracted
  const across = (p: V3): V3 => { const t = dot3(p, d); return [p[0] - d[0] * t, p[1] - d[1] * t, p[2] - d[2] * t]; };
  const fb = face.boundingBox.bounds, corners = [0, 1].flatMap((i) => [0, 1].flatMap((j) => [0, 1].map((k) => across([fb[i][0], fb[j][1], fb[k][2]]))));
  const within = (x: Solid) => {
    const [a, b] = x.boundingBox.bounds;
    const pc = [0, 1].flatMap((i) => [0, 1].flatMap((j) => [0, 1].map((k) => across([[a, b][i][0], [a, b][j][1], [a, b][k][2]]))));
    return [0, 1, 2].every((ax) => Math.min(...pc.map((p) => p[ax])) >= Math.min(...corners.map((p) => p[ax])) - 0.05 && Math.max(...pc.map((p) => p[ax])) <= Math.max(...corners.map((p) => p[ax])) + 0.05);
  };
  const surface: Face[] = [];
  for (const c of splitSolid(target, prism).filter(within))
    for (const f of c.faces) {
      const n = f.geomType === "PLANE" ? norm3(f.normalAt().toTuple() as V3) : normalAtUV(f, 0.5, 0.5);
      if (Math.abs(dot3(n, d)) > 0.15) surface.push(f);
    }
  // Only the surface first reached — seen from where the projection starts (near), or from either end (both): a line
  // from the face's middle back that way leaves the solid without going through it again. (By halves of the box, as
  // before, a tail light projected along a car also landed inside the rear wheel arch's tunnel.)
  const seen = (f: Face, back: V3) => {
    const p = pointOnFace(f).toTuple() as V3, at = (k: number): V3 => [p[0] + back[0] * k, p[1] + back[1] * k, p[2] + back[2] * k];
    const line = makeLine(at(0.5), at(size)), dd = new oc.BRepExtrema_DistShapeShape(line.wrapped, target.wrapped);
    try {
      return !dd.IsDone() || dd.Value() > 1e-3;
    } catch {
      return true;
    } finally {
      dd.delete();
      line.delete();
    }
  };
  const back: V3 = [-d[0], -d[1], -d[2]], seenFaces = surface.filter((f) => seen(f, back) || (!near && seen(f, d)));
  if (!seenFaces.length) throw new Error("Emboss: the outline doesn't land on the solid — move it, or project it the other way");
  // (crumbs off a sliver of face at the outline's edge — under 1 mm³ — left out)
  const pieces = thickenFaces(seenFaces, cut ? height : 2 * height, cut ? 1 : 2).filter((x) => solidVolume(x) > 1);
  if (!pieces.length) throw new Error("Emboss: the outline doesn't land on the solid — move it, or project it the other way");
  return pieces;
}

/**
 * Offset a whole solid: every face moved square to itself by `distance` — out (> 0: grown, corners rounded) or in (< 0:
 * shrunk) — e.g. a part grown a fit's clearance, or a window's glass grown 0.5 mm so it stands clear of the body. The
 * joined offset first (corners filled), else the simple one (each face apart, sewn).
 */
export function offsetSolid(shape: Solid, distance: number): Solid {
  if (!(Math.abs(distance) > 1e-6)) throw new Error("Offset: the distance must not be 0");
  const attempt = (join: boolean): Solid | null => {
    const off = new oc.BRepOffsetAPI_MakeOffsetShape();
    try {
      if (join) off.PerformByJoin(shape.wrapped, distance, 1e-4, oc.BRepOffset_Mode.BRepOffset_Skin, false, false, oc.GeomAbs_JoinType.GeomAbs_Arc, false, new oc.Message_ProgressRange());
      else off.PerformBySimple(shape.wrapped, distance);
      if (!off.IsDone()) return null;
      let solids = [...iterTopo(off.Shape(), "solid")];
      // (the offset of a solid can come back as its shell: made a solid)
      if (!solids.length) {
        const shells = [...iterTopo(off.Shape(), "shell")];
        if (shells.length !== 1) return null;
        solids = [new oc.BRepBuilderAPI_MakeSolid(oc.TopoDS.Shell(shells[0] as never)).Solid()];
      }
      if (solids.length !== 1) return null;
      let r = cast(solids[0]) as Solid;
      if (solidVolume(r) < 0) r = cast(oc.TopoDS.Solid((r.wrapped as unknown as { Reversed(): unknown }).Reversed() as never)) as Solid;
      const v = solidVolume(r), v0 = solidVolume(shape);
      return isValidShape(r) && (distance > 0 ? v > v0 : v < v0 && v > 1e-9) ? r : null;
    } catch {
      return null;
    } finally {
      off.delete();
    }
  };
  const r = attempt(true) ?? attempt(false);
  if (!r) throw new Error(`Offset: OpenCascade couldn't offset this solid by ${distance} mm — try a smaller distance${distance < 0 ? " (shrinking past a thin part or a tight curve fails)" : ""}`);
  return r;
}

/**
 * Thicken: a face (any surface — a curved one off a loft: an armour plate) made a solid `thickness` thick, square to the
 * surface everywhere: out (the way the face points), in, or half each side (`side` 0 / 1 / 2). OpenCascade's simple
 * thicken (as Curve face's): it fails where the surface curves tighter than the thickness on the inside of the bend.
 */
export function thickenFace(face: Face | Shape, thickness: number, side: 0 | 1 | 2 = 0): Solid {
  if (!(thickness > 0)) throw new Error("Thicken: the thickness must be more than 0");
  const tmp: { delete(): void }[] = [];
  const keep = <T extends { delete(): void }>(o: T): T => (tmp.push(o), o);
  try {
    let from: unknown = face.wrapped;
    if (side === 2) {
      // (half each side: from an offset of the face half the thickness back, the whole thickness out)
      const off = keep(new oc.BRepOffsetAPI_MakeOffsetShape());
      off.PerformBySimple(face.wrapped, -thickness / 2);
      const ex = keep(new oc.TopExp_Explorer(off.Shape(), oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
      if (!ex.More()) throw new Error("Thicken: the face couldn't be offset — try a smaller thickness, or Out / In");
      from = oc.TopoDS.Face(ex.Current());
    }
    const thick = keep(new oc.BRepOffsetAPI_MakeThickSolid());
    thick.MakeThickSolidBySimple(from as never, side === 1 ? -thickness : thickness);
    if (!thick.IsDone()) throw new Error("Thicken: OpenCascade couldn't thicken this face — try a smaller thickness");
    const solids = [...iterTopo(thick.Shape(), "solid")];
    if (solids.length !== 1) throw new Error("Thicken: OpenCascade couldn't thicken this face — try a smaller thickness");
    let solid = cast(solids[0]) as Solid;
    // (the simple thicken can make it inside out: turned the right way)
    if (solidVolume(solid) < 0) solid = cast(oc.TopoDS.Solid((solid.wrapped as unknown as { Reversed(): unknown }).Reversed() as never)) as Solid;
    if (!isValidShape(solid) || !(solidVolume(solid) > 1e-9))
      throw new Error("Thicken: the result isn't a valid solid — the surface curves too tightly for that thickness (try less, or the other side)");
    return solid;
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/**
 * Whether OpenCascade can cut a solid: split across its longest side near the middle, the pieces adding up to it. Faces sharing edges thickened as one (MakeThickSolidBySimple) can come out passing every check
 * yet not so: a loft from an oval with a cylinder joined on top, its sides thickened in — any cut through it kept only
 * the bit on one side, a hole through its wall left nothing (whatever its base: a circle too); ~/test.yddd's bottle
 * shelled so cuts fine.
 */
function cutsCleanly(s: Solid): boolean {
  const [lo, hi] = s.boundingBox.bounds, v = solidVolume(s);
  // Square to its longest side (a tube: across), a little off the middle (a revolved face's seam lies in a world plane
  // through it), at one of two places — one cut through ~90 faces takes a second or two (the bottle); the loft with a
  // cylinder, across: one piece back, ~half of it, wherever
  const k = [0, 1, 2].reduce((m, i) => (hi[i] - lo[i] > hi[m] - lo[m] ? i : m), 0), n: V3 = [0, 0, 0];
  n[k] = 1;
  const clean = (t: number) => {
    try {
      const r = splitByPlaneOnce(s, [0, 1, 2].map((i) => lo[i] + (hi[i] - lo[i]) * t) as V3, n);
      return !!r?.above && !!r.below && Math.abs(solidVolume(r.above) + solidVolume(r.below) - v) <= 0.01 * v;
    } catch {
      return false;
    }
  };
  return clean(0.537) || clean(0.413);
}

/**
 * Thicken several faces out / in: those sharing edges sewn into one surface and thickened as one solid — their slabs meet
 * exactly at the shared edges (two slabs thickened apart meet there only almost: a flat side and a dome rising from its
 * top edge nearly square, ~/b4.yddd — their end caps a hair apart, 0.0004 mm³ overlap, and every union refused). Kept
 * only if it's one valid solid within 5 % of the separate slabs' volume that can be cut (see cutsCleanly), each face
 * thickened the side asked (sewing can turn faces over: all turned — the other side asked of the sewn surface; some —
 * apart); else each face apart, as do faces sharing no edge. (Sewn faces thickened at a sharp edge can lose a wall and
 * stay "valid": the volume check.)
 */
export function thickenFaces(faces: Face[], thickness: number, side: 0 | 1 | 2 = 0): Solid[] {
  const apart = (fs: Face[]) => fs.map((f) => thickenFace(f, thickness, side));
  // (both sides: apart — its slabs join fine; the sewn surface offset half back came out ~3 % short on b4.yddd)
  if (faces.length < 2 || side === 2) return apart(faces);
  const sewing = new oc.BRepBuilderAPI_Sewing(1e-4, true, true, true, false);
  let shells: Shape[];
  try {
    for (const f of faces) sewing.Add(f.wrapped);
    sewing.Perform(new oc.Message_ProgressRange());
    shells = [...iterTopo(sewing.SewedShape(), "shell")].map((x) => cast(x) as Shape);
  } catch {
    return apart(faces);
  } finally {
    sewing.delete();
  }
  const out: Solid[] = [], used = new Set<Face>();
  const normal = (f: Face) => norm3(f.normalAt().toTuple() as V3);
  for (const shell of shells) {
    const sewn = shell.faces;
    if (sewn.length < 2) continue;
    // (each sewn face's original: the one with its centre)
    const orig = sewn.map((g) => {
      const c = g.center.toTuple() as V3;
      return faces.find((f) => !used.has(f) && Math.hypot(...sub3(f.center.toTuple() as V3, c)) <= 1e-3);
    });
    if (orig.some((f) => !f) || new Set(orig).size !== orig.length) continue;
    const turned = sewn.map((g, i) => dot3(normal(g), normal(orig[i]!)) < 0);
    if (turned.some((x) => x !== turned[0])) continue;
    const ofs = orig as Face[];
    try {
      const solid = thickenFace(shell, thickness, turned[0] ? ((1 - side) as 0 | 1) : side);
      const want = apart(ofs).reduce((a, x) => a + solidVolume(x), 0);
      if (solidPieces(solid).length !== 1 || Math.abs(solidVolume(solid) - want) > 0.05 * want || !cutsCleanly(solid)) continue;
      out.push(solid);
      for (const f of ofs) used.add(f);
    } catch {
      // (apart below)
    }
  }
  return [...out, ...apart(faces.filter((f) => !used.has(f)))];
}

/**
 * OpenCascade's shell (walls offset inward by `thickness`, the given faces removed), or null when it
 * doesn't hollow anything: not done, not a valid solid, or no new faces / no volume taken away.
 */
function thickSolid(shape: Solid, faceIds: Set<number>, thickness: number, intersection: boolean, sharp = false): Solid | null {
  const faces = new oc.NCollection_List_TopoDS_Shape();
  const builder = new oc.BRepOffsetAPI_MakeThickSolid();
  try {
    for (const f of shape.faces) if (faceIds.has(f.hashCode)) faces.Append(f.wrapped);
    builder.MakeThickSolidByJoin(shape.wrapped, faces, -thickness, 1e-3, oc.BRepOffset_Mode.BRepOffset_Skin, intersection, false, sharp ? oc.GeomAbs_JoinType.GeomAbs_Intersection : oc.GeomAbs_JoinType.GeomAbs_Arc, false, new oc.Message_ProgressRange());
    // (why not, in shellSteps — see YDDD_TIMING)
    const no = (why: string) => (shellSteps.push(`  ${why}`), null);
    if (!builder.IsDone()) return no(`not done (error ${builder.GetError?.() ?? "?"})`);
    const solids = [...iterTopo(builder.Shape(), "solid")];
    if (solids.length !== 1) return no(`${solids.length} solids`);
    const r = cast(solids[0]) as Solid;
    if (!isValidShape(r)) return no("not valid");
    if (r.faces.length <= shape.faces.length) return no("no new faces");
    if (hasOpenEdges(r)) return no("open edges");
    const v = solidVolume(r);
    return v > 1e-9 && v < solidVolume(shape) - 1e-9 ? r : no(`volume ${v.toFixed(1)} of ${solidVolume(shape).toFixed(1)}`);
  } finally {
    faces.delete();
    builder.delete();
  }
}

/**
 * Shell made of slabs: each face kept thickened inward by `thickness` on its own (a single face's offset, which works
 * where OpenCascade's shell of the whole solid fails), the slabs joined and trimmed to the solid (at the open faces they
 * poke out a little where the walls lean). Null if that isn't one valid solid with about the slabs' volume (a slab
 * built the wrong way, out of the solid, is trimmed away). A loft (rounded rectangles, ruled faces) shelled through its
 * small end, or with a capsule cut flat on top: OpenCascade's shell failed every way. Where two kept faces meet in a
 * valley the slabs leave a groove inside the wall, under the valley: thinner there, never open.
 */
function slabShell(shape: Solid, faceIds: Set<number>, thickness: number): Solid | null {
  let t0 = performance.now();
  const lap = (what: string) => {
    shellSteps.push(`  ${what} ${Math.round(performance.now() - t0)} ms`);
    t0 = performance.now();
  };
  const slabs = shape.faces.filter((f) => !faceIds.has(f.hashCode)).map((f) => thickenFace(f, thickness, 1));
  lap(`thicken ${slabs.length}`);
  if (!slabs.length) return null;
  booleanTrace = [];
  // (one try at their union — not booleanOp's retries: on many walls each try takes a minute or more, and when the first
  // gives nothing (~/test28.yddd, 63 walls: empty after ~100 s) the others did too, past the app's watchdog)
  let walls: Solid | null = slabs[0];
  if (slabs.length > 1) {
    try {
      walls = booleanOpOnce("union", slabs[0], slabs.slice(1));
    } catch {
      walls = null;
    }
    if (walls && (!walls.faces.length || !isValidShape(walls))) walls = null;
  }
  lap(`union [${booleanTrace.join(", ")}]${walls ? "" : " — nothing"}`);
  if (!walls) return (booleanTrace = null);
  booleanTrace = [];
  const r = trimAtOpenPlanes(walls, shape, faceIds) ?? booleanOp("intersect", walls, [shape]);
  lap(`trim [${booleanTrace.join(", ")}]`);
  booleanTrace = null;
  const v = solidVolume(r), sum = slabs.reduce((a, x) => a + solidVolume(x), 0);
  return isValidShape(r) && !hasOpenEdges(r) && solidPieces(r).length === 1 && v > 0.5 * sum && v < solidVolume(shape) - 1e-9 ? r : null;
}

/**
 * Steepest wall sectionShell takes (from upright): past it the slices run nearly along the wall (a dome's top, a round
 * bottom). Cones of 30° / 45° / 55° came out 1.994–2.001 mm of 2.
 */
const SECTION_SHELL_LEAN = (60 * Math.PI) / 180;

/**
 * An outline as runs of points: one run per face it crosses, end to end, or one closed run (`closed`: its last point not
 * repeated). `faces`: the face each run lies on (sectionRuns), for the walls' lean.
 */
type Runs = { runs: V3[][]; closed: boolean; faces?: Face[] };

/**
 * What walkSection needs of a solid, made once: each face's surface (an evaluator, a point finder, its normal — oriented),
 * each edge's curve with its height sampled (for where a plane crosses it) and the faces it bounds, oriented as in each.
 */
interface WalkCache {
  faces: Face[];
  surf: { ad: any; sas: any; prop: any }[];
  edges: { ad: any; u0: number; u1: number; hs: number[]; on: { face: number; reversed: boolean }[] }[];
  /** Per face: its boundary's heights (min, max) and its inside's (sampled) — a loop inside the face can't be walked to. */
  range: { lo: number; hi: number; inLo: number; inHi: number }[];
  /** Points along an edge for its heights. */
  m: number;
  free(): void;
}

function walkCache(shape: Solid, n: V3, c: V3): WalkCache | null {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(x: T): T => (tmp.push(x as unknown as { delete(): void }), x);
  const free = () => {
    for (const x of tmp) {
      try {
        x.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  };
  try {
    const h = (x: number, y: number, z: number) => (x - c[0]) * n[0] + (y - c[1]) * n[1] + (z - c[2]) * n[2];
    const faces = shape.faces, m = 64;
    const surf = faces.map((f) => ({
      ad: keep(new oc.BRepAdaptor_Surface(f.wrapped, true)),
      sas: keep(new oc.ShapeAnalysis_Surface(keep(oc.BRep_Tool.Surface(f.wrapped)) as never)),
      prop: keep(new oc.BRepGProp_Face(f.wrapped, false)),
    }));
    const edges: WalkCache["edges"] = [];
    const range = faces.map(() => ({ lo: Infinity, hi: -Infinity, inLo: Infinity, inHi: -Infinity }));
    faces.forEach((f, fi) => {
      const ex = keep(new oc.TopExp_Explorer(f.wrapped, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
      for (; ex.More(); ex.Next()) {
        const e = oc.TopoDS.Edge(ex.Current());
        if (oc.BRep_Tool.Degenerated(e)) continue;
        const reversed = e.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
        let k = edges.findIndex((x) => x.ad.Edge().IsSame(e));
        if (k < 0) {
          const ad = keep(new oc.BRepAdaptor_Curve(e)), u0 = ad.FirstParameter(), u1 = ad.LastParameter();
          const hs: number[] = [];
          for (let i = 0; i <= m; i++) {
            const p = ad.Value(u0 + ((u1 - u0) * i) / m);
            hs.push(h(p.X(), p.Y(), p.Z()));
            p.delete();
          }
          edges.push({ ad, u0, u1, hs, on: [] });
          k = edges.length - 1;
        }
        edges[k].on.push({ face: fi, reversed });
        for (const v of edges[k].hs) {
          range[fi].lo = Math.min(range[fi].lo, v);
          range[fi].hi = Math.max(range[fi].hi, v);
        }
      }
      const ad = surf[fi].ad, u0 = ad.FirstUParameter(), u1 = ad.LastUParameter(), v0 = ad.FirstVParameter(), v1 = ad.LastVParameter();
      for (let i = 1; i < 10; i++)
        for (let j = 1; j < 10; j++) {
          const p = ad.Value(u0 + ((u1 - u0) * i) / 10, v0 + ((v1 - v0) * j) / 10);
          const v = h(p.X(), p.Y(), p.Z());
          p.delete();
          range[fi].inLo = Math.min(range[fi].inLo, v);
          range[fi].inHi = Math.max(range[fi].inHi, v);
        }
    });
    return { faces, surf, edges, range, m, free };
  } catch {
    free();
    return null;
  }
}

/**
 * The plane at height `d` (along `n`, from `c`) across a solid, as one run of points per face crossing — walked: where the
 * plane crosses each edge (exactly, on its curve), then from each crossing across its face, step by step (each step put
 * back on the face's surface and the plane: a few surface evaluations), to the face's next crossing. OpenCascade's
 * section of the faces took 0.4–0.9 s a slice on a twisted loft's B-splines (whole solid or face by face) — this a few
 * ms. Null where it can't be sure (an edge in the plane, a face's crossings not in pairs, a loop inside a face (the
 * plane above its edges, below its middle), a walk not arriving): then OpenCascade's section is used.
 */
function walkSection(w: WalkCache, n: V3, c: V3, d: number, step: number): { runs: V3[][]; owners: Face[] } | null {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(x: T): T => (tmp.push(x as unknown as { delete(): void }), x);
  try {
    const H = (p: { X(): number; Y(): number; Z(): number }) => (p.X() - c[0]) * n[0] + (p.Y() - c[1]) * n[1] + (p.Z() - c[2]) * n[2];
    // Loops inside a face (its inside reaching past its edges at this height): not walkable
    for (const r of w.range) if ((d > r.hi || d < r.lo) && d >= r.inLo && d <= r.inHi) return null;
    // Where the plane crosses each edge: { point, for each face it bounds: the edge's direction there in that face }
    const cross: { p: V3; face: number; t: V3 }[] = [];
    const P = keep(new oc.gp_Pnt()), V1 = keep(new oc.gp_Vec());
    for (const e of w.edges) {
      if (e.hs.every((v) => Math.abs(v - d) < 1e-9)) return null; // (lying in the plane)
      for (let i = 0; i < w.m; i++) {
        const a = e.hs[i] - d, b = e.hs[i + 1] - d;
        if (a === 0 && i > 0) continue; // (counted at the end of the one before)
        if (a * b > 0 || (a !== 0 && b === 0 && i + 1 < w.m)) continue;
        let lo = e.u0 + ((e.u1 - e.u0) * i) / w.m, hi = e.u0 + ((e.u1 - e.u0) * (i + 1)) / w.m, flo = a;
        for (let k = 0; k < 60; k++) {
          const mid = (lo + hi) / 2;
          e.ad.D0(mid, P);
          const fm = H(P) - d;
          if ((fm < 0) === (flo < 0) && fm !== 0) [lo, flo] = [mid, fm];
          else hi = mid;
        }
        const u = (lo + hi) / 2;
        e.ad.D1(u, P, V1);
        const p: V3 = [P.X(), P.Y(), P.Z()], t: V3 = norm3([V1.X(), V1.Y(), V1.Z()]);
        for (const on of e.on) cross.push({ p, face: on.face, t: on.reversed ? [-t[0], -t[1], -t[2]] : t });
      }
    }
    if (!cross.length) return null;
    const runs: V3[][] = [], owners: Face[] = [];
    const used = new Set<number>();
    const N = keep(new oc.gp_Vec()), Q = keep(new oc.gp_Pnt()), DU = keep(new oc.gp_Vec()), DV = keep(new oc.gp_Vec());
    for (let fi = 0; fi < w.faces.length; fi++) {
      const mine = cross.map((x, k) => ({ ...x, k })).filter((x) => x.face === fi);
      if (mine.length % 2) return null;
      const { ad, sas, prop } = w.surf[fi];
      // (the face's oriented normal at uv)
      const normal = (u: number, v: number): V3 => {
        prop.Normal(u, v, Q, N);
        return norm3([N.X(), N.Y(), N.Z()]);
      };
      for (const start of mine) {
        if (used.has(start.k)) continue;
        used.add(start.k);
        const q0 = keep(new oc.gp_Pnt(...start.p));
        let uv = sas.ValueOfUV(q0, 1e-7);
        if (!(sas.Gap() < 1e-4)) return null;
        // Into the face: the face lies left of its edge (seen from its normal) — along the plane, that way
        let Nv = normal(uv.X(), uv.Y());
        let T = norm3(cross3(n, Nv));
        const inward = cross3(Nv, start.t);
        if (Math.abs(dot3(T, inward)) < 1e-6) return null;
        if (dot3(T, inward) < 0) T = [-T[0], -T[1], -T[2]];
        const pts: V3[] = [start.p];
        let p = start.p, walked = 0, end: (typeof mine)[number] | null = null;
        const most = 20000;
        for (let s = 0; s < most; s++) {
          // Arrived: another crossing of this face just ahead (not straight back at the start — a seam's other side)
          for (const x of mine) {
            if (used.has(x.k) && x.k !== start.k) continue;
            // (one at the start — the start, a seam's other side: only coming round again)
            if (walked < 3 * step && Math.hypot(...sub3(x.p, start.p)) < 1e-9) continue;
            const to = sub3(x.p, p), dist = Math.hypot(...to);
            if (dist < 1.5 * step && (dist < 1e-9 || dot3(to, T) > 0)) {
              end = x;
              break;
            }
          }
          if (end) break;
          // A step along the plane on the face, then back onto both: the point finder from the last uv, then along the
          // height's gradient on the surface until at height d
          const guess = keep(new oc.gp_Pnt(p[0] + T[0] * step, p[1] + T[1] * step, p[2] + T[2] * step));
          const next = sas.NextValueOfUV(uv, guess, 1e-7, step);
          uv.delete();
          uv = next;
          let u = uv.X(), v = uv.Y();
          for (let it = 0; it < 6; it++) {
            ad.D1(u, v, Q, DU, DV);
            const r = H(Q) - d, gu = DU.X() * n[0] + DU.Y() * n[1] + DU.Z() * n[2], gv = DV.X() * n[0] + DV.Y() * n[1] + DV.Z() * n[2];
            const g2 = gu * gu + gv * gv;
            if (!(g2 > 1e-18)) return null;
            if (Math.abs(r) < 1e-9) break;
            u -= (r * gu) / g2;
            v -= (r * gv) / g2;
          }
          ad.D0(u, v, Q);
          if (Math.abs(H(Q) - d) > 1e-6) return null;
          const q: V3 = [Q.X(), Q.Y(), Q.Z()];
          walked += Math.hypot(...sub3(q, p));
          p = q;
          pts.push(q);
          uv.delete();
          uv = keep(new oc.gp_Pnt2d(u, v));
          Nv = normal(u, v);
          const T2 = norm3(cross3(n, Nv));
          T = dot3(T2, T) >= 0 ? T2 : [-T2[0], -T2[1], -T2[2]];
        }
        uv.delete();
        if (!end) return null;
        // (every crossing where it started and ended: a seam's two sides, one point — walked round once)
        for (const x of mine) if (Math.hypot(...sub3(x.p, end.p)) < 1e-9 || Math.hypot(...sub3(x.p, start.p)) < 1e-9) used.add(x.k);
        // (the last step onto the crossing itself; a step that went past it dropped)
        while (pts.length > 2 && dot3(sub3(end.p, pts[pts.length - 1]), sub3(pts[pts.length - 1], pts[pts.length - 2])) < 0) pts.pop();
        pts.push(end.p);
        runs.push(pts);
        owners.push(w.faces[fi]);
      }
    }
    return { runs, owners };
  } catch {
    return null;
  } finally {
    for (const x of tmp) {
      try {
        x.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/** Why the last sectionRuns gave null (shown in shellSteps). */
let sectionWhy = "";

/**
 * The flat section of a solid at the plane through `p` square to `n`, as points: one run for each face the plane
 * crosses, put end to end and running counter-clockwise seen from `n` — the plane's section of the whole solid comes in
 * pieces split anywhere (6, 8, 12, 14 edges at heights up a loft of 4 faces: no loft through those), so each face is
 * crossed on its own, its pieces walked end to end. The ends of neighbouring faces' runs made the same point. A face
 * crossed all the way round (a cylinder's circle, in pieces at its seam): one closed run. Null if the plane misses the
 * solid, or cuts it in more than one outline (two branches, a hole through it), or a face twice.
 */
function sectionRuns(shape: Solid, p: V3, n: V3, R: number, step: number, walk?: { cache: WalkCache; c: V3; d: number }): Runs | null {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const pln = keep(new oc.gp_Pln(keep(new oc.gp_Pnt(...p)), keep(new oc.gp_Dir(...n))));
    // (the same point: within ~0.005 mm — neighbouring faces' crossings meet to their edge's tolerance; 0.6 mm (1e-3 of
    // the plane's size) took a face's tiny crossing just above where it starts from a point for a closed loop)
    const tiny = Math.max(2e-3, 1e-5 * R);
    const near = (a: V3, b: V3) => Math.hypot(...sub3(a, b)) < tiny;
    const runs: V3[][] = [], owners: Face[] = [];
    let closed: V3[] | null = null, closedOn: Face | null = null;
    // Each face's crossing(s): walked (walkSection, a few ms), else from OpenCascade's section
    const raw: { pts: V3[]; f: Face }[] = [];
    const walked = walk && walkSection(walk.cache, n, walk.c, walk.d, step);
    if (walked) walked.runs.forEach((pts, k) => raw.push({ pts, f: walked.owners[k] }));
    else {
    // One section of the whole solid (a call a face cost ~50 ms each: 0.4–0.6 s a slice), each edge given to its face
    const sec = keep(new oc.BRepAlgoAPI_Section(shape.wrapped, pln, false));
    sec.Approximation(false); // (just points along it are used: no B-spline fitting)
    sec.Build(keep(new oc.Message_ProgressRange()));
    if (!sec.IsDone()) return (sectionWhy = "section not done"), null;
    const faces = shape.faces, byFace = new Map<number, Edge[]>();
    for (const x of iterTopo(sec.Shape(), "edge")) {
      const e = cast(x) as Edge, anc = keep(new oc.TopoDS_Shape());
      if (!sec.HasAncestorFaceOn1(e.wrapped, anc)) return (sectionWhy = "an edge on no face"), null;
      const k = faces.findIndex((g) => g.wrapped.IsSame(anc));
      if (k < 0) return (sectionWhy = "an edge on no face"), null;
      byFace.set(k, [...(byFace.get(k) ?? []), e]);
    }
    for (const [fk, es] of [...byFace.entries()].sort((x, y) => x[0] - y[0])) {
      const f = faces[fk];
      // Its pieces in chains, end to end (a face crossed twice — wrapped round another: two chains, two runs)
      const left = es.map((e) => ({ e, a: e.startPoint.toTuple() as V3, b: e.endPoint.toTuple() as V3 }));
      while (left.length) {
        const first = left.shift()!;
        const chain = [{ ...first, fwd: true }];
        let head = first.a, tail = first.b;
        for (let grew = true; grew && left.length; ) {
          grew = false;
          const k = left.findIndex((x) => near(x.a, tail) || near(x.b, tail));
          if (k >= 0) {
            const x = left.splice(k, 1)[0], fwd = near(x.a, tail);
            chain.push({ ...x, fwd });
            tail = fwd ? x.b : x.a;
            grew = true;
            continue;
          }
          const h = left.findIndex((x) => near(x.a, head) || near(x.b, head));
          if (h >= 0) {
            const x = left.splice(h, 1)[0], fwd = near(x.b, head);
            chain.unshift({ ...x, fwd });
            head = fwd ? x.a : x.b;
            grew = true;
          }
        }
        const pts: V3[] = [];
        for (const { e, fwd } of chain) {
          // (one curve evaluator an edge: replicad's pointAt makes one a point — most of a slice's time)
          const k = Math.max(16, Math.ceil(measureLength(e) / step));
          const ad = keep(new oc.BRepAdaptor_Curve(e.wrapped)), u0 = ad.FirstParameter(), u1 = ad.LastParameter();
          // (the edge's own direction: reversed in its wire, its curve still runs First → Last)
          const rev = e.wrapped.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
          const along = Array.from({ length: k + 1 }, (_, t) => {
            const f = fwd !== rev ? t / k : 1 - t / k, p = ad.Value(u0 + (u1 - u0) * f), q: V3 = [p.X(), p.Y(), p.Z()];
            p.delete();
            return q;
          });
          pts.push(...(pts.length ? along.slice(1) : along));
        }
        raw.push({ pts, f });
      }
    }
    }
    for (const { pts, f } of raw) {
      const len = pts.reduce((L, q, k) => (k ? L + Math.hypot(...sub3(q, pts[k - 1])) : 0), 0);
      if (near(pts[0], pts[pts.length - 1]) && len > 100 * tiny) {
        if (closed || runs.length) return (sectionWhy = "a closed run with others"), null;
        pts.pop();
        closed = pts;
        closedOn = f;
        continue;
      }
      if (closed) return (sectionWhy = "a closed run with others"), null;
      runs.push(pts);
      owners.push(f);
    }
    // (counter-clockwise seen from n: Newell's area vector along n)
    const area = (pts: V3[]) => {
      let a = 0;
      for (let i = 0; i < pts.length; i++) a += dot3(cross3(pts[i], pts[(i + 1) % pts.length]), n);
      return a;
    };
    if (closed) {
      if (runs.length) return (sectionWhy = "a closed run with others"), null;
      return { runs: [area(closed) < 0 ? closed.reverse() : closed], closed: true, faces: [closedOn!] };
    }
    if (!runs.length) return (sectionWhy = "misses the solid"), null;
    // End to end: each run's end the next one's start (two run ends to a corner, else not one outline)
    const ends = runs.flatMap((r) => [r[0], r[r.length - 1]]);
    for (const e of ends) {
      const same = ends.filter((q) => near(q, e));
      if (same.length !== 2) return (sectionWhy = `${same.length} run ends at a corner (of ${runs.length} runs)`), null;
      const m: V3 = [(same[0][0] + same[1][0]) / 2, (same[0][1] + same[1][1]) / 2, (same[0][2] + same[1][2]) / 2];
      for (const q of same) [q[0], q[1], q[2]] = m;
    }
    const left = runs.slice(1).map((r, i) => ({ r, f: owners[i + 1] })), loop = [runs[0]], on = [owners[0]];
    while (left.length) {
      const tail = loop[loop.length - 1][loop[loop.length - 1].length - 1];
      const k = left.findIndex(({ r }) => near(r[0], tail) || near(r[r.length - 1], tail));
      if (k < 0) return (sectionWhy = "runs not end to end"), null;
      const { r, f } = left.splice(k, 1)[0];
      loop.push(near(r[0], tail) ? r : r.reverse());
      on.push(f);
    }
    if (!near(loop[loop.length - 1][loop[loop.length - 1].length - 1], loop[0][0])) return (sectionWhy = "not closed"), null;
    if (area(loop.flatMap((r) => r.slice(1))) < 0) {
      loop.reverse();
      on.reverse();
      for (const r of loop) r.reverse();
    }
    return { runs: loop, closed: false, faces: on };
  } catch (e) {
    return (sectionWhy = `threw: ${e instanceof Error ? e.message : e}`), null;
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/**
 * The outline (counter-clockwise seen from `n`) moved in: each point by its own distance (`ds`, one per point of each run
 * — see wallLeanFactors), square to its run — its own 2D offset, as OpenCascade's cut the curves up again (4, 7, 12, 15,
 * 138 edges up the same loft: lofting those took 27 s). Where two runs meet at a corner their ends are run on (an outside
 * corner) or cut back (an inside one) to where they cross. Null where a run bends tighter than its distance (its offset
 * turns back on itself) or a corner's point would land far off.
 */
function offsetRuns(o: Runs, n: V3, ds: number[][]): Runs | null {
  const inward = (pts: V3[], d: number[], closed: boolean): V3[] | null => {
    const m = pts.length, out: V3[] = [];
    for (let i = 0; i < m; i++) {
      const a = closed ? pts[(i - 1 + m) % m] : pts[Math.max(0, i - 1)], b = closed ? pts[(i + 1) % m] : pts[Math.min(m - 1, i + 1)];
      const t = norm3(sub3(b, a)), w = norm3(cross3(n, t));
      out.push([pts[i][0] + w[0] * d[i], pts[i][1] + w[1] * d[i], pts[i][2] + w[2] * d[i]]);
    }
    // (turned back on itself: the run curves tighter than d there)
    for (let i = 0; i + 1 < (closed ? m + 1 : m); i++) {
      const j = (i + 1) % m;
      if (dot3(sub3(out[j], out[i]), sub3(pts[j], pts[i])) <= 0) return null;
    }
    return out;
  };
  if (o.closed) {
    const r = inward(o.runs[0], ds[0], true);
    return r && { runs: [r], closed: true };
  }
  // A run much shorter than its distance in (a face's crossing just above where it starts from a point): offset on its
  // own its direction is noise — it's put where its neighbours' offsets meet instead (below), keeping its length
  const length = (r: V3[]) => r.reduce((L, q, k) => (k ? L + Math.hypot(...sub3(q, r[k - 1])) : 0), 0);
  const short = o.runs.map((r, k) => o.runs.length > 2 && length(r) < 0.5 * Math.min(...ds[k]));
  const runs: V3[][] = [];
  for (const [k, r] of o.runs.entries()) {
    const q = short[k] ? r.map((p) => [...p] as V3) : inward(r, ds[k], false);
    if (!q) return null;
    runs.push(q);
  }
  // (each short run between its neighbours: where their offsets' end directions cross, its own length along it)
  const N = runs.length;
  for (let i = 0; i < N; i++) {
    if (!short[i]) continue;
    const A = runs[(i - 1 + N) % N], B = runs[(i + 1) % N];
    if (short[(i - 1 + N) % N] || short[(i + 1) % N]) return null;
    const a = A[A.length - 1], b = B[0], ta = norm3(sub3(a, A[A.length - 2])), tb = norm3(sub3(B[1], b));
    const den = dot3(cross3(ta, tb), n);
    const x: V3 = Math.abs(den) < Math.sin(Math.PI / 180) ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
      : (([s]) => [a[0] + ta[0] * s, a[1] + ta[1] * s, a[2] + ta[2] * s] as V3)([dot3(cross3(sub3(b, a), tb), n) / den]);
    const r = o.runs[i], u = norm3(sub3(r[r.length - 1], r[0])), half = length(r) / 2;
    runs[i] = [[x[0] - u[0] * half, x[1] - u[1] * half, x[2] - u[2] * half], [x[0] + u[0] * half, x[1] + u[1] * half, x[2] + u[2] * half]];
  }
  // Corners: run A's end and the next run B's start — on to where their end directions cross
  for (let i = 0; i < runs.length; i++) {
    const A = runs[i], B = runs[(i + 1) % runs.length];
    const a = A[A.length - 1], b = B[0];
    const ta = norm3(sub3(a, A[A.length - 2])), tb = norm3(sub3(B[1], b));
    const den = dot3(cross3(ta, tb), n);
    let x: V3;
    if (Math.abs(den) < Math.sin(Math.PI / 180)) x = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]; // (smooth there)
    else {
      const s = dot3(cross3(sub3(b, a), tb), n) / den;
      x = [a[0] + ta[0] * s, a[1] + ta[1] * s, a[2] + ta[2] * s];
    }
    // (a short run's ends: already where they go — its neighbour's end comes to it)
    if (short[i] || short[(i + 1) % runs.length]) {
      if (short[i]) {
        const x = A[A.length - 1], tb = norm3(sub3(B[1], B[0]));
        while (B.length > 2 && dot3(sub3(B[0], x), tb) < 0) B.shift();
        B.unshift([...x]);
      } else {
        const x = B[0], ta = norm3(sub3(A[A.length - 1], A[A.length - 2]));
        while (A.length > 2 && dot3(sub3(A[A.length - 1], x), ta) > 0) A.pop();
        A.push([...x]);
      }
      continue;
    }
    const corner = o.runs[i][o.runs[i].length - 1], far = Math.max(ds[i][ds[i].length - 1], ds[(i + 1) % runs.length][0]);
    if (Math.hypot(...sub3(x, corner)) > 10 * far) return null;
    // (an inside corner: the points past where they cross dropped)
    while (A.length > 2 && dot3(sub3(A[A.length - 1], x), ta) > 0) A.pop();
    while (B.length > 2 && dot3(sub3(B[0], x), tb) < 0) B.shift();
    A.push(x);
    B.unshift([...x]);
  }
  return { runs, closed: false };
}

/**
 * How far each point of a section must move in, across the slice, for the wall to be `thickness` thick square to the
 * wall: thickness / cos(lean), the lean read off the wall's own normal (its face's, at every ~10th point, in between
 * blended — it changes slowly along a wall). Upright: just the thickness; a wall leaning 3.8° (~/bbb.yddd's loft):
 * 1.0022 × — without, its walls came out 0.994–0.999 of 1 mm. Each face's point finder made once (ShapeAnalysis_Surface,
 * each point found from the one before): replicad's normalAt(point) — a GeomAPI_ProjectPointOnSurf each time — never came
 * back on a twisted loft's face (see liesOnSolid: ~100 MB a face, then out of memory). Null if a face's normal can't be
 * had anywhere on a run.
 */
function wallLeanFactors(o: Runs, n: V3, thickness: number): number[][] | null {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(x: T): T => (tmp.push(x as unknown as { delete(): void }), x);
  try {
    const out: number[][] = [];
    for (const [k, pts] of o.runs.entries()) {
      const f = o.faces?.[k];
      if (!f) return null;
      const sas = keep(new oc.ShapeAnalysis_Surface(keep(oc.BRep_Tool.Surface(f.wrapped)) as never));
      const prop = keep(new oc.BRepGProp_Face(f.wrapped, false));
      const pnt = keep(new oc.gp_Pnt()), vec = keep(new oc.gp_Vec());
      const R = Math.max(1, Math.hypot(...sub3(pts[pts.length - 1], pts[0])));
      let prev: { X(): number; Y(): number; delete(): void } | null = null;
      // 1 / cos(lean) at a point on the face: its normal against the plane square to n; NaN if not found on it
      const factor = (p: V3): number => {
        try {
          const P = keep(new oc.gp_Pnt(p[0], p[1], p[2]));
          const uv = prev ? sas.NextValueOfUV(prev as never, P, 1e-7, 1e-3 * R) : sas.ValueOfUV(P, 1e-7);
          if (prev) prev.delete();
          prev = uv;
          if (!(sas.Gap() < 1e-3 * R)) return NaN;
          prop.Normal(uv.X(), uv.Y(), pnt, vec);
          const len = vec.Magnitude();
          if (!(len > 1e-12)) return NaN;
          const s = Math.abs((vec.X() * n[0] + vec.Y() * n[1] + vec.Z() * n[2]) / len);
          return s < 0.999 ? 1 / Math.sqrt(1 - s * s) : NaN;
        } catch {
          return NaN;
        }
      };
      const m = pts.length, every = Math.max(1, Math.round(m / Math.max(8, Math.ceil(m / 10))));
      const at: { i: number; v: number }[] = [];
      for (let i = 0; i < m; i += every) at.push({ i, v: factor(pts[i]) });
      if (at[at.length - 1].i !== m - 1) at.push({ i: m - 1, v: factor(pts[m - 1]) });
      if (prev) (prev as { delete(): void }).delete();
      const good = at.filter((x) => Number.isFinite(x.v));
      if (!good.length) return null;
      const ds: number[] = [];
      for (let i = 0, g = 0; i < m; i++) {
        while (g + 1 < good.length && good[g + 1].i <= i) g++;
        const A = good[g], B = good[Math.min(g + 1, good.length - 1)];
        const v = B.i > A.i ? A.v + ((B.v - A.v) * Math.min(1, Math.max(0, (i - A.i) / (B.i - A.i)))) : A.v;
        ds.push(thickness * v);
      }
      out.push(ds);
    }
    return out;
  } finally {
    for (const x of tmp) {
      try {
        x.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/** Points along a polyline at `m` + 1 even steps of its length (closed: `m`, round to the start). */
function resample(pts: V3[], m: number, closed: boolean): V3[] {
  const ps = closed ? [...pts, pts[0]] : pts, cum = [0];
  for (let i = 1; i < ps.length; i++) cum.push(cum[i - 1] + Math.hypot(...sub3(ps[i], ps[i - 1])));
  const L = cum[cum.length - 1], out: V3[] = [];
  let j = 0;
  for (let k = 0; k <= m; k++) {
    if (closed && k === m) break;
    const s = (L * k) / m;
    while (j + 2 < ps.length && cum[j + 1] < s) j++;
    const u = cum[j + 1] > cum[j] ? Math.min(1, Math.max(0, (s - cum[j]) / (cum[j + 1] - cum[j]))) : 0;
    out.push([0, 1, 2].map((c) => ps[j][c] + (ps[j + 1][c] - ps[j][c]) * u) as V3);
  }
  return out;
}

/**
 * A flat face whose outline is the runs, each one curve through its points (`m` + 1 of them, at even steps — every
 * slice of a stretch with the same, so their curves have the same knots and the loft through them doesn't have to
 * merge any: lofting through curves of their own knots took 27 s). Null if OpenCascade can't make it.
 */
function runsFace(o: Runs, m: number): Face | null {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(x: T): T => (tmp.push(x as unknown as { delete(): void }), x);
  try {
    const curve = (pts: V3[], periodic: boolean): Edge => {
      const arr = keep(new oc.NCollection_Array1_gp_Pnt(1, pts.length));
      pts.forEach((q, i) => arr.SetValue(i + 1, keep(new oc.gp_Pnt(q[0], q[1], q[2]))));
      const np = periodic ? pts.length + 1 : pts.length, par = keep(new oc.NCollection_Array1_double(1, np));
      for (let i = 0; i < np; i++) par.SetValue(i + 1, i / (np - 1));
      // (the handle arrays not freed here: OpenCascade counts its own references to them — see the closed curves')
      const ip = keep(new oc.GeomAPI_Interpolate(new oc.NCollection_HArray1_gp_Pnt(arr), new oc.NCollection_HArray1_double(par), periodic, 1e-9));
      ip.Perform();
      if (!ip.IsDone()) throw new Error("no curve");
      return cast(keep(new oc.BRepBuilderAPI_MakeEdge(ip.Curve() as never)).Edge()) as Edge;
    };
    const edges = o.closed ? [curve(resample(o.runs[0], m, true), true)] : o.runs.map((r) => curve(resample(r, m, false), false));
    const wire = assembleWire(edges);
    if (!wire.isClosed) return null;
    const face = makeFace(wire);
    return isValidShape(face) && measureArea(face) > 1e-9 ? face : null;
  } catch {
    return null;
  } finally {
    for (const x of tmp) {
      try {
        x.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/**
 * Shell from sections, for solids standing on a flat floor under a flat opening, every section across one outline
 * (a bottle, vase, cup, funnel): the solid sliced square to the opening's normal (walkSection: walked across each face,
 * a few ms a slice) — just inside each stretch between its corner heights (its vertices, and where an edge is highest
 * or lowest between its ends: the outline's make-up changes there) and between as needed (split while a middle slice is
 * off the straight way between its neighbours); each slice's outline moved in by `thickness` (a flat offset of its
 * points, one curve per face crossed: offsetRuns), the inside lofted through them (one loft a stretch, so its kinks
 * stay sharp), from `thickness` above the floor out through the opening — the lofts sewn into one skin, else fused —
 * and cut away. Nothing like OpenCascade's shell: no edge has
 * to be sorted into convex / concave / smooth — a loft from a rectangle to a circle, its side edges sharp at the
 * rectangle and smooth at the circle, failed every way that does (~/bbb.yddd), and the slabs' union where its walls meet
 * smoothly. Each point moves in by thickness / cos(the wall's lean there) (wallLeanFactors): the wall `thickness` thick
 * square to it — exact on straight walls, within ~2.5 % where a wall curves up its height (a bulging smooth loft);
 * thicker only in a corner (sharp inside, as OpenCascade's sharp joins). Solids with a wall leaning more than
 * SECTION_SHELL_LEAN (a dome, a round bottom, a ledge) are left to the other ways. Null if it
 * doesn't apply or doesn't come out whole (checked: the cut took away exactly the inside's volume — none of it poked out).
 */
export function sectionShell(shape: Solid, faceIds: Set<number>, thickness: number): Solid | null {
  // (why not, in shellSteps — see YDDD_TIMING)
  const no = (why: string) => (shellSteps.push(`  ${why}`), null);
  let t0 = performance.now();
  const lap = (what: string) => {
    shellSteps.push(`  ${what} ${Math.round(performance.now() - t0)} ms`);
    t0 = performance.now();
  };
  if (!(thickness > 0) || faceIds.size < 1 || faceIds.size > 2) return no("not one or two open faces");
  // (two: a tube — open at both ends, the second facing the other way at the far end; the inside runs out through both)
  const opens = shape.faces.filter((f) => faceIds.has(f.hashCode)), open = opens[0], tube = opens.length === 2;
  if (opens.length !== faceIds.size || opens.some((f) => f.geomType !== "PLANE")) return no("opening not flat");
  const n = norm3(open.normalAt().toTuple() as V3), c = open.center.toTuple() as V3;
  const h = (q: V3) => dot3(sub3(q, c), n); // (height along n; the opening at 0, the rest below)
  const [lo, hi] = shape.boundingBox.bounds, size = Math.hypot(...sub3(hi as V3, lo as V3)), tol = 1e-6 * Math.max(1, size);
  const at = (d: number): V3 => [c[0] + n[0] * d, c[1] + n[1] * d, c[2] + n[2] * d];
  // Every face: the opening, the floor (flat, facing straight down at the bottom), or a wall leaning at most SECTION_SHELL_LEAN
  const vertexHeights = shape.edges.flatMap((e) => [h(e.startPoint.toTuple() as V3), h(e.endPoint.toTuple() as V3)]);
  // (the bottom from points along the edges — on the faces; a face's surface points can lie off it: a loft cut flat at
  // its foot, its surfaces running on below the cut, put the bottom under the floor — "flat face leaning 90°")
  const bottom = Math.min(...vertexHeights, ...shape.edges.flatMap((e) => [0.25, 0.5, 0.75].map((t) => h(e.pointAt(t).toTuple() as V3))));
  if (Math.max(...vertexHeights) > tol) return no("solid above the opening");
  // (a tube's far opening: within TUBE_END_TILT of opposite, at the bottom — its top: where the slices start, the inside
  // straight below that, out through it)
  const farHs = tube ? opens[1].edges.flatMap((e) => [0, 0.5, 1].map((t) => h(e.pointAt(t).toTuple() as V3))) : [];
  const farTop = tube ? Math.max(...farHs) : bottom;
  if (tube && (dot3(norm3(opens[1].normalAt().toTuple() as V3), n) > -Math.cos(TUBE_END_TILT) || Math.abs(Math.min(...farHs) - bottom) > 1e3 * tol)) return no("the two openings aren't opposite ends");
  if (-bottom <= (tube ? 0 : thickness) + tol) return no("thinner than the walls");
  const sinLean = Math.sin(SECTION_SHELL_LEAN);
  let floor = false;
  for (const f of shape.faces) {
    if (faceIds.has(f.hashCode)) continue;
    if (f.geomType === "PLANE") {
      const d = dot3(norm3(f.normalAt().toTuple() as V3), n);
      if (d < -1 + 1e-9 && Math.abs(h(f.center.toTuple() as V3) - bottom) < tol) {
        floor = true;
        continue;
      }
      if (Math.abs(d) > sinLean) return no(`flat face leaning ${Math.round((Math.asin(Math.min(1, Math.abs(d))) * 180) / Math.PI)}°`);
      continue;
    }
    // (a curved wall's lean: checked where the slices cross it — see wallLeanFactors; across its parameter range it
    // takes in surface trimmed away: a loft cut to shape "leaned 69°" there)
  }
  if (!floor && !tube) return no("no flat floor");
  // Corner heights: where the solid has vertices (a loft meeting a cylinder: a kink there) — the slices go just inside
  // each stretch between them (a slice exactly on a vertex ring cuts along edges), laid back on the corner's height
  // (0.01 mm: clear of the edges' tolerance — 1e-4 above a loft's top ring, its faces still came into the section; the
  // error on the wall, eps × tan(lean), under 0.005 mm)
  const eps = Math.max(0.01, 1e-6 * size);
  // (and where an edge is highest / lowest between its ends — a curved edge topping a face: past it the face is gone,
  // no vertex there; a twisted loft's faces end so)
  const turns: number[] = [];
  for (const e of shape.edges) {
    const H = (t: number) => h(e.pointAt(t).toTuple() as V3), m = 48, hs = Array.from({ length: m + 1 }, (_, i) => H(i / m));
    for (let i = 1; i < m; i++) {
      const up = hs[i] > hs[i - 1] && hs[i] >= hs[i + 1], down = hs[i] < hs[i - 1] && hs[i] <= hs[i + 1];
      if (!up && !down) continue;
      let lo = (i - 1) / m, hi = (i + 1) / m;
      for (let k = 0; k < 40; k++) {
        const t1 = lo + (hi - lo) / 3, t2 = hi - (hi - lo) / 3;
        if (up ? H(t1) < H(t2) : H(t1) > H(t2)) lo = t1;
        else hi = t2;
      }
      turns.push(H((lo + hi) / 2));
    }
  }
  // (from `thickness` above the floor; a tube's: from its far end)
  const base = tube ? farTop : bottom + thickness;
  const corners = [...new Set([...vertexHeights, ...turns].filter((d) => d > base + 10 * eps && d < -10 * eps).map((d) => +d.toFixed(6)))].sort((a, b) => a - b);
  const breaks = [base, ...corners, 0];
  const R = 2 * size + 10;
  // (the faces' and edges' evaluators, made once for every slice's walk — freed at the end)
  const cache = walkCache(shape, n, c);
  try {
    let failed = "";
    // (points every ~0.2 mm along the section — for the offset; each run then 40 even steps — the curves through them)
    const step = Math.max(0.05, Math.min(0.5, size / 1000)), M = 40;
    // (a slice's faces, by id — see `only`)
    const facesAt = (d: number): Set<number> | null => {
      const s = sectionRuns(shape, at(d), n, R, step, cache ? { cache, c, d } : undefined);
      return s && new Set((s.faces ?? []).map((f) => f.hashCode));
    };
    // `only`: the faces the stretch's middle crosses — at its ends a face that ends right there still crosses within its
    // edge's tolerance, a tiny run the rest of the stretch hasn't (slices of 6 / 4 / 4 / 4 / 4 runs: lofted, the walls
    // 0.90–1.16 mm): dropped, its neighbours joined. A face starting there (a tiny run growing up the stretch) is kept.
    const slice = (d: number, layAt: number, only?: Set<number>): Runs | null => {
      let s = sectionRuns(shape, at(d), n, R, step, cache ? { cache, c, d } : undefined);
      if (!s) return (failed = `section (${sectionWhy})`), null;
      if (only && !s.closed && s.faces && s.faces.some((f) => !only.has(f.hashCode))) {
        const runs = s.runs.map((r) => r.map((q) => [...q] as V3)), faces = [...s.faces];
        for (let k = runs.length - 1; k >= 0; k--) {
          if (only.has(faces[k].hashCode)) continue;
          const r = runs[k], len = r.reduce((L, q, t) => (t ? L + Math.hypot(...sub3(q, r[t - 1])) : 0), 0);
          if (len > 0.5 * thickness || runs.length < 3) return (failed = "section (a face the stretch hasn't, not tiny)"), null;
          const A = runs[(k - 1 + runs.length) % runs.length], B = runs[(k + 1) % runs.length];
          const m: V3 = [(r[0][0] + r[r.length - 1][0]) / 2, (r[0][1] + r[r.length - 1][1]) / 2, (r[0][2] + r[r.length - 1][2]) / 2];
          A[A.length - 1] = m;
          B[0] = [...m];
          runs.splice(k, 1);
          faces.splice(k, 1);
        }
        s = { runs, faces, closed: false };
      }
      // (how far in: from the walls' lean where the points lie, before they're laid on the corner's height)
      const ds = wallLeanFactors(s, n, thickness);
      if (!ds) return (failed = "lean"), null;
      const most = Math.max(...ds.flat()) / thickness;
      if (most > 1 / Math.cos(SECTION_SHELL_LEAN)) return (failed = `wall leaning ${Math.round((Math.acos(1 / most) * 180) / Math.PI)}° (over ${Math.round((SECTION_SHELL_LEAN * 180) / Math.PI)}°)`), null;
      const m = layAt - d, laid: Runs = Math.abs(m) > 1e-12 ? { closed: s.closed, runs: s.runs.map((r) => r.map((q) => [q[0] + n[0] * m, q[1] + n[1] * m, q[2] + n[2] * m] as V3)) } : s;
      const inner = offsetRuns(laid, n, ds);
      if (!inner) return (failed = "offset"), null;
      // (each run at M even steps: the same points runsFace makes its curves through — compared between slices below)
      return inner.closed ? { closed: true, runs: [resample(inner.runs[0], M, true)] } : { closed: false, runs: inner.runs.map((r) => resample(r, M, false)) };
    };
    // How far a slice's inside is from the one halfway between two others (point by point; Infinity if they don't match)
    const offMiddle = (a: Runs, m: Runs, b: Runs): number => {
      if (a.runs.length !== m.runs.length || b.runs.length !== m.runs.length) return Infinity;
      let worst = 0;
      m.runs.forEach((r, k) => r.forEach((q, t) => {
        const p = a.runs[k][t], o = b.runs[k][t];
        worst = Math.max(worst, Math.hypot(q[0] - (p[0] + o[0]) / 2, q[1] - (p[1] + o[1]) / 2, q[2] - (p[2] + o[2]) / 2));
      }));
      return worst;
    };
    const pieces: Solid[] = [], stretches: Face[][] = [];
    for (let i = 0; i + 1 < breaks.length; i++) {
      const a = breaks[i], b = breaks[i + 1], L = b - a;
      if (L <= 2 * eps) continue;
      // Slices where they're needed: the ends and the middle; then each half split again while its middle slice is off
      // the straight way between its ends by more than 10 % of the thickness (the loft then follows to well within that).
      // Fixed slices 15 mm apart: a twisted loft's walls came out 0.91–1.30 mm of 1; 5 mm apart: 0.98–1.03, but 46 s
      const only = facesAt(a + L / 2) ?? undefined;
      const got = new Map<number, Runs | null>();
      const sliceAt = (u: number): Runs | null => {
        if (!got.has(u)) {
          const d = a + L * u;
          got.set(u, slice(u === 0 ? (i === 0 && !tube ? d : d + eps) : u === 1 ? d - eps : d, d, u === 0 || u === 1 ? only : undefined));
        }
        return got.get(u)!;
      };
      // (at least 5 slices a stretch: 3 — the middle looking straight — and a rectangle-to-circle loft's walls came out
      // 0.988–1.025 mm of 1; slices are cheap, walked: ~20 ms)
      const tolMid = 0.1 * thickness;
      const refine = (u0: number, u1: number, depth: number): boolean => {
        const um = (u0 + u1) / 2, A = sliceAt(u0), B = sliceAt(u1), Mm = sliceAt(um);
        if (!A || !B || !Mm) return false;
        if (depth >= 5 || L * (u1 - u0) < 2 * thickness || (depth >= 1 && offMiddle(A, Mm, B) <= tolMid)) return true;
        return refine(u0, um, depth + 1) && refine(um, u1, depth + 1);
      };
      if (!refine(0, 1, 0)) {
        const bad = [...got.entries()].find(([, r]) => !r);
        return no(`slice at ${(a + L * (bad ? bad[0] : 0)).toFixed(2)}: no ${failed}`);
      }
      const faces: Face[] = [];
      for (const u of [...got.keys()].sort((x, y) => x - y)) {
        const f = runsFace(got.get(u)!, M);
        if (!f) return no(`slice at ${(a + L * u).toFixed(2)}: no face`);
        faces.push(f);
      }
      lap(`${faces.length} slices ${faces.map((f) => f.edges.length).join("/")} edges`);
      let piece: Solid;
      try {
        piece = loftOutlines(faces, true);
        lap(`loft ${piece.faces.length} faces`);
      } catch (e) {
        const kinds = faces.map((f) => f.edges.map((x) => x.geomType[0]).join("")).join(" | ");
        return no(`loft ${a.toFixed(2)} → ${b.toFixed(2)}: ${e instanceof Error ? e.message : e} — slices ${kinds}`);
      }
      pieces.push(piece);
      stretches.push(faces);
    }
    if (!pieces.length) return no("nothing to hollow");
    // Out through the opening: the top slice's inside run straight on past it
    const topRuns = slice(-eps, 0), top = topRuns && runsFace(topRuns, M);
    if (!top) return no("no slice at the opening");
    const margin = Math.max(1, thickness);
    let lid = top;
    if (dot3(lid.normalAt().toTuple() as V3, n) < 0) lid = lid.flipOrientation();
    const ext = basicFaceExtrusion(lid, new Vector([n[0] * margin, n[1] * margin, n[2] * margin])) as Solid;
    // (a tube: out through its far end too — the bottom slice's inside run straight on down past it)
    let extB: Solid | null = null, lidB: Face | null = null;
    if (tube) {
      const bRuns = slice(base + eps, base);
      lidB = bRuns && runsFace(bRuns, M);
      if (!lidB) return no("no slice at the far opening");
      if (dot3(lidB.normalAt().toTuple() as V3, n) > 0) lidB = lidB.flipOrientation();
      const down = margin + (base - bottom);
      extB = basicFaceExtrusion(lidB, new Vector([-n[0] * down, -n[1] * down, -n[2] * down])) as Solid;
    }
    // The inside as one skin: every stretch's loft sides, the floor's slice, the run-on's sides and top, sewn (their
    // edges at a corner height within ~0.02 mm: both slices laid on it, from just above and just below) — the pieces as
    // solids met face to face there, nearly the same outlines: fusing them took 7.6 s, the cut 5–14 s (a twisted loft)
    let sewWhy = "";
    const sewnInside = (): Solid | null => {
      const sewing = new oc.BRepBuilderAPI_Sewing(Math.max(0.05, 3 * eps), true, true, true, false);
      try {
        for (const fs of stretches) sewing.Add(loftThrough(fs, true, false).wrapped);
        if (extB) {
          for (const f of extB.faces) if (!(f.geomType === "PLANE" && Math.abs(h(f.center.toTuple() as V3) - base) < 1e-6)) sewing.Add(f.wrapped);
        } else sewing.Add(stretches[0][0].wrapped);
        // Where two stretches' outlines at a corner height differ (a leaning wall meeting an upright one: their insides
        // meet higher or lower than their outsides — at a shoulder, 109.4 mm round under it, 112.6 above): the flat ring
        // between them, one inside the other — else not sewn
        for (let k = 0; k + 1 < stretches.length; k++) {
          const A = stretches[k][stretches[k].length - 1], B = stretches[k + 1][0];
          const aA = measureArea(A), aB = measureArea(B), per = measureLength(A.clone().outerWire() as unknown as Edge);
          if (Math.abs(aA - aB) < 0.01 * per) continue; // (the same outline, to the sewing's tolerance)
          const [big, small] = aA > aB ? [A, B] : [B, A];
          const ring = makeFace(big.clone().outerWire(), [small.clone().outerWire()]);
          if (!isValidShape(ring) || Math.abs(measureArea(ring) - Math.abs(aA - aB)) > 1e-3 * Math.max(aA, aB)) return (sewWhy = `outlines crossing at ${breaks[k + 1].toFixed(2)}`), null;
          sewing.Add(ring.wrapped);
        }
        for (const f of ext.faces) if (!(f.geomType === "PLANE" && Math.abs(h(f.center.toTuple() as V3)) < 1e-6)) sewing.Add(f.wrapped);
        sewing.Perform(new oc.Message_ProgressRange());
        const shells = [...iterTopo(sewing.SewedShape(), "shell")];
        if (shells.length !== 1) return (sewWhy = `${shells.length} shells, ${sewing.NbFreeEdges()} free edges`), null;
        const mk = new oc.BRepBuilderAPI_MakeSolid(oc.TopoDS.Shell(shells[0] as never));
        const made = mk.Solid();
        mk.delete();
        oc.BRepLib.OrientClosedSolid(made);
        const solid = cast(made) as Solid;
        sewWhy = `${sewing.NbFreeEdges()} free edges, valid ${isValidShape(solid)}, open ${hasOpenEdges(solid)}, v ${solidVolume(solid).toFixed(1)}`;
        return isValidShape(solid) && !hasOpenEdges(solid) && solidVolume(solid) > 1e-9 ? solid : null;
      } catch (e) {
        sewWhy = `threw ${e instanceof Error ? e.message : e}`;
        return null;
      } finally {
        sewing.delete();
      }
    };
    let r: Solid, inside: number;
    try {
      const sewn = sewnInside();
      lap(sewn ? `inside sewn → ${sewn.faces.length} faces` : `inside not sewn (${sewWhy})`);
      if (sewn) {
        r = booleanOp("subtract", shape, [sewn]);
        inside = solidVolume(sewn) - measureArea(lid) * margin - (lidB ? measureArea(lidB) * (margin + base - bottom) : 0); // (the run-ons' prisms: past the openings, nothing to take)
      } else {
        // (else the pieces fused in glue mode — made for shapes that only touch)
        const inner = pieces.length > 1 ? (booleanOnce("fuse", pieces[0], pieces.slice(1), "shift") as Solid) : pieces[0];
        lap(`fuse (glue) → ${inner.faces.length} faces`);
        r = booleanOp("subtract", shape, [inner, ext, ...(extB ? [extB] : [])]);
        inside = pieces.reduce((s, x) => s + solidVolume(x), 0);
      }
      lap(`cut → ${r.faces.length} faces`);
    } catch (e) {
      return no(`cut: ${e instanceof Error ? e.message : e}`);
    }
    // Whole: one valid closed solid, and the cut took away just the inside (below the opening) — less, and part of the
    // inside poked out through a wall
    const v0 = solidVolume(shape), v = solidVolume(r);
    // (a far end tilted: the straight run-on below the slices starts inside the solid — that part taken too)
    if (extB && base - bottom > tol) {
      try {
        inside += solidVolume(booleanOp("intersect", extB, [shape]));
      } catch {
        return no("couldn't measure the far end's part");
      }
    }
    if (!isValidShape(r) || hasOpenEdges(r) || solidPieces(r).length !== 1) return no("result not one valid closed solid");
    // (within 0.1 %: a Tube through a loft from a stretched circle, ~/b5.yddd, 3 mm: took 28215.84 of 28209.93 — whole)
    return Math.abs(v0 - v - inside) < 1e-3 * Math.max(1, inside) && v > 1e-9 ? r : no(`took ${(v0 - v).toFixed(2)} of the inside's ${inside.toFixed(2)} mm³`);
  } finally {
    cache?.free();
  }
}

/** Tube: how far from opposite its two ends may be (a fitted oval on top came out 0.12° off its loft's base). */
const TUBE_END_TILT = (5 * Math.PI) / 180;

/**
 * Tube: the flat face at the solid's other end from the flat face `faceId` — facing (within TUBE_END_TILT) the opposite
 * way, nothing of the solid beyond its plane (a loft's or an extrusion's two caps); of several, the most opposite. Null
 * if there's none.
 */
export function tubeOtherEnd(shape: Solid, faceId: number): number | null {
  const f = shape.faces.find((x) => x.hashCode === faceId);
  if (!f || f.geomType !== "PLANE") return null;
  const n = norm3(f.normalAt().toTuple() as V3);
  const [lo, hi] = shape.boundingBox.bounds, tol = 1e-6 * Math.max(1, Math.hypot(...sub3(hi as V3, lo as V3)));
  const pts = shape.edges.flatMap((e) => [0, 0.25, 0.5, 0.75, 1].map((t) => e.pointAt(t).toTuple() as V3));
  // (within TUBE_END_TILT of opposite — a fitted oval on top came out 0.12° off — and the whole solid on its inner side)
  const ends = shape.faces
    .filter((g) => g.geomType === "PLANE" && g.hashCode !== faceId)
    .map((g) => ({ g, ng: norm3(g.normalAt().toTuple() as V3), cg: g.center.toTuple() as V3 }))
    .filter(({ ng, cg }) => dot3(ng, n) < -Math.cos(TUBE_END_TILT) && pts.every((q) => dot3(sub3(q, cg), ng) <= tol))
    .sort((a, b) => dot3(a.ng, n) - dot3(b.ng, n));
  return ends.length ? ends[0].g.hashCode : null;
}

/**
 * How thick a shell's walls came out (tests): points on each face of `shelled` not on `solid`'s surface (the inside),
 * 7 × 7 across each, and their distance to `solid`'s faces — the open faces left out. Min / max / mean, mm.
 */
export function shellWallReport(solid: Solid, shelled: Solid, openIds: Set<number>): { min: number; max: number; mean: number; n: number; faces: string[] } {
  const open = solid.faces.filter((f) => openIds.has(f.hashCode)), outer = solid.faces.filter((f) => !openIds.has(f.hashCode));
  const ds: number[] = [], faces: string[] = [];
  for (const f of shelled.faces) {
    const c = f.center.toTuple() as V3;
    if (outer.some((g) => distToFace(g, c) < 1e-4) || open.some((g) => distToFace(g, c) < 1e-4)) continue; // (the outside, the rim)
    const mine: number[] = [];
    for (const u of [0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95])
      for (const v of [0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95]) {
        const p = f.pointOnSurface(u, v).toTuple() as V3;
        if (distToFace(f, p) > 1e-6) continue; // (off the face: its parameter range is bigger than it)
        mine.push(Math.min(...outer.map((g) => distToFace(g, p))));
      }
    if (!mine.length || Math.max(...mine) < 1e-4) continue; // (on the outside after all: a curved face's centre is off it)
    ds.push(...mine);
    faces.push(`${f.geomType.toLowerCase()} ${Math.min(...mine).toFixed(3)}–${Math.max(...mine).toFixed(3)}`);
  }
  return { min: Math.min(...ds), max: Math.max(...ds), mean: ds.reduce((a, b) => a + b, 0) / ds.length, n: ds.length, faces };
}

/**
 * Shell of a pointed cone open at its flat base: the cone less itself moved down its axis by thickness / sin(its
 * half-angle) — the inside, every way `thickness` from the side, its tip that far below the tip (exact; OpenCascade's
 * shell ran the inside cone on through its tip, flaring out of the top). Null if the solid isn't such a cone.
 */
function coneShell(shape: Solid, faceIds: Set<number>, thickness: number): Solid | null {
  const fs = shape.faces;
  if (fs.length !== 2 || !(thickness > 0)) return null;
  const base = fs.find((f) => f.geomType === "PLANE"), side = fs.find((f) => f.geomType === "CONE");
  if (!base || !side || faceIds.size !== 1 || !faceIds.has(base.hashCode)) return null;
  const n = norm3(base.normalAt().toTuple() as V3), c = base.center.toTuple() as V3;
  // The tip: the side's point farthest from the base; on the axis through the base's middle
  const pts = side.edges.flatMap((e) => [e.startPoint.toTuple() as V3, e.endPoint.toTuple() as V3]);
  const tip = pts.reduce((a, b) => (dot3(sub3(b, c), n) < dot3(sub3(a, c), n) ? b : a));
  const H = -dot3(sub3(tip, c), n), off = sub3(tip, [c[0] - H * n[0], c[1] - H * n[1], c[2] - H * n[2]]);
  if (!(H > 1e-6) || Math.hypot(...off) > 1e-6 * Math.max(1, H)) return null;
  const R = Math.max(...base.edges.flatMap((e) => [0, 0.5].map((t) => Math.hypot(...sub3(e.pointAt(t).toTuple() as V3, c)))));
  const d = (thickness * Math.hypot(R, H)) / R;
  if (!(d < H)) return null;
  const inner = translateShape(shape, [n[0] * d, n[1] * d, n[2] * d]) as Solid;
  const r = booleanOp("subtract", shape, [inner]);
  return isValidShape(r) && !hasOpenEdges(r) && solidPieces(r).length === 1 && solidVolume(r) < solidVolume(shape) - 1e-9 ? r : null;
}

/**
 * Whether a shape has an edge on only one face (not a seam or a cone's tip): not closed, though OpenCascade's check
 * passes it. A cone (tip up) shelled 15 mm through its base: OpenCascade's shell made the inside cone run on through
 * its tip and flare open again, out through the outside, its top rim on no other face — "valid".
 */
function hasOpenEdges(shape: Shape): boolean {
  const count = new Map<number, number>();
  const fx = new oc.TopExp_Explorer(shape.wrapped, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  try {
    for (; fx.More(); fx.Next()) {
      const face = oc.TopoDS.Face(fx.Current());
      const ex = new oc.TopExp_Explorer(face, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
      try {
        for (; ex.More(); ex.Next()) {
          const e = oc.TopoDS.Edge(ex.Current());
          if (oc.BRep_Tool.Degenerated(e)) continue;
          // (a seam: twice in its own face)
          const h = new Edge(e).hashCode;
          count.set(h, (count.get(h) ?? 0) + 1);
        }
      } finally {
        ex.delete();
      }
    }
  } finally {
    fx.delete();
  }
  return [...count.values()].some((n) => n < 2);
}

/**
 * Slab walls (see slabShell) trimmed to the solid by cutting them at the open faces' planes, when every open face is
 * flat and the whole solid lies inside each plane — slabs thickened inward only poke out of the solid there, so it's the
 * same as the intersect with the solid, without intersecting all its curved faces again (a loft with a rounded cap
 * shelled through its base: the intersect 4.8 s). Null if it doesn't apply or a cut fails.
 */
function trimAtOpenPlanes(walls: Solid, shape: Solid, faceIds: Set<number>): Solid | null {
  const open = shape.faces.filter((f) => faceIds.has(f.hashCode));
  if (!open.length || open.some((f) => f.geomType !== "PLANE")) return null;
  const [lo, hi] = shape.boundingBox.bounds, tol = 1e-6 * Math.max(1, Math.hypot(...sub3(hi as V3, lo as V3)));
  const pts = [
    ...shape.edges.flatMap((e) => [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1].map((t) => e.pointAt(t).toTuple() as V3)),
    ...shape.faces.flatMap((f) => [0.1, 0.3, 0.5, 0.7, 0.9].flatMap((u) => [0.1, 0.3, 0.5, 0.7, 0.9].map((v) => f.pointOnSurface(u, v).toTuple() as V3))),
  ];
  let r: Solid | null = walls;
  for (const f of open) {
    const n = norm3(f.normalAt().toTuple() as V3), p = f.center.toTuple() as V3;
    if (pts.some((q) => dot3(sub3(q, p), n) > tol)) return null;
    // (the side away from the face's outward normal kept)
    const t0 = performance.now();
    const cut = splitByPlaneOnce(r, p, n);
    booleanTrace?.push(`cut at plane ${Math.round(performance.now() - t0)} ms${cut?.below ? "" : " ✗"}`);
    r = cut?.below ?? null;
    if (!r) return null;
  }
  return r;
}

/**
 * A flat face with every outline edge turned into a B-spline curve. A 2D offset of free-form
 * curves gives "offset curves", and a solid extruded from those fails OpenCascade's check.
 */
function asBSplineOutline(face: Face): Face {
  if (face.edges.every((e) => e.geomType !== "OFFSET_CURVE")) return face;
  const wireOf = (w: Wire) =>
    assembleWire(
      w.edges.map((e) => {
        if (e.geomType !== "OFFSET_CURVE") return e;
        const c = oc.BRep_Tool.Curve(e.wrapped, 0, 0);
        const bs = oc.GeomConvert.CurveToBSplineCurve(new oc.Geom_TrimmedCurve(c.returnValue, c.First, c.Last, true, true) as never);
        const mk = new oc.BRepBuilderAPI_MakeEdge(bs as never);
        try {
          return cast(mk.Edge()) as typeof e;
        } finally {
          mk.delete();
        }
      }),
    );
  const [outer, ...holes] = [face.clone().outerWire(), ...face.clone().innerWires()];
  let out = makeFace(wireOf(outer), holes.map(wireOf));
  if (dot3(out.normalAt().toTuple() as V3, face.normalAt().toTuple() as V3) < 0) out = out.flipOrientation();
  return out;
}

/**
 * Shell of a straight extrusion (flat caps, walls running straight between them) with one or
 * both caps removed: the cap's outline offset inward by `thickness` (a flat 2D offset — exact,
 * and reliable on any curve), extruded from `thickness` above the kept cap out through the open
 * one(s), and cut away. Null if the solid isn't such an extrusion.
 */
function prismShell(shape: Solid, faceIds: Set<number>, thickness: number): Solid | null {
  if (!(thickness > 0)) return null;
  try {
    const open = shape.faces.filter((f) => faceIds.has(f.hashCode));
    if (!open.length || open.some((f) => f.geomType !== "PLANE")) return null;
    const Z = norm3(open[0].normalAt().toTuple() as V3);
    const h = (p: { x: number; y: number; z: number }) => p.x * Z[0] + p.y * Z[1] + p.z * Z[2];
    // Every face: a cap square to Z, or a wall along it.
    const caps: Face[] = [];
    for (const f of shape.faces) {
      if (f.geomType === "PLANE") {
        const c = dot3(norm3(f.normalAt().toTuple() as V3), Z);
        if (Math.abs(Math.abs(c) - 1) < 1e-9) caps.push(f);
        else if (Math.abs(c) > 1e-9) return null;
      } else if (![0, 0.5, 1].every((u) => [0, 0.5, 1].every((v) => Math.abs(dot3(normalAtUV(f, u, v), Z)) < 1e-7))) return null;
    }
    const level = (f: Face) => h(f.edges[0].startPoint);
    const levels = [...new Set(caps.map((f) => level(f).toFixed(6)))];
    if (levels.length !== 2 || open.some((f) => !caps.includes(caps.find((c) => c.isSame(f))!))) return null;
    const top = Math.max(...caps.map(level)), bottom = Math.min(...caps.map(level));
    const openTop = open.some((f) => Math.abs(level(f) - top) < 1e-6), openBottom = open.some((f) => Math.abs(level(f) - bottom) < 1e-6);
    // Every cap at an open end must be open (else part of that end would be cut through).
    if (caps.some((f) => !open.some((o) => o.isSame(f)) && ((openTop && Math.abs(level(f) - top) < 1e-6) || (openBottom && Math.abs(level(f) - bottom) < 1e-6)))) return null;
    if (top - bottom <= (openTop && openBottom ? 0 : thickness)) return null;
    // The inside: the open cap's outline moved in by the thickness (one face per cap piece).
    const margin = Math.max(1, thickness);
    const from = openBottom ? bottom - margin : bottom + thickness, to = openTop ? top + margin : top - thickness;
    let result: Shape3D = shape;
    for (const cap of open.filter((f) => Math.abs(level(f) - (openTop ? top : bottom)) < 1e-6)) {
      let inner = asBSplineOutline(offsetPlanar(cap, -thickness, false));
      inner = inner.clone().translate([Z[0] * (from - level(cap)), Z[1] * (from - level(cap)), Z[2] * (from - level(cap))]) as Face;
      if (dot3(inner.normalAt().toTuple() as V3, Z) < 0) inner = inner.flipOrientation();
      result = boolean("cut", result, basicFaceExtrusion(inner, new Vector([Z[0] * (to - from), Z[1] * (to - from), Z[2] * (to - from)])));
    }
    const out = result.simplify();
    return isValidShape(out) && out.faces.length > shape.faces.length ? out : null;
  } catch {
    return null;
  }
}

/**
 * New flat face on the same plane as a planar face, its outline offset by `distance`
 * (positive = larger, holes shrink; negative = smaller). Corners stay sharp, or with `round`
 * the outline's corners are rounded with radius |distance|.
 * The source shape is not modified.
 */
export function offsetFace(shape: Shape, faceId: number, distance: number, round = false): Face {
  const face = findFace(shape, faceId);
  if (!face) throw new Error("face not found");
  if (face.geomType !== "PLANE") throw new Error("Offset works on flat faces only");
  if (Math.abs(distance) < 1e-9) throw new Error("distance must not be 0");
  // Arc joins only round the corners that open up; to shrink with round corners, shrink twice as far, then grow back round.
  // (holes on their own: a letter's small counter closing up drops out, see offsetLoose)
  return offsetLoose(face as Face, distance, round);
}

/** Box from Face (Macro menu): wall and bottom thickness, inside depth, the face's corners rounded (radius; 0 = sharp). */
export interface BoxFromFace {
  wall: number;
  bottom: number;
  height: number;
  radius: number;
}

/**
 * An open-top box round a flat face: the face is its inside — floor and inner outline (any shape: a rectangle
 * makes a tray, a circle a cup) — so the inside stays that size whatever the walls. Walls `wall` thick grow out
 * from the outline, the bottom `bottom` thick down under the face; `height` is the inside depth, up along the
 * face's normal. `radius`: the face's outward corners rounded first (the vertical edges), the outside following.
 */
export function boxFromFace(shape: Shape, faceId: number, o: BoxFromFace): Solid {
  const face = findFace(shape, faceId);
  if (!face) throw new Error("face not found");
  if (face.geomType !== "PLANE") throw new Error("Box from Face works on flat faces only");
  if (!(o.wall > 0)) throw new Error("the wall must be thicker than 0");
  if (!(o.bottom > 0)) throw new Error("the bottom must be thicker than 0");
  if (!(o.height > 0)) throw new Error("the height must be more than 0");
  if (o.radius < 0) throw new Error("the radius can't be below 0");
  // Round corners keeping the size: in by the radius, then out again with arcs at the corners
  let inner = face;
  if (o.radius > 1e-9) {
    try {
      inner = asBSplineOutline(offsetPlanar(offsetPlanar(face, -o.radius, false), o.radius, true));
    } catch {
      throw new Error("the radius is too big for this face");
    }
  }
  // (round: the outside's corners follow the inside's, radius + wall; sharp stays sharp. A freeform outline — an
  // oval — offsets into "offset curves": made B-splines, or the extruded solid fails OpenCascade's check)
  const outer = asBSplineOutline(offsetPlanar(inner, o.wall, o.radius > 1e-9));
  const n = norm3(face.normalAt().toTuple() as V3);
  const along = (d: number) => new Vector([n[0] * d, n[1] * d, n[2] * d]);
  const base = outer.clone().translate([-n[0] * o.bottom, -n[1] * o.bottom, -n[2] * o.bottom]) as Face;
  const body = basicFaceExtrusion(base, along(o.bottom + o.height)) as Shape3D;
  // The inside: from the face (the floor) up, a little past the top (a clean cut through it)
  const hollow = basicFaceExtrusion(inner, along(o.height + Math.max(1, o.height))) as Shape3D;
  const out = booleanOp("subtract", body, [hollow]);
  if (!isValidShape(out)) throw new Error("Box from Face: the result is not a valid solid");
  return out;
}

/**
 * Box Lid (Macro menu): plate thickness; `over` false: a lip under it that fits in the opening (depth 0: none; wall
 * 0: a solid plug); true: a cap — a skirt down round the box's outside (wall > 0). `clearance`: the gap to the box.
 */
export interface BoxLid {
  over: boolean;
  thickness: number;
  lipDepth: number;
  lipWall: number;
  clearance: number;
}

/**
 * An open-top box's rim: the flat ring at its open top (a flat face with a hole — the opening — lying on the very top
 * of the solid along its own normal; the largest if several). Null if the solid hasn't one.
 */
function boxRim(box: Solid): Face | null {
  const pts = box.edges.flatMap((e) => [0, 0.5, 1].map((t) => e.pointAt(t).toTuple() as V3));
  let best: Face | null = null, bestArea = 0;
  for (const f of box.faces) {
    if (f.geomType !== "PLANE" || f.clone().innerWires().length < 1) continue;
    const n = norm3(f.normalAt().toTuple() as V3), at = dot3(f.center.toTuple() as V3, n);
    if (pts.some((p) => dot3(p, n) > at + 1e-6)) continue; // (something sticks out past it: not the top)
    const a = measureArea(f);
    if (a > bestArea) [best, bestArea] = [f, a];
  }
  return best;
}

/** Is `box` an open-top box a lid can be made for (it has a rim, see boxRim)? (Asked on hover: kept per shape.) */
export function hasBoxRim(box: Solid): boolean {
  let has = rimKnown.get(box);
  if (has === undefined) rimKnown.set(box, (has = boxRim(box) !== null));
  return has;
}
const rimKnown = new WeakMap<object, boolean>();

/**
 * A lid for an open-top box, closed on it. Inside lip: a plate the rim's outside outline, `thickness` thick, lying on
 * the rim; under it a lip `lipDepth` deep that fits in the opening — `clearance` smaller all round, a ring `lipWall`
 * thick (0: a solid plug). Over the box (`over`): a cap — the plate bigger, a skirt `lipWall` thick and `lipDepth`
 * deep round the box's outside, `clearance` away from it.
 */
export function boxLid(box: Solid, o: BoxLid): Solid {
  const rim = boxRim(box);
  if (!rim) throw new Error("this solid has no open top (a flat rim round an opening) — make it with Box from Face or Shell");
  if (!(o.thickness > 0)) throw new Error("the lid must be thicker than 0");
  if (o.lipDepth < 0 || o.lipWall < 0 || o.clearance < 0) throw new Error("lip depth, lip wall and clearance can't be below 0");
  const n = norm3(rim.normalAt().toTuple() as V3);
  const along = (d: number) => new Vector([n[0] * d, n[1] * d, n[2] * d]);
  // Down into / round the box from the rim: moved down first, then extruded up to it (keeps the solid the right way out)
  const down = (f: Face) => basicFaceExtrusion(f.clone().translate([-n[0] * o.lipDepth, -n[1] * o.lipDepth, -n[2] * o.lipDepth]) as Face, along(o.lipDepth)) as Shape3D;
  const outside = makeFace(rim.clone().outerWire());
  if (o.over) {
    if (!(o.lipWall > 1e-9)) throw new Error("a lid over the box needs a wall thicker than 0 (its skirt)");
    const skirtIn = o.clearance > 1e-9 ? asBSplineOutline(offsetPlanar(outside, o.clearance, false)) : outside;
    const skirtOut = asBSplineOutline(offsetPlanar(skirtIn, o.lipWall, false));
    if (o.lipDepth <= 1e-9) return basicFaceExtrusion(skirtOut, along(o.thickness)) as Shape3D;
    // One block from the skirt's foot to the plate's top, the room for the box cut out under the plate (no union along
    // the curved outline of an oval: that one fails OpenCascade's check)
    const block = basicFaceExtrusion(skirtOut.clone().translate([-n[0] * o.lipDepth, -n[1] * o.lipDepth, -n[2] * o.lipDepth]) as Face, along(o.lipDepth + o.thickness)) as Shape3D;
    const out = booleanOp("subtract", block, [down(skirtIn)]);
    if (!isValidShape(out)) throw new Error("Box Lid: the result is not a valid solid");
    return out;
  }
  const holes = rim.clone().innerWires().map((w) => makeFace(w));
  const opening = holes.reduce((a, f) => (measureArea(f) > measureArea(a) ? f : a));
  const plate = basicFaceExtrusion(outside, along(o.thickness)) as Shape3D;
  if (o.lipDepth <= 1e-9) return plate;
  let lipOuter: Face;
  try {
    lipOuter = o.clearance > 1e-9 ? asBSplineOutline(offsetPlanar(opening, -o.clearance, false)) : opening;
  } catch {
    throw new Error("the clearance is too big for the opening");
  }
  let lip = down(lipOuter);
  if (o.lipWall > 1e-9) {
    let lipInner: Face;
    try {
      lipInner = asBSplineOutline(offsetPlanar(lipOuter, -o.lipWall, false));
    } catch {
      throw new Error("the lip wall is too thick for the opening (set it to 0 for a solid plug)");
    }
    lip = booleanOp("subtract", lip, [down(lipInner)]);
  }
  const out = booleanOp("union", plate, [lip]);
  if (!isValidShape(out)) throw new Error("Box Lid: the result is not a valid solid");
  return out;
}

/**
 * Dividers (Macro menu): `columns` compartments along the opening's long side, `rows` across it (1: no walls that
 * way), walls `wall` thick, their tops `topGap` below the rim (room for a lid's lip).
 */
export interface BoxDividers {
  columns: number;
  rows: number;
  wall: number;
  topGap: number;
}

/**
 * An open-top box (see boxRim) with divider walls in it: a grid of equal compartments across the opening, the walls
 * from the floor up to `topGap` below the rim, following the inside's outline (round corners, an oval) — one solid.
 * The grid lines up with the opening's longest straight edge (none: the world X axis).
 */
export function boxDividers(box: Solid, o: BoxDividers): Solid {
  const rim = boxRim(box);
  if (!rim) throw new Error("this solid has no open top (a flat rim round an opening) — make it with Box from Face or Shell");
  const columns = Math.round(o.columns), rows = Math.round(o.rows);
  if (!(columns >= 1 && rows >= 1)) throw new Error("columns and rows must be 1 or more");
  if (columns === 1 && rows === 1) throw new Error("1 × 1 is no dividers: set columns or rows to 2 or more");
  if (!(o.wall > 0)) throw new Error("the wall must be thicker than 0");
  if (o.topGap < 0) throw new Error("the top gap can't be below 0");
  const n = norm3(rim.normalAt().toTuple() as V3), top = dot3(rim.center.toTuple() as V3, n);
  const holes = rim.clone().innerWires().map((w) => makeFace(w));
  const opening = holes.reduce((a, f) => (measureArea(f) > measureArea(a) ? f : a));
  // In-plane axes: along the longest straight edge of the opening, else the world X (Y if X is along the normal)
  const lines = opening.edges.filter((e) => e.geomType === "LINE").map((e) => sub3(e.endPoint.toTuple() as V3, e.startPoint.toTuple() as V3));
  const longest = lines.reduce<V3 | null>((a, d) => (!a || dot3(d, d) > dot3(a, a) ? d : a), null);
  const flat = (d: V3): V3 => {
    const k = dot3(d, n);
    return [d[0] - k * n[0], d[1] - k * n[1], d[2] - k * n[2]];
  };
  const dir = longest ?? (Math.abs(n[0]) < 0.9 ? ([1, 0, 0] as V3) : ([0, 1, 0] as V3));
  let u = norm3(flat(dir)), v = norm3(cross3(n, u));
  // Extents of the opening (and the box's depth) in that frame
  const pts = opening.edges.flatMap((e) => [0, 0.25, 0.5, 0.75, 1].map((t) => e.pointAt(t).toTuple() as V3));
  const span = (d: V3, ps: V3[]) => [Math.min(...ps.map((p) => dot3(p, d))), Math.max(...ps.map((p) => dot3(p, d)))];
  let [u0, u1] = span(u, pts), [v0, v1] = span(v, pts);
  if (v1 - v0 > u1 - u0 + 1e-6) [u, v, u0, u1, v0, v1] = [v, neg(u), v0, v1, ...span(neg(u), pts)]; // (columns along the long side)
  const [bottom] = span(n, box.edges.flatMap((e) => [0, 0.5, 1].map((t) => e.pointAt(t).toTuple() as V3)));
  const height = top - o.topGap - bottom;
  if (height <= 1e-6) throw new Error("the top gap is deeper than the box");
  const cellU = (u1 - u0 - (columns - 1) * o.wall) / columns, cellV = (v1 - v0 - (rows - 1) * o.wall) / rows;
  if (cellU <= 1e-6 || cellV <= 1e-6) throw new Error("no room: fewer compartments or thinner walls");
  // A wall: a slab across the whole opening (a little past it), from the box's very bottom up to its top
  const at = (cu: number, cv: number): V3 => [0, 1, 2].map((k) => cu * u[k] + cv * v[k] + bottom * n[k]) as V3;
  const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2, lenU = u1 - u0 + 2, lenV = v1 - v0 + 2;
  const frame: Frame = { origin: [0, 0, 0], x: u, y: v, z: n };
  const slabs: Solid[] = [];
  for (let i = 1; i < columns; i++) slabs.push(makeBox(frame, at(u0 + i * cellU + (i - 0.5) * o.wall, cv), o.wall, lenV, height));
  for (let j = 1; j < rows; j++) slabs.push(makeBox(frame, at(cu, v0 + j * cellV + (j - 0.5) * o.wall), lenU, o.wall, height));
  // Clipped to the box's empty inside: the opening from the box's bottom to past its rim (no face of it on the rim:
  // the walls' tops would coincide with its top), the box taken out
  const shaft = basicFaceExtrusion(opening.clone().translate([0, 1, 2].map((k) => (bottom - top) * n[k]) as V3) as Face, new Vector([0, 1, 2].map((k) => (top + 1 - bottom) * n[k]) as V3)) as Shape3D;
  const inside = booleanOp("subtract", shaft, [box]);
  const grid = slabs.length > 1 ? booleanOp("union", slabs[0], slabs.slice(1)) : slabs[0];
  // (OpenCascade fails some of these on a scaled oval's inside — the walls up to the rim, or meeting its seam — or
  // returns a wrong solid: checked by its volume)
  const fail = "Dividers: OpenCascade can't join the walls to this box's curved inside — try a gap below the rim, or other columns / rows";
  let out: Solid;
  try {
    const walls = booleanOp("intersect", grid, [inside]);
    out = booleanOp("union", box, [walls]);
    if (Math.abs(measureVolume(out) - measureVolume(box) - measureVolume(walls)) > 1e-4 * Math.max(1, measureVolume(walls))) throw new Error(fail);
  } catch {
    throw new Error(fail);
  }
  if (!isValidShape(out)) throw new Error("Dividers: the result is not a valid solid");
  return out;
}

/**
 * The band between a flat face's outline and its offset outline (see offsetFace): the larger
 * face with the smaller cut out. Holes get their own bands, so the result can be several faces.
 */
export function offsetRing(shape: Shape, faceId: number, distance: number, round = false): Face[] {
  const face = findFace(shape, faceId)!;
  const offset = offsetFace(shape, faceId, distance, round);
  const [big, small] = distance > 0 ? [offset, face] : [face, offset];
  const faces = boolean("cut", big as unknown as Shape3D, small as unknown as Shape3D).faces;
  if (!faces.length) throw new Error("Offset: the ring is empty at this distance");
  if (faces.some((f) => !isValidShape(f))) throw new Error("Offset: the ring is not a valid face");
  return faces;
}

/**
 * Offset of several flat faces on one plane (a text's letters, a logo's pieces): each outline grown (or shrunk) by
 * `distance` (round corners as offsetFace), the results joined — faces that come to overlap become one. `fill`: only
 * their outer outlines (a name keychain's plate: no holes for the letters' counters); `ring`: just the band between
 * the joined offset and the faces themselves. Throws if a face isn't flat or not on the first one's plane.
 */
export function offsetFaces(faces: Face[], distance: number, round = false, fill = false, ring = false, join = false): Face[] {
  const out = offsetFacesOnce(faces, distance, round, fill, ring);
  const plate = join && !ring && distance > 0 && out.length > 1 ? bridged(faces, out, distance, round, fill) : out;
  return (fill && !ring && distance > 0 ? plate.map((f) => notchesRounded(f, distance)) : plate).map(textSafe);
}

/**
 * How far a plate's inward notches are rounded off (mm; at most the offset distance): where two letters' grown outlines
 * meet in a sharp notch (a script name's plate: a cloud of bumps, ~25 notches) the rim can't be filleted — OpenCascade
 * gives up turning a notch. A round there of 2 mm makes the outline smooth all round: F rounds both rims.
 * (Smaller ones come out split at corners again: clipperGrown's points ~0.4 mm apart, CORNER_TURN.)
 */
const NOTCH_ROUND = 2;

/** A plate (one outline, no holes) with its inward notches rounded off: grown, then shrunk back (a closing); as it was if that fails. */
function notchesRounded(f: Face, distance: number): Face {
  const c = Math.min(NOTCH_ROUND, distance);
  if (f.wires.length !== 1) return f;
  try {
    const r = clipperGrown(clipperGrown(f, c), -c);
    return isValidShape(r) ? r : f;
  } catch {
    return f;
  }
}

/**
 * A face as it comes back from BREP text (the background kernel, a saved file) — valid. A joined outline of offset curves
 * and fitted ones can pass OpenCascade's check as made yet fail it read back ("Mariah"'s plate: then no fillet, no push/pull
 * that holds): read back and mended (ShapeFix — the same edges) when so.
 */
function textSafe(f: Face): Face {
  const back = deserialize(serializeShape(f as unknown as Shape)) as unknown as Face;
  return isValidShape(back as unknown as Shape) ? f : mended(back as unknown as Shape3D) as unknown as Face;
}

/** The faces' common plane's normal; throws if one isn't flat or not on the first one's plane. */
function onePlane(faces: Face[]): V3 {
  const first = faces[0];
  if (faces.some((f) => f.geomType !== "PLANE")) throw new Error("Offset works on flat faces only");
  const n = norm3(first.normalAt().toTuple() as V3), p0 = first.center.toTuple() as V3;
  for (const f of faces) {
    const [[x0, y0, z0], [x1, y1, z1]] = f.boundingBox.bounds, tol = 1e-5 * Math.max(1, Math.hypot(x1 - x0, y1 - y0, z1 - z0));
    if (Math.abs(Math.abs(dot3(norm3(f.normalAt().toTuple() as V3), n)) - 1) > 1e-6 || Math.abs(dot3(sub3(f.center.toTuple() as V3, p0), n)) > tol)
      throw new Error("Offset: the faces must lie on one plane (drawn on the same face / the grid)");
  }
  return n;
}

/** Points along a wire, in its own order, about `step` mm apart (at least `min`, at most `max`). */
function wirePoints(w: Wire, step: number, max: number, min = 200): V3[] {
  const cc = new oc.BRepAdaptor_CompCurve(w.wrapped, true), pts: V3[] = [];
  try {
    const u0 = cc.FirstParameter(), u1 = cc.LastParameter(), count = Math.min(max, Math.max(min, Math.ceil(measureLength(w) / step)));
    for (let i = 0; i < count; i++) {
      const p = cc.Value(u0 + ((u1 - u0) * i) / count);
      pts.push([p.X(), p.Y(), p.Z()]);
      p.delete();
    }
  } finally {
    cc.delete();
  }
  return pts;
}

/**
 * The several-faces Offset's quick preview (Apply makes the exact one: offsetFaces): the same outline from points along the
 * faces' outlines (~0.5 mm apart) grown by Clipper alone — joined, filled, bridged, ring — as straight pieces, within
 * ~0.1 mm: milliseconds, not the seconds OpenCascade's offsets and joins take on a script name.
 */
export function offsetFacesQuick(faces: Face[], distance: number, round = false, fill = false, ring = false, join = false): Face[] {
  if (!faces.length) throw new Error("Offset: no faces");
  if (Math.abs(distance) < 1e-9) throw new Error("distance must not be 0");
  const n = onePlane(faces), o = faces[0].center.toTuple() as V3;
  const ax = norm3(Math.abs(n[0]) < 0.9 ? cross3(n, [1, 0, 0]) : cross3(n, [0, 1, 0])), ay = cross3(n, ax), S = 1e5;
  // (coarse: a preview — its many little straight pieces are what takes the time to draw)
  const total = faces.reduce((a, f) => a + [...f.wires].reduce((b, w) => b + measureLength(w), 0), 0), step = Math.max(0.5, total / 3000);
  const paths: { X: number; Y: number }[][] = [];
  for (const f of faces) {
    const size = (w: Wire) => w.boundingBox.width * w.boundingBox.height;
    const ws = [...f.wires].sort((a, b) => size(b) - size(a));
    ws.forEach((w, i) => {
      let p = wirePoints(w, step, 1500, 40).map((q) => ({ X: Math.round(dot3(sub3(q, o), ax) * S), Y: Math.round(dot3(sub3(q, o), ay) * S) }));
      // (the outline round one way, its holes the other — as Clipper reads filled and empty)
      if (ClipperLib.Clipper.Orientation(p) !== (i === 0)) p = p.reverse();
      paths.push(p);
    });
  }
  const grow = (src: { X: number; Y: number }[][], d: number) => {
    const co = new ClipperLib.ClipperOffset(2, 0.1 * S), sol: { X: number; Y: number }[][] = [];
    co.AddPaths(src, round ? ClipperLib.JoinType.jtRound : ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
    co.Execute(sol, d * S);
    return sol;
  };
  const outers = (sol: { X: number; Y: number }[][]) => sol.filter((l) => ClipperLib.Clipper.Orientation(l));
  let sol = grow(paths, distance);
  if (join && !ring && distance > 0 && outers(sol).length > 1) {
    // (bridged: grown further till it's one piece, shrunk back — the margin kept)
    // (a bridge just wide enough to join can vanish again when shrunk back: on to a wider one)
    for (const c of [0.5, 1, 2, 3, 5, 8, 12, 20]) {
      const big = grow(paths, distance + c);
      if (outers(big).length !== 1) continue;
      const back = grow(big, -c);
      if (outers(back).length === 1) {
        sol = back;
        break;
      }
    }
  }
  if (fill) sol = outers(sol);
  // (a plate's inward notches rounded off, as on Apply: notchesRounded)
  if (fill && !ring && distance > 0) {
    const c = Math.min(NOTCH_ROUND, distance), close = (src: { X: number; Y: number }[][], d: number) => {
      const co = new ClipperLib.ClipperOffset(2, 0.1 * S), out: { X: number; Y: number }[][] = [];
      co.AddPaths(src, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
      co.Execute(out, d * S);
      return out;
    };
    sol = outers(close(close(sol, c), -c));
  }
  if (ring) {
    const cl = new ClipperLib.Clipper(), band: { X: number; Y: number }[][] = [];
    const [big, small] = distance > 0 ? [sol, paths] : [paths, sol];
    cl.AddPaths(big, ClipperLib.PolyType.ptSubject, true);
    cl.AddPaths(small, ClipperLib.PolyType.ptClip, true);
    cl.Execute(ClipperLib.ClipType.ctDifference, band, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
    sol = band;
  }
  const to3 = (q: { X: number; Y: number }): V3 => [0, 1, 2].map((k) => o[k] + (q.X / S) * ax[k] + (q.Y / S) * ay[k]) as V3;
  const wireOf = (l: { X: number; Y: number }[]) => [...makePolygon(l.map(to3)).wires][0];
  const holes = sol.filter((l) => !ClipperLib.Clipper.Orientation(l));
  const out = outers(sol).map((ol) => makeFace(wireOf(ol), holes.filter((h) => ClipperLib.Clipper.PointInPolygon(h[0], ol) !== 0).map(wireOf)));
  if (!out.length) throw new Error("Offset: nothing left at this distance");
  return out.map((f) => (dot3(f.normalAt().toTuple() as V3, n) < 0 ? f.flipOrientation() : f));
}

/**
 * Offset pieces that don't all meet (a script font's capital standing apart from the next letter — a keychain plate in two
 * pieces) bridged into one, the margin kept: grown further by `c` — half the widest gap that has to be crossed to link
 * them all (the longest link of their shortest linking tree) — so they meet, then shrunk back by `c` (a morphological
 * closing): only between pieces apart something is added, a smooth bridge. As they were if that can't be done.
 */
function bridged(faces: Face[], pieces: Face[], distance: number, round: boolean, fill: boolean): Face[] {
  try {
    // (Prim's tree over the pieces' distances: its longest link is the gap that must be bridged)
    const n = pieces.length, inTree = [0], best = Array.from({ length: n }, (_, i) => (i ? measureDistanceBetween(pieces[0] as never, pieces[i] as never) : 0));
    let widest = 0;
    while (inTree.length < n) {
      let k = -1;
      for (let i = 0; i < n; i++) if (!inTree.includes(i) && (k < 0 || best[i] < best[k])) k = i;
      widest = Math.max(widest, best[k]);
      inTree.push(k);
      for (let i = 0; i < n; i++) if (!inTree.includes(i)) best[i] = Math.min(best[i], measureDistanceBetween(pieces[k] as never, pieces[i] as never));
    }
    let c = widest / 2 + 0.05;
    for (let tries = 0; tries < 3; tries++, c *= 1.25) {
      const grown = offsetFacesOnce(faces, distance + c, round, fill, false);
      if (grown.length !== 1) continue;
      // (shrunk back by Clipper: OpenCascade's inward offset of such an outline came back with only part of it)
      let back = clipperGrown(grown[0], -c);
      if (fill && back.wires.length > 1) back = makeFace([...back.wires].sort((a, b) => b.boundingBox.width * b.boundingBox.height - a.boundingBox.width * a.boundingBox.height)[0]);
      if (!isValidShape(back)) continue;
      // (the margin kept: the same outer box as the pieces had together — else not this way)
      const [lo, hi] = back.boundingBox.bounds, b = pieces.map((p) => p.boundingBox.bounds);
      const want = [0, 1, 2].map((k) => [Math.min(...b.map((x) => x[0][k])), Math.max(...b.map((x) => x[1][k]))]);
      if (want.some(([w0, w1], k) => Math.abs(lo[k] - w0) > 0.05 || Math.abs(hi[k] - w1) > 0.05)) continue;
      const nrm = norm3(faces[0].normalAt().toTuple() as V3);
      return [dot3(back.normalAt().toTuple() as V3, nrm) < 0 ? back.flipOrientation() : back];
    }
  } catch {
    // (as they were)
  }
  return pieces;
}

function offsetFacesOnce(faces: Face[], distance: number, round: boolean, fill: boolean, ring: boolean): Face[] {
  if (!faces.length) throw new Error("Offset: no faces");
  if (Math.abs(distance) < 1e-9) throw new Error("distance must not be 0");
  const n = onePlane(faces);
  const grown = faces.map((f) => offsetLoose(f, distance, round, fill && distance > 0));
  // (joined faces of offset curves can come out "invalid" by OpenCascade's check — mended with ShapeFix, the same outline)
  const join = (fs: Face[]): Face[] => (fs.length < 2 ? fs : mended(boolean("fuse", fs[0] as unknown as Shape3D, fs.slice(1) as unknown as Shape3D[]).simplify()).faces);
  let out = join(grown);
  if (fill) {
    // (each piece's outer outline — the wire with the largest box; a piece now inside another's outline joins it)
    const size = (w: Wire) => {
      const b = w.boundingBox;
      return b.width * b.height + b.height * b.depth + b.depth * b.width;
    };
    out = join(out.map((f) => makeFace([...f.wires].sort((a, b) => size(b) - size(a))[0])));
  }
  if (ring) {
    // (the band: the larger faces, each less the smaller ones — grown: less the faces themselves; shrunk: the faces less the offset)
    const [big, small] = distance > 0 ? [out, faces] : [join(faces), out];
    out = big.flatMap((f) => mended(boolean("cut", f as unknown as Shape3D, small as unknown as Shape3D[]).simplify()).faces);
  }
  if (!out.length) throw new Error("Offset: nothing left at this distance");
  if (out.some((f) => !isValidShape(f))) throw new Error("Offset: the result is not a valid face");
  return out.map((f) => (dot3(f.normalAt().toTuple() as V3, n) < 0 ? f.flipOrientation() : f));
}

/** How close a fitted outline follows its points (mm). (Looser didn't draw its pushed-up sides much quicker: 0.1 went wrong.) */
const FIT_TOL = 0.01;
/** A turn sharper than this between neighbouring points of a grown outline is a corner, kept sharp (radians; ~20°). */
const CORNER_TURN = 0.35;

/**
 * A face (no holes) grown round by `d` the sure way, where OpenCascade's offset fails — at the distance where an outline's
 * parts grow into each other and close off a gap (Pacifico's curly "M" from ~2.6 mm on a 20 mm name), whatever its curves
 * are made of. Its outline as points (every ~0.4 mm: within ~0.04 mm at a letter's tightest curls), grown by Clipper (round joins, arcs within 0.01 mm), each loop a
 * smooth curve through its points again (cubic, within 0.01 mm; one between each two sharp corners; straight pieces if those
 * don't make a valid face).
 */
function clipperGrown(f: Face, d: number): Face {
  const w = [...f.wires][0], n = norm3(f.normalAt().toTuple() as V3);
  const cc = new oc.BRepAdaptor_CompCurve(w.wrapped, true), pts: V3[] = [];
  try {
    const u0 = cc.FirstParameter(), u1 = cc.LastParameter(), count = Math.min(3000, Math.max(200, Math.ceil(measureLength(w) / 0.4)));
    for (let i = 0; i < count; i++) {
      const p = cc.Value(u0 + ((u1 - u0) * i) / count);
      pts.push([p.X(), p.Y(), p.Z()]);
      p.delete();
    }
  } finally {
    cc.delete();
  }
  // (the face's plane: x / y along it, in Clipper's whole numbers — 1e-5 mm)
  const o = pts[0], ax = norm3(Math.abs(n[0]) < 0.9 ? cross3(n, [1, 0, 0]) : cross3(n, [0, 1, 0])), ay = cross3(n, ax), S = 1e5;
  let path = pts.map((p) => ({ X: Math.round(dot3(sub3(p, o), ax) * S), Y: Math.round(dot3(sub3(p, o), ay) * S) }));
  if (!ClipperLib.Clipper.Orientation(path)) path = path.reverse();
  const co = new ClipperLib.ClipperOffset(2, 0.01 * S), sol: { X: number; Y: number }[][] = [];
  co.AddPath(path, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  co.Execute(sol, d * S);
  const to3 = (q: { X: number; Y: number }): V3 => [0, 1, 2].map((k) => o[k] + (q.X / S) * ax[k] + (q.Y / S) * ay[k]) as V3;
  // (a smooth run of points: a cubic through them, within FIT_TOL — null if that can't be made)
  const fitted = (p3: V3[]): Edge[] | null => {
    const arr = new oc.NCollection_Array1_gp_Pnt(1, p3.length), made: { delete(): void }[] = [arr];
    try {
      p3.forEach((p, i) => {
        const g = new oc.gp_Pnt(p[0], p[1], p[2]);
        made.push(g);
        arr.SetValue(i + 1, g);
      });
      const fit = new oc.GeomAPI_PointsToBSpline(arr, 3, 3, oc.GeomAbs_Shape.GeomAbs_C2, FIT_TOL);
      made.push(fit);
      if (!fit.IsDone()) return null;
      const mk = new oc.BRepBuilderAPI_MakeEdge(fit.Curve() as never);
      made.push(mk);
      return inPieces(cast(mk.Edge()) as Edge);
    } catch {
      return null;
    } finally {
      made.forEach((m) => m.delete());
    }
  };
  // The loop as smooth curves, one along each run between its sharp corners, the corners kept — two parts of an outline
  // grown into each other meet at an inward corner, which one curve round the loop can overshoot into a loop of its own
  // ("Kritsanee" in Pacifico at 5 mm: straight pieces, ~590 lines down its pushed-up side); short runs fit quicker too
  // (that name ~4 s → ~0.8 s)
  const loopWire = (loop: { X: number; Y: number }[], smooth: boolean): Wire => {
    const p3 = loop.map(to3);
    if (!smooth) return [...makePolygon(p3).wires][0];
    const m = p3.length, turn = (i: number) => {
      const [a, b, c] = [p3[(i + m - 1) % m], p3[i], p3[(i + 1) % m]], u = sub3(b, a), v = sub3(c, b);
      return Math.acos(Math.max(-1, Math.min(1, dot3(u, v) / (Math.hypot(...u) * Math.hypot(...v) || 1))));
    };
    const corners = p3.map((_, i) => i).filter((i) => turn(i) > CORNER_TURN);
    try {
      if (!corners.length) {
        const e = fitted([...p3, p3[0]]);
        const wire = e && assembleWire(e);
        if (wire?.isClosed) return wire;
      } else {
        const edges: Edge[] = [];
        corners.forEach((c, k) => {
          const end = k + 1 < corners.length ? corners[k + 1] : corners[0] + m, run: V3[] = [];
          for (let i = c; i <= end; i++) run.push(p3[i % m]);
          // (a short run: its straight pieces)
          const e = run.length >= 4 ? fitted(run) : null;
          if (e) edges.push(...e);
          else for (let i = 0; i + 1 < run.length; i++) edges.push(makeLine(run[i], run[i + 1]));
        });
        const wire = assembleWire(edges);
        if (wire.isClosed) return wire;
      }
    } catch {
      // (the straight pieces below)
    }
    return [...makePolygon(p3).wires][0];
  };
  const outers = sol.filter((l) => ClipperLib.Clipper.Orientation(l)), holes = sol.filter((l) => !ClipperLib.Clipper.Orientation(l));
  if (!outers.length) throw new Error("Offset: the face vanishes at this distance");
  // (smooth curves through the loops, split at sharp corners — or, if those don't make a valid face, the straight pieces)
  for (const smooth of [true, false]) {
    const faces = outers.map((ol) => makeFace(loopWire(ol, smooth), holes.filter((h) => ClipperLib.Clipper.PointInPolygon(h[0], ol) !== 0).map((h) => loopWire(h, smooth))));
    let r: Face = faces[0];
    if (faces.length > 1) r = mended(boolean("fuse", faces[0] as unknown as Shape3D, faces.slice(1) as unknown as Shape3D[]).simplify()).faces[0];
    if (dot3(r.normalAt().toTuple() as V3, n) < 0) r = r.flipOrientation();
    if (isValidShape(r)) return r;
  }
  throw new Error("Offset: the result is not a valid face");
}

/**
 * How long the pieces of a fitted outline are (mm, about). One curve all round a name plate is one wall face, one fillet
 * face per rim, each round the whole plate: a boolean can't rule them out for any letter on it and intersects them all
 * ("Kritsanee" joined to its filleted plate: 38.9 s; in ~12 mm pieces 1.5 s), OpenCascade's fillet makes each rim one
 * huge surface (2954 poles, degree 14 — a 1.7 mm round on a 24 mm plate failed) and its area / volume come out ~10 % off.
 */
const PIECE_LEN = 12;

/** A fitted curve cut into pieces about PIECE_LEN long that join smoothly (the same curve); as it is if short. */
function inPieces(e: Edge): Edge[] {
  const n = Math.ceil(measureLength(e) / PIECE_LEN);
  if (n < 2) return [e];
  const c = oc.BRep_Tool.Curve(e.wrapped, 0, 0), out: Edge[] = [];
  for (let i = 0; i < n; i++) {
    const tr = new oc.Geom_TrimmedCurve(c.returnValue, c.First, c.Last, true, true);
    const bs = oc.GeomConvert.CurveToBSplineCurve(tr as never);
    try {
      if (bs.IsPeriodic()) bs.SetNotPeriodic();
      const u0 = bs.FirstParameter(), u1 = bs.LastParameter();
      bs.Segment(u0 + ((u1 - u0) * i) / n, u0 + ((u1 - u0) * (i + 1)) / n);
      const mk = new oc.BRepBuilderAPI_MakeEdge(bs as never);
      out.push(cast(mk.Edge()) as Edge);
      mk.delete();
    } finally {
      tr.delete();
    }
  }
  return out;
}

/**
 * `s` as it is if OpenCascade's check passes, else mended with ShapeFix_Shape (when that passes). Also for a background
 * kernel's result read back here: written out as text (15 digits) a face whose loops nearly touch (a ring offset to about
 * its curve's radius) could come back failing the check — Sphere minus such a ring was refused as "broken".
 */
export function mended<T extends Shape3D>(s: T): T {
  if (isValidShape(s as unknown as Shape)) return s;
  const fx = new oc.ShapeFix_Shape(s.wrapped), pr = new oc.Message_ProgressRange();
  try {
    fx.Perform(pr);
    const r = cast(fx.Shape()) as T;
    return isValidShape(r as unknown as Shape) ? r : s;
  } catch {
    return s;
  } finally {
    fx.delete();
    pr.delete();
  }
}

/**
 * A flat face offset by `distance` with its holes done on their own: the outer outline grown / shrunk, each hole the other
 * way — a hole that closes up (a letter's counter) dropped, not the whole face failing; `noHoles`: the outer outline only.
 * Sharp corners OpenCascade can't offset (where a font's curves meet at a point) fall back to round ones.
 * (Shrinking round: shrunk twice as far, then grown back round — as offsetFace.)
 */
function offsetLoose(face: Face, distance: number, round: boolean, noHoles = false): Face {
  const size = (w: Wire) => {
    const b = w.boundingBox;
    return b.width * b.height + b.height * b.depth + b.depth * b.width;
  };
  const wires = [...face.wires].sort((a, b) => size(b) - size(a));
  // Grown round in steps: the same face (growing round by a, then b is growing by a + b) — a big step fails where an
  // outline's own parts grow into each other (between an "a"'s bowl and stem at 3 mm on a 20 mm letter), small ones don't;
  // failing still, the sure way (clipperGrown)
  const stepped = (f: Face, d: number): Face => {
    for (const n of [2, 3, 4]) {
      try {
        let g = f;
        for (let k = 0; k < n; k++) g = offsetPlanar(g, d / n, true);
        return g;
      } catch {
        // (more, smaller steps)
      }
    }
    return clipperGrown(f, d);
  };
  const one = (f: Face, d: number): Face => {
    const go = (r: boolean) => (r && d < 0 ? offsetPlanar(offsetPlanar(f, 2 * d, false), -d, true) : offsetPlanar(f, d, r));
    try {
      return go(round);
    } catch (e) {
      if (d < 0) {
        if (round) throw e;
        return go(true);
      }
      // (growing: sharp corners it can't do come out round; round in smaller steps, else the sure way)
      try {
        return go(true);
      } catch {
        return stepped(f, d);
      }
    }
  };
  const outer = one(wires.length > 1 ? makeFace(wires[0]) : face, distance);
  if (noHoles || wires.length < 2) return outer;
  const holes: Face[] = [];
  for (const w of wires.slice(1)) {
    try {
      holes.push(one(makeFace(w), -distance));
    } catch {
      // (closed up at this distance: gone)
    }
  }
  if (!holes.length) return outer;
  const cut = mended(boolean("cut", outer as unknown as Shape3D, holes as unknown as Shape3D[]).simplify()).faces;
  if (cut.length !== 1) throw new Error("Offset: the result is not one face");
  return cut[0];
}

function offsetPlanar(face: Face, distance: number, round: boolean): Face {
  const join = round ? oc.GeomAbs_JoinType.GeomAbs_Arc : oc.GeomAbs_JoinType.GeomAbs_Intersection;
  // A face moved by a location (a solid placed with a shift, e.g. a cylinder from a saved file): offset where it sits
  // unmoved, then moved back — given the moved face, the outline came out moved twice (29.59 mm above the face)
  const loc = face.wrapped.Location(), moved = !loc.IsIdentity();
  const mk = new oc.BRepOffsetAPI_MakeOffset(moved ? oc.TopoDS.Face(face.wrapped.Located(new oc.TopLoc_Location(), false)) : face.wrapped, join, false);
  mk.Perform(distance, 0);
  const done = mk.IsDone();
  const result = done ? (moved ? mk.Shape().Located(loc, false) : mk.Shape()) : null;
  mk.delete();
  const wires = result ? [...iterTopo(result, "wire")].map((w) => cast(w) as Wire) : [];
  if (!wires.length) throw new Error("Offset: the face vanishes at this distance");
  // Outer boundary = the wire with the largest bounding box; the rest are holes.
  const size = (w: Wire) => {
    const b = w.boundingBox;
    return b.width * b.height + b.height * b.depth + b.depth * b.width;
  };
  wires.sort((a, b) => size(b) - size(a));
  let out = makeFace(wires[0], wires.slice(1));
  const n0 = face.normalAt(face.center).toTuple();
  const n1 = out.normalAt(out.center).toTuple();
  if (n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2] < 0) out = out.flipOrientation();
  if (!isValidShape(out)) throw new Error("Offset: the result is not a valid face");
  return out;
}

/** Flat faces that contain every one of the given edges (candidate planes for an edge offset). */
export function edgeOffsetFaces(shape: Shape, edgeIds: number[]): number[] {
  return shape.faces
    .filter((f) => f.geomType === "PLANE" && edgeIds.every((id) => f.edges.some((e) => e.hashCode === id)))
    .map((f) => f.hashCode);
}

/**
 * One chain of straight edges on a face: its points and per-segment outward (away from the face)
 * directions. A closed chain has as many segments as points (the last one wraps to the first).
 */
interface EdgeChain {
  pts: V3[];
  outs: V3[];
  closed: boolean;
}

function edgeChains(shape: Shape, edgeIds: number[], faceId: number): EdgeChain[] {
  const face = findFace(shape, faceId);
  if (!face || face.geomType !== "PLANE") throw new Error("Offset: the edges must lie on a flat face");
  const n = norm3(face.normalAt(face.center).toTuple() as V3);
  const edges = face.edges.filter((e) => edgeIds.includes(e.hashCode));
  if (edges.length !== edgeIds.length) throw new Error("Offset: the edges must lie on one flat face");
  if (edges.some((e) => e.geomType !== "LINE")) throw new Error("Offset: select straight edges (lines) only");
  const bb = face.boundingBox;
  const eps = 1e-3 * Math.max(bb.width, bb.height, bb.depth, 1);
  // Outward = in the face plane, perpendicular to the segment, on the side where the face is not.
  const outward = (a: V3, b: V3): V3 => {
    const o = norm3(cross3(sub3(b, a), n));
    const mid: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    const probe = makeVertex(add3(mid, [o[0] * eps, o[1] * eps, o[2] * eps]));
    return measureDistanceBetween(face, probe) < eps / 10 ? [-o[0], -o[1], -o[2]] : o;
  };
  // Chain the segments end to end.
  const segs = edges.map((e) => [e.startPoint.toTuple() as V3, e.endPoint.toTuple() as V3]);
  const count = new Map<string, number>();
  for (const [a, b] of segs) for (const p of [a, b]) count.set(ptKey(p), (count.get(ptKey(p)) ?? 0) + 1);
  if ([...count.values()].some((c) => c > 2)) throw new Error("Offset: the edges branch — select a simple chain");
  const chains: EdgeChain[] = [];
  while (segs.length) {
    // Start from a free end so an open chain is walked in one direction; no free end = closed loop.
    let i = segs.findIndex(([a, b]) => count.get(ptKey(a)) === 1 || count.get(ptKey(b)) === 1);
    if (i < 0) i = 0;
    const [s0, s1] = segs.splice(i, 1)[0];
    const pts: V3[] = count.get(ptKey(s0)) === 1 ? [s0, s1] : [s1, s0];
    for (;;) {
      const end = ptKey(pts[pts.length - 1]);
      i = segs.findIndex(([a, b]) => ptKey(a) === end || ptKey(b) === end);
      if (i < 0) break;
      const [a, b] = segs.splice(i, 1)[0];
      pts.push(ptKey(a) === end ? b : a);
    }
    const closed = pts.length > 3 && ptKey(pts[0]) === ptKey(pts[pts.length - 1]);
    if (closed) pts.pop();
    const segCount = closed ? pts.length : pts.length - 1;
    chains.push({ pts, closed, outs: Array.from({ length: segCount }, (_, k) => outward(pts[k], pts[(k + 1) % pts.length])) });
  }
  return chains;
}

/**
 * New flat strips in the plane of `faceId`, centred on the selected straight edges and
 * reaching `distance` to each side. Connected edges give one strip with mitred corners;
 * edges that all make closed loops (circles, rounded outlines too) give a ring on each loop
 * instead: `distance` outside it (negative: inside). Curved edges: closed loops only.
 */
export function offsetEdges(shape: Shape, edgeIds: number[], faceId: number, distance: number): Face[] {
  const n = norm3(findFace(shape, faceId)!.normalAt().toTuple() as V3);
  const loops = closedLoops(shape, edgeIds, faceId);
  if (loops) {
    if (Math.abs(distance) <= 1e-9) throw new Error("distance must not be 0");
    return loops.map((loop) => loopRing(shape, faceId, loop, n, distance));
  }
  if (curvedEdgesOn(shape, edgeIds, faceId)) {
    throw new Error("Offset: with curved edges, select closed loops (a circle, a whole outline) — or straight edges only");
  }
  if (distance <= 1e-9) throw new Error("distance must be greater than 0");
  return edgeChains(shape, edgeIds, faceId).map(({ pts, outs, closed }) => {
    const shift = (d: number) => pts.map((p, k) => {
      let m: V3;
      if (!closed && k === 0) m = outs[0];
      else if (!closed && k === pts.length - 1) m = outs[outs.length - 1];
      else {
        const a = outs[(k - 1 + outs.length) % outs.length], b = outs[k];
        const c = 1 + dot3(a, b);
        if (c < 1e-6) throw new Error("Offset: the edges fold back on themselves");
        m = [(a[0] + b[0]) / c, (a[1] + b[1]) / c, (a[2] + b[2]) / c]; // mitre: m·a = m·b = 1
      }
      return add3(p, [m[0] * d, m[1] * d, m[2] * d]);
    });
    let f: Face;
    if (closed) {
      // Ring: the larger offset loop is the outline, the smaller one the hole.
      let [outer, inner] = [shift(distance), shift(-distance)];
      // Too large a distance turns segments of the hole around (or squashes them to nothing).
      const keepsDirection = (q: V3[]) => q.every((p, k) => dot3(sub3(q[(k + 1) % q.length], p), sub3(pts[(k + 1) % pts.length], pts[k])) > 1e-9);
      if (!keepsDirection(outer) || !keepsDirection(inner)) throw new Error("Offset: the distance is too large — the ring's hole vanishes");
      if (Math.hypot(...newell(inner)) > Math.hypot(...newell(outer))) [outer, inner] = [inner, outer];
      if (dot3(newell(inner), newell(outer)) > 0) inner.reverse(); // hole wire runs opposite to the outline
      f = makeFace(polyWire(outer), [polyWire(inner)]);
    } else {
      f = makeFace(polyWire([...shift(distance), ...shift(-distance).reverse()]));
    }
    if (dot3(f.normalAt().toTuple() as V3, n) < 0) f = f.flipOrientation();
    if (!isValidShape(f)) throw new Error("Offset: the result is not a valid face (distance too large?)");
    return f;
  });
}

/** The selected edges of the flat face `faceId`, true if any of them is curved (a circle, an arc). */
function curvedEdgesOn(shape: Shape, edgeIds: number[], faceId: number): boolean {
  const face = findFace(shape, faceId);
  return !!face && face.edges.some((e) => edgeIds.includes(e.hashCode) && e.geomType !== "LINE");
}

/**
 * The selected edges of a flat face as closed loops (a circle alone, or edges joined end to end back to the start),
 * each in order round the loop; null if they don't all make closed loops (an open chain, a branch).
 */
function closedLoops(shape: Shape, edgeIds: number[], faceId: number): Edge[][] | null {
  const face = findFace(shape, faceId);
  if (!face || face.geomType !== "PLANE") throw new Error("Offset: the edges must lie on a flat face");
  const edges = face.edges.filter((e) => edgeIds.includes(e.hashCode));
  if (edges.length !== edgeIds.length) throw new Error("Offset: the edges must lie on one flat face");
  const ends = (e: Edge) => [ptKey(e.startPoint.toTuple() as V3), ptKey(e.endPoint.toTuple() as V3)];
  const count = new Map<string, number>();
  for (const e of edges) for (const k of ends(e)) count.set(k, (count.get(k) ?? 0) + 1);
  if ([...count.values()].some((c) => c !== 2)) return null;
  const left = [...edges], loops: Edge[][] = [];
  while (left.length) {
    const first = left.shift()!;
    const loop = [first];
    let [start, end] = ends(first);
    while (end !== start) {
      const i = left.findIndex((e) => ends(e).includes(end));
      if (i < 0) break;
      const e = left.splice(i, 1)[0];
      const [a, b] = ends(e);
      end = a === end ? b : a;
      loop.push(e);
    }
    loops.push(loop);
  }
  return loops;
}

/**
 * The closed loops among the selected edges of a flat face as polygons in its plane (points along each curve), for
 * Offset's quick ring while dragging: the plane's frame (`o` on it, `x`, `y` across it) and each loop's points in it.
 * Null unless the edges all make closed loops.
 */
export function loopOutlines(shape: Shape, edgeIds: number[], faceId: number): { o: V3; x: V3; y: V3; loops: [number, number][][] } | null {
  const loops = closedLoops(shape, edgeIds, faceId);
  const face = findFace(shape, faceId);
  if (!loops || !face) return null;
  const o = face.center.toTuple() as V3, n = norm3(face.normalAt(face.center).toTuple() as V3);
  const x = norm3(cross3(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n)), y = cross3(n, x);
  const near = (a: V3, b: V3) => Math.hypot(...sub3(a, b)) < 1e-4;
  return {
    o, x, y,
    loops: loops.map((loop) => {
      const pts: V3[] = [];
      for (const e of loop) {
        const N = e.geomType === "LINE" ? 1 : 64;
        let run = Array.from({ length: N + 1 }, (_, i) => e.pointAt(i / N).toTuple() as V3);
        // (each piece the way round that starts where the last one ended)
        if (pts.length && !near(run[0], pts[pts.length - 1])) run = run.reverse();
        else if (!pts.length && loop.length > 1 && !near(run[run.length - 1], loop[1].startPoint.toTuple() as V3) && !near(run[run.length - 1], loop[1].endPoint.toTuple() as V3)) run = run.reverse();
        pts.push(...(pts.length ? run.slice(1) : run));
      }
      if (pts.length > 1 && near(pts[0], pts[pts.length - 1])) pts.pop();
      return pts.map((p) => { const d = sub3(p, o); return [dot3(d, x), dot3(d, y)] as [number, number]; });
    }),
  };
}

/** True if the selected edges of the flat face all make closed loops (Offset: a ring outside / inside each, see loopRing). */
export function edgesMakeLoops(shape: Shape, edgeIds: number[], faceId: number): boolean {
  try {
    return closedLoops(shape, edgeIds, faceId) !== null;
  } catch {
    return false;
  }
}

/** A flat ring on a closed loop of edges: between the loop and the loop grown by `distance` (negative: shrunk, a ring inside). */
/** Per solid and loop: true if Offset last needed the loop as one periodic curve (see loopRing) — tried first next time. */
const loopSeamless = new WeakMap<object, Map<string, boolean>>();

function loopRing(shape: Shape, faceId: number, loop: Edge[], n: V3, distance: number): Face {
  const vanish = "Offset: the distance is too large — the inside vanishes";
  const ids = loop.map((e) => e.hashCode), key = `${faceId}|${[...ids].sort((a, b) => a - b).join(",")}`;
  let seamKnown = loopSeamless.get(shape.wrapped);
  if (!seamKnown) loopSeamless.set(shape.wrapped, (seamKnown = new Map()));
  const known = seamKnown.get(key);
  // (its edges made again where they are: see edgeLoopFace — remembered, as which way worked: dragging asks each frame)
  const attempt = (seamless: boolean) => {
    const inside = edgeLoopFace(shape, ids, faceId, seamless);
    return { inside, off: offsetPlanar(inside, distance, false) };
  };
  // Plain and as one periodic curve (a stretched cylinder's top oval: OpenCascade's offset failed on its seam) — each
  // works at some distances only (that oval: plain inward and a little out, periodic far out): the one that worked last
  // first, then the other
  let r: { inside: Face; off: Face } | null = null;
  for (const seamless of known ? [true, false] : [false, true]) {
    try {
      r = attempt(seamless);
      seamKnown.set(key, seamless);
      break;
    } catch {
      // (the other way, else too large)
    }
  }
  if (!r) throw new Error(vanish);
  const { inside, off } = r;
  const size = (f: Face) => Math.max(f.boundingBox.width, f.boundingBox.height, f.boundingBox.depth);
  if (distance < 0 && size(off) >= size(inside)) throw new Error(vanish);
  const [big, small] = distance > 0 ? [off, inside] : [inside, off];
  // The ring: the larger outline with the smaller as its hole (a boolean per drag frame was slow); a boolean if that
  // doesn't come out right (its area the difference of the two)
  let f: Face | null = null;
  const want = measureArea(big) - measureArea(small);
  const hole = small.clone().outerWire(), rim = big.clone().outerWire(); // (outerWire deletes the face it's called on)
  for (const h of [hole, cast(hole.wrapped.Reversed()) as Wire]) {
    try {
      const c = makeFace(rim, [h]);
      if (isValidShape(c) && Math.abs(measureArea(c) - want) <= 1e-6 * Math.max(1, want)) {
        f = c;
        break;
      }
    } catch {
      // (the other way round, else the boolean)
    }
  }
  if (!f) {
    const faces = boolean("cut", big as unknown as Shape3D, deepCopy(small as unknown as Shape3D)).faces; // (a copy: the remembered face stays as it is)
    if (faces.length !== 1 || !isValidShape(faces[0])) throw new Error("Offset: the result is not a valid face (distance too large?)");
    f = faces[0];
  }
  if (dot3(f.normalAt().toTuple() as V3, n) < 0) f = f.flipOrientation();
  return f;
}

/** Drag axis for an edge offset: from the middle of the first selected edge, outward. */
export function offsetEdgesAxis(shape: Shape, edgeIds: number[], faceId: number): { origin: V3; dir: V3 } | null {
  try {
    const loops = closedLoops(shape, edgeIds, faceId);
    if (loops) {
      // (closed loops: square to the first edge at its middle, out of the loop — + grows it)
      const face = findFace(shape, faceId)!, edge = loops[0][0], inside = edgeLoopFace(shape, loops[0].map((e) => e.hashCode), faceId);
      const n = norm3(face.normalAt(face.center).toTuple() as V3);
      const p = edge.pointAt(0.5).toTuple() as V3, o = norm3(cross3(edge.tangentAt(0.5).toTuple() as V3, n));
      const bb = inside.boundingBox, eps = 1e-3 * Math.max(bb.width, bb.height, bb.depth, 1);
      const within = measureDistanceBetween(inside, makeVertex(add3(p, [o[0] * eps, o[1] * eps, o[2] * eps]))) < eps / 10;
      return { origin: p, dir: within ? [-o[0], -o[1], -o[2]] : o };
    }
    const { pts, outs } = edgeChains(shape, edgeIds, faceId)[0];
    const [a, b] = pts;
    return { origin: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], dir: outs[0] };
  } catch {
    return null;
  }
}

/** Drag axis for Offset: from the face's outline (on the +x side of its frame) outward along x. */
export function offsetDragAxis(shape: Shape, faceId: number): { origin: V3; dir: V3 } | null {
  const face = findFace(shape, faceId);
  const frame = planarFaceFrame(shape, faceId);
  if (!face || !frame) return null;
  const c = face.center.toTuple() as V3;
  let reach = 0;
  for (const e of face.edges) {
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const p = e.pointAt(t).toTuple();
      reach = Math.max(reach, (p[0] - c[0]) * frame.x[0] + (p[1] - c[1]) * frame.x[1] + (p[2] - c[2]) * frame.x[2]);
    }
  }
  const x = frame.x;
  return { origin: [c[0] + x[0] * reach, c[1] + x[1] * reach, c[2] + x[2] * reach], dir: x };
}

// ---------------------------------------------------------------- revolve / sweep

/** A line in space (e.g. a revolve axis): through `origin` along `dir`. */
export interface Axis {
  origin: V3;
  dir: V3;
}

/** Points along a face's outline (each edge sampled), for side tests. */
function outlinePoints(face: Face): V3[] {
  return face.edges.flatMap((e) => [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1].map((t) => e.pointAt(t).toTuple() as V3));
}

/**
 * A flat face's plane (outward normal, a point on it) and its edges as straight segments (curves cut into 24),
 * holes' too — what's inside it is where a ray crosses them an odd number of times. Null if it isn't flat.
 */
export function faceSegments(shape: Shape, faceId: number): { normal: V3; point: V3; segs: [V3, V3][] } | null {
  const face = findFace(shape, faceId);
  if (!face || face.geomType !== "PLANE") return null;
  const segs: [V3, V3][] = [];
  for (const e of face.edges) {
    const n = e.geomType === "LINE" ? 1 : 24;
    for (let k = 0; k < n; k++) segs.push([e.pointAt(k / n).toTuple() as V3, e.pointAt((k + 1) / n).toTuple() as V3]);
  }
  return { normal: norm3(face.normalAt().toTuple() as V3), point: face.center.toTuple() as V3, segs };
}

/**
 * A flat face that can be pulled to a point (cone / pyramid): a full circle, or straight edges only, with no
 * holes. Its centre (the circle's, else the area's middle), outward normal and outline: the circle, or the
 * corners in order round the face. Null for any other face.
 */
export function pointCenter(shape: Shape, faceId: number): { center: V3; normal: V3; circle?: number; corners?: V3[] } | null {
  const face = findFace(shape, faceId);
  if (!face || face.geomType !== "PLANE" || face.clone().innerWires().length) return null;
  const normal = norm3(face.normalAt().toTuple() as V3), edges = face.clone().outerWire().edges;
  if (edges.length === 1 && edges[0].geomType === "CIRCLE") {
    const c = circleOfEdge(shape, edges[0].hashCode);
    return c && Math.hypot(...sub3(edges[0].startPoint.toTuple() as V3, edges[0].endPoint.toTuple() as V3)) < 1e-7 ? { center: c.center, normal, circle: c.r } : null;
  }
  if (edges.length < 3 || edges.some((e) => e.geomType !== "LINE")) return null;
  // (the corners in order: each edge starts where the last one ended)
  const near = (p: V3, q: V3) => Math.hypot(...sub3(p, q)) < 1e-6;
  const ends = edges.map((e) => [e.startPoint.toTuple() as V3, e.endPoint.toTuple() as V3]);
  const corners: V3[] = [ends[0][0]];
  let at = ends[0][1];
  const left = ends.slice(1);
  while (left.length) {
    const k = left.findIndex(([a, b]) => near(a, at) || near(b, at));
    if (k < 0) return null;
    const [a, b] = left.splice(k, 1)[0];
    corners.push(at);
    at = near(a, at) ? b : a;
  }
  return { center: face.center.toTuple() as V3, normal, corners };
}

/**
 * The solid between a flat face (see pointCenter) and a point `h` out along its normal from its centre: a cone
 * (a circle) or a pyramid (straight edges). `top` > 0 (× the face's size) ends it there in a flat top instead —
 * over 1 it widens (e.g. a planter flaring out).
 */
export function pullToPoint(shape: Shape, faceId: number, h: number, top = 0): Solid {
  const p = pointCenter(shape, faceId);
  if (!p) throw new Error("Pull to a point: only a flat circle or a flat face with straight edges (no holes)");
  if (Math.abs(h) < 1e-9) throw new Error("height must not be 0");
  if (!(top >= 0)) throw new Error("top size must be 0 or more");
  if (p.circle) {
    const z = p.normal, ref: V3 = Math.abs(z[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
    return makeCone({ origin: p.center, x: norm3(cross3(ref, z)), y: [0, 0, 0], z }, p.center, p.circle, p.circle * top, h);
  }
  const P = p.corners!, n = P.length;
  const T = P.map((q) => [0, 1, 2].map((k) => p.center[k] + h * p.normal[k] + top * (q[k] - p.center[k])) as V3);
  const faces = [makeFace(polyWire(P))];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    faces.push(makeFace(polyWire(top > 0 ? [P[i], P[j], T[j], T[i]] : [P[i], P[j], T[i]])));
  }
  if (top > 0) faces.push(makeFace(polyWire(T)));
  const solid = makeSolid(faces).simplify() as Solid;
  if (!isValidShape(solid) || Math.abs(solidVolume(solid)) < 1e-9) throw new Error("Pull to a point: the result is not a valid solid");
  return solid;
}

/**
 * A sharp tip of a solid, to round: a cone's apex, or a corner where flat faces meet at less than 90° each (a
 * pyramid's point — not a box corner). `axis`: unit, from the tip into the solid; `half`: the angle (radians) from it
 * to the widest edge / the cone's side; `reach`: how far (along the axis) the tip's faces go before anything else.
 */
export interface Tip {
  at: V3;
  axis: V3;
  half: number;
  reach: number;
  cone: boolean;
}

const tipCache = new WeakMap<object, Tip[]>();

/** The solid's sharp tips (outward ones only: a pocket's deepest point isn't one), see Tip. */
export function solidTips(shape: Shape): Tip[] {
  const cached = tipCache.get(shape);
  if (cached) return cached;
  // A copy / move of another solid (Duplicate, G): its tips, moved — not looked for again (thousands of faces: seconds)
  const r = rigid.get(shape);
  if (r && !isMesh(r.from) && !(r.from instanceof Wire)) {
    try {
      const { R, t } = r, k = Math.hypot(R[0], R[3], R[6]);
      const on = (p: V3): V3 => [0, 1, 2].map((i) => R[i * 3] * p[0] + R[i * 3 + 1] * p[1] + R[i * 3 + 2] * p[2]) as V3;
      const moved = solidTips(r.from as Shape).map((tip) => ({ ...tip, at: add3(on(tip.at), t), axis: norm3(on(tip.axis)), reach: tip.reach * k }));
      tipCache.set(shape, moved);
      return moved;
    } catch {
      // (the earlier shape is gone: looked for below)
    }
  }
  const tips: Tip[] = [];
  const near = (p: V3, q: V3) => Math.hypot(...sub3(p, q)) < 1e-6;
  const ends = shape.edges.map((e) => ({ e, a: e.startPoint.toTuple() as V3, b: e.endPoint.toTuple() as V3 }));
  // Cone apexes: a CONE face whose apex is one of the solid's corners, the solid inside it
  for (const f of shape.faces) {
    if (f.geomType !== "CONE") continue;
    let apex: V3, dir: V3, semi: number;
    const s = coneOf(f), ax = s.Position(), loc = ax.Location(), d = ax.Direction();
    try {
      semi = Math.abs(s.SemiAngle());
      dir = [d.X(), d.Y(), d.Z()];
      const R = s.RefRadius(), t = R / Math.tan(s.SemiAngle());
      apex = [loc.X() - t * dir[0], loc.Y() - t * dir[1], loc.Z() - t * dir[2]];
    } finally {
      for (const o of [d, loc, ax, s]) o.delete();
    }
    if (!ends.some(({ a, b }) => near(a, apex) || near(b, apex))) continue;
    const q = f.pointOnSurface(0.5, 0.5).toTuple() as V3, along = dot3(sub3(q, apex), dir);
    const axis: V3 = along >= 0 ? dir : neg(dir);
    const radial = sub3(sub3(q, apex), axis.map((v) => v * Math.abs(along)) as V3);
    if (dot3(normalAtUV(f, 0.5, 0.5), radial) <= 0) continue; // (a cone-shaped hole's bottom)
    const reach = Math.max(...outlinePoints(f).map((p) => dot3(sub3(p, apex), axis))); // (where the cone's side ends)
    if (reach > 1e-6 && !tips.some((t) => near(t.at, apex))) tips.push({ at: apex, axis, half: semi, reach, cone: true });
  }
  // Pointed corners where flat faces meet. The corners (each with the edges ending there) found through a grid
  // of 1e-5 mm cells, the faces at an edge from one table: a solid of thousands of faces in milliseconds.
  const corners: { P: V3; at: number[] }[] = [], grid = new Map<string, number[]>(), cell = 1e-5;
  const cornerOf = (p: V3): number => {
    const c = p.map((v) => Math.floor(v / cell));
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++)
      for (const i of grid.get(`${c[0] + dx},${c[1] + dy},${c[2] + dz}`) ?? []) if (near(corners[i].P, p)) return i;
    const key = c.join();
    (grid.get(key) ?? grid.set(key, []).get(key)!).push(corners.length);
    corners.push({ P: p, at: [] });
    return corners.length - 1;
  };
  ends.forEach(({ a, b }, i) => {
    for (const p of [a, b]) {
      const at = corners[cornerOf(p)].at;
      if (at[at.length - 1] !== i) at.push(i);
    }
  });
  // (asked of the kernel once per edge / face, not once per corner)
  const lines = new Map<object, boolean>(), hashes = new Map<object, number>(), faceInfo = new Map<Face, { ids: Set<number>; flat: boolean; n: V3 }>();
  const lineEdge = (x: (typeof ends)[number]) => lines.get(x) ?? lines.set(x, x.e.geomType === "LINE").get(x)!;
  const edgeId = (x: (typeof ends)[number]) => hashes.get(x) ?? hashes.set(x, x.e.hashCode).get(x)!;
  const faceOf = (f: Face) => {
    let info = faceInfo.get(f);
    if (!info) {
      const flat = f.geomType === "PLANE";
      faceInfo.set(f, (info = { ids: new Set(f.edges.map((e) => e.hashCode)), flat, n: flat ? norm3(f.normalAt().toTuple() as V3) : [0, 0, 1] }));
    }
    return info;
  };
  let edgeFaces: Map<number, Face[]> | null = null; // (edge id → the faces it bounds: made when first needed)
  const facesAt = (es: typeof ends): Face[] => {
    if (!edgeFaces) {
      edgeFaces = new Map();
      for (const f of shape.faces) for (const e of f.edges) {
        const h = e.hashCode, l = edgeFaces.get(h) ?? edgeFaces.set(h, []).get(h)!;
        if (!l.includes(f)) l.push(f);
      }
    }
    const out: Face[] = [];
    for (const x of es) for (const f of edgeFaces.get(edgeId(x)) ?? []) if (!out.includes(f)) out.push(f);
    return out;
  };
  for (const { P, at: atIds } of corners) {
    if (tips.some((t) => near(t.at, P))) continue;
    const at = atIds.map((i) => ends[i]);
    if (at.length < 3 || at.some((x) => !lineEdge(x))) continue;
    const dirs = at.map(({ a, b }) => norm3(near(a, P) ? sub3(b, P) : sub3(a, P)));
    // (3 edges: each two have a face between them — any two 89°+ apart, e.g. a box's corner, and it's no tip)
    if (at.length === 3 && [[0, 1], [0, 2], [1, 2]].some(([i, j]) => dot3(dirs[i], dirs[j]) < Math.cos((89 * Math.PI) / 180))) continue;
    const faces = facesAt(at).map(faceOf);
    if (faces.some((x) => !x.flat)) continue;
    // Each face's angle at the corner under 90° (not a box corner), and every edge behind every face (pointing out)
    let sharp = true;
    for (const { ids, n } of faces) {
      const mine = at.filter((x) => ids.has(edgeId(x))).map((x) => dirs[at.indexOf(x)]);
      if (mine.length !== 2 || dot3(mine[0], mine[1]) < Math.cos((89 * Math.PI) / 180) || dirs.some((d) => dot3(n, d) > 1e-7)) sharp = false;
    }
    if (!sharp) continue;
    const axis = norm3(dirs.reduce((s, d) => [s[0] + d[0], s[1] + d[1], s[2] + d[2]] as V3, [0, 0, 0] as V3));
    const half = Math.max(...dirs.map((d) => Math.acos(Math.min(1, dot3(d, axis)))));
    const reach = Math.min(...at.map(({ a, b }) => dot3(sub3(near(a, P) ? b : a, P), axis)));
    if (half < (80 * Math.PI) / 180 && reach > 1e-6) tips.push({ at: P, axis, half, reach, cone: false });
  }
  tipCache.set(shape, tips);
  return tips;
}

/** The largest radius roundTip takes for this tip (its ball must end before the tip's faces do). */
export function tipRadiusMax(tip: Tip): number {
  return (tip.reach * Math.sin(tip.half)) / Math.cos(tip.half) ** 2;
}

/**
 * Round a tip (see solidTips) with a ball of radius `r`: for a cone, a sphere cap meeting the side smoothly; for a
 * pyramid, the tip cut down to a sphere touching its edges (smooth along the edges, a slight crease on the faces).
 */
export function roundTip(shape: Solid, tip: Tip, r: number): Solid {
  if (!(r > 0)) throw new Error("radius must be > 0");
  const max = tipRadiusMax(tip);
  if (r >= max * (1 - 1e-6)) throw new Error(`Round tip: ${+r.toFixed(3)} mm is too big for this tip — under ${+max.toFixed(2)} mm`);
  const { at: A, axis: u, half: g } = tip;
  const D = r / Math.sin(g), xt = (r * Math.cos(g) ** 2) / Math.sin(g), rt = r * Math.cos(g);
  const along = (x: number): V3 => [A[0] + x * u[0], A[1] + x * u[1], A[2] + x * u[2]];
  // The tip's end up to where the ball touches its side / edges (a little wider, from a little beyond the point)
  const tool = occCylinder(rt * 1.05 + 1e-3, xt + r, along(-r), u) as Solid;
  const cap = boolean("common", makeSphereAt(along(D), r), tool);
  const rest = boolean("cut", shape, tool);
  const out = boolean("fuse", rest, tip.cone ? cap : boolean("common", shape, cap)).simplify() as Solid;
  if (!isValidShape(out) || solidVolume(out) <= 1e-9) throw new Error("Round tip: the result is not a valid solid");
  return out;
}

/** The straight edges of a flat face (their ends), e.g. as revolve axes. */
export function faceLineEdges(shape: Shape, faceId: number): [V3, V3][] {
  const face = findFace(shape, faceId);
  return face ? face.edges.filter((e) => e.geomType === "LINE").map((e) => [e.startPoint.toTuple() as V3, e.endPoint.toTuple() as V3]) : [];
}

/**
 * Why a flat face cannot turn about `axis`, or null if it can: the axis must not be square to the
 * face, and if it runs along the face's plane it must keep to one side of it (along an edge is fine).
 */
export function revolveRefusal(shape: Shape, faceId: number, axis: Axis): string | null {
  const face = findFace(shape, faceId);
  if (!face || face.geomType !== "PLANE") return "Revolve works on flat faces only";
  const n = norm3(face.normalAt().toTuple() as V3), d = norm3(axis.dir);
  if (Math.abs(dot3(n, d)) > 1 - 1e-6) return "Revolve: the axis is square to the face — pick one along it";
  if (Math.abs(dot3(n, d)) < 1e-6) {
    const pts = outlinePoints(face), side = norm3(cross3(n, d));
    const s = pts.map((p) => dot3(sub3(p, axis.origin), side));
    const tol = 1e-6 * Math.max(1, ...s.map(Math.abs));
    if (Math.min(...s) < -tol && Math.max(...s) > tol) return "Revolve: the axis runs through the face — pick one beside it (or along an edge)";
  }
  return null;
}

/** A flat face turned `angleDeg` (360 = a full turn; negative = the other way) about `axis` into a new solid. */
/** A whole revolve's turn about its axis, degrees (off 15° steps and 45°): its seams off the world planes. */
export const REVOLVE_SEAM_TURN = 7;

export function revolveFace(shape: Shape, faceId: number, axis: Axis, angleDeg: number): Solid {
  const why = revolveRefusal(shape, faceId, axis);
  if (why) throw new Error(why);
  if (Math.abs(angleDeg) < 1e-6) throw new Error("angle must not be 0");
  const a = Math.max(-360, Math.min(360, angleDeg));
  let solid = revolution(findFace(shape, faceId)!, axis.origin, norm3(axis.dir), a);
  // (a whole turn looks the same turned about its axis: its seams moved off the profile's plane — a world plane,
  // mostly — where Cut's plane through the axis would run along them and the splitter fail)
  if (Math.abs(a) > 360 - 1e-9) solid = solid.rotate(REVOLVE_SEAM_TURN, axis.origin, norm3(axis.dir));
  if (!isValidShape(solid) || solidVolume(solid) <= 1e-9) throw new Error("Revolve: the result is not a valid solid");
  return solid;
}

/** The ends of an open path: each end point with the path's direction there, pointing into the path. Empty if closed. */
export function pathEnds(path: Wire): { point: V3; dir: V3 }[] {
  const ends = path.edges.flatMap((e) => [
    { point: e.startPoint.toTuple() as V3, dir: norm3(e.tangentAt(0).toTuple() as V3) },
    { point: e.endPoint.toTuple() as V3, dir: norm3(e.tangentAt(1).toTuple().map((v) => -v) as V3) },
  ]);
  const near = (p: V3, q: V3) => Math.hypot(...sub3(p, q)) < 1e-6;
  return ends.filter((a) => ends.filter((b) => near(a.point, b.point)).length === 1);
}

/** Shortest a line / arc is left when a path end is pulled back (mm). */
const EXTEND_MIN = 0.01;

/** extendPath's two ends (its start, its end) — each point and the way it heads out; null: closed, or a curve it can't take. */
export function extendEnds(path: Wire): { point: V3; out: V3 }[] | null {
  try {
    const sk = sketchOfShape(path, "Path"), ends = pathEnds(path);
    if (sk.loops.length || sk.opens.length !== 1 || ends.length !== 2) return null;
    const o = sk.opens[0];
    return [segStart(o[0]), segEnd(o[o.length - 1])].map((p) => {
      const e = ends.reduce((b, x) => (Math.hypot(...sub3(x.point, p)) < Math.hypot(...sub3(b.point, p)) ? x : b));
      return { point: e.point, out: e.dir.map((x) => -x) as V3 };
    });
  } catch {
    return null;
  }
}

/**
 * An open path lengthened by d0 mm at its start and d1 at its end (Scale's orange end grips; < 0: shortened): a line
 * straight on, an arc round its own circle, a freeform curve by a straight line off its end (curves aren't shortened).
 */
/**
 * A sketch curve `cut` mm shorter at its end (at least EXTEND_MIN left): trimmed where that length along it ends — found
 * by halving (each try a real length) — as the same curve, not refitted (the Nut and bolt coil: fewer turns).
 */
function trimmedSpline(g: Extract<SketchSeg, { kind: "spline" }>, cut: number): SketchSeg[] {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const whole = sketchSplineEdge(g.pts, g.w), want = Math.max(whole.length - cut, EXTEND_MIN);
    const c = oc.BRep_Tool.Curve(whole.wrapped, 0, 0);
    const upTo = (u: number) => cast(keep(new oc.BRepBuilderAPI_MakeEdge(keep(new oc.Geom_TrimmedCurve(c.returnValue, c.First, u, true, true)) as never)).Edge()) as Edge;
    let lo = c.First, hi = c.Last;
    for (let i = 0; i < 50 && hi - lo > 1e-12 * Math.max(1, Math.abs(c.Last)); i++) {
      const mid = (lo + hi) / 2;
      if (upTo(mid).length < want) lo = mid;
      else hi = mid;
    }
    return sketchSegsOfEdge(upTo((lo + hi) / 2), "Path");
  } finally {
    tmp.forEach((o) => o.delete());
  }
}

export function extendPath(path: Wire, d0: number, d1: number): Wire {
  const sk = sketchOfShape(path, "Path");
  if (sk.loops.length || sk.opens.length !== 1) throw new Error("Extend: the path is closed");
  const lengthen = (segs: SketchSeg[], d: number): SketchSeg[] => {
    const g = segs[segs.length - 1], rest = segs.slice(0, -1);
    if (g.kind === "line") {
      const ab = sub3(g.b, g.a), l = Math.hypot(...ab), k = Math.max(l + d, EXTEND_MIN) / l;
      return [...rest, { kind: "line", a: g.a, b: add3(g.a, ab.map((x) => x * k) as V3) }];
    }
    if (g.kind === "arc") {
      // (turned on about the arc's own axis, a → m → b)
      const c = circumcentre(g.a, g.m, g.b), ua = sub3(g.a, c), r = Math.hypot(...ua);
      const n = norm3(cross3(ua, sub3(g.m, c))), u = norm3(ua), v = cross3(n, u), ub = sub3(g.b, c);
      let sweep = Math.atan2(dot3(cross3(ua, ub), n), dot3(ua, ub));
      if (sweep <= 1e-9) sweep += 2 * Math.PI;
      const sw = Math.min(Math.max(sweep + d / r, EXTEND_MIN / r), 2 * Math.PI - 1e-3);
      const at = (t: number): V3 => add3(c, add3(u.map((x) => x * r * Math.cos(t)) as V3, v.map((x) => x * r * Math.sin(t)) as V3));
      return [...rest, { kind: "arc", a: g.a, m: at(sw / 2), b: at(sw) }];
    }
    if (d < 0) return [...rest, ...trimmedSpline(g, -d)];
    if (d === 0) return segs;
    const end = segEnd(g), from = [...g.pts].reverse().find((p) => Math.hypot(...sub3(p, end)) > 1e-9) ?? g.pts[0];
    const t = norm3(sub3(end, from));
    return [...segs, { kind: "line", a: end, b: add3(end, t.map((x) => x * d) as V3) }];
  };
  let segs = sk.opens[0];
  if (d1) segs = lengthen(segs, d1);
  if (d0) segs = lengthen(segs.map(revSketchSeg).reverse(), d0).map(revSketchSeg).reverse();
  return sketchPath(segs);
}

/**
 * A path walked by length (Array along a path): its edges chained end to end from one end (a closed one: anywhere),
 * each sampled finely, so a distance along it — round arcs and curves too — gives a point and the way it runs there.
 * `normal`: square to the plane it lies in (a straight path: the world Z, or X if it runs up Z; one not in a plane:
 * null). `nearest`: the distance along it of the point on it nearest `p`.
 */
export interface PathWalk {
  length: number;
  closed: boolean;
  normal: V3 | null;
  at(s: number): { p: V3; t: V3 };
  nearest(p: V3): number;
}

export function walkPath(path: Wire): PathWalk {
  const edges = [...path.edges];
  if (!edges.length) throw new Error("the path has no lines");
  const ends = pathEnds(path), closed = ends.length === 0;
  const near = (p: V3, q: V3) => Math.hypot(...sub3(p, q)) < 1e-5 * Math.max(1, Math.hypot(...p));
  // Chained from an end: each edge with whether it runs backwards along the path
  const chain: { e: Edge; rev: boolean }[] = [];
  let at = closed ? (edges[0].pointAt(0).toTuple() as V3) : ends[0].point;
  const left = [...edges];
  while (left.length) {
    const i = left.findIndex((e) => near(e.pointAt(0).toTuple() as V3, at) || near(e.pointAt(1).toTuple() as V3, at));
    if (i < 0) throw new Error("the path's lines don't join end to end");
    const e = left.splice(i, 1)[0], rev = !near(e.pointAt(0).toTuple() as V3, at);
    chain.push({ e, rev });
    at = e.pointAt(rev ? 0 : 1).toTuple() as V3;
  }
  // Samples: each edge by its own parameter, the length up to each
  type Sample = { s: number; k: number; u: number; p: V3 };
  const samples: Sample[] = [];
  let total = 0;
  chain.forEach(({ e, rev }, k) => {
    const n = e.geomType === "LINE" ? 1 : 96;
    let prev: V3 | null = null;
    for (let i = 0; i <= n; i++) {
      const u = rev ? 1 - i / n : i / n, p = e.pointAt(u).toTuple() as V3;
      if (prev) total += Math.hypot(...sub3(p, prev));
      if (i > 0 || k === 0) samples.push({ s: total, k, u, p });
      prev = p;
    }
  });
  const pointOf = (s: number): { p: V3; t: V3 } => {
    const x = Math.max(0, Math.min(total, s));
    let lo = 0, hi = samples.length - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (samples[m].s <= x) lo = m;
      else hi = m;
    }
    const a = samples[lo], b = samples[hi];
    // (a sample pair across two edges: the later edge from its start)
    const k = b.k, ua = a.k === k ? a.u : chain[k].rev ? 1 : 0;
    const f = b.s - a.s > 1e-12 ? (x - a.s) / (b.s - a.s) : 0, u = ua + (b.u - ua) * f;
    const { e, rev } = chain[k];
    const t = norm3(e.tangentAt(u).toTuple() as V3);
    return { p: e.pointAt(u).toTuple() as V3, t: rev ? [-t[0], -t[1], -t[2]] : t };
  };
  // The plane it lies in
  const pts = samples.map((x) => x.p);
  let normal: V3 | null = null;
  const c = pts.reduce((m, p) => add3(m, p.map((v) => v / pts.length) as V3), [0, 0, 0] as V3);
  let best = 0;
  for (const p of pts) for (const q of pts) {
    const n = cross3(sub3(p, c), sub3(q, c)), l = Math.hypot(...n);
    if (l > best) (best = l), (normal = norm3(n));
  }
  const size = Math.max(1e-9, ...pts.map((p) => Math.hypot(...sub3(p, c))));
  if (!normal || best < 1e-9 * size * size) {
    const d = norm3(sub3(pts[pts.length - 1], pts[0]));
    normal = Math.abs(d[2]) > 0.99 ? [1, 0, 0] : [0, 0, 1];
  } else if (pts.some((p) => Math.abs(dot3(sub3(p, c), normal!)) > 1e-6 * Math.max(1, size))) normal = null;
  else if (normal[2] < -1e-9 || (Math.abs(normal[2]) <= 1e-9 && normal[0] + normal[1] < 0)) normal = [-normal[0], -normal[1], -normal[2]];
  const nearest = (p: V3): number => {
    let bi = 0, bd = Infinity;
    samples.forEach((x, i) => {
      const d = Math.hypot(...sub3(x.p, p));
      if (d < bd) (bd = d), (bi = i);
    });
    // refined between the samples either side
    let lo = samples[Math.max(0, bi - 1)].s, hi = samples[Math.min(samples.length - 1, bi + 1)].s;
    const dist = (s: number) => Math.hypot(...sub3(pointOf(s).p, p));
    for (let i = 0; i < 60; i++) {
      const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
      if (dist(m1) < dist(m2)) hi = m2;
      else lo = m1;
    }
    return (lo + hi) / 2;
  };
  return { length: total, closed, normal, at: pointOf, nearest };
}

/** The end of `path` nearest the centre of a flat face, or null for a closed path. */
function nearestEnd(face: Face, path: Wire): { point: V3; dir: V3 } | null {
  const c = face.center.toTuple() as V3;
  const dist = (e: { point: V3 }) => Math.hypot(...sub3(e.point, c));
  return pathEnds(path).sort((a, b) => dist(a) - dist(b))[0] ?? null;
}

/**
 * Whether a flat face already sits at an end of the path, as a profile to sweep where it is: that
 * end lies on the face's plane, within its outline's reach, and the path leaves the plane there.
 */
export function profileOnPath(shape: Shape, faceId: number, path: Wire): boolean {
  const face = findFace(shape, faceId);
  const end = face && nearestEnd(face, path);
  if (!face || !end) return false;
  const n = norm3(face.normalAt().toTuple() as V3), c = face.center.toTuple() as V3;
  const reach = Math.max(...outlinePoints(face).map((p) => Math.hypot(...sub3(p, c))));
  return Math.abs(dot3(n, sub3(end.point, c))) < 1e-4 && Math.hypot(...sub3(end.point, c)) <= reach + 1e-6 && Math.abs(dot3(n, end.dir)) > 0.2;
}

/** Sweep a closed outline with its holes along `path` (holes swept the same way and cut out). */
/** How far (mm) the arcs a sweep runs along may stray from a freeform path (see arcSpine). */
const ARC_SPINE_TOL = 0.01;

/**
 * A path for sweeping along: its freeform curves (a sketch Spline, a stretched arc…) as arcs end to end that meet
 * smoothly (pairs of arcs fitted between points on the curve, halved until within ARC_SPINE_TOL of it); lines and
 * circle arcs stay. Swept along arcs / lines, a profile gives exact tori / cylinders / planes — light to mesh and to
 * read for a slicer — where along the curve itself OpenCascade builds one dense approximated surface (a 3 mm tube
 * along a 24-piece Spline: 400 000+ triangles to show, a STEP file that freezes Bambu Studio at its best quality).
 * The path as it is when a curve isn't flat (no plane to fit arcs in).
 */
function arcSpine(path: Wire): Wire {
  if (path.edges.every((e) => e.geomType === "LINE" || e.geomType === "CIRCLE")) return path;
  const edges: Edge[] = [];
  for (const e of path.edges) {
    if (e.geomType === "LINE" || e.geomType === "CIRCLE") {
      edges.push(e);
      continue;
    }
    const arcs = biarcs(e);
    if (!arcs) return path;
    edges.push(...arcs);
  }
  try {
    return assembleWire(edges);
  } catch {
    return path; // (arcs that still don't join: swept along the path as it is)
  }
}

/**
 * Whether a curved edge lies in one plane: 33 points along it evenly, and 64 more spaced unevenly (golden-ratio steps) —
 * even ones alone can all fall on one plane (a coil sampled every half turn).
 */
function flatCurve(e: Edge): boolean {
  const ts = [...Array.from({ length: 33 }, (_, i) => i / 32), ...Array.from({ length: 64 }, (_, k) => ((k + 1) * 0.6180339887498949) % 1)];
  const pts = ts.map((t) => e.pointAt(t).toTuple() as V3);
  const size = Math.max(1, ...pts.map((p) => Math.hypot(...sub3(p, pts[0]))));
  for (let i = 1; i < 32; i++) {
    const c = cross3(sub3(pts[i], pts[0]), sub3(pts[32], pts[0]));
    if (Math.hypot(...c) > 1e-9) {
      const n = norm3(c);
      return pts.every((p) => Math.abs(dot3(sub3(p, pts[0]), n)) <= 1e-6 * size);
    }
  }
  return true; // (its points in a line)
}

/** A flat freeform edge as arcs / lines end to end (see arcSpine); null if it isn't flat or won't fit. */
function biarcs(e: Edge): Edge[] | null {
  // Its ends exactly on its vertices: two curves meeting at one vertex can end 0.0000004 mm apart (within its
  // tolerance) — arcs from the curves' own ends didn't join ("disconnected wire": no sweep along that path)
  const verts = [...iterTopo(e.wrapped, "vertex")].map((v) => { const p = oc.BRep_Tool.Pnt(v as never), q: V3 = [p.X(), p.Y(), p.Z()]; p.delete(); return q; });
  const onVertex = (p: V3): V3 => verts.reduce((a, v) => (Math.hypot(...sub3(v, p)) < Math.hypot(...sub3(a, p)) ? v : a), p);
  const at = (t: number): V3 => { const p = e.pointAt(t).toTuple() as V3; return t === 0 || t === 1 ? onVertex(p) : p; };
  const tan = (t: number) => norm3(e.tangentAt(t).toTuple() as V3);
  // Its plane: the normal from the turning of its tangent (a straight edge would be a LINE already)
  const samples = Array.from({ length: 33 }, (_, i) => i / 32);
  const pts = samples.map(at);
  let nrm: V3 | null = null;
  for (let i = 1; i < pts.length - 1 && !nrm; i++) {
    const c = cross3(sub3(pts[i], pts[0]), sub3(pts[pts.length - 1], pts[0]));
    if (Math.hypot(...c) > 1e-9) nrm = norm3(c);
  }
  if (!nrm || pts.some((p) => Math.abs(dot3(sub3(p, pts[0]), nrm!)) > 1e-6)) return null;
  // (and points spaced unevenly: Nut and bolt's 16-turn coil sampled every 1/32 had them all half a turn apart, on one
  // plane — taken as flat, cut into 4224 arcs, the sweep along them hung)
  if (!flatCurve(e)) return null;
  const N = nrm;
  const out: Edge[] = [];
  /** An arc from A leaving along T, to B (a line when B is straight ahead), and how far `q` lies off it. */
  const arc = (A: V3, T: V3, B: V3): { edge: () => Edge; off: (q: V3) => number } => {
    const d = sub3(B, A), side = cross3(N, T), k = dot3(d, side), L2 = dot3(d, d);
    if (Math.abs(k) < 1e-9 * Math.sqrt(L2)) {
      const u = norm3(d);
      return { edge: () => makeLine(A, B), off: (q) => Math.hypot(...cross3(sub3(q, A), u)) };
    }
    const r = L2 / (2 * k), C: V3 = [0, 1, 2].map((i) => A[i] + side[i] * r) as V3, R = Math.abs(r);
    // (its middle: on the side of the chord the arc bulges to — beyond it for more than a half turn)
    const mid: V3 = [0, 1, 2].map((i) => (A[i] + B[i]) / 2) as V3, toMid = sub3(mid, C), lm = Math.hypot(...toMid);
    const dir = lm > 1e-12 ? norm3(toMid) : norm3(cross3(N, d));
    const M: V3 = [0, 1, 2].map((i) => C[i] + dir[i] * R * (dot3(d, T) >= 0 ? 1 : -1)) as V3;
    return { edge: () => makeThreePointArc(A, M, B), off: (q) => Math.abs(Math.hypot(...sub3(q, C)) - R) };
  };
  const fit = (t0: number, t1: number, depth: number): boolean => {
    const P0 = at(t0), P1 = at(t1), T0 = tan(t0), T1 = tan(t1);
    const v = sub3(P1, P0), t = [T0[0] + T1[0], T0[1] + T1[1], T0[2] + T1[2]] as V3, kk = dot3(T0, T1), vt = dot3(v, t), vv = dot3(v, v);
    // Two arcs, as long as each other's tangent run d: P0 → J → P1 (J halfway between P0 + d·T0 and P1 − d·T1)
    const d = 1 - kk < 1e-12 ? vv / (2 * vt) : (-vt + Math.sqrt(vt * vt + 2 * (1 - kk) * vv)) / (2 * (1 - kk));
    if (Number.isFinite(d) && d > 0) {
      const J: V3 = [0, 1, 2].map((i) => (P0[i] + d * T0[i] + P1[i] - d * T1[i]) / 2) as V3;
      const a1 = arc(P0, T0, J), a2 = arc(P1, [-T1[0], -T1[1], -T1[2]], J);
      // (the curve's points between: each against the arc on its side of J)
      const ok = Array.from({ length: 9 }, (_, i) => t0 + ((t1 - t0) * (i + 1)) / 10).every((tm) => {
        const q = at(tm);
        return Math.min(a1.off(q), a2.off(q)) <= ARC_SPINE_TOL;
      });
      if (ok || depth >= 12) {
        out.push(a1.edge(), a2.edge()); // (the 2nd runs P1 → J: the wire takes edges either way round)
        return true;
      }
    } else if (depth >= 12) return false;
    const tm = (t0 + t1) / 2;
    return fit(t0, tm, depth + 1) && fit(tm, t1, depth + 1);
  };
  return fit(0, 1, 0) ? out : null;
}

/**
 * A path of several pieces meeting smoothly (tangent at every join, e.g. arcs end to end) as one freeform curve
 * through it, within ARC_SPINE_TOL, running the same way: a tapered sweep along it is one smooth surface — along the
 * pieces, OpenCascade sweeps each on its own and the size's slope kinks where they meet (rings on a spout). Null if a
 * join is a corner or the curve can't be fitted.
 */
function smoothSpine(path: Wire): Wire | null {
  const edges = path.edges;
  if (edges.length < 2) return null;
  const ends = edges.flatMap((e) => [
    { p: e.startPoint.toTuple() as V3, t: norm3(e.tangentAt(0).toTuple() as V3) },
    { p: e.endPoint.toTuple() as V3, t: norm3(e.tangentAt(1).toTuple() as V3) },
  ]);
  for (let i = 0; i < ends.length; i++)
    for (let j = i + 1; j < ends.length; j++)
      if (i >> 1 !== j >> 1 && Math.hypot(...sub3(ends[i].p, ends[j].p)) < 1e-6 && Math.abs(dot3(ends[i].t, ends[j].t)) < 1 - 1e-6) return null;
  const len = measureLength(path), n = Math.min(600, Math.max(64, Math.ceil(len / 0.5)));
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    // (points evenly along it by length, through the wire's own direction)
    const cc = keep(new oc.BRepAdaptor_CompCurve(path.wrapped, true)), u0 = cc.FirstParameter(), u1 = cc.LastParameter();
    const pts = keep(new oc.NCollection_Array1_gp_Pnt(1, n + 1));
    for (let i = 0; i <= n; i++) pts.SetValue(i + 1, keep(cc.Value(u0 + ((u1 - u0) * i) / n)));
    const fit = keep(new oc.GeomAPI_PointsToBSpline(pts, 3, 8, oc.GeomAbs_Shape.GeomAbs_C2, ARC_SPINE_TOL));
    if (!fit.IsDone()) return null;
    const mk = keep(new oc.BRepBuilderAPI_MakeEdge(fit.Curve() as never));
    const wire = assembleWire([cast(mk.Edge()) as Edge]);
    return Math.hypot(...sub3(wire.startPoint.toTuple() as V3, path.startPoint.toTuple() as V3)) < 1e-4 ? wire : null;
  } catch {
    return null;
  } finally {
    tmp.forEach((o) => o.delete());
  }
}

/** `reversed`: the profile starts from the path's last point, so its size runs from `endScale` there back to 1. */
function sweepLoops(outer: Wire, holes: Wire[], spine: Wire, round: boolean, endScale = 1, reversed = false): Solid {
  // (tapered along the pieces made one curve: heavy where straight pieces meet curved ones — the curve's bend jumps
  // there, the fitted curve takes hundreds of control points, the surface swept along it more: test30's line, two
  // curves, line at 65%: 55 s to mesh, its volume up to 8 % off — then along the pieces, as an untapered sweep)
  const one = Math.abs(endScale - 1) > 1e-9 ? smoothSpine(spine) : null;
  if (one) {
    try {
      const s = sweepLoopsOn(outer, holes, spine, one, round, endScale, reversed);
      if (!s.faces.some(heavySpline)) return s;
    } catch {
      // (along the pieces, below)
    }
  }
  return sweepLoopsOn(outer, holes, spine, spine, round, endScale, reversed);
}

/** sweepLoops along `spine` — tapered along `one`: the spine made one curve (smoothSpine), or the spine itself. */
function sweepLoopsOn(outer: Wire, holes: Wire[], spine: Wire, one: Wire, round: boolean, endScale: number, reversed: boolean): Solid {
  const tapered = Math.abs(endScale - 1) > 1e-9;
  // Tapered along one freeform curve: along the curve itself, the size law even with its length — one smooth light
  // surface. (Along fitted arcs the size's slope kinks a little where two arcs meet — their bends differ — showing
  // as rings, and the surface pieces are heavy: 15 000+ triangles for a spout, not 600.)
  // Pieces meeting smoothly (a path of arcs): tapered, as one curve too.
  const raw = tapered && one.edges.length === 1 && one.edges[0].geomType !== "LINE" && one.edges[0].geomType !== "CIRCLE";
  const path = raw ? one : arcSpine(spine);
  const law = () => {
    if (raw) return lengthLaw(one.edges[0], endScale, reversed);
    if (!tapered) return null;
    // (OpenCascade spreads the law over the whole path, arc pieces and all: the size changes evenly along its length)
    const len = measureLength(path), lin = new oc.Law_Linear();
    // (the size along the path's own direction: from the profile's end at 1, whichever end that is)
    if (reversed) lin.Set(0, endScale, len, 1);
    else lin.Set(0, 1, len, endScale);
    return lin.Trim(0, len, 1e-6);
  };
  // A curve that isn't flat (a coil — Nut and bolt's, for a spring): swept in Frenet mode, its frame turning evenly along
  // it; the default (corrected Frenet) crashed / hung OpenCascade on the M8 coil (16 turns), Frenet 0.18 s, exact. Flat
  // curves are arcs by now (arcSpine) — and Frenet flips where one bends the other way. Broken: again the default way.
  let frenet = path.edges.some((e) => e.geomType !== "LINE" && e.geomType !== "CIRCLE" && !flatCurve(e));
  const opts = () => ({ transitionMode: (round ? "round" : "right") as "round" | "right", law: law() as never, frenet });
  const sweep = (w: Wire) => genericSweep(w, path, opts()) as Solid;
  // A ring (a face with holes): the outline and each hole swept as skins, closed with the profile at each end — not
  // the hole's solid cut out of the outline's (a cut between two freeform tubes: ~1.5 s, every preview change)
  if (holes.length) {
    const fast = sweptRing(outer, holes, (w) => genericSweep(w, path, opts(), true) as unknown as [Shape, Wire, Wire]);
    if (fast) return mergedStrips(fast);
  }
  let solid: Solid;
  try {
    solid = sweep(outer);
    if (frenet && !(isValidShape(solid) && solidVolume(solid) > 1e-9)) throw new Error("Frenet sweep broken");
  } catch (e) {
    if (!frenet) throw e;
    frenet = false;
    solid = sweep(outer);
  }
  if (holes.length) solid = boolean("cut", solid, holes.map(sweep));
  if (!isValidShape(solid) || solidVolume(solid) <= 1e-9) throw new Error("Sweep: the result is not a valid solid — the profile may be too big for the path's bends");
  return mergedStrips(solid);
}

/**
 * A sweep along a path of several pieces (arcSpine's arcs and lines): a strip of each profile edge per piece — the
 * strips lying on one surface merged (UnifySameDomain: a flat side wall swept along a curve, 29 strips → 1, ~20 ms on
 * ~/bbb.yddd); each arc's own torus / cylinder strip stays. As it was if merging doesn't come out whole.
 */
function mergedStrips(solid: Solid): Solid {
  if (solid.faces.length < 4) return solid;
  try {
    const m = solid.clone().simplify() as Solid;
    if (m.faces.length < solid.faces.length && isValidShape(m) && Math.abs(solidVolume(m) - solidVolume(solid)) <= 1e-6 * Math.max(1, solidVolume(solid))) return m;
  } catch {
    // (as it was)
  }
  return solid;
}

/** A profile with holes swept as skins (`skin`: the skin of one loop, its start and end outlines) sewn with flat end caps; null if that fails. */
function sweptRing(outer: Wire, holes: Wire[], skin: (w: Wire) => [Shape, Wire, Wire]): Solid | null {
  const sewing = new oc.BRepBuilderAPI_Sewing(1e-6, true, true, true, false);
  try {
    const o = skin(outer), hs = holes.map(skin);
    for (const s of [o, ...hs]) sewing.Add(s[0].wrapped);
    sewing.Add(makeFace(o[1], hs.map((h) => h[1])).wrapped);
    sewing.Add(makeFace(o[2], hs.map((h) => h[2])).wrapped);
    sewing.Perform(new oc.Message_ProgressRange());
    const shells = [...iterTopo(sewing.SewedShape(), "shell")];
    if (shells.length !== 1) return null;
    const mk = new oc.BRepBuilderAPI_MakeSolid(oc.TopoDS.Shell(shells[0] as never));
    const made = mk.Solid();
    mk.delete();
    oc.BRepLib.OrientClosedSolid(made);
    const solid = cast(made) as Solid;
    return isValidShape(solid) && solidVolume(solid) > 1e-9 ? solid : null;
  } catch {
    return null;
  } finally {
    sewing.delete();
  }
}

/**
 * A size law along one edge, 1 at its start to `endScale` at its end (`reversed`: `endScale` at its start to 1),
 * changing evenly with the length along it (a freeform curve's parameter doesn't run evenly with its length).
 */
function lengthLaw(e: Edge, endScale: number, reversed = false): unknown {
  const ad = new oc.BRepAdaptor_Curve(e.wrapped), u0 = ad.FirstParameter(), u1 = ad.LastParameter(), N = 256;
  const at = (u: number): V3 => { const p = ad.Value(u), v: V3 = [p.X(), p.Y(), p.Z()]; p.delete(); return v; };
  const s = [0];
  let prev = at(u0);
  for (let i = 1; i <= N; i++) {
    const p = at(u0 + ((u1 - u0) * i) / N);
    s.push(s[i - 1] + Math.hypot(...sub3(p, prev)));
    prev = p;
  }
  ad.delete();
  const pts = new oc.NCollection_Array1_gp_Pnt2d(1, N + 1);
  for (let i = 0; i <= N; i++) {
    const f = reversed ? 1 - s[i] / s[N] : s[i] / s[N], p = new oc.gp_Pnt2d(i / N, 1 + (endScale - 1) * f);
    pts.SetValue(i + 1, p);
    p.delete();
  }
  const law = new oc.Law_Interpol();
  law.Set(pts, false);
  pts.delete();
  return law;
}

/**
 * A flat face swept along an open path into a new solid. `toPath`: the face is first moved so its
 * centre sits on the path's end nearest it, turned square to the path there and then `turnDeg` about
 * the path; otherwise it is swept where it is. `round`: round corners where the path turns sharply (else mitred).
 * `scale`: the profile's size (1 = as drawn), about the path's end it starts from. `endScale`: its size at the far
 * end (× scale), changing evenly along the way (a curved path too — e.g. a spout). A straight path only: `twistDeg`
 * turns the profile that much about the path by its far end (+ = the way `turnDeg` turns it), evenly along the way.
 * `start`: the path end to start from (the one nearest it); none = the end nearest the face. Another end than the one the
 * face sits at moves the face there (as `toPath`).
 */
export function sweepFace(shape: Shape, faceId: number, path: Wire, toPath: boolean, round: boolean, turnDeg = 0, scale = 1, twistDeg = 0, endScale = 1, start?: V3): Solid {
  let face = findFace(shape, faceId);
  if (!face || face.geomType !== "PLANE") throw new Error("Sweep: the profile must be a flat face");
  const ends = pathEnds(path);
  if (!ends.length) throw new Error("Sweep: the path must be open (it has no ends)");
  const near = nearestEnd(face, path)!;
  const from = start ? ends.reduce((a, b) => (Math.hypot(...sub3(b.point, start)) < Math.hypot(...sub3(a.point, start)) ? b : a)) : near;
  if (Math.hypot(...sub3(from.point, near.point)) > 1e-6) toPath = true;
  if (toPath) {
    const end = from, c = face.center.toTuple() as V3, n = norm3(face.normalAt().toTuple() as V3);
    const ax = cross3(n, end.dir), s = Math.hypot(...ax);
    if (s > 1e-9) face = rotateShape(face, (Math.atan2(s, dot3(n, end.dir)) * 180) / Math.PI, c, ax);
    face = translateShape(face, sub3(end.point, c));
    if (Math.abs(turnDeg) > 1e-9) face = rotateShape(face, turnDeg, end.point, end.dir);
  }
  if (!(scale > 0)) throw new Error("Sweep: Profile size must be more than 0%");
  if (Math.abs(scale - 1) > 1e-9) face = scaleShape(face, [scale, scale, scale], from.point);
  if (!(endScale > 0)) throw new Error("Sweep: End size must be more than 0%");
  if (Math.abs(twistDeg) > 1e-9 || Math.abs(endScale - 1) > 1e-9) {
    const end = ends.find((e) => Math.hypot(...sub3(e.point, from.point)) > 1e-6);
    const len = end ? Math.hypot(...sub3(end.point, from.point)) : 0;
    const straight = !!end && Math.abs(measureLength(path) - len) <= 1e-6 * Math.max(1, len);
    if (straight) return twistedSweep(face.clone().outerWire(), face.clone().innerWires(), from.point, end.point, twistDeg, endScale);
    if (Math.abs(twistDeg) > 1e-9) throw new Error("Sweep: Twist needs a straight path (a line or guide line)");
    // (End size along a curved path: below)
  }
  const reversed = Math.hypot(...sub3(path.startPoint.toTuple() as V3, from.point)) > 1e-6;
  // outerWire / innerWires delete the face they are called on.
  return sweepLoops(face.clone().outerWire(), face.clone().innerWires(), path, round, endScale, reversed);
}

/**
 * Scrape (like a clay loop tool): the open curve `blade` slid along `route` without turning — from where it lies, not
 * moved onto the route (a fixed frame: turning with the route, a blade far from its start swung round and missed the
 * solid; a tilted one crashed OpenCascade) — as one surface.
 */
export function scrapeSurface(blade: Wire, route: Wire): Shape {
  if (!pathEnds(route).length) throw new Error("Scrape: the route must be an open path (it has no ends)");
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const b = keep(new oc.BRepOffsetAPI_MakePipeShell(route.wrapped));
    b.SetMode(keep(new oc.gp_Ax2(keep(new oc.gp_Pnt(0, 0, 0)), keep(new oc.gp_Dir(0, 0, 1)))));
    b.Add(blade.wrapped, false, false);
    b.Build(keep(new oc.Message_ProgressRange()));
    if (!b.IsDone()) throw new Error("Scrape: the blade could not be slid along the route");
    return cast(b.Shape()) as Shape;
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/** An open path with a straight line `d` mm long added at each end, the way it heads out (Scrape: a route / blade ending just short of the solid's side); closed, or a curve the sketch can't hold: as it is. */
export function extendStraight(path: Wire, d: number): Wire {
  const ends = extendEnds(path);
  if (!ends) return path;
  const segs = sketchOfShape(path, "Path").opens[0];
  const out = (e: { point: V3; out: V3 }): V3 => add3(e.point, e.out.map((x) => x * d) as V3);
  return sketchPath([{ kind: "line", a: out(ends[0]), b: ends[0].point }, ...segs, { kind: "line", a: ends[1].point, b: out(ends[1]) }]);
}

/** `shape` split by Scrape's surface: its pieces, largest first (one: the surface doesn't cut right through it). */
/**
 * A Splitter's piece without the parts of a tool that end inside it: kept in it as INTERNAL faces, fins on its edges
 * (each such edge on 3 faces — valid to OpenCascade, but not a closed surface: porch901's Scrape left 5, its mesh open,
 * Fillet as a mesh refused). As it was if it has none.
 */
function withoutInternalFaces(s: Solid): Solid {
  const O = oc.TopAbs_Orientation;
  const inner = (x: { Orientation(): unknown }) => x.Orientation() === O.TopAbs_INTERNAL || x.Orientation() === O.TopAbs_EXTERNAL;
  if (![...iterTopo(s.wrapped, "face")].some((f) => inner(f as never))) return s;
  const b = new oc.TopoDS_Builder(), solid = new oc.TopoDS_Solid();
  b.MakeSolid(solid);
  for (const sh of iterTopo(s.wrapped, "shell")) {
    const shell = new oc.TopoDS_Shell();
    b.MakeShell(shell);
    let n = 0;
    for (const f of iterTopo(sh as never, "face")) if (!inner(f as never)) b.Add(shell, f as never), n++;
    if (n) b.Add(solid, shell);
    shell.delete();
  }
  b.delete();
  const out = cast(solid) as Solid;
  solid.delete();
  return out;
}

export function scrapeSplit(shape: Solid, surface: Shape): Solid[] {
  const [lo, hi] = shape.boundingBox.bounds, [slo, shi] = surface.boundingBox.bounds;
  if ([0, 1, 2].some((i) => shi[i] < lo[i] || slo[i] > hi[i])) return [shape];
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const split = keep(new oc.BRepAlgoAPI_Splitter());
    const args = keep(new oc.NCollection_List_TopoDS_Shape()), tools = keep(new oc.NCollection_List_TopoDS_Shape());
    args.Append(shape.wrapped);
    tools.Append(surface.wrapped);
    split.SetArguments(args);
    split.SetTools(tools);
    split.SetNonDestructive(true);
    split.Build(keep(new oc.Message_ProgressRange()));
    if (split.HasErrors()) throw new Error("Scrape: the geometry kernel could not cut the solid");
    const pieces = [...iterTopo(split.Shape(), "solid")].map((x) => withoutInternalFaces(cast(x) as Solid)).map((p) => ({ p, v: solidVolume(p), ok: isValidShape(p) }));
    // (a broken crumb — a blade's small wiggle against a face: under 0.1 % of the solid — dropped, not the whole cut:
    // the traced outline of a car seen from above, a mirror's bump in it, failed every time)
    const total = pieces.reduce((t, x) => t + Math.abs(x.v), 0);
    const kept = pieces.filter((x) => x.ok || Math.abs(x.v) > total * 1e-3);
    if (kept.some((x) => !x.ok)) throw new Error(`Scrape: the cut is not a valid solid (pieces: ${kept.map((x) => `${Math.round(x.v)} mm³${x.ok ? "" : " broken"}`).join(", ")})`);
    return kept.sort((x, y) => y.v - x.v).map(({ p }) => p);
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/**
 * Loops swept straight from a to b, turning evenly by twistDeg about the line (a helix round it steers the
 * profile, as a twisted extrusion) and growing / shrinking evenly to endScale — exact, one surface per edge.
 */
function twistedSweep(outer: Wire, holes: Wire[], a: V3, b: V3, twistDeg: number, endScale: number): Solid {
  const d = sub3(b, a), len = Math.hypot(...d);
  const sweep = (w: Wire) => {
    const spine = assembleWire([makeLine(a, b)]);
    const aux = Math.abs(twistDeg) > 1e-9 ? makeHelix((360 / twistDeg) * len, len, 1, a, d) : undefined;
    let law: unknown = null;
    if (Math.abs(endScale - 1) > 1e-9) {
      const lin = new oc.Law_Linear();
      lin.Set(0, 1, len, endScale);
      law = lin.Trim(0, len, 1e-6);
    }
    return genericSweep(w, spine, { auxiliarySpine: aux, law: law as never }) as Solid;
  };
  let solid = sweep(outer);
  if (holes.length) solid = boolean("cut", solid, holes.map(sweep));
  if (!isValidShape(solid) || solidVolume(solid) <= 1e-9) throw new Error("Sweep: the twisted result is not a valid solid");
  return solid;
}

/** A straight path from `a` to `b` (e.g. a guide line to sweep along). */
/** Points along a closed outline in its own order and direction (its start first), its middle and which way round it runs. */
function outlineSamples(w: Wire, n = 96): { pts: V3[]; centre: V3; normal: V3 } {
  const cc = new oc.BRepAdaptor_CompCurve(w.wrapped, true), pts: V3[] = [];
  try {
    const u0 = cc.FirstParameter(), u1 = cc.LastParameter();
    for (let i = 0; i < n; i++) {
      const p = cc.Value(u0 + ((u1 - u0) * i) / n);
      pts.push([p.X(), p.Y(), p.Z()]);
      p.delete();
    }
  } finally {
    cc.delete();
  }
  const centre = [0, 1, 2].map((k) => pts.reduce((a, p) => a + p[k], 0) / n) as V3;
  // (Newell: the outline's area vector — its direction says which way round it runs)
  const nv: V3 = [0, 0, 0];
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % n];
    nv[0] += (p[1] - q[1]) * (p[2] + q[2]);
    nv[1] += (p[2] - q[2]) * (p[0] + q[0]);
    nv[2] += (p[0] - q[0]) * (p[1] + q[1]);
  });
  return { pts, centre, normal: norm3(nv) };
}

/**
 * The outlines made ready to loft without a twist: each running the same way round as the one with the most edges
 * (the reference), and a one-curve outline (a circle, an ellipse, a closed curve) starting where its direction from
 * its middle is the reference's start's — the loft joins start to start (a circle's seam on its +X side against a
 * slot's corner: the sides folded over). An outline of several edges keeps its start.
 */
function alignedOutlines(wires: Wire[]): Wire[] {
  const ref = wires.reduce((a, w) => (w.edges.length > a.edges.length ? w : a), wires[0]);
  const R = outlineSamples(ref);
  const dirIn = (v: V3, n: V3) => { const d = sub3(v, [n[0] * dot3(v, n), n[1] * dot3(v, n), n[2] * dot3(v, n)]); return norm3(d); };
  const refDir = dirIn(sub3(R.pts[0], R.centre), R.normal);
  return wires.map((w) => {
    if (w === ref) return w;
    let S = outlineSamples(w);
    let out = w;
    if (dot3(S.normal, R.normal) < 0) {
      out = cast(w.wrapped.Reversed()) as Wire;
      S = outlineSamples(out);
    }
    // (directions measured in its own plane — a tilted outline: the reference's start direction laid onto it)
    const xS = dirIn(refDir, S.normal);
    const angleOf = (q: V3) => { const d = dirIn(sub3(q, S.centre), S.normal), y = cross3(S.normal, xS); return Math.atan2(dot3(d, y), dot3(d, xS)); };
    if (out.edges.length > 1) {
      // Several edges (a slot, a rectangle): it starts at its corner facing the reference's start — two slots drawn
      // apart start at different corners: the part between them came out twisted
      const chain = chainEdges(out.edges), pt = (p: { toTuple(): number[] }) => p.toTuple() as V3;
      const corners = chain.map((e) => pt(e.startPoint)).concat(chain.map((e) => pt(e.endPoint)));
      const start = corners.reduce((best, p) => (Math.abs(angleOf(p)) < Math.abs(angleOf(best)) ? p : best), corners[0]);
      const at = (e: Edge, p: V3) => Math.hypot(...sub3(pt(e.startPoint), p)) < 1e-6 ? "start" : Math.hypot(...sub3(pt(e.endPoint), p)) < 1e-6 ? "end" : null;
      const k = chain.findIndex((e) => at(e, start) !== null && at(chain[(chain.indexOf(e) + chain.length - 1) % chain.length], start) !== null);
      if (k < 0) return out;
      const first = at(chain[k], start) === "start" ? chain[k] : (cast(chain[k].wrapped.Reversed()) as Edge);
      let seated = assembleWire([first, ...chain.slice(k + 1), ...chain.slice(0, k)]);
      if (dot3(outlineSamples(seated).normal, R.normal) < 0) seated = cast(seated.wrapped.Reversed()) as Wire; // (closed: still starts there)
      return seated;
    }
    // Cut where it faces the reference's corners (seen from each one's middle), starting at its start's: as many edges,
    // each meeting its own one — a circle under a slot: the front arc under the front side, an end arc under each end
    const angle = (v: V3, n: V3, x: V3) => { const d = dirIn(v, n), y = cross3(n, x); return Math.atan2(dot3(d, y), dot3(d, x)); };
    const turn = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    // (the same corner once — matched by distance: by its digits, a circle's start and end, -1e-15 and 0, came out as
    // two corners and the circle cut in two, one piece of no length: "command not done", every loft of circles facing Y / Z)
    const ends = ref.edges.flatMap((e) => [e.startPoint.toTuple() as V3, e.endPoint.toTuple() as V3]);
    const corners = ends.filter((p, i) => ends.findIndex((q) => Math.hypot(...sub3(p, q)) < 1e-6) === i)
      .map((p) => turn(angle(sub3(p, R.centre), R.normal, refDir))).sort((x, y) => x - y);
    const facing = (a: number) => S.pts.reduce((best, p) => {
      const d = (q: V3) => Math.abs(Math.atan2(Math.sin(angleOf(q) - a), Math.cos(angleOf(q) - a)));
      return d(p) < d(best) ? p : best;
    }, S.pts[0]);
    const targets = corners.map(facing);
    const e = out.edges[0], reversed = e.wrapped.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
    const c = oc.BRep_Tool.Curve(e.wrapped, 0, 0), curve = c.returnValue, u0 = c.First as number, u1 = c.Last as number;
    const paramAt = (q: V3) => {
      let u = u0, best = Infinity;
      for (let i = 0; i <= 1440; i++) {
        const t = u0 + ((u1 - u0) * i) / 1440, p = curve.Value(t), d = Math.hypot(p.X() - q[0], p.Y() - q[1], p.Z() - q[2]);
        p.delete();
        if (d < best) [best, u] = [d, t];
      }
      return best < 1e-2 * Math.max(1, measureLength(e)) ? u : NaN;
    };
    const us = targets.map(paramAt);
    if (us.some((u) => !Number.isFinite(u))) return out;
    // (along the curve's own parameter: in the outline's direction unless its edge is reversed)
    const order = us.map((u, i) => ({ u, i })).sort((x, y) => x.u - y.u);
    const period = u1 - u0;
    // (two corners facing the same point of it: a piece of no length, which OpenCascade refuses — left as it is)
    if (order.some(({ u }, k) => k > 0 && u - order[k - 1].u < 1e-9 * Math.max(1, period))) return out;
    const piece = (a: number, b: number) => { const mk = new oc.BRepBuilderAPI_MakeEdge(curve as never, a as never, b as never); try { return cast(mk.Edge()) as Edge; } finally { mk.delete(); } };
    if (!curve.IsPeriodic()) return out; // (a closed curve that isn't periodic: left to OpenCascade)
    const edges = order.map(({ u }, k) => piece(u, k + 1 < order.length ? order[k + 1].u : order[0].u + period));
    // Start at the piece beginning where the reference starts (its first corner, angle 0) — in the outline's direction
    const startIdx = order.findIndex(({ i }) => i === 0);
    // (closed: it ends where it starts — reversed afterwards, it still starts there)
    const seated = assembleWire([...edges.slice(startIdx), ...edges.slice(0, startIdx)]);
    return reversed ? (cast(seated.wrapped.Reversed()) as Wire) : seated;
  });
}

/**
 * Loft: the solid through closed outlines (paths, or flat faces' outer outlines), in that order — e.g. a circle to a
 * slot above it. `smooth`: one smooth surface through them all (with 3 or more); else straight between each two.
 */
export function loftOutlines(outlines: (Wire | Face)[], smooth = false): Solid {
  const shape = loftThrough(outlines, smooth, true);
  const solids = [...iterTopo(shape.wrapped, "solid")];
  if (solids.length !== 1) throw new Error("Loft: OpenCascade couldn't make one solid through these outlines");
  let solid = cast(solids[0]) as Solid;
  // (the outlines' direction decides which way the faces point: inside out — a negative volume — turned round)
  if (solidVolume(solid) < 0) solid = cast(solid.wrapped.Reversed()) as Solid;
  if (!isValidShape(solid) || !(solidVolume(solid) > 0)) throw new Error("Loft: the result came out broken (outlines crossing each other, or twisted?)");
  return solid;
}

/**
 * Loft through open paths: a face — the surface running from one path to the next (a panel's skin between two curves,
 * to Thicken or cut with). The paths lined up to run the same way (the next flipped if it starts nearer the last one's
 * end: else a bow-tie); a path of several pieces made one smooth curve through its points first, so it comes back one
 * face (a face object is one face). Two paths: straight between them; more: straight between each two, or (`smooth`)
 * one smooth surface through all.
 */
export function loftFace(paths: Wire[], smooth = false): Face {
  if (paths.length < 2) throw new Error("Loft: pick two or more paths (open lines) — or closed outlines for a solid");
  if (paths.some((w) => w.isClosed)) throw new Error("Loft: all open paths (a face) or all closed outlines (a solid) — not both");
  /** The path's points in order along it (each piece walked the way the chain runs) — about `per` of them. */
  const pointsOf = (w: Wire, per = 60): V3[] => {
    const edges = w.edges.length > 1 ? chainEdges(w.edges) : w.edges;
    const total = edges.reduce((n, e) => n + e.length, 0) || 1, out: V3[] = [];
    let last: V3 | null = null;
    for (const e of edges) {
      const a = e.startPoint.toTuple() as V3, b = e.endPoint.toTuple() as V3;
      const flip = last !== null && dist3(last, b) < dist3(last, a);
      const n = Math.max(4, Math.round((per * e.length) / total));
      for (let k = out.length ? 1 : 0; k <= n; k++) out.push(e.pointAt(flip ? 1 - k / n : k / n).toTuple() as V3);
      last = out[out.length - 1];
    }
    return out;
  };
  // The one curve through a path's points, checked: fitted to 1e-3 through ~60 points, a path of arcs (81 mm) came back
  // a 271 mm curve swinging between the points — its face meshed to 1.1 M triangles in 90 s, the window frozen. Longer
  // than the path by over 1%: fitted again looser (1e-2: fewer poles, a light face), then through 4x the points.
  const fitted = (w: Wire, pts: V3[], flipped: boolean, tolerance: number): Edge => {
    const length = w.edges.reduce((n, e) => n + e.length, 0);
    let last: Edge | null = null;
    for (const [per, tol] of [[0, tolerance], [0, tolerance * 10], [240, tolerance], [240, tolerance * 10]]) {
      const p = per ? (flipped ? pointsOf(w, per).reverse() : pointsOf(w, per)) : pts;
      const c = makeBSplineApproximation(p, { tolerance: tol, degMin: 3, degMax: 3 });
      if (c.length <= length * 1.01 + 1e-6) return c;
      last = c;
    }
    return last!;
  };
  // One curve each (a single piece kept exact), all running the same way
  let prev: V3[] | null = null;
  const wires = paths.map((w) => {
    let pts = pointsOf(w);
    const flipped = !!prev && dist3(pts[0], prev[prev.length - 1]) + dist3(pts[pts.length - 1], prev[0]) < dist3(pts[0], prev[0]) + dist3(pts[pts.length - 1], prev[prev.length - 1]);
    if (flipped) pts = pts.reverse();
    prev = pts;
    if (w.edges.length === 1 && !flipped) return w;
    return assembleWire([fitted(w, pts, flipped, w.edges.length === 1 ? 1e-4 : 1e-3)]);
  });
  const builder = new oc.BRepOffsetAPI_ThruSections(false, !smooth, 1e-6);
  let shape: AnyShape;
  try {
    for (const w of wires) builder.AddWire(w.wrapped);
    builder.Build(new oc.Message_ProgressRange());
    if (!builder.IsDone()) throw new Error("Loft: OpenCascade couldn't loft through these paths (crossing, or one folding back?)");
    shape = cast(builder.Shape());
  } finally {
    builder.delete();
  }
  const faces = [...iterTopo(shape.wrapped, "face")].map((f) => cast(f) as Face);
  if (faces.length !== 1) throw new Error(`Loft: the paths gave ${faces.length} faces, not one — draw each path as one curve (or select fewer)`);
  if (!isValidShape(faces[0])) throw new Error("Loft: the face came out broken (the paths crossing each other?)");
  return faces[0];
}
const dist3 = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The loft through the outlines (lined up: alignedOutlines) — a solid, or (`solid` false) just its sides. */
function loftThrough(outlines: (Wire | Face)[], smooth: boolean, solid: boolean): Shape3D {
  if (outlines.length < 2) throw new Error("Loft: pick two or more closed outlines (paths or flat faces)");
  const wires = outlines.map((o) => (o instanceof Face ? o.clone().outerWire() : o));
  if (wires.some((w) => !w.isClosed)) throw new Error("Loft: every outline must be closed (a path that ends where it starts, or a flat face)");
  const make = (ws: Wire[]): Shape3D => {
    const builder = new oc.BRepOffsetAPI_ThruSections(solid, !smooth, 1e-6);
    try {
      builder.CheckCompatibility(true); // (on matching edges, see alignedOutlines: off, a circle to a slot came out wrong)
      for (const w of ws) builder.AddWire(w.wrapped);
      builder.Build(new oc.Message_ProgressRange());
      return cast(builder.Shape()) as Shape3D;
    } finally {
      builder.delete();
    }
  };
  const good = (s: Shape3D) => !solid || ([...iterTopo(s.wrapped, "solid")].length === 1 && isValidShape(s));
  const aligned = alignedOutlines(wires);
  // (what the first try gave — a broken shape or the error — if no other does better)
  let broken: Shape3D | null = null, error: unknown = null;
  try {
    const s = make(aligned);
    if (good(s)) return s;
    broken = s;
  } catch (e) {
    error = e;
  }
  // Refused (or broken) at the corners alignedOutlines picked: each outline of several edges started at its other
  // corners in turn, the nearest first — a cone's section (5 edges) turned 10° to a rounded pentagon (10): it picked a
  // corner OpenCascade's loft refused ("command not done"), started 2 edges on it lofted as before the turn
  for (const [i, w] of aligned.entries()) {
    const chain = w.edges.length > 1 ? chainEdges(w.edges) : [];
    const n = chain.length;
    for (let j = 1; j < n; j++) {
      const k = j % 2 ? (j + 1) / 2 : n - j / 2;
      try {
        const ws = [...aligned];
        ws[i] = assembleWire([...chain.slice(k), ...chain.slice(0, k)]);
        const s = make(ws);
        if (good(s)) return s;
      } catch {
        // (not from this corner either)
      }
    }
  }
  if (broken) return broken; // (loftOutlines says it's broken)
  throw error;
}

/**
 * Loft as a pipe: the outlines each shrunk by `wall` (a flat 2D offset — exact, a sharp corner stays sharp), lofted the
 * same way, and that taken out of the loft — open at both ends, the outside where the outlines are; on a sloping part
 * the wall's a little thinner (measured across, not square to the slope). `wall` 0: the solid loft. (Thickening the
 * loft's sides instead — OpenCascade's simple offset — makes garbage at a corner's crease: a circle to a rectangle.)
 * `smooth`: one smooth surface through them all (see loftOutlines), the inside too.
 */
/**
 * Bulge of a loft between two outlines: a third outline in the middle — the straight loft's own section halfway along,
 * scaled by 1 + `bulge` / 100 about its middle (−: pinched in) — for a smooth loft through the three. Else as given.
 */
function bulgedOutlines(outlines: (Wire | Face)[], bulge: number): (Wire | Face)[] {
  if (outlines.length !== 2 || !bulge) return outlines;
  if (!(Math.abs(bulge) <= 50)) throw new Error("Loft: the bulge goes from −50 to 50 %");
  const wire = (o: Wire | Face) => (o instanceof Face ? o.clone().outerWire() : o);
  const a = outlineSamples(wire(outlines[0])).centre, b = outlineSamples(wire(outlines[1])).centre;
  const mid: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], n = norm3(sub3(b, a));
  const failed = "Loft: couldn't bulge these outlines (the middle between them couldn't be found) — try Bulge 0";
  try {
    const { above } = splitByPlane(loftOutlines(outlines), mid, n);
    // (the cut's cap: the flat face on the plane)
    const cap = above?.faces.find((f) => f.geomType === "PLANE" && Math.abs(dot3(sub3(f.center.toTuple() as V3, mid), n)) < 1e-6 && Math.abs(dot3(norm3(f.normalAt().toTuple() as V3), n)) > 1 - 1e-6);
    if (!cap) throw new Error(failed);
    const c = outlineSamples(cap.clone().outerWire()).centre, k = 1 + bulge / 100;
    return [outlines[0], scaleShape(cap, [k, k, k], c), outlines[1]];
  } catch (e) {
    // (OpenCascade's own exception — "BRep_API: command not done" — says nothing useful; a Loft error of its own stands)
    throw e instanceof Error && e.message.startsWith("Loft:") ? e : new Error(failed);
  }
}

export function loftPipe(outlines: (Wire | Face)[], wall: number, smooth = false, bulge = 0): Solid {
  if (!bulge || outlines.length !== 2) return loftPipeOnce(outlines, wall, smooth, 0);
  // (bulged: the same solid either way round — OpenCascade's smooth loft through the middle outline failed one way only
  // (~/loft.yddd: Face 1 picked first), so the other way too)
  try {
    return loftPipeOnce(outlines, wall, true, bulge);
  } catch (e) {
    try {
      return loftPipeOnce([outlines[1], outlines[0]], wall, true, bulge);
    } catch {
      throw e;
    }
  }
}

function loftPipeOnce(outlines: (Wire | Face)[], wall: number, smooth: boolean, bulge: number): Solid {
  // (bulged: smooth through the middle outline too — inside, the ends shrunk by the wall and bulged the same way: the
  // middle section's B-spline edges won't offset, so the wall there is about wall × (1 + bulge / 100))
  const bulged = !!bulge && outlines.length === 2;
  if (bulged) smooth = true;
  if (!(wall > 0)) {
    if (!bulged) return loftOutlines(outlines, smooth);
    const three = bulgedOutlines(outlines, bulge);
    try {
      return loftOutlines(three, true);
    } catch (e) {
      throw e instanceof Error ? e : new Error("Loft: OpenCascade couldn't loft smoothly through the bulge — try less bulge, or 0");
    }
  }
  // (outerWire uses up its face: copies' — see loftThrough)
  const inner = outlines.map((o) => {
    // (its edges made again where they are: an outline moved carries a placement, which the offset applied a second time —
    // a duplicated circle path's shrunk copy landed 34 mm off its plane; see edgeLoopFace)
    const w = o instanceof Face ? o.clone().outerWire() : o;
    const f = edgeLoopFace(w as unknown as Shape, w.edges.map((e) => e.hashCode));
    // (which way the offset goes follows the face's side — a face made from a path can be either: grown, the other way)
    const area = measureArea(f);
    let shrunk: Face | null = null;
    for (const d of [-wall, wall]) {
      try {
        const r = offsetFace(f, f.hashCode, d);
        if (measureArea(r) < area) {
          shrunk = r;
          break;
        }
      } catch {
        // (too thick for it this way)
      }
    }
    if (!shrunk) throw new Error(`Loft: a ${wall} mm wall doesn't fit inside every outline — try a thinner wall`);
    return shrunk;
  });
  // The inner loft run on a little past both ends (each end outline again, moved straight out): its ends then lie past
  // the outer loft's, not on them — lying on them, OpenCascade's cut left a slot pipe in 2 pieces, half filled
  const ext = 2 * wall + 1;
  const past = (f: Face, other: Face) => {
    const S = outlineSamples(f.clone().outerWire()), O = outlineSamples(other.clone().outerWire());
    const out: V3 = dot3(sub3(S.centre, O.centre), S.normal) > 0 ? S.normal : [-S.normal[0], -S.normal[1], -S.normal[2]];
    return translateShape(f, [out[0] * ext, out[1] * ext, out[2] * ext]) as Face;
  };
  if (bulged) {
    outlines = bulgedOutlines(outlines, bulge);
    inner.splice(0, 2, ...(bulgedOutlines(inner, bulge) as Face[]));
  }
  const n = inner.length;
  const broken = `Loft: the wall came out broken (try a thinner wall${bulged ? " or less bulge" : ""})`;
  let pieces: Solid[];
  try {
    const outer = loftOutlines(outlines, smooth), core = loftOutlines([past(inner[0], inner[1]), ...inner, past(inner[n - 1], inner[n - 2])], smooth);
    pieces = solidPieces(booleanOp("subtract", outer, [core]));
    if (pieces.length !== 1 || !isValidShape(pieces[0]) || !(solidVolume(pieces[0]) < solidVolume(outer))) throw new Error(broken);
  } catch (e) {
    // (OpenCascade's own exception — a big bulge through a thin wall — says nothing useful)
    throw e instanceof Error ? e : new Error(broken);
  }
  return pieces[0];
}


export function lineWire(a: V3, b: V3): Wire {
  return assembleWire([makeLine(a, b)]);
}

/**
 * Normal of the cut plane for a guide line a–b. The plane holds the guide and runs straight
 * across a flat face (of `shapes`) that the guide lies on (touching it, not just in its plane), so a
 * diagonal guide on a side face slices straight across. A guide on no flat face (e.g. across a
 * sphere) keeps its `stored` normal, else gives the plane through the guide and the viewing
 * direction `view`, i.e. along the line as seen on screen; without a usable view direction,
 * through the guide and the vertical. A `stored` normal also wins when it runs straight across
 * one of the faces the guide lies on (a guide along an edge between two faces keeps its choice);
 * otherwise the face does, so a guide drawn in space and moved onto a face cuts straight across it.
 * Off any flat face, a guide along X / Y / Z cuts on the nearest world plane (the camera angle it was
 * drawn at is noise: a Z guide drawn in the iso view would otherwise cut the corner off a box).
 * The normal is oriented upward (or toward +x / +y for vertical planes).
 */
export function guidePlaneNormal(shapes: Shape[], a: V3, b: V3, view?: V3, stored?: V3): V3 {
  const dir = sub3(b, a);
  if (Math.hypot(...dir) < 1e-9) throw new Error("Cut: the guide line has no length");
  const u = norm3(dir);
  const mid: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const planeNormal = (across: V3): V3 => {
    // Drop float noise (e.g. from the camera direction) so square-on cuts are exactly level / upright.
    const normal = norm3(norm3(cross3(u, across)).map((k) => (Math.abs(k) < 1e-9 ? 0 : k)) as V3);
    const up = Math.abs(normal[2]) > 1e-9 ? normal[2] : Math.abs(normal[0]) > 1e-9 ? normal[0] : normal[1];
    return up < 0 ? [-normal[0], -normal[1], -normal[2]] : normal;
  };
  // Flat faces the guide lies on, nearest first.
  const onFaces: { n: V3; d: number }[] = [];
  for (const shape of shapes) {
    // (its size for the tolerance: the quick box round its control points — the exact one takes ~2 s on a thread)
    const [lo, hi] = roughBounds(shape);
    const tol = 1e-6 * Math.max(1, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
    for (const f of shape.faces) {
      if (f.geomType !== "PLANE") continue;
      const n = norm3(f.normalAt().toTuple() as V3);
      const c = f.center.toTuple() as V3;
      if (Math.abs(dot3(sub3(a, c), n)) > tol || Math.abs(dot3(sub3(b, c), n)) > tol) continue;
      // (along it — not just square-on: a guide moved by the gizmo picks up float noise, ~2e-8 off parallel)
      if (Math.abs(dot3(n, u)) > 1e-6) continue;
      // On the face itself, not just in its plane (another solid's face far away can share the plane).
      const d = Math.min(...[a, mid, b].map((p) => measureDistanceBetween(f, makeVertex(p))));
      if (d > tol * 100) continue;
      onFaces.push({ n: planeNormal(n), d });
    }
  }
  onFaces.sort((x, y) => x.d - y.d);
  if (stored && onFaces.length) {
    const s = norm3(stored);
    if (onFaces.some(({ n }) => Math.abs(dot3(n, s)) > 1 - 1e-6)) return s;
  }
  if (onFaces.length) return onFaces[0].n;
  const v = view && norm3(view);
  const n = stored ? norm3(stored) : planeNormal(v && Math.abs(dot3(v, u)) < 0.999 ? v : Math.abs(u[2]) > 0.999 ? [1, 0, 0] : [0, 0, 1]);
  const axis = u.findIndex((k) => Math.abs(k) > 1 - 1e-9);
  if (axis < 0) return n;
  // The larger of the normal's two components across the guide picks the world plane.
  const [i, j] = [0, 1, 2].filter((k) => k !== axis);
  const snapped: V3 = [0, 0, 0];
  snapped[Math.abs(n[i]) >= Math.abs(n[j]) ? i : j] = 1;
  return planeNormal(cross3(snapped, u));
}

/** Split a solid by a plane: the part on the `normal` side (above) and the rest (below); null = empty. */
/**
 * A flat face (a drawn rectangle, circle...) cut where a plane crosses it — e.g. the plane through
 * a guide line — into separate faces, largest first. Throws if the plane doesn't cross it.
 */
export function cutFaceByPlane(face: Face, point: V3, normal: V3): Face[] {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const pts = face.edges.flatMap((e) => [0, 0.5, 1].map((t) => e.pointAt(t).toTuple() as V3));
    const R = 2 * Math.max(...pts.map((p) => Math.hypot(...sub3(p, point)))) + 10;
    const pln = keep(new oc.gp_Pln(keep(new oc.gp_Pnt(...point)), keep(new oc.gp_Dir(...norm3(normal)))));
    const sheet = keep(new oc.BRepBuilderAPI_MakeFace(pln, -R, R, -R, R)).Face();
    const split = keep(new oc.BRepAlgoAPI_Splitter());
    const args = keep(new oc.NCollection_List_TopoDS_Shape()), tools = keep(new oc.NCollection_List_TopoDS_Shape());
    args.Append(face.wrapped);
    tools.Append(sheet);
    split.SetArguments(args);
    split.SetTools(tools);
    split.SetNonDestructive(true);
    split.SetFuzzyValue(BOOLEAN_FUZZ);
    split.Build(keep(new oc.Message_ProgressRange()));
    if (split.HasErrors()) throw new Error("Cut: the geometry kernel could not cut the face");
    const pieces = [...iterTopo(split.Shape(), "face")].map((f) => cast(f) as Face);
    if (pieces.length < 2) throw new Error("Cut: the guide's cut plane does not cross the face");
    return pieces.map((f) => ({ f, a: measureArea(f) })).sort((x, y) => y.a - x.a).map(({ f }) => f);
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/**
 * Split faces of a solid where a plane crosses them (e.g. the plane through a guide line), the
 * solid staying one piece: each face is intersected with the plane and the solid split along those
 * section edges. Works on curved faces too. Returns the solid and the ids of the faces' pieces.
 */
export function splitFacesByPlane(shape: Solid, faceIds: number[], point: V3, normal: V3): { shape: Solid; faces: number[] } {
  const faces = faceIds.map((id) => findFace(shape, id));
  if (faces.some((f) => !f)) throw new Error("face not found");
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    // A plane face big enough to cross the whole solid.
    const pts = shape.edges.flatMap((e) => [0, 0.5, 1].map((t) => e.pointAt(t).toTuple() as V3));
    const R = 2 * Math.max(...pts.map((p) => Math.hypot(...sub3(p, point)))) + 10;
    const pln = keep(new oc.gp_Pln(keep(new oc.gp_Pnt(...point)), keep(new oc.gp_Dir(...norm3(normal)))));
    const sheet = keep(new oc.BRepBuilderAPI_MakeFace(pln, -R, R, -R, R)).Face();
    const cuts = keep(new oc.NCollection_List_TopoDS_Shape());
    let count = 0;
    for (const f of faces as Face[]) {
      const sec = keep(new oc.BRepAlgoAPI_Section(f.wrapped, sheet, false));
      sec.Approximation(true);
      sec.ComputePCurveOn1(true);
      sec.Build(keep(new oc.Message_ProgressRange()));
      if (!sec.IsDone()) continue;
      for (const e of iterTopo(sec.Shape(), "edge")) {
        cuts.Append(e);
        count++;
      }
    }
    if (!count) throw new Error("Split face: the guide's plane does not cross the selected face(s)");
    const split = keep(new oc.BRepAlgoAPI_Splitter());
    const args = keep(new oc.NCollection_List_TopoDS_Shape());
    args.Append(shape.wrapped);
    split.SetArguments(args);
    split.SetTools(cuts);
    split.SetNonDestructive(true);
    split.SetFuzzyValue(BOOLEAN_FUZZ);
    split.Build(keep(new oc.Message_ProgressRange()));
    if (split.HasErrors()) throw new Error("Split face: the geometry kernel could not split the face(s)");
    const solids = [...iterTopo(split.Shape(), "solid")].map((x) => cast(x) as Solid);
    if (solids.length !== 1) throw new Error("Split face: the geometry kernel could not split the face(s)");
    const out = solids[0];
    if (!isValidShape(out)) throw new Error("Split face: the result is not a valid solid");
    if (out.faces.length <= shape.faces.length) throw new Error("Split face: the guide's plane only touches the selected face(s) — nothing to split");
    // The pieces of the split faces: new faces, except neighbours that only gained a corner point
    // (same kind, area and centre as an untouched original face).
    const sig = (f: Face) => ({ type: f.geomType, area: measureArea(f), c: f.center.toTuple() as V3 });
    const others = shape.faces.filter((g) => !(faces as Face[]).some((f) => f.isSame(g))).map(sig);
    const pieces = out.faces.filter((f) => {
      if (shape.faces.some((g) => g.isSame(f))) return false;
      const a = sig(f);
      return !others.some((o) => o.type === a.type && Math.abs(o.area - a.area) < 1e-6 * Math.max(1, o.area) && Math.hypot(...sub3(o.c, a.c)) < 1e-6 * R);
    });
    return { shape: out, faces: pieces.map((f) => f.hashCode) };
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/** The whole sphere `shape` (centre `c`) made again with its axis along `axis` — its poles there, its seam at their side. */
function sphereAlong(shape: Solid, c: V3, axis: V3): Solid {
  const ad = new oc.BRepAdaptor_Surface(shape.faces[0].wrapped, true);
  let r: number;
  try {
    const sph = ad.Sphere();
    r = sph.Radius();
    sph.delete();
  } finally {
    ad.delete();
  }
  const n = norm3(axis), turn = cross3([0, 0, 1], n), s = Math.hypot(...turn);
  const ball = makeSphereAt(c, r);
  return s < 1e-12 ? ball : rotateShape(ball, (Math.atan2(s, n[2]) * 180) / Math.PI, c, turn);
}

export function splitByPlane(shape: Solid, point: V3, normal: V3): { above: Solid | null; below: Solid | null } {
  // A whole sphere: cut made again with its axis along the plane's normal (the same sphere) — through its poles (an
  // upright plane through its centre: a guide off the side of a box the sphere was snapped to) it came back as one
  // broken piece, nothing on the other side. Made so, the plane is square to its axis, never through a pole, and each
  // piece is a dome as the Sphere tool's cut flat: its pole on top, its seam down to the rim. (Turned 41° about a
  // slanted axis before, the pieces' poles and seams lay at odd places: a dome with a spout joined on couldn't be shelled.)
  const sc = sphereCenter(shape);
  if (sc) shape = sphereAlong(shape, sc, normal);
  // One split by the plane, its pieces sorted by side (half the work of the two booleans below:
  // 17 sweeps cut at once took ~2 s); the booleans if the split fails.
  const fast = splitByPlaneOnce(shape, point, normal);
  if (fast) return fast;
  // A plane a hair off a revolve's axis (1.3e-7 mm: just over the tolerance) comes back uncut and invalid;
  // 0.001 mm to either side it splits cleanly (cutting a revolve through the world axis it was turned about).
  const n = norm3(normal);
  for (const d of [1e-3, -1e-3]) {
    const nudged = splitByPlaneOnce(shape, [point[0] + d * n[0], point[1] + d * n[1], point[2] + d * n[2]], normal);
    if (nudged) return nudged;
  }
  const [lo, hi] = shape.boundingBox.bounds;
  const c: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const R = 2 * (Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) + Math.hypot(...sub3(c, point))) + 10;
  const z = norm3(normal);
  const x = norm3(cross3(Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], z));
  const half = makeBox({ origin: point, x, y: cross3(z, x), z }, point, 2 * R, 2 * R, R);
  // (one solid: that solid, not the boolean's compound round it — some operations, e.g. shell, need a solid)
  const part = (s: Shape3D) => {
    const solids = [...iterTopo(s.wrapped, "solid")];
    return solids.length === 1 ? (cast(solids[0]) as Solid) : solids.length ? s : null;
  };
  return { above: part(boolean("common", shape, half)), below: part(boolean("cut", shape, half)) };
}

/** splitByPlane in one Splitter pass; null if the kernel fails (or a piece straddles the plane). */
function splitByPlaneOnce(shape: Solid, point: V3, normal: V3): { above: Solid | null; below: Solid | null } | null {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const [lo, hi] = shape.boundingBox.bounds;
    const c: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const R = 2 * (Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) + Math.hypot(...sub3(c, point))) + 10;
    const n = norm3(normal);
    const pln = keep(new oc.gp_Pln(keep(new oc.gp_Pnt(...point)), keep(new oc.gp_Dir(...n))));
    const sheet = keep(new oc.BRepBuilderAPI_MakeFace(pln, -R, R, -R, R)).Face();
    const split = keep(new oc.BRepAlgoAPI_Splitter());
    const args = keep(new oc.NCollection_List_TopoDS_Shape()), tools = keep(new oc.NCollection_List_TopoDS_Shape());
    args.Append(shape.wrapped);
    tools.Append(sheet);
    split.SetArguments(args);
    split.SetTools(tools);
    split.SetNonDestructive(true);
    split.SetFuzzyValue(BOOLEAN_FUZZ);
    split.Build(keep(new oc.Message_ProgressRange()));
    if (split.HasErrors()) return null;
    // Which side a piece is on: its edge point farthest from the plane (each piece lies on one side;
    // edge middles too — a half cylinder's corners all lie on the plane).
    const tol = 1e-7 * R;
    const above: Solid[] = [], below: Solid[] = [];
    for (const x of iterTopo(split.Shape(), "solid")) {
      const p = withoutInternalFaces(cast(x) as Solid);
      const ds = p.edges.flatMap((e) => [0, 0.5, 1].map((t) => dot3(sub3(e.pointAt(t).toTuple() as V3, point), n)));
      const top = Math.max(...ds), bottom = Math.min(...ds);
      if (top > tol && bottom < -tol) return null;
      if (top > tol) above.push(p);
      else if (bottom < -tol) below.push(p);
      else return null;
    }
    // All of it there: a plane right along a solid's seam (a sphere scaled unevenly — cut in half there, stretched and
    // fused again — cut through that middle) gave one half back and lost the other, which read as the plane missing it
    const whole = solidVolume(shape), got = [...above, ...below].reduce((v, p) => v + solidVolume(p), 0);
    // (1 %: a piece missing is half or so; measured volumes of a fused solid's pieces can add up 0.015 % over it)
    if (Math.abs(got - whole) > 0.01 * Math.max(1, Math.abs(whole))) return null;
    const one = (ps: Solid[]) => (ps.length === 1 ? ps[0] : ps.length ? (makeCompound(ps) as unknown as Solid) : null);
    return { above: one(above), below: one(below) };
  } catch {
    return null;
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/** The separate solids a shape is made of (a union of solids that don't touch has more than one). */
export function solidPieces(shape: Shape): Solid[] {
  return [...iterTopo(shape.wrapped, "solid")].map((s) => cast(s) as Solid);
}

/** Volume of a solid (mm³). */
export function solidVolume(shape: Solid): number {
  return measureVolume(shape);
}

/** True if two shapes touch or overlap (no gap between them). */
export function shapesTouch(a: Shape, b: Shape): boolean {
  return measureDistanceBetween(a, b) < BOOLEAN_FUZZ;
}

/**
 * Union / Subtract / Intersect of flat face objects on one plane (2D): the faces of the result, facing the way the
 * target's first face does (a union of faces apart: several). Throws if a face isn't flat or not on the target's plane.
 */
export function flatFaceBoolean(op: BooleanOp, target: Shape, tools: Shape[]): Face[] {
  const first = target.faces[0];
  if (!first || first.geomType !== "PLANE") throw new Error("Subtract / Intersect of faces: flat faces only (Union of curved faces sews them into one surface)");
  const n = norm3(first.normalAt().toTuple() as V3), p0 = first.center.toTuple() as V3;
  for (const s of [target, ...tools]) {
    for (const f of s.faces) {
      const [[x0, y0, z0], [x1, y1, z1]] = f.boundingBox.bounds, tol = 1e-5 * Math.max(1, Math.hypot(x1 - x0, y1 - y0, z1 - z0));
      if (f.geomType !== "PLANE" || Math.abs(Math.abs(dot3(norm3(f.normalAt().toTuple() as V3), n)) - 1) > 1e-6 || Math.abs(dot3(sub3(f.center.toTuple() as V3, p0), n)) > tol)
        throw new Error("Booleans of faces: the faces must lie on one plane (drawn on the same face / the grid)");
    }
  }
  let r = target as unknown as Shape3D;
  if (op === "intersect") for (const t of tools) r = boolean("common", r, t as unknown as Shape3D); // (each in turn: ∩ all of them)
  else r = boolean(op === "union" ? "fuse" : "cut", r, tools as unknown as Shape3D[]);
  const faces = r.simplify().faces;
  if (!faces.length) throw new Error(op === "intersect" ? "Intersect: the faces don't overlap — nothing left" : "Subtract: nothing left of the face");
  if (faces.some((f) => !isValidShape(f))) throw new Error("Booleans of faces: the result isn't a valid face");
  return faces.map((f) => (dot3(f.normalAt().toTuple() as V3, n) < 0 ? f.flipOrientation() : f));
}

/**
 * Union of face objects with curved faces among them (flatFaceBoolean: flat ones on one plane): sewn along the edges
 * they share into one surface (a shell of all their faces — not one face: a sphere and a cone stay two faces, their
 * edge shared). Throws if they don't all join into one piece (apart, or meeting only at a point / crossing).
 */
export function sewFaces(shapes: Shape[]): Shape {
  const faces = shapes.flatMap((x) => x.faces);
  const sewing = new oc.BRepBuilderAPI_Sewing(1e-4, true, true, true, false);
  try {
    for (const f of faces) sewing.Add(f.wrapped);
    sewing.Perform(new oc.Message_ProgressRange());
    const shells = [...iterTopo(sewing.SewedShape(), "shell")];
    const shell = shells.length === 1 ? (cast(shells[0]) as Shape) : null;
    if (!shell || shell.faces.length !== faces.length) throw new Error("Union: the faces don't all meet edge to edge — only faces sharing whole edges join into one surface");
    if (!isValidShape(shell)) throw new Error("Union: the faces sewn together came out broken — nothing changed");
    return shell;
  } finally {
    sewing.delete();
  }
}

export type BooleanOp = "union" | "subtract" | "intersect";

export function booleanOp(op: BooleanOp, target: Solid, tools: Solid[]): Solid {
  const given = { target, tools };
  // A union: each solid's separate pieces joined too (a bolt of an older version: head, shank and thread only touching
  // — one argument's pieces aren't fused with each other, so the thread stayed apart and the union was refused)
  if (op === "union") {
    const all = [target, ...tools].flatMap((x) => solidPieces(x));
    if (all.length > tools.length + 1) [target, tools] = [all[0], all.slice(1)];
  }
  // Prisms made again (see below) first: made before the first try (it changes the solids) and before the copies (a
  // broken Offset ring copied, its copy made again came out failing), the others copied for it
  const prisms = [target, ...tools].map((x) => periodicPrism(x));
  // (copied by writing out and reading back: a sphere copied with deepCopy failed against the prism, read back it didn't)
  const readBack = (i: number) => deserialize(serializeShape(i ? tools[i - 1] : target)) as Solid;
  const plain = prisms.some((x) => x) ? prisms.map((x, i) => x ? null : readBack(i)) : null;
  // (a failed try changes the solids it was given — even non-destructive —, so a retry needs copies made before it)
  const spheres = [target, ...tools].some((x) => sphereCenter(x)) ? { target: deepCopy(target) as Solid, tools: tools.map((x) => deepCopy(x) as Solid) } : null;
  // Union / intersect come out the same whichever solid goes first, but OpenCascade can fail one way round and not the
  // other ("Courbes non jointives": two solids sharing round edges — a slot's plate and its rim) — copies for the swap
  const swap = (op === "union" || op === "intersect") && tools.length ? { target: deepCopy(target) as Solid, tools: tools.map((x) => deepCopy(x) as Solid) } : null;
  // Part of a sphere (a cap) in one: copies for its spheres made again — see spheresRemade
  const capped = [target, ...tools].some((x) => !sphereCenter(x) && x.faces.some((f) => f.geomType === "SPHERE")) ? [target, ...tools].map((x) => deepCopy(x) as Solid) : null;
  // (a union also has to hold every solid — see unionHoldsAll: one that dropped a solid is tried again the other ways too)
  const parts = [target, ...tools];
  // (and with every solid touching the target: one piece — two unjoined pieces mean it missed where they cross)
  let allTouch: boolean | null = null;
  // (a subtract leaving nothing: tried again below — OpenCascade can drop everything where tools meet each other end to
  // end; kept in the end if every way agrees)
  const good = (r: Solid) =>
    isValidShape(r) && (op === "subtract" ? r.faces.length > 0 : op !== "union" || (unionHoldsAll(r, parts) && (solidPieces(r).length === 1 || !(allTouch ??= tools.every((t) => shapesTouch(target, t))))));
  let first: Solid | null = null, failed: unknown = null;
  try {
    first = booleanOpOnce(op, target, tools);
    if (isValidShape(first)) {
      const again = missedOverlap(op, target, tools, first);
      if (again) return again;
      if (good(first)) return op === "union" ? withoutSlivers(target, tools, first) : first;
    }
  } catch (e) {
    failed = e;
  }
  // Broken (or failed): again with copies, which don't carry the display mesh. Two mirrored halves meeting on the mirror
  // plane failed OpenCascade's check once meshed (a sphere face and two flat ones), as did everything made of them; the
  // copies joined fine.
  try {
    const r = booleanOpOnce(op, deepCopy(target) as Solid, tools.map((x) => deepCopy(x) as Solid));
    if (good(r)) return r;
  } catch {
    // (the first try's result / error below)
  }
  // Broken (or failed) with a whole sphere: again with the spheres among the tools (else the target) turned about their
  // centres — the same solids, their seam and poles elsewhere. OpenCascade misses where two spheres cross with their
  // poles on parallel axes (r 0.66 and 0.33: the union came back as the first one alone, broken); turned, it's right.
  if (spheres) {
    try {
      const turn = (x: Solid) => {
        const c = sphereCenter(x);
        return c ? rotateShape(x, 41, c, [0.3, 0.7, 0.2]) : x;
      };
      const inTools = spheres.tools.some((x) => sphereCenter(x));
      const r = booleanOpOnce(op, inTools ? spheres.target : turn(spheres.target), inTools ? spheres.tools.map(turn) : spheres.tools);
      if (good(r)) return r;
    } catch {
      // (the first try's result / error below)
    }
  }
  // Again the other way round (the first tool as the target)
  if (swap) {
    try {
      const r = booleanOpOnce(op, swap.tools[0], [swap.target, ...swap.tools.slice(1)]);
      if (good(r)) return r;
    } catch {
      // (the first try's result / error below)
    }
  }
  // Again with the spheres of a cap made again, their poles off the edges
  if (capped) {
    try {
      const remade = capped.map((x) => spheresRemade(x));
      if (remade.some(Boolean)) {
        const [t, ...rest] = capped.map((x, i) => remade[i] ?? x);
        const r = booleanOpOnce(op, t, rest);
        if (good(r)) return r;
      }
    } catch {
      // (the first try's result / error below)
    }
  }
  // A prism with a stretched cylinder's side (one closed B-spline swept, start and end at a seam): made again with the
  // curve periodic, and the whole boolean again with it — its other ways too (a sphere turned...): nothing in it to make
  // again now, so it doesn't come back here. Where the other solid crossed the seam OpenCascade failed
  // ("Geom_RectangularTrimmedSurface::U parameters out of range": a box cut by an oval post, a sphere by an oval ring)
  // (in steps: the tool's pieces all taken away / joined / kept in common one after the other; the target's joined first)
  if (plain) {
    try {
      const [t0, ...rest] = prisms.map((x, i) => x ?? [plain[i]!]);
      const t = t0.length === 1 ? t0[0] : booleanOp("union", t0[0], t0.slice(1));
      let r: Solid;
      if (op === "intersect") {
        r = t;
        for (const pcs of rest) r = booleanOp("intersect", r, [pcs.length === 1 ? pcs[0] : booleanOp("union", pcs[0], pcs.slice(1))]);
      } else r = booleanOp(op, t, rest.flat());
      if (good(r)) return r;
    } catch {
      // (the first try's result / error below)
    }
  }
  // A subtract that came back empty or broken: again on copies at a larger fuzz — a pipe elbow's three bores (993), each
  // meeting the next end to end at the same radius, left nothing at 1e-5 and a broken solid at 1e-4 / 1e-3
  if (op === "subtract" && tools.length && (!first || !good(first)))
    for (const fuzz of [1e-4, 1e-3, 1e-2]) {
      booleanFuzz = fuzz;
      try {
        const r = booleanOpOnce(op, deepCopy(target) as Solid, tools.map((t) => deepCopy(t) as Solid));
        if (good(r)) return r;
      } catch {
        // (the next fuzz)
      } finally {
        booleanFuzz = BOOLEAN_FUZZ;
      }
    }
  // A union broken or missed every way: done on halves (see splitBoolean)
  if (op === "union" && tools.length && (!first || !good(first))) {
    const r = splitBoolean(op, target, tools);
    if (r) return r;
  }
  // (a union that dropped a solid every way: refused, rather than kept without it)
  if (first && op === "union" && isValidShape(first) && !good(first)) {
    // (an input not valid to begin with — e.g. made from an outline crossing itself: no hair's move helps)
    const i = [given.target, ...given.tools].findIndex((x) => !isValidShape(x));
    if (i >= 0)
      throw new Error(`Union: ${i === 0 ? "the target" : `tool ${i} of ${given.tools.length}`} isn't a valid solid to begin with (check shows it — e.g. made from an outline crossing itself) — nothing changed`);
    throw new Error("Union: OpenCascade left part of a solid out (they meet almost exactly, edge to edge) — nothing changed; move one a hair (e.g. 0.01 mm) and try again");
  }
  if (first) return first;
  throw failed;
}

/**
 * Paper-thin faces (under 0.001 mm wide: area over the face's box diagonal) — left by a union where two solids share a
 * face and its edges lie a hair further apart than the fuzz. ~/test22.yddd: a half dome (cut at y = 0) and a Scrape tail
 * whose blade was the dome's edge duplicated (a B-spline ~0.00003 mm off it): 11 flat slivers on y = 0, the join between
 * them in 28 pieces — no fillet could follow it.
 */
function sliverCount(s: Solid): number {
  let n = 0;
  for (const f of s.faces) {
    const area = measureArea(f);
    if (area > 0.1) continue; // (a sliver 100 mm long is under 0.1 mm²: the box only for the small ones)
    const [lo, hi] = f.boundingBox.bounds, diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    if (diag > 1e-6 && area / diag < 1e-3) n++;
  }
  return n;
}

/**
 * A good union with slivers in it (see sliverCount): again at a fuzz of 1e-4, kept if valid, the same volume and with
 * fewer slivers — test22: 6 faces, the join one edge (19 faces at 1e-5); else as it was.
 */
function withoutSlivers(target: Solid, tools: Solid[], first: Solid): Solid {
  const n = sliverCount(first);
  if (!n) return first;
  booleanFuzz = 1e-4;
  try {
    // (copies: a failed try changes the solids it was given; the first try, valid, left them as they were)
    const r = booleanOpOnce("union", deepCopy(target) as Solid, tools.map((t) => deepCopy(t) as Solid));
    const v = solidVolume(first);
    if (isValidShape(r) && !missedCrossing("union", target, tools, r) && Math.abs(solidVolume(r) - v) <= 1e-4 * Math.max(1, v) && sliverCount(r) < n) return r;
  } catch {
    // (as it was)
  } finally {
    booleanFuzz = BOOLEAN_FUZZ;
  }
  return first;
}

/**
 * A union holds every solid it was made of: its box round each one's box (quick — run on every union). A sphere at a
 * cylinder's end, the same radius, 0.000001 mm off its axis (a snap read off the display mesh): the union came back as
 * the cylinder alone — valid, the sphere gone.
 */
function unionHoldsAll(r: Solid, parts: Solid[]): boolean {
  if (!r.faces.length) return false;
  const [lo, hi] = r.boundingBox.bounds;
  return parts.every((x) => {
    const [a, b] = x.boundingBox.bounds, tol = 1e-4 * Math.max(1, ...[0, 1, 2].map((i) => b[i] - a[i]));
    return [0, 1, 2].every((i) => a[i] >= lo[i] - tol && b[i] <= hi[i] + tol);
  });
}

/**
 * Whether a result plainly missed where the solids cross — a union in pieces or without one of them, an intersection
 * with nothing in it, a subtraction with nothing taken off. (Right too if they only touch: the caller checks that.)
 */
function missedCrossing(op: BooleanOp, target: Solid, tools: Solid[], r: Solid): boolean {
  const v0 = solidVolume(target), tiny = 1e-6 * Math.max(1, v0);
  return op === "union" ? solidPieces(r).length > 1 || !unionHoldsAll(r, [target, ...tools])
    : op === "intersect" ? !r.faces.length
    : Math.abs(solidVolume(r) - v0) < tiny;
}

/**
 * A valid result that plainly missed where the solids cross (see missedCrossing), though they touch: worked out again
 * with a larger fuzz, that result if it's valid and right, else (a union) cut in halves (see splitBoolean); null if
 * none is (or nothing looked missed). A half and its mirror copy overlapping (free-form sides meeting the mirror plane nearly square
 * on, so each meets its copy almost tangent): at 1e-5 OpenCascade found no crossing at all — union two solids,
 * intersection empty; at 1e-4 right (the union's volume = both − their common part).
 */
function missedOverlap(op: BooleanOp, target: Solid, tools: Solid[], first: Solid): Solid | null {
  if (!tools.length || !missedCrossing(op, target, tools, first) || !tools.some((t) => shapesTouch(target, t))) return null;
  for (const fuzz of [1e-4, 1e-3]) {
    booleanFuzz = fuzz;
    try {
      // (copies: a failed try changes the solids it was given; the first try, valid, left them as they were)
      const r = booleanOpOnce(op, deepCopy(target) as Solid, tools.map((t) => deepCopy(t) as Solid));
      if (isValidShape(r) && !missedCrossing(op, target, tools, r)) return r;
    } catch {
      // (the next fuzz)
    } finally {
      booleanFuzz = BOOLEAN_FUZZ;
    }
  }
  // (a union only: a subtraction / intersection that only touches — a lid on its box — looks the same, and would go
  // through every split for nothing)
  return op === "union" ? splitBoolean(op, target, tools) : null;
}

/**
 * The boolean done on halves: every solid (copies) cut in two by a slanted plane through the middle of where they
 * overlap — the halves joined; each half of the target with the tools' halves taken off; the common parts of each pair
 * of halves. The result if it's valid and didn't miss the crossing, else null. A stretched half sphere and its mirror
 * copy (Sphere, Scale unevenly, Cut in half, Mirror) cross in a loop on the mirror plane: OpenCascade found three of its
 * four pieces but not the 4 mm where one face crosses its own mirror image (at any fuzz, moved or turned a little too),
 * so it saw no crossing — the union broken or the first solid alone. Its faces cut in two, it finds the whole loop.
 */
function splitBoolean(op: BooleanOp, target: Solid, tools: Solid[]): Solid | null {
  const [lo, hi] = target.boundingBox.bounds;
  const boxes = tools.map((t) => t.boundingBox.bounds);
  const mid = [0, 1, 2].map((i) => (Math.max(lo[i], Math.min(...boxes.map((b) => b[0][i]))) + Math.min(hi[i], Math.max(...boxes.map((b) => b[1][i])))) / 2) as V3;
  // (at odd angles: not along a world plane, where seams and flat faces lie)
  for (const n of [[0.2, 0.3, 0.9], [0.9, 0.2, 0.3]] as V3[]) {
    try {
      const halves = [target, ...tools].map((x) => splitByPlaneOnce(deepCopy(x) as Solid, mid, n));
      if (halves.some((h) => !h)) continue;
      const [tp, ...tl] = halves.map((h) => [h!.above, h!.below].filter((x): x is Solid => !!x));
      let pieces: Solid[];
      if (op === "union") pieces = [...tp, ...tl.flat()];
      else if (op === "subtract") pieces = tp.map((p) => booleanOpOnce("subtract", p, tl.flat()));
      else {
        pieces = tp;
        for (const t of tl) pieces = pieces.flatMap((p) => t.map((q) => booleanOpOnce("intersect", p, [q])));
      }
      pieces = pieces.filter((p) => p.faces.length);
      if (!pieces.length) continue;
      const r = pieces.length === 1 ? pieces[0] : booleanOpOnce("union", pieces[0], pieces.slice(1));
      if (isValidShape(r) && !missedCrossing(op, target, tools, r)) return r;
    } catch {
      // (the next plane)
    }
  }
  return null;
}

/**
 * A closed loop of curves (one closed B-spline, or curves in pieces with no corner) as one periodic curve — no seam
 * where a boolean or an offset trips over a start and end ("Geom_RectangularTrimmedSurface::U parameters out of range").
 * Null for a loop with straight edges or corners, or nothing to change (already periodic, a circle). `keep`: frees what
 * it makes with the caller's.
 */
function seamlessEdge(w: Wire, keep: <T>(o: T) => T, plane?: { o: V3; n: V3 }): Edge | null {
  // (`plane`: the points put onto it — an outline fitted by an older Scale wanders a few µm off its plane, and
  // OpenCascade's flat offset gave up on it)
  const onPlane = (p: V3): V3 => {
    if (!plane) return p;
    const d = dot3(sub3(p, plane.o), plane.n);
    return [p[0] - d * plane.n[0], p[1] - d * plane.n[1], p[2] - d * plane.n[2]];
  };
  const T = oc.GeomAbs_CurveType;
  const plainKind = (k: unknown) => k === T.GeomAbs_Line || k === T.GeomAbs_Circle || k === T.GeomAbs_Ellipse || k === T.GeomAbs_BSplineCurve;
  // A smooth closed loop of curves in pieces (an Offset ring's inside, a stretched cylinder's outline in pieces): one
  // periodic curve through it all — offset curves fitted piece by piece met with gaps the boolean failed on; kept, the
  // result broke once written out
  const smoothLoop = (w: Wire): Edge | null => {
    const ads = w.edges.map((e) => keep(new oc.BRepAdaptor_Curve(e.wrapped)));
    if (ads.some((ad) => ad.GetType() === T.GeomAbs_Line)) return null;
    const N = w.edges.length === 1 ? 192 : 96;
    let runs = w.edges.map((e, k) => {
      const ad = ads[k], u0 = ad.FirstParameter(), u1 = ad.LastParameter(), pts: V3[] = [];
      for (let i = 0; i <= N; i++) {
        const p = keep(ad.Value(u0 + ((u1 - u0) * i) / N));
        pts.push(onPlane([p.X(), p.Y(), p.Z()]));
      }
      return e.wrapped.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED ? pts.reverse() : pts;
    });
    // In order round the loop, end to start
    const near = (a: V3, b: V3) => Math.hypot(...sub3(a, b)) < 1e-4;
    const loop: V3[] = [...runs[0]];
    runs = runs.slice(1);
    while (runs.length) {
      const end = loop[loop.length - 1];
      let i = runs.findIndex((r) => near(r[0], end));
      if (i < 0) {
        i = runs.findIndex((r) => near(r[r.length - 1], end));
        if (i < 0) return null;
        runs[i].reverse();
      }
      const dir0 = sub3(end, loop[loop.length - 2]), dir1 = sub3(runs[i][1], runs[i][0]);
      if (dot3(norm3(dir0), norm3(dir1)) < Math.cos((2 * Math.PI) / 180)) return null; // (a corner: not one smooth curve)
      loop.push(...runs.splice(i, 1)[0].slice(1));
    }
    if (loop.length < 8 || !near(loop[0], loop[loop.length - 1])) return null;
    loop.pop();
    const arr = keep(new oc.NCollection_Array1_gp_Pnt(1, loop.length));
    loop.forEach((p, i) => arr.SetValue(i + 1, keep(new oc.gp_Pnt(p[0], p[1], p[2]))));
    // (the points' handle array not freed here: OpenCascade counts its own references to it — freed by hand as well,
    // memory came out corrupted and a later boolean failed)
    const ip = keep(new oc.GeomAPI_Interpolate(new oc.NCollection_HArray1_gp_Pnt(arr), true, 1e-7));
    ip.Perform();
    if (!ip.IsDone()) return null;
    return cast(keep(new oc.BRepBuilderAPI_MakeEdge(ip.Curve() as never)).Edge()) as Edge;
  };
  // One closed B-spline made periodic as it is (exact — a stretched circle), if that left it in place: on others
  // (an Offset outline) it moved the curve (0.16 % of the volume) — then a periodic curve through it
  const periodicCopy = (w: Wire): Edge | null => {
    if (w.edges.length !== 1) return null;
    const ad = keep(new oc.BRepAdaptor_Curve(w.edges[0].wrapped));
    if (ad.GetType() !== T.GeomAbs_BSplineCurve) return null;
    const c = new oc.Geom_BSplineCurve(keep(ad.BSpline())); // (a copy where the edge sits: never edit the shape's own curve)
    if (!c.IsClosed() || c.IsPeriodic()) return null;
    const u0 = ad.FirstParameter(), u1 = ad.LastParameter(), before: V3[] = [];
    for (let i = 0; i < 24; i++) {
      const p = keep(ad.Value(u0 + ((u1 - u0) * i) / 24));
      before.push([p.X(), p.Y(), p.Z()]);
    }
    c.SetPeriodic();
    const moved = before.some((q, i) => {
      const p = keep(c.Value(u0 + ((u1 - u0) * i) / 24));
      return Math.hypot(p.X() - q[0], p.Y() - q[1], p.Z() - q[2]) > 1e-6;
    });
    return moved ? null : (cast(keep(new oc.BRepBuilderAPI_MakeEdge(c as never)).Edge()) as Edge);
  };
  function isClosedBSpline(w: Wire): boolean {
    if (w.edges.length !== 1) return false;
    const ad = keep(new oc.BRepAdaptor_Curve(w.edges[0].wrapped));
    if (ad.GetType() !== T.GeomAbs_BSplineCurve) return false;
    const c = keep(ad.BSpline());
    return c.IsClosed() && !c.IsPeriodic();
  }
  return (plane ? null : periodicCopy(w)) ?? (w.edges.length > 1 || !plainKind(keep(new oc.BRepAdaptor_Curve(w.edges[0].wrapped)).GetType()) || isClosedBSpline(w) ? smoothLoop(w) : null);
}

/**
 * A straight prism, or prisms stacked (flat faces on parallel planes — a cap may be in pieces —, the sides square between
 * them: a cylinder stretched to an oval, an oval ring from Offset pushed up, a narrower oval pushed up off a wider one)
 * made again as one prism per step, each from its section: each edge made anew where it sits, a closed loop of curves
 * made one periodic curve (no seam for a boolean to trip over). Null for any other solid, if there was no seam to take
 * out, or if the pieces don't come out the same (size, volume).
 */
function periodicPrism(s: Solid): Solid[] | null {
  const faces = s.faces;
  const planes = faces.filter((f) => f.geomType === "PLANE"), sides = faces.filter((f) => f.geomType !== "PLANE");
  if (planes.length < 2 || !sides.length || sides.some((f) => f.geomType !== "EXTRUSION_SURFACE" && f.geomType !== "BSPLINE_SURFACE")) return null;
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    // The axis: a swept side's direction (else the first flat face's normal); flat faces square to it are the caps, flat
    // faces along it straight sides — an outline of lines and curves pushed up (a closed curve's seam in it: union and
    // subtract failed, "U parameters out of range") has both
    const swept = sides.find((f) => f.geomType === "EXTRUSION_SURFACE");
    const n = swept ? (() => { const d = keep(keep(new oc.BRepAdaptor_Surface(swept.wrapped, true)).Direction()); return norm3([d.X(), d.Y(), d.Z()]); })()
      : norm3(planes[0].normalAt(planes[0].center).toTuple() as V3);
    const facing = (f: Face) => dot3(norm3(f.normalAt(f.center).toTuple() as V3), n);
    const flat = planes.filter((f) => Math.abs(Math.abs(facing(f)) - 1) <= 1e-7);
    if (flat.length < 2 || planes.some((f) => !flat.includes(f) && Math.abs(facing(f)) > 1e-7)) return null;
    // The sides square to the flat faces: swept along them, or a free-form side standing straight up (a stretched cylinder's)
    for (const f of sides) {
      if (f.geomType === "EXTRUSION_SURFACE") {
        const d = keep(keep(new oc.BRepAdaptor_Surface(f.wrapped, true)).Direction());
        if (Math.abs(Math.abs(d.X() * n[0] + d.Y() * n[1] + d.Z() * n[2]) - 1) > 1e-7) return null;
      } else {
        for (const u of [0.1, 0.5, 0.9]) {
          for (const v of [0.1, 0.5, 0.9]) {
            if (Math.abs(dot3(norm3(f.normalAt(f.pointOnSurface(u, v)).toTuple() as V3), n)) > 1e-6) return null;
          }
        }
      }
    }
    // The heights of the flat faces, along n; each step's section: of the one face facing out at either end, the larger
    // (a shoulder between two steps is a ring — not a section, and smaller than the section it lies on)
    const level = (f: Face) => dot3(f.center.toTuple() as V3, n);
    const levels: number[] = [];
    for (const l of flat.map(level).sort((x, y) => x - y)) if (!levels.length || l - levels[levels.length - 1] > 1e-4) levels.push(l);
    if (levels.length < 2) return null;
    const at = (l: number, dir: number) => flat.filter((f) => Math.abs(level(f) - l) <= 1e-4 && facing(f) * dir > 0);
    const steps: { face: Face; from: number; h: number }[] = [];
    for (let i = 0; i + 1 < levels.length; i++) {
      const ends = [at(levels[i], -1), at(levels[i + 1], 1)].filter((x) => x.length === 1).map((x) => x[0]);
      const face = ends.sort((x, y) => measureArea(y) - measureArea(x))[0];
      if (!face) return null;
      steps.push({ face, from: level(face), h: (Math.abs(level(face) - levels[i]) <= 1e-4 ? levels[i + 1] : levels[i]) - level(face) });
    }
    let seamed = false;
    const T = oc.GeomAbs_CurveType;
    const plainKind = (k: unknown) => k === T.GeomAbs_Line || k === T.GeomAbs_Circle || k === T.GeomAbs_Ellipse || k === T.GeomAbs_BSplineCurve;
    const remade = (w: Wire): Wire => {
      const one = seamlessEdge(w, keep);
      if (one) {
        seamed = true;
        return assembleWire([one]);
      }
      const edges = w.edges.map((e) => {
        const ad = keep(new oc.BRepAdaptor_Curve(e.wrapped));
        if (!plainKind(ad.GetType())) {
          // An offset curve (an Offset ring's inside) and the like: a cubic fitted through it — a boolean's result with
          // the offset curve was whole, but broken once written out and read back (as the app's background kernel does)
          const u0 = ad.FirstParameter(), u1 = ad.LastParameter(), N = 256;
          const arr = keep(new oc.NCollection_Array1_gp_Pnt(1, N + 1));
          for (let i = 0; i <= N; i++) arr.SetValue(i + 1, keep(ad.Value(u0 + ((u1 - u0) * i) / N)));
          const fit = keep(new oc.GeomAPI_PointsToBSpline(arr, 3, 8, oc.GeomAbs_Shape.GeomAbs_C2, 1e-5));
          if (!fit.IsDone()) throw new Error("no fit");
          const ne = keep(new oc.BRepBuilderAPI_MakeEdge(fit.Curve() as never)).Edge();
          return cast(e.wrapped.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED ? ne.Reversed() : ne) as Edge;
        }
        // (made again from its curve where it is: a placement on the shape isn't carried along — see edgeLoopFace)
        const c = oc.BRep_Tool.Curve(e.wrapped, 0, 0);
        const ne = keep(new oc.BRepBuilderAPI_MakeEdge(c.returnValue as never, c.First as never, c.Last as never)).Edge();
        return cast(e.wrapped.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED ? ne.Reversed() : ne) as Edge;
      });
      return assembleWire(edges);
    };
    const pieces: Solid[] = [];
    for (const { face: cap, h } of steps) {
      const [outer, ...holes] = [cap.clone().outerWire(), ...cap.clone().innerWires()].map(remade); // (outerWire / innerWires delete the face)
      let face = makeFace(outer);
      if (holes.length) {
        const cut = boolean("cut", face as unknown as Shape3D, holes.map((x) => makeFace(x) as unknown as Shape3D)).faces;
        if (cut.length !== 1) return null;
        face = cut[0];
      }
      // (mended: offset-curve edges — an Offset ring's inside — can come out a hair off their faces)
      pieces.push(mended(basicFaceExtrusion(face, new Vector([n[0] * h, n[1] * h, n[2] * h])) as unknown as Solid));
    }
    if (!seamed) return null; // (nothing a boolean trips over: not this trouble)
    // (a solid already broken — an Offset ring made on a pushed-up face: its volume a little off — the same size will do;
    // its edges were made again exactly where they were)
    const v0 = solidVolume(s), v1 = pieces.reduce((t, x) => t + solidVolume(x), 0);
    const b0 = s.boundingBox.bounds.flat(), bs = pieces.map((x) => x.boundingBox.bounds.flat());
    const b1 = b0.map((_, i) => (i < 3 ? Math.min : Math.max)(...bs.map((b) => b[i])));
    // (0.5 %: a free-form side fitted through points by an older Scale stands a little off its caps' outlines — the
    // caps' sections came to 0.12 % less than the solid; a wrong section is far more)
    const tol = isValidShape(s) ? 5e-3 : 1e-2;
    return pieces.every((x) => isValidShape(x)) && b0.every((c, i) => Math.abs(c - b1[i]) < 1e-3) && Math.abs(v1 - v0) <= tol * Math.max(1, v0) ? pieces : null;
  } catch {
    return null;
  } finally {
    for (const o of tmp) o.delete();
  }
}

/** A whole sphere (one spherical face): its centre, else null. */
function sphereCenter(x: Solid): V3 | null {
  const f = x.faces;
  return f.length === 1 && f[0].geomType === "SPHERE" ? curvedFaceCenter(f[0]) : null;
}

/**
 * A solid with part of a sphere (a cap: a sphere cut flat) with each spherical face made again on the same sphere, its
 * pole in the middle of the face (or its axis along `axis`) — the same edges. Null if it has none or the remade solid isn't the same. A cap whose
 * pole lay on its rim (a sphere turned, then cut) failed every union with a cylinder it sat on; turning it about its
 * axis kept the pole on the rim.
 */
function spheresRemade(x: Solid, axis?: V3): Solid | null {
  const faces = x.faces.filter((f) => f.geomType === "SPHERE");
  if (!faces.length || sphereCenter(x) || [...iterTopo(x.wrapped, "shell")].length !== 1) return null;
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    // (sewn up again: the mended face has its own copies of the edges)
    const sew = keep(new oc.BRepBuilderAPI_Sewing(1e-6, true, true, true, false));
    for (const f of x.faces) if (f.geomType !== "SPHERE") sew.Add(f.wrapped);
    for (const f of faces) {
      const s = keep(keep(new oc.BRepAdaptor_Surface(f.wrapped, true)).Sphere()), loc = keep(s.Location());
      const c: V3 = [loc.X(), loc.Y(), loc.Z()], mid = sub3(f.center.toTuple() as V3, c);
      if (Math.hypot(...mid) < 1e-6 * s.Radius()) return null;
      const n = axis ? norm3(axis) : norm3(mid), sph = keep(new oc.gp_Sphere(keep(new oc.gp_Ax3(keep(new oc.gp_Pnt(...c)), keep(new oc.gp_Dir(...n)))), s.Radius()));
      const fwd = oc.TopoDS.Face((f.wrapped as unknown as { Oriented(o: unknown): unknown }).Oriented(oc.TopAbs_Orientation.TopAbs_FORWARD) as never);
      const outer = oc.BRepTools.OuterWire(fwd);
      const holes: unknown[] = [];
      const ex = keep(new oc.TopExp_Explorer(fwd, oc.TopAbs_ShapeEnum.TopAbs_WIRE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
      for (; ex.More(); ex.Next()) if (!(ex.Current() as unknown as { IsSame(o: unknown): boolean }).IsSame(outer)) holes.push(oc.TopoDS.Wire(ex.Current()));
      // (the loops kept on the old face's side or turned over: on a sphere either way round bounds a face — the one
      // with the old face's area)
      const build = (flip: boolean) => {
        const w = (o: unknown) => (flip ? oc.TopoDS.Wire((o as { Reversed(): unknown }).Reversed() as never) : o);
        const mk = keep(new oc.BRepBuilderAPI_MakeFace(sph, w(outer) as never, true));
        for (const h of holes) mk.Add(w(h) as never);
        if (!mk.IsDone()) return null;
        const fix = keep(new oc.ShapeFix_Face(mk.Face()));
        fix.Perform();
        const made = mended(new Face(fix.Face()) as never) as unknown as Face;
        return isValidShape(made) && Math.abs(measureArea(made) - area) <= 1e-3 * area ? made : null;
      };
      const area = measureArea(f);
      let made = build(false) ?? build(true);
      if (!made) return null;
      // (facing the way the old face did)
      if (dot3(made.normalAt(made.center).toTuple() as V3, f.normalAt(f.center).toTuple() as V3) < 0) made = made.flipOrientation();
      sew.Add(made.wrapped);
    }
    sew.Perform(keep(new oc.Message_ProgressRange()));
    const shells = [...iterTopo(sew.SewedShape(), "shell")];
    if (shells.length !== 1) return null;
    const made = keep(new oc.BRepBuilderAPI_MakeSolid(oc.TopoDS.Shell(shells[0] as never))).Solid();
    oc.BRepLib.OrientClosedSolid(made);
    // (mended, a dome with a spout came back as just its shell: then as sewn)
    const sewn = cast(made) as Solid, m = mended(sewn);
    const r = m.wrapped.ShapeType() === oc.TopAbs_ShapeEnum.TopAbs_SOLID ? m : sewn;
    const v0 = solidVolume(x);
    return r.wrapped.ShapeType() === oc.TopAbs_ShapeEnum.TopAbs_SOLID && isValidShape(r) && Math.abs(solidVolume(r) - v0) <= 1e-4 * Math.abs(v0) ? r : null;
  } catch {
    return null;
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/**
 * A boolean's result with its faces / edges on the same surface merged (simplify) — merged on a copy, kept only if that
 * merged nothing or is valid, else the result as it was. Two mirrored halves glued on the mirror plane: valid, 16 faces;
 * merged, 14 and broken — and the merge broke the result it was given too, in place (so no going back without a copy).
 */
function tidied(r: Shape3D): Solid {
  const merged = (deepCopy(r) as Shape3D).simplify() as Solid;
  if ((merged.faces.length === r.faces.length && merged.edges.length === r.edges.length) || isValidShape(merged)) return merged;
  return isValidShape(r) ? (r as Solid) : merged;
}

/** (timing, while set: each booleanOpOnce's op and time — see slabShell) */
let booleanTrace: string[] | null = null;

function booleanOpOnce(op: BooleanOp, target: Solid, tools: Solid[]): Solid {
  if (!booleanTrace) return booleanOpOnceUntimed(op, target, tools);
  const t0 = performance.now(), trace = booleanTrace;
  let ok = false;
  try {
    const r = booleanOpOnceUntimed(op, target, tools);
    ok = true;
    return r;
  } finally {
    trace.push(`${op} ${tools.length + 1} ${Math.round(performance.now() - t0)} ms${ok ? "" : " ✗"}`);
  }
}

function booleanOpOnceUntimed(op: BooleanOp, target: Solid, tools: Solid[]): Solid {
  if (op === "union") {
    const sliced = slicedUnion(target, tools);
    if (sliced) return tidied(sliced);
  }
  // Cut / fuse with all the tools at once: one pass instead of one per tool on an ever more complex
  // result (36 array copies: ~5× faster). Common with several tools would mean "∩ their union", so it
  // stays one at a time, as does anything the single pass fails on.
  if (op !== "intersect" && tools.length > 1) {
    try {
      return tidied(boolean(op === "union" ? "fuse" : "cut", target, tools));
    } catch {
      // one tool at a time below
    }
  }
  if (op === "union" && tools.length === 1) {
    const glued = gluedUnion(target, tools[0]);
    if (glued) return tidied(glued);
  }
  let result = target;
  for (const tool of tools) {
    result = boolean(op === "union" ? "fuse" : op === "subtract" ? "cut" : "common", result, tool);
  }
  return tidied(result);
}

/** Whether a face is a B-spline with more than HEAVY_POLES control points (a thread's: ~16 turns in one face). */
function heavySpline(f: Face): boolean {
  if (f.geomType !== "BSPLINE_SURFACE") return false;
  const ad = new oc.BRepAdaptor_Surface(f.wrapped, true);
  try {
    const bs = ad.BSpline();
    const poles = bs.NbUPoles() * bs.NbVPoles();
    bs.delete();
    return poles > HEAVY_POLES;
  } catch {
    return false;
  } finally {
    ad.delete();
  }
}

/**
 * Solids standing on a flat face of a target with heavy B-spline faces (letters on a thread cutter's top), all on the
 * outer side of that face: the target cut by a plane just inside that face, the tools joined to the thin slice only,
 * the rest glued back on (their cut faces lie exactly on each other) — OpenCascade doesn't intersect the tools with the
 * whole thread then (5 letters on an M5 × 20 thread: 154 s → ~2 s). The same solid: the tools can't reach the rest.
 * Null (the usual boolean then) if it doesn't apply, or the result isn't valid or its volume isn't the sum.
 */
function slicedUnion(first: Solid, rest: Solid[]): Shape3D | null {
  if (!rest.length) return null;
  try {
    // (a union is the same whichever is first: the one with the heavy faces is cut — letters picked first too)
    const all = [first, ...rest], i = all.findIndex((x) => x.faces.some(heavySpline));
    if (i < 0) return null;
    const target = all[i], tools = all.filter((_, k) => k !== i);
    const boxes = tools.map((t) => t.boundingBox.bounds);
    const [lo, hi] = target.boundingBox.bounds;
    for (const f of target.faces) {
      if (f.geomType !== "PLANE") continue;
      const n = f.normalAt().toTuple() as V3, c = f.center.toTuple() as V3, at = dot3(n, c);
      // Every tool beyond the face's plane (its box's nearest corner along n no further in than the plane)
      const out = boxes.every(([a, b]) => {
        let m = 0;
        for (let k = 0; k < 3; k++) m += n[k] * (n[k] >= 0 ? a[k] : b[k]);
        return m >= at - 1e-6;
      });
      if (!out) continue;
      // Do they touch this face at all (else another face, or none: the usual boolean)
      if (!boxes.some(([a, b]) => [0, 1, 2].every((k) => a[k] <= Math.max(lo[k], hi[k]) + 1e-6 && b[k] >= Math.min(lo[k], hi[k]) - 1e-6))) continue;
      // The target's depth along -n, a slice a quarter of it (at most 1 mm) thick
      let depth = 0;
      for (let k = 0; k < 3; k++) depth += Math.abs(n[k]) * (hi[k] - lo[k]);
      // (thin: the less of the thread in the slice, the quicker its boolean — 1 mm: 11 s, 0.5 mm: 1.3 s)
      const d = Math.min(0.5, depth / 4);
      if (!(d > 1e-3)) return null;
      const cut: V3 = [c[0] - n[0] * d, c[1] - n[1] * d, c[2] - n[2] * d];
      const { above, below } = splitByPlane(target, cut, n);
      if (!above || !below) return null;
      const top = boolean("fuse", above, tools);
      const r = booleanOnce("fuse", deepCopy(below), [deepCopy(top as Solid)], "full");
      if (!isValidShape(r as Shape)) return null;
      // The pieces' volumes add up (the tools may overlap each other, so not the tools' own sum). The volume of a
      // piece of a heavy B-spline is only so exact: the thread's two halves add up to its own within ~3e-5.
      const want = solidVolume(below) + solidVolume(top as Solid), got = solidVolume(r as Solid);
      if (Math.abs(got - want) > 1e-4 * Math.max(1, want)) return null;
      return r;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Two solids joined on a face they share whole (e.g. a face pushed out into a new solid, joined back), touching
 * nowhere else: OpenCascade's full glue — it skips intersecting their faces, ~100× faster (a swept spout and its
 * pushed-out mouth: 8.7 s → 0.1 s, the same result). Null (the usual boolean then) if they share no face (the same
 * area, centre and corners), the result isn't valid, its volume isn't the two added or a point of either lies inside
 * the other (they cross somewhere: glue would be wrong).
 */
function gluedUnion(a: Solid, b: Solid): Shape3D | null {
  const fa = a.faces, fb = b.faces;
  if (fa.length + fb.length > 200) return null;
  // (its corners too: the same area and centre isn't the same face — a prism and a copy turned about its middle)
  const facts = (f: Face) => ({ type: f.geomType, area: measureArea(f), c: f.center.toTuple() as V3, vs: f.edges.flatMap((e) => [e.startPoint.toTuple() as V3, e.endPoint.toTuple() as V3]) });
  const sameCorners = (p: V3[], q: V3[], tol: number) => p.every((u) => q.some((w) => Math.hypot(...sub3(u, w)) <= tol)) && q.every((u) => p.some((w) => Math.hypot(...sub3(u, w)) <= tol));
  const ia = new Map<number, ReturnType<typeof facts>>(), ib = new Map<number, ReturnType<typeof facts>>();
  const ofA = (i: number) => ia.get(i) ?? (ia.set(i, facts(fa[i])), ia.get(i)!);
  const ofB = (j: number) => ib.get(j) ?? (ib.set(j, facts(fb[j])), ib.get(j)!);
  const sharedA = new Set<number>(), sharedB = new Set<number>();
  try {
    for (let i = 0; i < fa.length; i++) {
      for (let j = 0; j < fb.length; j++) {
        if (fa[i].geomType !== fb[j].geomType) continue;
        const x = ofA(i), y = ofB(j);
        const tol = 1e-6 * Math.max(1, x.area);
        const near = 1e-5 * Math.max(1, Math.sqrt(x.area));
        if (Math.abs(x.area - y.area) <= tol && Math.hypot(...sub3(x.c, y.c)) <= near && sameCorners(x.vs, y.vs, near)) {
          sharedA.add(fa[i].hashCode);
          sharedB.add(fb[j].hashCode);
        }
      }
    }
  } catch {
    return null;
  }
  if (!sharedA.size) return null;
  try {
    // (copies: the glued fuse's merge changes the solids it shares faces with in place — two mirrored halves came out
    // broken, and every try after this one failed with them)
    let r: Shape3D | null = booleanOnce("fuse", deepCopy(a) as Solid, [deepCopy(b) as Solid], "full");
    // Broken (a head's mirrored halves, small faces meeting at the mirror plane: every fuse left a sliver of the
    // shared face): the two sewn together without the shared faces instead — the same solid
    if (!isValidShape(r as Shape)) r = sewnUnion(a, sharedA, b, sharedB);
    if (!r) return null;
    // (touching only on the shared faces: the volumes add up — else they overlap somewhere glue can't see)
    const want = solidVolume(a) + solidVolume(b);
    if (Math.abs(solidVolume(r as Solid) - want) > 1e-4 * Math.max(1, want)) return null;
    // (on copies: meshing a solid can leave it failing OpenCascade's check — see booleanOp — and the solids given here may
    // be copies made without the mesh for just that reason; one that has its display mesh already as it is: meshing it
    // changes nothing, and no copy to mesh again)
    const ca = displayMeshed(a) ? a : (deepCopy(a) as Solid), cb = displayMeshed(b) ? b : (deepCopy(b) as Solid);
    const same = (from: Solid, to: Solid, s: Set<number>) => new Set(from.faces.flatMap((f, i) => (s.has(f.hashCode) ? [to.faces[i].hashCode] : [])));
    return pointsOutside(ca, same(a, ca, sharedA), cb) && pointsOutside(cb, same(b, cb, sharedB), ca) ? r : null;
  } catch {
    return null;
  }
}

/**
 * Whether tessellate would leave `s` as it is: its display mesh made in the background kernel (kept beside it), or every
 * face it meshes in place meshed already — all but the linear-extrusion faces (meshed as stand-ins, see meshFaces; a trimmed
 * one meshed in place, so meshed already on a body too). A copy (deepCopy: no mesh) has a face that isn't: false.
 */
function displayMeshed(s: Solid): boolean {
  if (meshedElsewhere.has(s)) return true;
  const loc = new oc.TopLoc_Location();
  try {
    return s.faces.every((f) => f.geomType === "EXTRUSION_SURFACE" || oc.BRep_Tool.Triangulation(f.wrapped, loc, 0) !== null);
  } finally {
    loc.delete();
  }
}

/** `a` and `b` joined on the faces they share whole (`skipA` / `skipB`): their other faces sewn into one closed solid; null if they don't close up. */
function sewnUnion(a: Solid, skipA: Set<number>, b: Solid, skipB: Set<number>): Shape3D | null {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const sew = keep(new oc.BRepBuilderAPI_Sewing(1e-4, true, true, true, false));
    for (const f of a.faces) if (!skipA.has(f.hashCode)) sew.Add(f.wrapped);
    for (const f of b.faces) if (!skipB.has(f.hashCode)) sew.Add(f.wrapped);
    sew.Perform(keep(new oc.Message_ProgressRange()));
    if (sew.NbFreeEdges() || sew.NbMultipleEdges()) return null;
    const shells = [...iterTopo(keep(sew.SewedShape()), "shell")];
    if (shells.length !== 1) return null;
    const shell = keep(oc.TopoDS.Shell(shells[0] as never));
    if (!oc.BRep_Tool.IsClosed(shell)) return null;
    const made = keep(new oc.BRepBuilderAPI_MakeSolid(shell)).Solid();
    oc.BRepLib.OrientClosedSolid(made);
    const r = cast(made) as Shape3D;
    return isValidShape(r as Shape) ? r : null;
  } catch {
    return null;
  } finally {
    for (const o of tmp) o.delete();
  }
}

/**
 * Whether no point of `a`'s display mesh (but on its faces in `skip`) lies inside `b` — by a ray through `b`'s mesh
 * (crossing it an odd number of times), and for a point found inside, its exact distance to `b`'s faces (one on `b`'s
 * surface, e.g. along the edge they share, counts as outside: the mesh's chords are off it a little).
 */
function pointsOutside(a: Solid, skip: Set<number>, b: Solid): boolean {
  const ma = tessellate(a).faces, mb = tessellate(b).faces;
  const P = mb.vertices, T = mb.triangles;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < P.length; k++) {
    lo[k % 3] = Math.min(lo[k % 3], P[k]);
    hi[k % 3] = Math.max(hi[k % 3], P[k]);
  }
  // The vertices on `a`'s other faces, at most ~600 of them (evenly picked) — not those along the border of a face in
  // `skip`: they lie on `b`'s surface, where the ray counts them inside about half the time (two mirrored halves: all
  // 46 found inside on the mirror plane, past the 40 below — refused). Neighbouring faces are meshed with the same
  // points along the edge they share: the same position.
  const key = (i: number) => `${ma.vertices[i * 3]},${ma.vertices[i * 3 + 1]},${ma.vertices[i * 3 + 2]}`;
  const onSkipped = new Set<string>();
  for (const g of ma.faceGroups) {
    if (!skip.has(g.faceId)) continue;
    for (let k = g.start; k < g.start + g.count; k++) onSkipped.add(key(ma.triangles[k]));
  }
  const ids = new Set<number>();
  for (const g of ma.faceGroups) {
    if (skip.has(g.faceId)) continue;
    for (let k = g.start; k < g.start + g.count; k++) if (!onSkipped.has(key(ma.triangles[k]))) ids.add(ma.triangles[k]);
  }
  const all = [...ids], step = Math.max(1, Math.floor(all.length / 600));
  const D: V3 = [0.5773, 0.5774, 0.5775]; // (a ray off the axes: not along an edge of a box's mesh)
  const inside = (p: V3) => {
    if (p.some((x, k) => x < lo[k] || x > hi[k])) return false;
    let n = 0;
    for (let t = 0; t < T.length; t += 3) {
      const i0 = T[t] * 3, i1 = T[t + 1] * 3, i2 = T[t + 2] * 3;
      const e1: V3 = [P[i1] - P[i0], P[i1 + 1] - P[i0 + 1], P[i1 + 2] - P[i0 + 2]], e2: V3 = [P[i2] - P[i0], P[i2 + 1] - P[i0 + 1], P[i2 + 2] - P[i0 + 2]];
      const h = cross3(D, e2), det = dot3(e1, h);
      if (Math.abs(det) < 1e-12) continue;
      const s: V3 = [p[0] - P[i0], p[1] - P[i0 + 1], p[2] - P[i0 + 2]], u = dot3(s, h) / det;
      if (u < 0 || u > 1) continue;
      const q = cross3(s, e1), v = dot3(D, q) / det;
      if (v < 0 || u + v > 1) continue;
      if (dot3(e2, q) / det > 0) n++;
    }
    return n % 2 === 1;
  };
  const shell = makeCompound(b.faces) as unknown as Shape;
  let exact = 0;
  for (let k = 0; k < all.length; k += step) {
    const i = all[k] * 3, p: V3 = [ma.vertices[i], ma.vertices[i + 1], ma.vertices[i + 2]];
    if (!inside(p)) continue;
    if (++exact > 40) return false; // (many: they likely cross — the usual boolean, not 40+ slow distances)
    const v = makeVertex(p as never) as unknown as Shape;
    if (measureDistanceBetween(v as never, shell as never) > 1e-3) return false;
  }
  return true;
}

export function translateShape<T extends Geom>(shape: T, v: V3): T {
  if (isMesh(shape)) return shape.transformed([1, 0, 0, 0, 1, 0, 0, 0, 1], v) as T;
  return noteRigid(shape.clone().translate(v) as T, shape, [1, 0, 0, 0, 1, 0, 0, 0, 1], v);
}

/**
 * Shapes that are another one moved / turned / copied — p ↦ R·p + t (R row-major 3×3): the
 * display reuses that one's triangles instead of meshing again (moving 25 heavy solids would
 * otherwise mesh each one again, seconds per step).
 */
const rigid = new WeakMap<object, { from: Geom; R: number[]; t: V3 }>();

function noteRigid<T extends Geom>(out: T, from: Geom, R: number[], t: V3): T {
  rigid.set(out, { from, R, t });
  return out;
}

/**
 * The shape `shape` is a rigid move of, back along copies / moves to the first one `shown` accepts
 * (one on screen), with the whole move from it to `shape`; null if none.
 */
export function rigidSource(shape: Geom, shown: (s: Geom) => boolean): { from: Geom; R: number[]; t: V3 } | null {
  let R = [1, 0, 0, 0, 1, 0, 0, 0, 1], t: V3 = [0, 0, 0];
  for (let s = shape, k = 0; k < 50; k++) {
    const r = rigid.get(s);
    if (!r) return null;
    // whole = (this step's whole so far) ∘ r: p ↦ R·(r.R·p + r.t) + t
    const M = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => R[i * 3] * r.R[j] + R[i * 3 + 1] * r.R[3 + j] + R[i * 3 + 2] * r.R[6 + j]));
    t = [0, 1, 2].map((i) => R[i * 3] * r.t[0] + R[i * 3 + 1] * r.t[1] + R[i * 3 + 2] * r.t[2] + t[i]) as V3;
    R = M;
    if (shown(r.from)) return { from: r.from, R, t };
    s = r.from;
  }
  return null;
}

/**
 * Note that `copy` is `from` moved (p ↦ R·p + t), unless it is noted already — e.g. an array's copies read back
 * from a file (checked in place first): they then reuse `from`'s triangles and bounding box.
 */
export function noteMoved(copy: Geom, from: Geom, R: number[], t: V3): void {
  if (copy !== from && !rigid.has(copy)) noteRigid(copy, from, R, t);
}

const boxCache = new WeakMap<object, [V3, V3]>();

/**
 * A box round the shape that may be a little too big (round its surfaces' control points, not their exact extent):
 * quick where the exact one is slow (a bolt's twisted thread faces: ~2.3 s exact) — for sizes that needn't be exact.
 */
export function roughBounds(shape: Shape): [V3, V3] {
  const known = boxCache.get(shape);
  if (known) return known;
  const box = new oc.Bnd_Box();
  try {
    oc.BRepBndLib.Add(shape.wrapped, box, false);
    const lo = box.CornerMin(), hi = box.CornerMax();
    const r: [V3, V3] = [[lo.X(), lo.Y(), lo.Z()], [hi.X(), hi.Y(), hi.Z()]];
    lo.delete();
    hi.delete();
    return r;
  } finally {
    box.delete();
  }
}

/**
 * A shape's bounding box, remembered — a moved copy's from the one it was moved from (`boundingBox` on a curved
 * shape can take tens of ms: an array of 84 swept tubes, seconds).
 */
export function boundsOf(shape: Geom): [V3, V3] {
  const known = boxCache.get(shape);
  if (known) return known;
  const r = rigid.get(shape);
  let box: [V3, V3];
  if (r && !isMesh(r.from) && r.R.every((v, i) => Math.abs(v - (i % 4 === 0 ? 1 : 0)) < 1e-12)) {
    const [a, b] = boundsOf(r.from);
    box = [[a[0] + r.t[0], a[1] + r.t[1], a[2] + r.t[2]], [b[0] + r.t[0], b[1] + r.t[1], b[2] + r.t[2]]];
  } else box = shape.boundingBox.bounds as [V3, V3];
  boxCache.set(shape, box);
  return box;
}

/**
 * How far `shape` really reaches along axis `k` — side 1: its largest coordinate, -1: its smallest. The box's side (boundsOf)
 * can stand off a trimmed free-form face (its surface's extent before trimming: Solid 100 of ~/body.yddd, 0.023 mm past
 * its flat side — a mirrored copy left that gap): measured to a plate just outside the box instead. Else the box's side.
 */
export function exactSide(shape: Geom, k: number, side: 1 | -1): number {
  const [lo, hi] = boundsOf(shape);
  const boxSide = side > 0 ? hi[k] : lo[k];
  if (isMesh(shape) || shape instanceof Wire) return boxSide;
  const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const pos = boxSide + side * (1 + size * 0.01);
  const center: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  center[k] = pos;
  const z: V3 = [0, 0, 0], x: V3 = [0, 0, 0], y: V3 = [0, 0, 0];
  z[k] = 1;
  x[(k + 1) % 3] = 1;
  y[(k + 2) % 3] = 1;
  const plate = makeRectFace({ origin: center, x, y, z }, center, size * 3 + 10, size * 3 + 10);
  const d = new oc.BRepExtrema_DistShapeShape(plate.wrapped, (shape as Shape).wrapped);
  try {
    if (!d.IsDone() || d.NbSolution() < 1) return boxSide;
    const at = pos - side * d.Value();
    // (inside the box, a hair's tolerance aside — else something went wrong: the box)
    return at >= lo[k] - 1e-7 && at <= hi[k] + 1e-7 ? at : boxSide;
  } catch {
    return boxSide;
  } finally {
    d.delete();
    plate.delete();
  }
}

/** Faces' and edges' ids of `from` → those of `to`, a moved copy of it (same order); null if they don't line up. */
export function movedIds(from: Geom, to: Geom): { faces: Map<number, number>; edges: Map<number, number> } | null {
  if (isMesh(from) || isMesh(to)) return null;
  const pair = (a: number[], b: number[]) => (a.length === b.length ? new Map(a.map((x, i) => [x, b[i]])) : null);
  const [fa, ea] = idsOf(from), [fb, eb] = idsOf(to);
  const faces = pair(fa, fb), edges = pair(ea, eb);
  return faces && edges ? { faces, edges } : null;
}

/** A shape's faces' and edges' ids, in order (remembered: one shape is the source of thousands of copies). */
const idCache = new WeakMap<object, [number[], number[]]>();
function idsOf(s: Shape | Wire): [number[], number[]] {
  let ids = idCache.get(s);
  if (!ids) idCache.set(s, (ids = [s instanceof Wire ? [] : s.faces.map((f) => f.hashCode), s.edges.map((e) => e.hashCode)]));
  return ids;
}

/**
 * Up to `max` corner points of a shape: its first vertices, in its own order — a moved / turned copy
 * lists the same ones, moved (a mesh: its first triangle corners). Cheap, unlike `boundingBox` on a
 * curved shape (tens of ms the first time); e.g. to check copies are still where an array put them.
 */
export function probePoints(shape: Geom, max = 8): V3[] {
  const out: V3[] = [];
  if (isMesh(shape)) {
    const P = shape.positions;
    for (let i = 0; i + 2 < P.length && out.length < max; i += 3) out.push([P[i], P[i + 1], P[i + 2]]);
    return out;
  }
  const ex = new oc.TopExp_Explorer(shape.wrapped as never, oc.TopAbs_ShapeEnum.TopAbs_VERTEX, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  try {
    for (; ex.More() && out.length < max; ex.Next()) {
      const p = oc.BRep_Tool.Pnt(oc.TopoDS.Vertex(ex.Current()));
      out.push([p.X(), p.Y(), p.Z()]);
      p.delete();
    }
  } finally {
    ex.delete();
  }
  return out;
}

/**
 * Shapes read from a file that are copies of earlier ones — moved, turned and evenly scaled (e.g. Macro → Random's,
 * any copy moved): noted so (see noteMoved), so they're drawn with the earlier one's triangles instead of each meshed
 * (thousands of copies: seconds). A copy lists the same faces, edges and corners in the same order: its corners and
 * a point on each edge must be the earlier one's, placed — checked to 1e-6 of its size. Ones noted already are
 * left as they are. Returns how many were noted.
 */
export function linkSimilarCopies(shapes: readonly Geom[]): number {
  const keyOf = (s: Shape, pts: V3[]) => {
    const faces = s.faces;
    return `${faces.length}/${pts.length}/${faces.map((f) => f.geomType[0]).join("")}`;
  };
  // (its corners and a point on each edge: corners alone let a mirrored copy pass as a turned one — carww's left wheels,
  // round parts whose corners sit symmetrically, were drawn with the right ones' triangles turned, 17 mm off)
  const pointsOf = (s: Shape): V3[] => {
    const pts = probePoints(s, Infinity); // (all: a copy changed anywhere — a face pushed — mustn't pass)
    // (two uneven points an edge: one alone can still land where the turn puts it on a circle — the wheels' hubs)
    return [...pts, ...s.edges.slice(0, 64).flatMap((e) => [e.pointAt(0.23).toTuple() as V3, e.pointAt(0.71).toTuple() as V3])];
  };
  const firsts = new Map<string, { shape: Shape; pts: V3[] }[]>();
  let n = 0;
  for (const g of shapes) {
    if (isMesh(g) || g instanceof Wire || rigid.has(g)) continue;
    const shape = g as Shape, pts = pointsOf(shape), key = keyOf(shape, pts);
    const known = firsts.get(key) ?? firsts.set(key, []).get(key)!;
    const hit = known.slice(0, 8).map((k) => ({ k, m: similarity(k.pts, pts) })).find((x) => x.m);
    if (hit) {
      noteRigid(shape, hit.k.shape, hit.m!.M, hit.m!.t);
      n++;
    } else known.push({ shape, pts });
  }
  return n;
}

/** p ↦ M·p + t taking points P onto Q (turned, evenly scaled, moved; not mirrored), if one does — every point within 1e-6 of the size. */
function similarity(P: V3[], Q: V3[]): { M: number[]; t: V3 } | null {
  if (P.length !== Q.length || P.length < 2) return null;
  const mid = (A: V3[]) => [0, 1, 2].map((k) => A.reduce((s, p) => s + p[k], 0) / A.length) as V3;
  const cp = mid(P), cq = mid(Q), Pc = P.map((p) => sub3(p, cp)), Qc = Q.map((q) => sub3(q, cq));
  const len2 = (A: V3[]) => A.reduce((s, p) => s + dot3(p, p), 0);
  const sp = len2(Pc), sq = len2(Qc);
  if (!(sp > 1e-18)) return null;
  const k = Math.sqrt(sq / sp);
  // A frame from two of the points (the farthest out, then the one most across it), in each
  const i = Pc.reduce((b, p, j) => (dot3(p, p) > dot3(Pc[b], Pc[b]) ? j : b), 0);
  const across = (j: number) => Math.hypot(...cross3(Pc[i], Pc[j]));
  const j = Pc.reduce((b, _, m) => (across(m) > across(b) ? m : b), 0);
  if (across(j) < 1e-9 * Math.max(1, sp)) return null; // (all in a line: the turn about it is unknown)
  const frame = (a: V3, b: V3): V3[] => {
    const e1 = norm3(a), e2 = norm3(sub3(b, e1.map((v) => v * dot3(b, e1)) as V3));
    return [e1, e2, cross3(e1, e2)];
  };
  const F = frame(Pc[i], Pc[j]), H = frame(Qc[i], Qc[j]);
  // R = H·Fᵀ (columns: H's axes against F's), M = k·R
  const M = [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => k * (H[0][r] * F[0][c] + H[1][r] * F[1][c] + H[2][r] * F[2][c])));
  const t = [0, 1, 2].map((r) => cq[r] - (M[r * 3] * cp[0] + M[r * 3 + 1] * cp[1] + M[r * 3 + 2] * cp[2])) as V3;
  const tol = 1e-6 * (1 + Math.sqrt(sq / Q.length) + Math.hypot(...cq));
  for (let m = 0; m < P.length; m++) {
    const p = P[m], q = Q[m];
    for (let r = 0; r < 3; r++) if (Math.abs(M[r * 3] * p[0] + M[r * 3 + 1] * p[1] + M[r * 3 + 2] * p[2] + t[r] - q[r]) > tol) return null;
  }
  return { M, t };
}

export function rotateShape<T extends Geom>(shape: T, angleDeg: number, center: V3, axis: V3): T {
  if (isMesh(shape)) {
    // Rodrigues' rotation about the axis through `center` (right-handed, like OpenCascade's).
    const [x, y, z] = norm3(axis), a = (angleDeg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), k = 1 - c;
    const M = [c + x * x * k, x * y * k - z * s, x * z * k + y * s, y * x * k + z * s, c + y * y * k, y * z * k - x * s, z * x * k - y * s, z * y * k + x * s, c + z * z * k];
    const mc = [0, 1, 2].map((r) => M[r * 3] * center[0] + M[r * 3 + 1] * center[1] + M[r * 3 + 2] * center[2]);
    return shape.transformed(M, [center[0] - mc[0], center[1] - mc[1], center[2] - mc[2]]) as T;
  }
  const [x, y, z] = norm3(axis), a = (angleDeg * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a), k = 1 - c;
  const R = [c + x * x * k, x * y * k - z * sn, x * z * k + y * sn, y * x * k + z * sn, c + y * y * k, y * z * k - x * sn, z * x * k - y * sn, z * y * k + x * sn, c + z * z * k];
  const rc = [0, 1, 2].map((r) => R[r * 3] * center[0] + R[r * 3 + 1] * center[1] + R[r * 3 + 2] * center[2]);
  return noteRigid(shape.clone().rotate(angleDeg, center, axis) as T, shape, R, [center[0] - rc[0], center[1] - rc[1], center[2] - rc[2]]);
}

/**
 * Mirror image across the plane through `point` with normal `normal`. Not noted as a rigid move:
 * the display meshes it again (reusing the original's triangles would show them inside out).
 */
export function mirrorShape<T extends Geom>(shape: T, point: V3, normal: V3): T {
  const n = norm3(normal);
  if (isMesh(shape)) {
    // p ↦ (I − 2nnᵀ)·p + 2(n·point)n
    const M = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => (i === j ? 1 : 0) - 2 * n[i] * n[j]));
    const d = 2 * dot3(n, point);
    return shape.transformed(M, [d * n[0], d * n[1], d * n[2]]) as T;
  }
  return shape.clone().mirror(n, point) as T;
}

/**
 * Per-axis scale that failed whole: the solid cut in half through its box's middle — across X, Y or Z, the first that
 * works — each half stretched and the two fused again. Round faces about different axes (a heart: two mirrored
 * ice-cream cones unioned, their cones turned opposite ways) can't all be cut away from their seams in one go; each
 * half has one. Null if no cut gives a valid solid of the stretched volume.
 */
function stretchInHalves(shape: Shape, f: V3, center: V3): Shape | null {
  if (isFaceShape(shape) || !(shape instanceof OcShape) || [...iterTopo(shape.wrapped, "solid")].length !== 1) return null;
  const [lo, hi] = shape.boundingBox.bounds;
  const mid: V3 = [0, 1, 2].map((i) => (lo[i] + hi[i]) / 2) as V3;
  const want = solidVolume(shape as Solid) * f[0] * f[1] * f[2];
  // Cuts across a plane the shape is mirrored in first (its faces' centres mirrored land on faces' centres: a heart's
  // middle — its two lobes apart), else the longest side first. (A heart a little taller than wide was cut across Z
  // first: the lobes not apart, each half stretched in pieces again and again — over a minute, then failed.)
  const centres = shape.faces.map((fc) => fc.center.toTuple() as V3);
  const tol = 1e-4 * Math.max(1, ...[0, 1, 2].map((i) => hi[i] - lo[i]));
  const mirrored = (k: number) => centres.every((c) => {
    const m: V3 = [...c] as V3;
    m[k] = 2 * mid[k] - c[k];
    return centres.some((d) => Math.hypot(...sub3(d, m)) < tol);
  });
  const sym = [0, 1, 2].map(mirrored);
  const order = [0, 1, 2].sort((a, b) => Number(sym[b]) - Number(sym[a]) || hi[b] - lo[b] - (hi[a] - lo[a]));
  for (const k of order) {
    try {
      const n: V3 = [0, 0, 0];
      n[k] = 1;
      const { above, below } = splitByPlane(shape as Solid, mid, n);
      if (!above || !below) continue;
      const [a, b] = [above, below].map((p) => stretchCurved(p, f, center));
      const fused = boolean("fuse", a as Shape3D, b as Shape3D) as Shape;
      if (isValidShape(fused) && [...iterTopo(fused.wrapped, "solid")].length === 1 && Math.abs(solidVolume(fused as Solid) - want) <= 1e-3 * Math.max(1, Math.abs(want))) return fused;
    } catch {
      // the next axis
    }
  }
  return null;
}

/**
 * Scale about `center` by per-axis factors. Equal factors work on any shape; different
 * ones rebuild the shape from its scaled corners, so they need flat faces and straight edges.
 */
/**
 * Per-axis scale of a shape with curved faces. OpenCascade's general-transform builder is not
 * in this build, so each face is rebuilt: flat faces from their stretched outlines; cylinders and
 * cones as exact rational B-splines (arcs around, straight along the axis); spheres, tori and
 * free-form faces converted to B-splines. Stretching B-spline control points along the axes is
 * exact. Edges are stretched the same way and shared between faces, then the faces are repaired
 * (trimming curves, seams, poles) and sewn back into a solid.
 */
function stretchCurved(shape: Shape, f: V3, center: V3, depth = 0, prisms = true): Shape {
  // Round things whose axis runs along X, Y or Z, the other two stretched alike, stay round — a cylinder stretched along
  // its own axis is still one (a pin made longer): rebuilt as a true cylinder / circle, radius × those two, not as
  // B-splines (booleans on them ~9× slower; holes, rims, radius dimensions no longer found)
  const roundAlong = (d: V3): number | null => {
    const k = [0, 1, 2].find((i) => Math.abs(Math.abs(d[i]) - 1) < 1e-9);
    if (k === undefined) return null;
    const [i, j] = [0, 1, 2].filter((x) => x !== k);
    return Math.abs(f[i] - f[j]) <= 1e-9 * Math.max(f[i], f[j]) ? f[i] : null;
  };
  const cylAxis = (face: Face): V3 | null => {
    if (face.geomType !== "CYLINDRE") return null;
    const ad = new oc.BRepAdaptor_Surface(face.wrapped, true), cyl = ad.Cylinder(), ax = cyl.Position(), d = ax.Direction();
    try {
      return [d.X(), d.Y(), d.Z()];
    } finally {
      for (const o of [d, ax, cyl, ad]) o.delete();
    }
  };
  const staysRound = (face: Face) => {
    const d = cylAxis(face);
    return !!d && roundAlong(d) !== null;
  };
  // A face that wraps all the way round its axis (it has a seam) can't be rebuilt reliably
  // (edges lying on the seam are ambiguous): halve the solid through that axis — away from the
  // seam — stretch each half, and fuse them back.
  const allRound = shape.faces.every((fc) => fc.geomType === "PLANE" || staysRound(fc));
  const wrap = !isFaceShape(shape) && shape.faces.length > 1 ? wrappingAxis(shape) : null;
  // Every round face staying round (a cylinder standing up, made taller): rebuilt whole first — no cut in half and fuse
  // (two booleans a solid: 21 parts scaled on Z alone took seconds); kept if it's valid with just the volume the
  // stretch gives, else the halves below
  if (wrap && depth < 4 && allRound) {
    try {
      const whole = stretchCurved(shape, f, center, 4, prisms);
      const want = solidVolume(shape as Solid) * f[0] * f[1] * f[2];
      if (isValidShape(whole) && Math.abs(solidVolume(whole as Solid) - want) <= 1e-5 * Math.max(1, Math.abs(want))) return whole;
    } catch {
      // (the halves below)
    }
  }
  let halves: { above: Solid | null; below: Solid | null } | null = null;
  if (wrap && depth < 4) {
    // Cut through the axis, well away from the seam (u = 0); OpenCascade's boolean can fail at
    // particular angles on free-form surfaces, so try a few (none working: rebuild it whole).
    for (const a of [Math.PI / 2 + 0.31, Math.PI / 2, Math.PI / 2 - 0.45, Math.PI / 2 + 0.8, 1.1]) {
      const d: V3 = [0, 1, 2].map((k) => wrap.X[k] * Math.cos(a) + wrap.Y[k] * Math.sin(a)) as V3;
      try {
        halves = splitByPlane(shape as Solid, wrap.O, cross3(wrap.N, d));
        break;
      } catch {
        // try the next angle
      }
    }
  }
  if (wrap && depth < 4 && halves) {
    const { above, below } = halves;
    const parts = [above, below].filter((p): p is Solid => !!p).map((p) => stretchCurved(p, f, center, depth + 1, prisms));
    if (parts.length === 1) return parts[0];
    let fused = boolean("fuse", parts[0] as Shape3D, parts[1] as Shape3D);
    // (the halves of a face that stayed round: one face again — a true cylinder is one face, as before the stretch)
    if (allRound) fused = (fused as Shape3D).simplify() as typeof fused;
    if (!isValidShape(fused as Shape)) throw new Error("Per-axis scale: the stretched halves did not join — use the same % for X, Y and Z");
    return fused as Shape;
  }
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  const map = (p: { X(): number; Y(): number; Z(): number }) =>
    keep(new oc.gp_Pnt(center[0] + (p.X() - center[0]) * f[0], center[1] + (p.Y() - center[1]) * f[1], center[2] + (p.Z() - center[2]) * f[2]));
  const fail = (why: string) => new Error(`Per-axis scale: ${why} — use the same % for X, Y and Z`);
  try {
    // Shared vertices / edges, so neighbouring faces stay connected.
    const vertices = new Map<string, unknown>();
    const vertexAt = (p: { X(): number; Y(): number; Z(): number }) => {
      const k = ptKey([p.X(), p.Y(), p.Z()]);
      if (!vertices.has(k)) vertices.set(k, keep(new oc.BRepBuilderAPI_MakeVertex(p as never)).Vertex());
      return { v: vertices.get(k), k };
    };
    // Bucketed by hash, matched with IsSame (hashes can collide).
    type Built = { edge: { Reversed(): never }; a: string; b: string } | null;
    const edges = new Map<number, { src: { IsSame(o: unknown): boolean }; out: Built }[]>();
    const stretchedEdge = (e: { hashCode: number; wrapped: unknown }): Built => {
      const src = e.wrapped as { IsSame(o: unknown): boolean };
      const bucket = edges.get(e.hashCode) ?? [];
      edges.set(e.hashCode, bucket);
      const hit = bucket.find((b) => b.src.IsSame(src));
      if (hit) return hit.out;
      const out = buildEdge(e);
      bucket.push({ src, out });
      return out;
    };
    const buildEdge = (e: { wrapped: unknown }): Built => {
      if (oc.BRep_Tool.Degenerated(e.wrapped as never)) return null;
      const c = oc.BRep_Tool.Curve(e.wrapped as never, 0, 0);
      if (!c.returnValue || (c.returnValue as unknown as { IsNull?: () => boolean }).IsNull?.()) return null; // degenerate (a pole): rebuilt by the face repair
      // (Geometry that ends up in the new shape is not freed here.)
      const bs = oc.GeomConvert.CurveToBSplineCurve(keep(new oc.Geom_TrimmedCurve(c.returnValue, c.First, c.Last, true, true)) as never);
      for (let i = 1; i <= bs.NbPoles(); i++) bs.SetPole(i, map(keep(bs.Pole(i))));
      // (its ends where the curve starts and ends: on its end control points unless the B-spline isn't clamped)
      let end0 = keep(bs.Value(bs.FirstParameter())), end1 = keep(bs.Value(bs.LastParameter()));
      // Its corners: the edge's own vertices (start: FORWARD, end: REVERSED on its forward copy), stretched — the edges
      // next to it share them exactly. Where the curve ends can be off them within tolerance (an offset surface's edges, a
      // boolean's: up to ~0.0001 mm, past ptKey's 0.00001 — the neighbours' ends then didn't match, "a face outline could
      // not be rebuilt"): its end control points moved onto them.
      const corner: { a?: unknown; b?: unknown } = {};
      const vx = keep(new oc.TopExp_Explorer((e.wrapped as { Oriented(o: unknown): never }).Oriented(oc.TopAbs_Orientation.TopAbs_FORWARD), oc.TopAbs_ShapeEnum.TopAbs_VERTEX, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
      for (; vx.More(); vx.Next()) {
        const v = vx.Current() as { Orientation(): unknown };
        if (v.Orientation() === oc.TopAbs_Orientation.TopAbs_FORWARD) corner.a ??= v;
        else if (v.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED) corner.b ??= v;
      }
      if (corner.a && corner.b) {
        const at0 = map(keep(oc.BRep_Tool.Pnt(oc.TopoDS.Vertex(corner.a as never)))), at1 = map(keep(oc.BRep_Tool.Pnt(oc.TopoDS.Vertex(corner.b as never))));
        if (end0.Distance(at0) < 1e-2 && end1.Distance(at1) < 1e-2) {
          if (end0.Distance(at0) > 1e-9) bs.SetPole(1, at0);
          if (end1.Distance(at1) > 1e-9) bs.SetPole(bs.NbPoles(), at1);
          [end0, end1] = [at0, at1];
        }
      }
      const p0 = vertexAt(end0), p1 = vertexAt(end1);
      // A circle (arc) whose axis runs along X / Y / Z, the other two stretched alike: still a circle, the same way round
      if ((e as { geomType?: string }).geomType === "CIRCLE") {
        const ad = keep(new oc.BRepAdaptor_Curve(e.wrapped as never)), circ = keep(ad.Circle()), ax = keep(circ.Position());
        const n = keep(ax.Direction()), k = roundAlong([n.X(), n.Y(), n.Z()]);
        if (k !== null) {
          const ax2 = keep(new oc.gp_Ax2(map(keep(ax.Location())) as never, n, keep(ax.XDirection())));
          const mc = keep(new oc.BRepBuilderAPI_MakeEdge(keep(new oc.gp_Circ(ax2, circ.Radius() * k)) as never, p0.v as never, p1.v as never));
          if (mc.IsDone()) return { edge: mc.Edge() as { Reversed(): never }, a: p0.k, b: p1.k };
        }
      }
      // A straight edge stays one (stretched, a line is still a line): as a spline it was no reference for a guide,
      // a dimension, a slide... ("Box 1" filleted, then scaled per axis: all its edges splines)
      if ((e as { geomType?: string }).geomType === "LINE") {
        if (p0.k !== p1.k) {
          const ml = keep(new oc.BRepBuilderAPI_MakeEdge(p0.v as never, p1.v as never));
          if (ml.IsDone()) return { edge: ml.Edge() as { Reversed(): never }, a: p0.k, b: p1.k };
        }
      }
      // Explicit end parameters: on a closed curve (a full circle) both ends are the same vertex.
      let mk = keep(new oc.BRepBuilderAPI_MakeEdge(bs as never, p0.v as never, p1.v as never, bs.FirstParameter(), bs.LastParameter()));
      if (!mk.IsDone()) {
        // (a vertex shared with the edge next to it is where that edge ends — up to 0.00001 mm from this one's end, past
        // the vertex's tolerance: a boolean's intersection curves meet that loosely. Its end control points moved onto the
        // vertices, again)
        const at0 = keep(oc.BRep_Tool.Pnt(p0.v as never)), at1 = keep(oc.BRep_Tool.Pnt(p1.v as never));
        if (end0.Distance(at0) < 1e-4 && end1.Distance(at1) < 1e-4 && p0.k !== p1.k) {
          bs.SetPole(1, at0);
          bs.SetPole(bs.NbPoles(), at1);
          mk = keep(new oc.BRepBuilderAPI_MakeEdge(bs as never, p0.v as never, p1.v as never, bs.FirstParameter(), bs.LastParameter()));
        }
      }
      if (!mk.IsDone()) throw fail("an edge could not be rebuilt");
      return { edge: mk.Edge() as { Reversed(): never }, a: p0.k, b: p1.k };
    };
    const REVERSED = oc.TopAbs_Orientation.TopAbs_REVERSED;
    // INTERNAL / EXTERNAL wires and edges (leftovers embedded in a face) are not boundaries.
    const bounding = (s: { Orientation(): unknown }) => s.Orientation() === REVERSED || s.Orientation() === oc.TopAbs_Orientation.TopAbs_FORWARD;
    // Every edge use in order (a seam is used twice, once each way), with its orientation.
    const explore = (shape: unknown, kind: "TopAbs_WIRE" | "TopAbs_EDGE") => {
      const out: { Orientation(): unknown; Reversed(): unknown }[] = [];
      const ex = keep(new oc.TopExp_Explorer(shape as never, oc.TopAbs_ShapeEnum[kind], oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
      for (; ex.More(); ex.Next()) out.push(ex.Current() as never);
      return out;
    };
    const wireOf = (w: unknown) => {
      // Oriented edge uses with their start / end vertices, chained end to end (MakeWire only
      // accepts an edge that connects to what it has so far).
      const uses = explore(w, "TopAbs_EDGE").filter(bounding).flatMap((use) => {
        const ne = stretchedEdge(cast(use as never) as unknown as { hashCode: number; wrapped: unknown });
        if (!ne) return [];
        const rev = use.Orientation() === REVERSED;
        return [{ edge: rev ? oc.TopoDS.Edge(ne.edge.Reversed()) : ne.edge, from: rev ? ne.b : ne.a, to: rev ? ne.a : ne.b }];
      });
      if (!uses.length) return null; // only internal edges: not an outline
      const mk = keep(new oc.BRepBuilderAPI_MakeWire());
      let end: string | null = null;
      while (uses.length) {
        let i: number = end === null ? 0 : uses.findIndex((u) => u.from === end);
        if (i < 0) i = 0;
        const u: (typeof uses)[number] = uses.splice(i, 1)[0];
        mk.Add(u.edge as never);
        if (!mk.IsDone()) throw fail("a face outline could not be rebuilt");
        end = u.to;
      }
      return mk.Wire();
    };
    /** A cylinder face staying round: its stretched cylinder (axis moved, radius × the two alike, its frame's handedness kept). */
    const roundCylinder = (face: Face): unknown => {
      const ad = keep(new oc.BRepAdaptor_Surface(face.wrapped, true)), cyl = keep(ad.Cylinder()), ax = keep(cyl.Position());
      const d = keep(ax.Direction()), k = roundAlong([d.X(), d.Y(), d.Z()])!;
      const ax3 = keep(new oc.gp_Ax3(map(keep(ax.Location())) as never, d, keep(ax.XDirection())));
      if (!ax.Direct()) ax3.YReverse();
      return new oc.Geom_CylindricalSurface(ax3, cyl.Radius() * k); // (not freed: the new face uses it)
    };
    /**
     * A wall swept straight along a line (a pushed outline's side: a B-spline slid along its direction) stretched: still
     * one — its curve's control points moved, its direction stretched — made as a prism of that curve. As a B-spline
     * surface (stretchedSurface) it came out exact too, but the mesher filled it: 21 small parts made 10× taller on Z,
     * 860 triangles a wall → 55 000, ~4 s; as an extrusion the mesher knows it's straight along it. Null if not one.
     */
    const prismSurface = (face: Face): unknown => {
      if (!prisms || face.geomType !== "EXTRUSION_SURFACE") return null;
      const ad = keep(new oc.BRepAdaptor_Surface(face.wrapped, true)), basis = keep(ad.BasisCurve());
      if (basis.GetType() !== oc.GeomAbs_CurveType.GeomAbs_BSplineCurve) return null;
      const c = keep(new oc.Geom_BSplineCurve(keep(basis.BSpline()))); // (a copy: never edit the shape's own curve)
      for (let i = 1; i <= c.NbPoles(); i++) c.SetPole(i, map(keep(c.Pole(i))) as never);
      const d = keep(ad.Direction()), D: V3 = [d.X() * f[0], d.Y() * f[1], d.Z() * f[2]];
      const edge = keep(new oc.BRepBuilderAPI_MakeEdge(c as never, c.FirstParameter(), c.LastParameter()));
      if (!edge.IsDone()) return null;
      const prism = keep(new oc.BRepPrimAPI_MakePrism(edge.Edge(), keep(new oc.gp_Vec(D[0], D[1], D[2])), false, false));
      const ex = keep(new oc.TopExp_Explorer(prism.Shape(), oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
      return ex.More() ? oc.BRep_Tool.Surface(oc.TopoDS.Face(ex.Current())) : null; // (not freed: the new face uses it)
    };
    type Outline = NonNullable<ReturnType<typeof wireOf>>;
    /** A curved face on `surf` with these outlines, its trimming curves made on the new surface. */
    const curvedFace = (surf: unknown, outer: Outline, holes: Outline[]) => {
      let mk = keep(new oc.BRepBuilderAPI_MakeFace(surf as never, outer, true));
      for (const h of holes) mk.Add(h);
      if (!mk.IsDone()) throw fail("a face could not be rebuilt");
      // Trimming curves on the new surface, pole edges, connections — per outline. (ShapeFix_Face
      // would also "fix" outline directions, which are already right here, and flips some wrongly.)
      const raw = mk.Face();
      const fixed = explore(raw, "TopAbs_WIRE").map((w) => {
        const sfw = keep(new oc.ShapeFix_Wire(oc.TopoDS.Wire(w as never), raw, 1e-6));
        sfw.Perform();
        // Perform() skips these when the outline looks unordered in (u, v) — which a missing
        // pole edge makes it — so run them explicitly: shift trimming curves across the seam,
        // add degenerate pole edges, close the remaining gaps.
        sfw.FixShifted();
        sfw.FixDegenerated();
        sfw.FixLacking(true);
        sfw.FixClosed();
        return sfw.Wire();
      });
      mk = keep(new oc.BRepBuilderAPI_MakeFace(surf as never, fixed[0], true));
      for (const w of fixed.slice(1)) mk.Add(w);
      if (!mk.IsDone()) throw fail("a face could not be rebuilt");
      return mk.Face();
    };
    // (the faces kept too: sewn again more loosely if some edges stay apart — see below)
    const built: unknown[] = [];
    const sewing = { Add: (x: unknown) => void built.push(x) };
    let lastSurface: unknown = null;
    for (const face of shape.faces) {
      // Outlines as seen on the face's surface (unflipped face); the flip is put back at the end.
      const flipped = (face.wrapped as unknown as { Orientation(): unknown }).Orientation() === REVERSED;
      const fwd = (face.wrapped as unknown as { Oriented(o: unknown): unknown }).Oriented(oc.TopAbs_Orientation.TopAbs_FORWARD);
      const [outer, ...holes] = explore(fwd, "TopAbs_WIRE").filter(bounding).map(wireOf).filter((w) => w !== null);
      let mk;
      if (face.geomType === "PLANE") {
        // The stretched plane: through the stretched origin, normal scaled by 1 / f.
        const ad = keep(new oc.BRepAdaptor_Surface(face.wrapped, true));
        const pos = keep(keep(ad.Plane()).Position());
        const n = keep(pos.Direction());
        const pln = keep(new oc.gp_Pln(map(keep(pos.Location())) as never, keep(new oc.gp_Dir(n.X() / f[0], n.Y() / f[1], n.Z() / f[2]))));
        mk = keep(new oc.BRepBuilderAPI_MakeFace(pln, outer, true));
      } else {
        const round = staysRound(face) ? roundCylinder(face) : prismSurface(face);
        const surf = round ?? stretchedSurface(face, keep, map, shape.faces.length === 1);
        if (!surf) throw fail(`${face.geomType.toLowerCase().replace("cylindre", "cylinder")} faces are not supported`);
        lastSurface = surf;
        if (!round && shape.faces.length > 1 && coversItsRectangle(face)) {
          // The face is its surface's whole (u, v) rectangle (e.g. the wrap-around side of an
          // extruded closed curve): build it from the new surface's own bounds — seam included —
          // with no outline repair; sewing joins it to its neighbours.
          const b = (surf as { Bounds(a: number, b: number, c: number, d: number): { U1: number; U2: number; V1: number; V2: number } }).Bounds(0, 0, 0, 0);
          const nat = keep(new oc.BRepBuilderAPI_MakeFace(surf as never, b.U1, b.U2, b.V1, b.V2, 1e-7));
          if (nat.IsDone()) {
            const nf = nat.Face();
            sewing.Add(flipped ? oc.TopoDS.Face(nf.Reversed()) : nf);
            continue;
          }
        }
        // Checked before the face is made (making it raises the shared edges' tolerances for good): a surface away from
        // the stretched outline (the wrong part — a torus across its seam once lost half: edges 2.8 mm off, the solid
        // "valid" but no longer cut) is swapped for one fitted through points of the old surface, stretched;
        // still off: refused, nothing changed.
        let use = surf;
        if (outlineGap(surf, [outer, ...holes]) > STRETCH_GAP) {
          const fit = fittedStretchedSurface(face, keep, map);
          if (!fit || outlineGap(fit, [outer, ...holes]) > STRETCH_GAP) throw fail(`a ${face.geomType.toLowerCase().replace(/_/g, " ")} face came out away from its edges`);
          use = lastSurface = fit;
        }
        const nf = curvedFace(use, outer, holes);
        sewing.Add(flipped ? oc.TopoDS.Face(nf.Reversed()) : nf);
        continue;
      }
      for (const h of holes) mk.Add(h);
      if (!mk.IsDone()) throw fail("a face could not be rebuilt");
      const nf = mk.Face();
      sewing.Add(flipped ? oc.TopoDS.Face(nf.Reversed()) : nf);
    }
    // Sewn within 0.0001 mm; edges still apart (a face refitted through points — fittedStretchedSurface, to ~1e-4 — its
    // edges just past that: an open skin, "not a valid shape"): again within 0.001, then 0.01 mm (STRETCH_GAP — an edge
    // further off is refused below anyway)
    const sewAt = (tol: number) => {
      const sw = keep(new oc.BRepBuilderAPI_Sewing(tol, true, true, true, false));
      for (const x of built) sw.Add(x as never);
      sw.Perform(keep(new oc.Message_ProgressRange()));
      return sw;
    };
    let sewing2 = sewAt(1e-4);
    for (const tol of [1e-3, STRETCH_GAP]) if (sewing2.NbFreeEdges() > 0 && !isFaceShape(shape)) sewing2 = sewAt(tol);
    const sewn = sewing2.SewedShape();
    let result: Shape;
    if (isFaceShape(shape)) {
      result = cast(sewn) as Shape;
    } else {
      // A single closed face (whole sphere / torus) sews to a face, not a shell: shell its surface.
      const shells = shape.faces.length === 1 && lastSurface ? [keep(new oc.BRepBuilderAPI_MakeShell(lastSurface as never, false)).Shell()] : [...iterTopo(sewn, "shell")];
      if (shells.length !== 1) throw fail("the stretched faces did not close up");
      const solid = keep(new oc.BRepBuilderAPI_MakeSolid(oc.TopoDS.Shell(shells[0] as never))).Solid();
      oc.BRepLib.OrientClosedSolid(solid);
      result = cast(solid) as Shape;
    }
    if (!isValidShape(result) && !isFaceShape(shape)) {
      // (ShapeFix: often only an edge's trimming curve on a face to redo — kept only with just the volume the stretch gives)
      const fixed = mended(result as unknown as Shape3D) as unknown as Shape, want = solidVolume(shape as Solid) * f[0] * f[1] * f[2];
      if (isValidShape(fixed) && Math.abs(solidVolume(fixed as Solid) - want) <= 1e-5 * Math.max(1, Math.abs(want))) result = fixed;
    }
    if (!isValidShape(result)) throw fail("the stretched result is not a valid shape");
    // ("valid" also when an edge's tolerance grew to cover a face that missed it: not cut / joined right afterwards)
    if (maxEdgeTolerance(result) > Math.max(STRETCH_GAP, 2 * maxEdgeTolerance(shape))) throw fail("an edge came out away from its faces");
    return result;
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/** A stretched face this far (mm) from its own edges, or an edge with this tolerance, is wrong (sound ones: ~1e-7). */
const STRETCH_GAP = 0.01;

/** How far a surface lies from outlines meant to be on it (mm, sampled along each edge): ~0 when they fit. */
function outlineGap(surf: unknown, wires: unknown[]): number {
  let gap = 0;
  for (const e of wires.flatMap((w) => (cast(w as never) as Wire).edges)) {
    if (oc.BRep_Tool.Degenerated(e.wrapped)) continue;
    for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const [x, y, z] = e.pointAt(t).toTuple();
      const p = new oc.gp_Pnt(x, y, z), pr = new oc.GeomAPI_ProjectPointOnSurf(p, surf as never);
      try {
        if (pr.NbPoints() > 0) gap = Math.max(gap, pr.LowerDistance());
      } finally {
        pr.delete();
        p.delete();
      }
    }
  }
  return gap;
}

/** The largest edge tolerance of a shape (mm): OpenCascade grows it to cover a gap between an edge and its faces. */
function maxEdgeTolerance(shape: Shape): number {
  return Math.max(0, ...shape.edges.map((e) => oc.BRep_Tool.Tolerance(oc.TopoDS.Edge(e.wrapped))));
}

/**
 * A face's surface stretched, the other way: a 25 × 25 grid of its points (over the part the face covers) stretched
 * and a B-spline fitted through them (to 1e-4 mm). Null if the fit fails (e.g. a pole folds a row of the grid).
 */
function fittedStretchedSurface(face: Face, keep: <T>(o: T) => T, map: (p: { X(): number; Y(): number; Z(): number }) => unknown): unknown {
  const ad = keep(new oc.BRepAdaptor_Surface(face.wrapped, true));
  const u0 = ad.FirstUParameter(), u1 = ad.LastUParameter(), v0 = ad.FirstVParameter(), v1 = ad.LastVParameter();
  if (![u0, u1, v0, v1].every(Number.isFinite)) return null;
  const N = 24;
  const pts = keep(new oc.NCollection_Array2_gp_Pnt(1, N + 1, 1, N + 1));
  for (let i = 0; i <= N; i++)
    for (let j = 0; j <= N; j++) pts.SetValue(i + 1, j + 1, map(keep(ad.Value(u0 + ((u1 - u0) * i) / N, v0 + ((v1 - v0) * j) / N))) as never);
  try {
    const fit = new oc.GeomAPI_PointsToBSplineSurface(pts, 3, 8, oc.GeomAbs_Shape.GeomAbs_C2, 1e-4); // (not freed: the new face uses its surface)
    return fit.IsDone() ? fit.Surface() : null;
  } catch {
    return null;
  }
}

/**
 * True if a face is its surface's whole (u, v) rectangle (no trimming beyond its parameter bounds)
 * and has no collapsed (pole) edges — those still go through the outline repair.
 */
function coversItsRectangle(face: Face): boolean {
  if (face.edges.some((e) => oc.BRep_Tool.Degenerated(e.wrapped))) return false;
  const ad = new oc.BRepAdaptor_Surface(face.wrapped, true);
  try {
    const mk = new oc.BRepBuilderAPI_MakeFace(oc.BRep_Tool.Surface(face.wrapped), ad.FirstUParameter(), ad.LastUParameter(), ad.FirstVParameter(), ad.LastVParameter(), 1e-7);
    try {
      if (!mk.IsDone()) return false;
      const full = measureArea(cast(mk.Face()) as Face), area = Math.abs(measureArea(face));
      return area > 1e-9 && Math.abs(full - area) < 1e-6 * area;
    } finally {
      mk.delete();
    }
  } catch {
    return false;
  } finally {
    ad.delete();
  }
}

/** Axis of the first curved face of `shape` that wraps all the way round (has a seam edge), or null. */
function wrappingAxis(shape: Shape): { O: V3; N: V3; X: V3; Y: V3 } | null {
  for (const face of shape.faces) {
    const kind = face.geomType;
    if (kind !== "SPHERE" && kind !== "CYLINDRE" && kind !== "CONE" && kind !== "TORUS") continue;
    const seam = face.edges.find((e) => oc.BRep_Tool.IsClosed(e.wrapped, face.wrapped));
    if (!seam) continue;
    const ad = new oc.BRepAdaptor_Surface(face.wrapped, true);
    try {
      const g = kind === "SPHERE" ? ad.Sphere() : kind === "CYLINDRE" ? ad.Cylinder() : kind === "CONE" ? coneOf(face) : ad.Torus();
      const ax = g.Position();
      const v3 = (d: { X(): number; Y(): number; Z(): number }): V3 => [d.X(), d.Y(), d.Z()];
      const out = { O: v3(ax.Location()), N: v3(ax.Direction()), X: v3(ax.XDirection()), Y: v3(ax.YDirection()) };
      ax.delete();
      g.delete();
      return out;
    } finally {
      ad.delete();
    }
  }
  return null;
}

/** A face's surface as a B-spline with its control points stretched by `map`; null if unsupported. */
function stretchedSurface(face: Face, keep: <T>(o: T) => T, map: (p: { X(): number; Y(): number; Z(): number }) => unknown, whole = false): unknown {
  let bs;
  if (face.geomType === "CYLINDRE" || face.geomType === "CONE") {
    bs = ruledCircularSurface(face, keep);
  } else if (face.geomType === "EXTRUSION_SURFACE") {
    bs = extrudedSurface(face, keep);
  } else {
    // Only the part the face covers: no wrap-around, so edges on the old seam are unambiguous.
    // (A lone closed face — a whole sphere / torus — keeps its whole, closed surface.)
    // Trimmed first, then converted: a torus / sphere / revolve as a B-spline isn't parametrised by angle,
    // so cutting the converted one at the face's angles took the wrong part (a torus face across its seam
    // lost its lower half — edges left 2.8 mm off it, a thigh scaled along Y could no longer be cut).
    const surface = oc.BRep_Tool.Surface(face.wrapped);
    const ad = keep(new oc.BRepAdaptor_Surface(face.wrapped, true));
    if (!whole) {
      try {
        const trimmed = keep(new oc.Geom_RectangularTrimmedSurface(surface, ad.FirstUParameter(), ad.LastUParameter(), ad.FirstVParameter(), ad.LastVParameter(), true, true));
        bs = oc.GeomConvert.SurfaceToBSplineSurface(trimmed as never);
      } catch {
        bs = undefined;
      }
    }
    if (!bs) {
      try {
        bs = oc.GeomConvert.SurfaceToBSplineSurface(surface);
      } catch {
        return null;
      }
      if (!whole) {
        try {
          bs.Segment(ad.FirstUParameter(), ad.LastUParameter(), ad.FirstVParameter(), ad.LastVParameter());
        } catch {
          // keep the whole surface
        }
      }
    }
  }
  if (!bs) return null;
  for (let u = 1; u <= bs.NbUPoles(); u++) for (let v = 1; v <= bs.NbVPoles(); v++) bs.SetPole(u, v, map(keep(bs.Pole(u, v))) as never);
  return bs;
}

/**
 * Exact B-spline of the part of a linear-extrusion surface (a B-spline curve swept along a
 * direction, e.g. the side of a pushed/pulled free-form face) a face spans: the curve's control
 * points at the face's two ends along the sweep (or at `along`, a range of the sweep parameter).
 * Null for other base curves.
 */
function extrudedSurface(face: Face, keep: <T>(o: T) => T, along?: [number, number]) {
  const ad = keep(new oc.BRepAdaptor_Surface(face.wrapped, true));
  const basis = keep(ad.BasisCurve());
  if (basis.GetType() !== oc.GeomAbs_CurveType.GeomAbs_BSplineCurve) return null;
  const c = keep(new oc.Geom_BSplineCurve(keep(basis.BSpline()))); // a copy: never edit the shape's own curve
  const u0 = ad.FirstUParameter(), u1 = ad.LastUParameter(), v0 = ad.FirstVParameter(), v1 = ad.LastVParameter();
  if (![u0, u1, v0, v1].every(Number.isFinite) || u1 - u0 < 1e-12 || v1 - v0 < 1e-9) return null;
  // A face that wraps all the way round (seam) keeps the whole closed curve, made periodic so the
  // seam repairs cleanly; otherwise just the part the face covers.
  const wraps = face.edges.some((e) => oc.BRep_Tool.IsClosed(e.wrapped, face.wrapped));
  if (c.IsPeriodic()) c.SetNotPeriodic();
  if (!wraps) {
    try {
      c.Segment(u0, u1);
    } catch {
      // the face spans the whole curve
    }
  }
  const d = keep(ad.Direction());
  const D: V3 = [d.X(), d.Y(), d.Z()];
  const n = c.NbPoles(), nk = c.NbKnots();
  const poles = keep(new oc.NCollection_Array2_gp_Pnt(1, n, 1, 2));
  const weights = keep(new oc.NCollection_Array2_double(1, n, 1, 2));
  const [w0, w1] = along ?? [v0, v1];
  [w0, w1].forEach((v, j) => {
    for (let i = 1; i <= n; i++) {
      const p = keep(c.Pole(i));
      poles.SetValue(i, j + 1, keep(new oc.gp_Pnt(p.X() + D[0] * v, p.Y() + D[1] * v, p.Z() + D[2] * v)));
      weights.SetValue(i, j + 1, c.Weight(i));
    }
  });
  const uk = keep(new oc.NCollection_Array1_double(1, nk)), um = keep(new oc.NCollection_Array1_int(1, nk));
  for (let i = 1; i <= nk; i++) {
    uk.SetValue(i, c.Knot(i));
    um.SetValue(i, c.Multiplicity(i));
  }
  const vk = keep(new oc.NCollection_Array1_double(1, 2)), vm = keep(new oc.NCollection_Array1_int(1, 2));
  vk.SetValue(1, w0);
  vk.SetValue(2, w1);
  vm.SetValue(1, 2);
  vm.SetValue(2, 2);
  const surf = new oc.Geom_BSplineSurface(poles, weights, uk, vk, um, vm, c.Degree(), 1, false, false);
  if (wraps) {
    try {
      surf.SetUPeriodic();
    } catch {
      // not closed smoothly: leave it clamped
    }
  }
  // The adaptor's basis curve / direction may be in the face's local frame: check against the
  // real surface and apply the face's placement if needed.
  const um0 = (u0 + u1) / 2, vm0 = (v0 + v1) / 2;
  const at = (s: { Value(u: number, v: number): { X(): number; Y(): number; Z(): number } }) => {
    const p = keep(s.Value(um0, vm0));
    return [p.X(), p.Y(), p.Z()];
  };
  const want = at(ad as never), got = () => at(surf as never);
  const close = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-6 * Math.max(1, Math.hypot(...a));
  if (!close(got(), want)) {
    surf.Transform(keep(ad.Trsf()));
    if (!close(got(), want)) return null;
  }
  return surf;
}

/**
 * Exact rational B-spline of the part of a cylinder / cone a face spans: quadratic arcs (at most
 * 90° each) around the axis, straight between the face's two end circles.
 */
function ruledCircularSurface(face: Face, keep: <T>(o: T) => T) {
  const ad = keep(new oc.BRepAdaptor_Surface(face.wrapped, true));
  const cone = face.geomType === "CONE";
  const g = keep(cone ? coneOf(face) : ad.Cylinder());
  const ax = keep(g.Position());
  const v3 = (d: { X(): number; Y(): number; Z(): number }): V3 => [d.X(), d.Y(), d.Z()];
  const O = v3(keep(ax.Location())), N = v3(keep(ax.Direction())), X = v3(keep(ax.XDirection())), Y = v3(keep(ax.YDirection()));
  const u0 = ad.FirstUParameter(), u1 = ad.LastUParameter(), v0 = ad.FirstVParameter(), v1 = ad.LastVParameter();
  if (![u0, u1, v0, v1].every(Number.isFinite) || u1 - u0 < 1e-9 || v1 - v0 < 1e-9) return null;
  // Point on the surface at angle u, radius r, height h along the axis.
  const R = cone ? (g as { RefRadius(): number }).RefRadius() : (g as { Radius(): number }).Radius();
  const ang = cone ? (g as { SemiAngle(): number }).SemiAngle() : 0;
  const ring = (v: number) => ({ r: R + v * Math.sin(ang), h: v * Math.cos(ang) });
  const at = (u: number, r: number, h: number, scale = 1): V3 =>
    [0, 1, 2].map((k) => O[k] + N[k] * h + (X[k] * Math.cos(u) + Y[k] * Math.sin(u)) * r * scale) as V3;
  const segs = Math.max(1, Math.ceil((u1 - u0) / (Math.PI / 2) - 1e-9));
  const du = (u1 - u0) / segs, w = Math.cos(du / 2);
  const nu = 2 * segs + 1;
  const poles = keep(new oc.NCollection_Array2_gp_Pnt(1, nu, 1, 2));
  const weights = keep(new oc.NCollection_Array2_double(1, nu, 1, 2));
  [v0, v1].forEach((v, j) => {
    const { r, h } = ring(v);
    for (let i = 0; i < nu; i++) {
      const mid = i % 2 === 1;
      const p = at(u0 + (i * du) / 2, r, h, mid ? 1 / w : 1);
      poles.SetValue(i + 1, j + 1, keep(new oc.gp_Pnt(...p)));
      weights.SetValue(i + 1, j + 1, mid ? w : 1);
    }
  });
  const uk = keep(new oc.NCollection_Array1_double(1, segs + 1)), um = keep(new oc.NCollection_Array1_int(1, segs + 1));
  for (let i = 0; i <= segs; i++) {
    uk.SetValue(i + 1, u0 + i * du);
    um.SetValue(i + 1, i === 0 || i === segs ? 3 : 2);
  }
  const vk = keep(new oc.NCollection_Array1_double(1, 2)), vm = keep(new oc.NCollection_Array1_int(1, 2));
  vk.SetValue(1, v0);
  vk.SetValue(2, v1);
  vm.SetValue(1, 2);
  vm.SetValue(2, 2);
  return new oc.Geom_BSplineSurface(poles, weights, uk, vk, um, vm, 2, 1, false, false);
}

/**
 * A whole sphere scaled by `f` about `center` with two of the factors the same (Scale Z only — an egg; X and Y alike — a
 * lentil): the ellipsoid round the other axis, made as a half ellipse revolved — its surface exact, as the Sphere tool's.
 * Null if it isn't a whole sphere or the three factors all differ (no axis it's round about: stretched as anything else).
 */
function stretchedSphere(shape: Solid, f: V3, center: V3): Solid | null {
  const sph = sphereOf(shape);
  if (!sph) return null;
  const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(a, b);
  const odd = same(f[1], f[2]) ? 0 : same(f[0], f[2]) ? 1 : same(f[0], f[1]) ? 2 : -1;
  if (odd < 0) return null;
  const k = odd as 0 | 1 | 2, j = ((k + 1) % 3) as 0 | 1 | 2;
  const A: V3 = [0, 0, 0], B: V3 = [0, 0, 0];
  A[k] = 1;
  B[j] = 1;
  const c = [0, 1, 2].map((i) => center[i] + (sph.center[i] - center[i]) * f[i]) as V3;
  const ra = sph.r * f[k], rb = sph.r * f[j];
  // (from the pole at −A round the +B side to +A; the ellipse's major axis the longer of the two)
  const arc = ra >= rb ? makeEllipseArc(ra, rb, 0, Math.PI, c, cross3(A, B), A) : makeEllipseArc(rb, ra, -Math.PI / 2, Math.PI / 2, c, cross3(B, A), B);
  const pole = (s: number) => new Vector([c[0] + s * ra * A[0], c[1] + s * ra * A[1], c[2] + s * ra * A[2]]);
  const solid = revolution(makeFace(assembleWire([arc, makeLine(pole(1), pole(-1))])), c, A, 360) as Solid;
  const want = (4 / 3) * Math.PI * ra * rb * rb;
  return isValidShape(solid) && Math.abs(solidVolume(solid) - want) <= 1e-6 * want ? solid : null;
}

/** A curved edge stretched (`map`: an affine map, e.g. a per-axis scale): its B-spline's control points mapped — exact. */
function stretchedCurve(e: Edge, map: (p: V3) => V3): Edge {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const c = oc.BRep_Tool.Curve(e.wrapped, 0, 0);
    const bs = oc.GeomConvert.CurveToBSplineCurve(keep(new oc.Geom_TrimmedCurve(c.returnValue, c.First, c.Last, true, true)) as never);
    for (let i = 1; i <= bs.NbPoles(); i++) {
      const p = keep(bs.Pole(i));
      bs.SetPole(i, keep(new oc.gp_Pnt(...map([p.X(), p.Y(), p.Z()]))));
    }
    return cast(keep(new oc.BRepBuilderAPI_MakeEdge(bs as never)).Edge()) as Edge;
  } finally {
    tmp.forEach((o) => o.delete());
  }
}

export function scaleShape<T extends Geom>(shape: T, f: V3, center: V3): T;
export function scaleShape(shape: Geom, f: V3, center: V3): Geom {
  if (f.some((k) => !(k > 1e-6))) throw new Error("Scale must be greater than 0");
  if (isMesh(shape)) return shape.transformed([f[0], 0, 0, 0, f[1], 0, 0, 0, f[2]], [center[0] * (1 - f[0]), center[1] * (1 - f[1]), center[2] * (1 - f[2])]);
  if (Math.abs(f[0] - f[1]) < 1e-9 && Math.abs(f[1] - f[2]) < 1e-9) {
    // (evenly: noted as a moved copy that grew — drawn with its triangles, scaled; e.g. Macro → Random's copies)
    const k = f[0];
    return noteRigid(shape.clone().scale(k, center) as Shape, shape, [k, 0, 0, 0, k, 0, 0, 0, k], [center[0] * (1 - k), center[1] * (1 - k), center[2] * (1 - k)]);
  }
  if (shape instanceof Wire) {
    // A path of straight lines stretches point by point, a curve by its control points (exact: a B-spline stretched is
    // one — the Nut and bolt coil made longer / wider for a spring); arcs would turn into ellipses.
    if (shape.edges.some((e) => e.geomType === "CIRCLE" || e.geomType === "ELLIPSE")) throw new Error("Scale: a path with arcs can only be scaled evenly (the same % in X, Y and Z)");
    const map = (p: V3): V3 => [center[0] + (p[0] - center[0]) * f[0], center[1] + (p[1] - center[1]) * f[1], center[2] + (p[2] - center[2]) * f[2]];
    return assembleWire(shape.edges.map((e) => (e.geomType === "LINE" ? makeLine(map(e.startPoint.toTuple() as V3), map(e.endPoint.toTuple() as V3)) : stretchedCurve(e, map))));
  }
  // A whole sphere stretched the same in two directions: an ellipsoid round the third — a half ellipse revolved, exact
  // (stretched as below its surface comes back refitted as B-splines)
  const spheroid = isFaceShape(shape) ? null : stretchedSphere(shape as Solid, f, center);
  if (spheroid) return spheroid;
  if (!isPolyhedral(shape)) {
    // A whole sphere turned about its centre first (the same sphere): stretched as it was made, its seams lay in the
    // world planes through its centre — the planes a Cut along the red / green / blue axis line uses, where the split
    // lost half of it (see splitByPlaneOnce). Turned, they lie at odd angles, out of the way (as splitByPlane turns one).
    // (about a slanted axis: turned about all three world axes at once — about one alone, the seams in the plane square
    // to it would stay there)
    const sc = isFaceShape(shape) ? null : sphereCenter(shape as Solid);
    if (sc) shape = rotateShape(shape, 41, sc, [0.3, 0.7, 0.2]) as Shape;
    try {
      return stretchCurved(shape, f, center);
    } catch (e) {
      // (its swept walls made as prisms didn't work out: again the old way, as B-splines)
      if (shape.faces.some((x) => x.geomType === "EXTRUSION_SURFACE")) {
        try {
          return stretchCurved(shape, f, center, 0, false);
        } catch {
          // (halves, below)
        }
      }
      return stretchInHalves(shape, f, center) ?? (() => { throw e; })();
    }
  }
  const map = (p: V3): V3 => [center[0] + (p[0] - center[0]) * f[0], center[1] + (p[1] - center[1]) * f[1], center[2] + (p[2] - center[2]) * f[2]];
  const faces = shape.faces.map((src) => {
    // outerWire / innerWires delete the face they are called on.
    const [outer, ...holes] = [src.clone().outerWire(), ...src.clone().innerWires()].map((w) => loopPoints(w.edges).map(map));
    // Holes wound against the outline (a face's holes can come either way round — a wall's windows; the same way round isn't a valid face)
    const n0 = newell(outer);
    for (const h of holes) if (dot3(newell(h), n0) > 0) h.reverse();
    let out = makeFace(polyWire(outer), holes.map(polyWire));
    // Normals transform by the inverse scale; keep the face facing the same way.
    const n = src.normalAt().toTuple();
    if (dot3(out.normalAt().toTuple() as V3, [n[0] / f[0], n[1] / f[1], n[2] / f[2]]) < 0) out = out.flipOrientation();
    return out;
  });
  const result: Shape = isFaceShape(shape) ? faces[0] : makeSolid(faces).simplify();
  if (!isValidShape(result)) throw new Error("Scale: the result is not a valid shape");
  return result;
}

export function cloneShape<T extends Geom>(shape: T): T {
  return isMesh(shape) ? shape : noteRigid(shape.clone() as T, shape, [1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0]); // a mesh is immutable: copies can share it
}

// ---------------------------------------------------------------- persistence / exchange

/**
 * B-rep text for saving. Written from a copy without the display meshes (triangulations) OpenCascade
 * keeps on the shape — they are rebuilt on load anyway and can be most of the file (megabytes).
 */
export function serializeShape(shape: Shape | Wire): string {
  const t = new oc.gp_Trsf();
  const mk = new oc.BRepBuilderAPI_Transform(shape.wrapped, t, true, false);
  try {
    return (cast(mk.Shape()) as Shape).serialize();
  } catch {
    return shape.serialize();
  } finally {
    mk.delete();
    t.delete();
  }
}

export function deserialize(data: string): Shape {
  const shape = deserializeShape(data) as Shape;
  // A compound round one solid (older files: Cut by guide kept the boolean's compound) → the solid.
  if (shape.wrapped.ShapeType() !== oc.TopAbs_ShapeEnum.TopAbs_COMPOUND) return shape;
  const solids = [...iterTopo(shape.wrapped, "solid")];
  return solids.length === 1 && [...iterTopo(shape.wrapped, "face")].length === (cast(solids[0]) as Solid).faces.length ? (cast(solids[0]) as Solid) : shape;
}

export function exportStep(items: { shape: Shape; name: string }[]): Promise<ArrayBuffer> {
  return exportSTEP(items.map(({ shape, name }) => ({ shape, name }))).arrayBuffer();
}

/** STL mesh quality: max distance of a triangle from the true surface (mm), max angle between neighbours (°). */
export interface StlQuality {
  tolerance: number;
  angle: number;
}

/**
 * Binary STL of the solids at the given quality. Meshed on copies: OpenCascade keeps a finer mesh
 * already on a shape (the display mesh) rather than coarsen it, so a Draft export would otherwise
 * come out at display quality — and a Fine one would replace the shapes' display meshes.
 */
export async function exportStl(shapes: (Solid | TriMesh)[], quality: StlQuality = { tolerance: 0.02, angle: 8 }): Promise<ArrayBuffer> {
  const solids = shapes.filter((s): s is Solid => !isMesh(s)), meshes = shapes.filter(isMesh);
  const solidStl = solids.length
    ? new Uint8Array(await (makeCompound(solids.map(deepCopy)) as Solid).blobSTL({ binary: true, tolerance: quality.tolerance, angularTolerance: (quality.angle * Math.PI) / 180 }).arrayBuffer())
    : null;
  if (!meshes.length) return solidStl!.buffer as ArrayBuffer;
  // Meshes are appended as they are: one file, so a slicer gets the solids and the meshes together.
  const nSolid = solidStl ? new DataView(solidStl.buffer).getUint32(80, true) : 0;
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
  return out.buffer;
}

/**
 * A body as one indexed triangle mesh for 3MF: `positions` 3 floats per vertex, `triangles` 3 indices each,
 * counter-clockwise seen from outside. Corners shared by neighbouring faces are merged (same point to 1e-6 mm),
 * so a solid's mesh is closed — slicers check that ("non-manifold edges"); triangles squashed to a line are dropped.
 */
export interface IndexedMesh {
  positions: Float32Array;
  triangles: Uint32Array;
}

export function meshForExport(shape: Solid | TriMesh, quality: StlQuality): IndexedMesh {
  let P: ArrayLike<number>, T: ArrayLike<number> | null;
  if (isMesh(shape)) [P, T] = [shape.positions, null];
  else {
    const m = deepCopy(shape).mesh({ tolerance: quality.tolerance, angularTolerance: (quality.angle * Math.PI) / 180 });
    [P, T] = [m.vertices, m.triangles];
  }
  const corners = T ? T.length : P.length / 3;
  const at = (k: number) => (T ? T[k] : k); // (the k-th triangle corner's vertex in P)
  const index = new Map<string, number>(), pos: number[] = [], tri: number[] = [];
  const key = (v: number) => Math.round(v * 1e6);
  const vertex = (i: number): number => {
    const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], k = `${key(x)},${key(y)},${key(z)}`;
    let n = index.get(k);
    if (n === undefined) {
      index.set(k, (n = pos.length / 3));
      pos.push(x, y, z);
    }
    return n;
  };
  for (let c = 0; c < corners; c += 3) {
    const a = vertex(at(c)), b = vertex(at(c + 1)), d = vertex(at(c + 2));
    if (a !== b && b !== d && a !== d) tri.push(a, b, d);
  }
  return { positions: Float32Array.from(pos), triangles: Uint32Array.from(tri) };
}

/**
 * A solid as a mesh that keeps its faces (Convert to mesh): each triangle numbered by the face it came from (1, 2, 3… —
 * see meshops.ts), so the mesh still has the solid's faces and edges to pick. Meshed on a copy (see exportStl).
 */
export function solidToMesh(shape: Solid, quality: StlQuality): TriMesh {
  const m = deepCopy(shape).mesh({ tolerance: quality.tolerance, angularTolerance: (quality.angle * Math.PI) / 180 });
  const T = m.triangles, V = m.vertices, n = T.length / 3;
  const positions = new Float32Array(n * 9), faceIds = new Uint32Array(n), ids = new Map<number, number>();
  for (const g of m.faceGroups) {
    let id = ids.get(g.faceId);
    if (id === undefined) ids.set(g.faceId, (id = Math.min(ids.size + 1, 65535)));
    for (let t = g.start / 3; t < (g.start + g.count) / 3; t++) faceIds[t] = id;
  }
  for (let t = 0; t < n; t++)
    for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) positions[t * 9 + c * 3 + k] = V[T[t * 3 + c] * 3 + k];
  return new TriMesh(positions, faceIds);
}

/**
 * Edges of a welded mesh used by an odd number of triangles: 0 for a closed (watertight) mesh, else its gaps. (An edge
 * of 4 — two surfaces touching along a line, as Manifold's booleans leave where a cut just meets a groove — is closed:
 * the mesh tools' results had "701 open edges" and no gap.)
 */
export function openEdgeCount(m: IndexedMesh): number {
  const uses = new Map<number, number>(), n = m.positions.length / 3, T = m.triangles;
  for (let t = 0; t < T.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = T[t + k], b = T[t + ((k + 1) % 3)], key = Math.min(a, b) * n + Math.max(a, b);
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  let open = 0;
  for (const c of uses.values()) if (c % 2) open++;
  return open;
}

/** Number of triangles an STL export at this quality would have (meshes count as they are). */
export function stlTriangleCount(shapes: (Solid | TriMesh)[], quality: StlQuality): number {
  let n = 0;
  for (const s of shapes) n += isMesh(s) ? s.triangleCount : deepCopy(s).mesh({ tolerance: quality.tolerance, angularTolerance: (quality.angle * Math.PI) / 180 }).triangles.length / 3;
  return n;
}

/** The triangles of an STL file, binary or ASCII (read here: no B-rep, so even big meshes load fast). */
export function parseStl(data: Uint8Array): TriMesh {
  // Binary: the size fits the triangle count (some exporters append a few bytes, or start the header with "solid").
  const count = data.length >= 84 ? new DataView(data.buffer, data.byteOffset).getUint32(80, true) : -1;
  const ascii = /^\s*solid[^\n]*\n\s*(facet|endsolid)/.test(new TextDecoder("latin1").decode(data.subarray(0, 512)));
  const isBinary = count >= 0 && (data.length === 84 + 50 * count || (!ascii && count > 0 && data.length > 84 + 50 * count));
  if (isBinary) {
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength), n = dv.getUint32(80, true);
    const P = new Float32Array(n * 9);
    for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) P[i * 9 + k] = dv.getFloat32(84 + 50 * i + 12 + 4 * k, true);
    return new TriMesh(P);
  }
  const text = new TextDecoder("latin1").decode(data);
  if (!/^\s*solid/.test(text)) throw new Error("Not an STL file");
  const nums: number[] = [];
  const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
  for (let m; (m = re.exec(text)); ) nums.push(+m[1], +m[2], +m[3]);
  if (!nums.length || nums.length % 9 || nums.some((x) => !Number.isFinite(x))) throw new Error("The STL file has no readable triangles");
  return new TriMesh(Float32Array.from(nums));
}

/** Import a STEP file, returning one shape per solid found. */
export async function importStep(data: Uint8Array): Promise<Solid[]> {
  const shape: AnyShape = await importSTEP(new Blob([data as BlobPart]));
  const solids = shape.solids;
  if (solids.length > 0) return solids.map((s) => s as Solid);
  return [shape as Solid];
}

/**
 * Import an STL mesh (binary or ASCII), returning one solid per closed piece. OpenCascade turns each
 * triangle into a planar face; they are sewn together, and coplanar triangles merged back into single
 * faces, so a mesh of a CAD part comes back with its flat faces whole. Curved surfaces stay faceted.
 * Open pieces (holes in the mesh) are skipped; `open` counts them.
 */
export function importStl(data: Uint8Array): { solids: Solid[]; open: number } {
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  // OpenCascade takes a file for ASCII when its first bytes are all printable, which a binary STL
  // with a blank header and round coordinates can be. The binary header is free text: mark it non-ASCII.
  const binary = data.length >= 84 && data.length === 84 + 50 * new DataView(data.buffer, data.byteOffset).getUint32(80, true) &&
    !new TextDecoder("latin1").decode(data.subarray(0, 400)).includes("facet");
  if (binary) (data = data.slice())[0] = 0xff;
  const file = `/yddd-import-${Date.now()}.stl`;
  oc.FS.writeFile(file, data);
  try {
    const read = keep(new oc.TopoDS_Shape());
    if (!keep(new oc.StlAPI_Reader()).Read(read, file) || read.IsNull()) throw new Error("Could not read the STL file");
    // The reader gives loose triangles: sew them into shells (shared vertices are bit-identical floats).
    const sew = keep(new oc.BRepBuilderAPI_Sewing(1e-6, true, true, true, false));
    sew.Load(read);
    sew.Perform(keep(new oc.Message_ProgressRange()));
    const sewn = keep(sew.SewedShape());
    const solids: Solid[] = [];
    const shells = [...iterTopo(sewn, "shell")];
    let open = [...iterTopo(sewn, "face")].length > shells.reduce((n, sh) => n + [...iterTopo(sh, "face")].length, 0) ? 1 : 0; // stray triangles
    for (const sh of shells) {
      const unify = keep(new oc.ShapeUpgrade_UnifySameDomain(sh, true, true, false));
      unify.Build();
      const shell = keep(oc.TopoDS.Shell(keep(unify.Shape())));
      if (!oc.BRep_Tool.IsClosed(shell)) {
        open++;
        continue;
      }
      const solid = keep(keep(new oc.BRepBuilderAPI_MakeSolid(shell)).Solid());
      oc.BRepLib.OrientClosedSolid(solid); // STL winding may be inside out
      const s = cast(solid) as Solid;
      if (isValidShape(s)) solids.push(s);
      else open++;
    }
    if (!solids.length) throw new Error(open ? "The STL mesh is not closed (it has holes), so it does not bound a solid" : "The STL file has no triangles");
    return { solids, open };
  } finally {
    oc.FS.unlink(file);
    for (const o of tmp) o.delete();
  }
}

export function boundingSize(shape: Geom): V3 {
  const [[x0, y0, z0], [x1, y1, z1]] = shape.boundingBox.bounds;
  return [x1 - x0, y1 - y0, z1 - z0];
}


/** A spur gear's outline (Macro menu): `teeth` involute teeth of module `module` (mm of pitch diameter per tooth). */
export interface Gear {
  teeth: number;
  module: number;
  /** Pressure angle, degrees (20 is standard). */
  pressureAngle: number;
  /** How much thinner each tooth is at the pitch circle (mm), so two printed gears don't bind. */
  clearance: number;
}

/**
 * A gear's sizes (mm): pitch, outside (teeth that would come to a point: cut off where still 0.02 mm wide), root and base
 * radius; `phi`: a flank's angle from its tooth's middle at radius r (from the base circle out), `half` that at the pitch circle.
 */
export function gearSizes(o: Gear): { rp: number; ra: number; rf: number; rb: number; half: number; phi: (r: number) => number } {
  const n = Math.round(o.teeth), m = o.module, a = (o.pressureAngle * Math.PI) / 180;
  const rp = (m * n) / 2, rf = rp - 1.25 * m, rb = rp * Math.cos(a);
  const half = (Math.PI * m) / 2 / 2 / rp - o.clearance / 2 / rp;
  const inv = (r: number) => { const t = Math.sqrt(Math.max(0, (r / rb) ** 2 - 1)); return t - Math.atan(t); };
  const phi = (r: number) => half + Math.tan(a) - a - inv(r);
  let ra = rp + m;
  if (phi(ra) < 0.01 / ra) {
    let lo = Math.max(rb, rf), hi = ra;
    for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (phi(mid) < 0.01 / mid) hi = mid; else lo = mid; }
    ra = lo;
  }
  return { rp, ra, rf, rb, half, phi };
}

/**
 * The gear's outline as a flat face on the ground (XY), centred at `at`, a tooth along +X — or on the plane of
 * `axes` (x, y in it), a tooth `turn` radians round from x: each flank one smooth curve through points of the true involute, straight down to the root circle below the base circle (few teeth),
 * arcs on the root and outside circles. Teeth that would come to a point are cut off flat where they still have
 * width. Then Push/Pull, holes... by hand.
 */
export function gearFace(o: Gear, at: V3 = [0, 0, 0], axes: { x: V3; y: V3; turn: number } = { x: [1, 0, 0], y: [0, 1, 0], turn: 0 }): Face {
  const n = Math.round(o.teeth), m = o.module, a = (o.pressureAngle * Math.PI) / 180;
  if (!(n >= 4)) throw new Error("Gear: it needs 4 teeth or more");
  if (!(m > 0)) throw new Error("Gear: the module (size of a tooth) must be more than 0");
  if (!(a >= (10 * Math.PI) / 180 && a <= (35 * Math.PI) / 180)) throw new Error("Gear: the pressure angle must be between 10° and 35°");
  const { ra, rf, rb, half, phi } = gearSizes({ ...o, teeth: n });
  if (!(half > 0)) throw new Error("Gear: the clearance is as thick as the teeth");
  const rs = Math.max(rb, rf), phi0 = phi(rs);
  if (!(phi0 < Math.PI / n - 1e-6)) throw new Error("Gear: the teeth would touch at the root — use more teeth or less clearance");
  const { x, y, turn } = axes;
  const pt = (r: number, ang: number): V3 => {
    const c = r * Math.cos(ang + turn), s = r * Math.sin(ang + turn);
    return [at[0] + c * x[0] + s * y[0], at[1] + c * x[1] + s * y[1], at[2] + c * x[2] + s * y[2]];
  };
  const edges: Edge[] = [];
  const steps = 10;
  const flank = (mid: number, side: 1 | -1, up: boolean): void => {
    const pts: V3[] = [];
    for (let k = 0; k <= steps; k++) {
      const t = k / steps, r = rs + (ra - rs) * (1 - (1 - t) * (1 - t)); // (closer near the base, where it bends most)
      pts.push(pt(r, mid + side * phi(r)));
    }
    if (!up) pts.reverse();
    edges.push(makeBSplineApproximation(pts, { tolerance: 1e-5, degMin: 3, degMax: 3 }));
  };
  for (let i = 0; i < n; i++) {
    const mid = (2 * Math.PI * i) / n, prev = mid - (2 * Math.PI) / n;
    edges.push(makeThreePointArc(pt(rf, prev + phi0), pt(rf, mid - Math.PI / n), pt(rf, mid - phi0)));
    if (rs > rf + 1e-9) edges.push(makeLine(pt(rf, mid - phi0), pt(rs, mid - phi0)));
    flank(mid, -1, true);
    edges.push(makeThreePointArc(pt(ra, mid - phi(ra)), pt(ra, mid), pt(ra, mid + phi(ra))));
    flank(mid, 1, false);
    if (rs > rf + 1e-9) edges.push(makeLine(pt(rs, mid + phi0), pt(rf, mid + phi0)));
  }
  let f = makeFace(assembleWire(edges));
  if (dot3(f.normalAt().toTuple() as V3, cross3(x, y)) < 0) f = f.flipOrientation();
  if (!isValidShape(f)) throw new Error("Gear: could not make the outline");
  return f;
}

/** Where a gear is: its centre and axis (on one face's plane), a unit vector along a tooth, and its even scale since made. */
export interface GearPlace {
  center: V3;
  normal: V3;
  tooth: V3;
  scale: number;
}

/**
 * A Macro → Gear gear's place read off its shape: its teeth's tip arcs (the biggest circle arcs, one per tooth, on
 * one axis) — on the lowest of its end faces (a pushed-up gear on the ground: the ground). Null if they aren't
 * there (changed since, or scaled unevenly).
 */
export function gearPlace(shape: Shape, g: Gear): GearPlace | null {
  const n = Math.round(g.teeth), ra = gearSizes(g).ra;
  const arcs: { c: V3; n: V3; r: number; mid: V3 }[] = [];
  for (const e of shape.edges) {
    if (e.geomType !== "CIRCLE") continue;
    const c = circleOf(shape, e.hashCode);
    if (c) arcs.push({ c: c.center, n: norm3(c.normal), r: c.radius, mid: e.pointAt(0.5).toTuple() as V3 });
  }
  arcs.sort((x, y) => y.r - x.r);
  for (const a of arcs) {
    // (the arcs of this radius on this one plane and axis: one per tooth)
    const same = arcs.filter((b) => Math.abs(b.r - a.r) < 1e-6 * Math.max(1, a.r) && Math.hypot(...sub3(b.c, a.c)) < 1e-6 * Math.max(1, a.r) && Math.abs(Math.abs(dot3(b.n, a.n)) - 1) < 1e-6);
    if (same.length !== n) continue;
    const scale = a.r / ra;
    const ends = arcs.filter((b) => Math.abs(b.r - a.r) < 1e-6 * Math.max(1, a.r) && Math.abs(Math.abs(dot3(b.n, a.n)) - 1) < 1e-6 && Math.hypot(...cross3(sub3(b.c, a.c), a.n)) < 1e-6 * Math.max(1, a.r));
    ends.sort((x, y) => x.c[2] - y.c[2] || dot3(x.c, a.n) - dot3(y.c, a.n));
    const low = ends[0];
    let normal = a.n;
    if (normal[2] < -1e-9) normal = neg(normal); // (facing up where it can: a face to push up)
    const t = sub3(low.mid, low.c);
    return { center: low.c, normal, tooth: norm3(sub3(t, normal.map((k) => k * dot3(t, normal)) as V3)), scale };
  }
  return null;
}

/**
 * A gear meshing with one at `place` (Macro → Gear with a gear selected): `teeth` of the same module, pressure angle
 * and clearance (scaled as it is), a flat face on its plane, its centre the two pitch radii away `aroundDeg` round
 * from the side the world X points to (along the plane), turned so its teeth sit in the other's gaps.
 */
export function gearMate(g: Gear, place: GearPlace, teeth: number, aroundDeg: number): { face: Face; gear: Gear; center: V3; distance: number } {
  const k = place.scale, n1 = Math.round(g.teeth), n2 = Math.round(teeth);
  const mate: Gear = { teeth: n2, module: g.module * k, pressureAngle: g.pressureAngle, clearance: g.clearance * k };
  const z = place.normal;
  // The plane's own axes: e1 the world X along it (the world Y if the axis runs along X), e2 = z × e1
  const flat = (v: V3) => sub3(v, z.map((c) => c * dot3(v, z)) as V3);
  let e1 = flat([1, 0, 0]);
  if (Math.hypot(...e1) < 1e-6) e1 = flat([0, 1, 0]);
  e1 = norm3(e1);
  const e2 = cross3(z, e1);
  const ang = (v: V3) => Math.atan2(dot3(v, e2), dot3(v, e1));
  const around = (aroundDeg * Math.PI) / 180, u: V3 = add3(e1.map((c) => c * Math.cos(around)) as V3, e2.map((c) => c * Math.sin(around)) as V3);
  const distance = ((n1 + n2) * mate.module) / 2, center = add3(place.center, u.map((c) => c * distance) as V3);
  // Gear 1's tooth β from the line of centres; turned on by β, gear 2 turns back by β·n1/n2 — a gap faces gear 1 at β = 0
  const beta = ang(place.tooth) - around;
  const theta = around + Math.PI + Math.PI / n2 - (beta * n1) / n2;
  return { face: gearFace(mate, center, { x: e1, y: e2, turn: theta }), gear: mate, center, distance };
}

/** Battery case (Macro menu): a block with a grid of round holes, `columns` × `rows`, the batteries standing in them. */
export interface BatteryCase {
  /** The battery's diameter and length (mm). */
  diameter: number;
  length: number;
  columns: number;
  rows: number;
  /** How deep the holes are, % of the battery's length (the rest sticks out, to grab it). */
  depth: number;
  /** Added to the hole's diameter (mm), so a printed hole fits. */
  clearance: number;
  /** Between holes and round them (mm). */
  wall: number;
  /** Under the holes (mm). */
  floor: number;
}

/** A battery case, its bottom centred on `at` (one solid, round outer corners). */
export function batteryCase(o: BatteryCase, at: V3 = [0, 0, 0]): Solid {
  const columns = Math.round(o.columns), rows = Math.round(o.rows);
  if (!(columns >= 1 && rows >= 1)) throw new Error("Battery case: columns and rows must be 1 or more");
  if (!(o.diameter > 0 && o.length > 0)) throw new Error("Battery case: the battery needs a diameter and a length");
  if (!(o.depth > 0)) throw new Error("Battery case: the holes need a depth above 0 %");
  if (!(o.wall > 0 && o.floor > 0)) throw new Error("Battery case: wall and floor must be more than 0 mm");
  if (!(o.clearance >= 0)) throw new Error("Battery case: clearance can't be below 0 mm");
  const hole = o.diameter + o.clearance, step = hole + o.wall;
  const w = columns * step + o.wall, d = rows * step + o.wall, h = o.floor + (o.length * o.depth) / 100;
  const r = Math.min(o.wall + hole / 2, w / 2, d / 2) * 0.9;
  const block = drawRoundedRectangle(w, d, r).sketchOnPlane(new Plane(at, [1, 0, 0], [0, 0, 1])).extrude(h) as Solid;
  const holes: Solid[] = [];
  for (let i = 0; i < columns; i++) {
    for (let j = 0; j < rows; j++) {
      const c: V3 = [at[0] - w / 2 + o.wall + hole / 2 + i * step, at[1] - d / 2 + o.wall + hole / 2 + j * step, at[2] + o.floor];
      holes.push(occCylinder(hole / 2, h - o.floor + 1, c, [0, 0, 1]));
    }
  }
  const out = booleanOp("subtract", block, holes);
  if (!isValidShape(out)) throw new Error("Battery case: the result is not a valid solid");
  return out;
}

/**
 * Macro → Nut and bolt: ISO metric coarse threads (mm) — pitch, hex across flats (ISO 4032 / 4017), nut height, bolt
 * head height and the clearance hole a bolt goes through (ISO 273, medium).
 */
export const METRIC_SIZES = [
  { name: "M5", d: 5, pitch: 0.8, hex: 8, nut: 4.7, head: 3.5, hole: 5.5 },
  { name: "M6", d: 6, pitch: 1, hex: 10, nut: 5.2, head: 4, hole: 6.6 },
  { name: "M8", d: 8, pitch: 1.25, hex: 13, nut: 6.8, head: 5.3, hole: 9 },
  { name: "M10", d: 10, pitch: 1.5, hex: 16, nut: 8.4, head: 6.4, hole: 11 },
  { name: "M12", d: 12, pitch: 1.75, hex: 18, nut: 10.8, head: 7.5, hole: 13.5 },
  { name: "M14", d: 14, pitch: 2, hex: 21, nut: 12.8, head: 8.8, hole: 15.5 },
  { name: "M16", d: 16, pitch: 2, hex: 24, nut: 14.8, head: 10, hole: 17.5 },
  { name: "M18", d: 18, pitch: 2.5, hex: 27, nut: 15.8, head: 11.5, hole: 20 },
  { name: "M20", d: 20, pitch: 2.5, hex: 30, nut: 18, head: 12.5, hole: 22 },
  { name: "M22", d: 22, pitch: 2.5, hex: 34, nut: 19.4, head: 14, hole: 24 },
  { name: "M24", d: 24, pitch: 3, hex: 36, nut: 21.5, head: 15, hole: 26 },
] as const;

export type MetricSize = (typeof METRIC_SIZES)[number];

/** A nut and bolt (Macro menu): bolt length under the head, how much of it is threaded, the printing clearance (mm). */
export interface NutBolt {
  size: MetricSize;
  length: number;
  thread: number;
  /** The nut's thread, the cutter's and the nut trap made this much bigger all round, so printed parts fit. */
  clearance: number;
}

/** The thread's depth (mm): the ISO profile's 5/8 of the sharp-V height. */
const threadDepth = (pitch: number) => ((5 / 8) * Math.sqrt(3) * pitch) / 2;

/**
 * A right-hand threaded rod standing on `at` (its axis up Z), outside radius `r`, `len` long: the ISO profile (60°,
 * flat crest P/8, flat root P/4) — its cut across the axis (crest and root arcs, the flanks spirals between them)
 * twisted a full turn per pitch as it goes up: one exact sweep, the core included (no thread fused onto a cylinder).
 */
function threadedRod(r: number, pitch: number, len: number, at: V3, turnDeg = 0): Solid {
  const root = r - threadDepth(pitch), turn = (turnDeg * Math.PI) / 180;
  const pt = (rad: number, ang: number): V3 => [at[0] + rad * Math.cos(ang + turn), at[1] + rad * Math.sin(ang + turn), at[2]];
  // Round the axis, the angle is the axial place in the profile (a full turn: one pitch): crest ±π/8, root 3π/4…5π/4
  const flank = (a0: number, a1: number, r0: number, r1: number) => {
    const pts: V3[] = [];
    for (let k = 0; k <= 8; k++) pts.push(pt(r0 + ((r1 - r0) * k) / 8, a0 + ((a1 - a0) * k) / 8));
    return makeBSplineApproximation(pts, { tolerance: 1e-5, degMin: 3, degMax: 3 });
  };
  const P = Math.PI;
  const edges = [
    makeThreePointArc(pt(r, -P / 8), pt(r, 0), pt(r, P / 8)),
    flank(P / 8, (3 * P) / 4, r, root),
    makeThreePointArc(pt(root, (3 * P) / 4), pt(root, P), pt(root, (5 * P) / 4)),
    flank((5 * P) / 4, (15 * P) / 8, root, r),
  ];
  const outline = makeFace(assembleWire(edges)).outerWire();
  return twistedSweep(outline, [], at, [at[0], at[1], at[2] + len], (360 * len) / pitch, 1);
}

/** A hex prism standing on `at`, `across` its flats, `h` tall (two flats facing ±X). */
function hexPrism(across: number, h: number, at: V3): Solid {
  return drawPolysides(across / Math.sqrt(3), 6).sketchOnPlane(new Plane(at, [1, 0, 0], [0, 0, 1])).extrude(h) as Solid;
}

/** A solid of revolution about the vertical line through `at`: its (radius, height) outline, from the axis out and back. */
function revolvedOutline(rz: [number, number][], at: V3): Solid {
  return revolution(makePolygon(rz.map(([rad, z]) => [at[0] + rad, at[1], at[2] + z] as V3)), at, [0, 0, 1], 360) as Solid;
}

/**
 * Pieces that only touch (on flat faces lying on each other, none crossing) joined / cut with OpenCascade's glue —
 * faster than a normal boolean on the thread's twisted faces. Full glue first (~0.1 s), kept only if it comes out as
 * one solid: on faces that lie on each other but aren't the same (a shank's end on a thread's cross-section) it leaves
 * the pieces apart — a bolt was 3 solids, a union with it refused as "don't touch"; then shift glue, then none.
 */
function joinTouching(kind: "fuse" | "cut", a: Solid, tools: Solid[]): Solid {
  for (const glue of ["full", "shift"] as const) {
    try {
      const r = booleanOnce(kind, a, tools, glue);
      if ((kind === "cut" || solidPieces(r).length === 1) && isValidShape(r as Shape)) return r;
    } catch {
      // (glue not applicable: the next)
    }
  }
  return boolean(kind, a, tools);
}

/** A hex `across` its flats, `h` tall, standing on `at`, its corners chamfered 30° at the bottom (and the top too, `both`). */
function chamferedHex(across: number, h: number, at: V3, both: boolean): Solid {
  const corner = across / Math.sqrt(3) + 0.1, from = 0.95 * (across / 2), rise = (corner - from) * Math.tan(Math.PI / 6);
  const outline: [number, number][] = both ? [[0, 0], [from, 0], [corner, rise], [corner, h - rise], [from, h], [0, h]] : [[0, 0], [from, 0], [corner, rise], [corner, h], [0, h]];
  return booleanOp("intersect", hexPrism(across, h, at), [revolvedOutline(outline, at)]);
}

/**
 * The bolt, standing on its head (as it prints) centred on `at`: a hex head (its corners chamfered 30° underneath),
 * a plain shank, then `thread` mm of thread up to the end — its last turn made on its own and chamfered 45° down to
 * the root (a chamfer on the whole thread's twisted faces is slow), all pieces only touching, joined with glue.
 */
export function boltSolid(o: NutBolt, at: V3 = [0, 0, 0]): Solid {
  checkNutBolt(o);
  const { d, pitch, hex, head } = o.size, r = d / 2, top = head + o.length, z = (h: number): V3 => [at[0], at[1], at[2] + h];
  const tools: Solid[] = [];
  if (o.length - o.thread > 1e-6) tools.push(occCylinder(r, o.length - o.thread, z(head), [0, 0, 1]) as Solid);
  if (o.thread > 1e-6) {
    const tipLen = Math.min(pitch, o.thread), body = o.thread - tipLen, ch = threadDepth(pitch);
    if (body > 1e-6) tools.push(threadedRod(r, pitch, body, z(top - o.thread)));
    const tip = threadedRod(r, pitch, tipLen, z(top - tipLen), (360 * body) / pitch);
    const z0 = top - tipLen;
    tools.push(booleanOp("intersect", tip, [revolvedOutline([[0, z0 - 0.1], [r + 0.1, z0 - 0.1], [r + 0.1, top - ch - 0.1], [r - ch, top], [0, top]], at)]));
  }
  const out = joinTouching("fuse", chamferedHex(hex, head, at, false), tools);
  if (!isValidShape(out)) throw new Error("Nut and bolt: the bolt is not a valid solid");
  return out;
}

/** The nut, lying flat centred on `at`: a hex, its corners chamfered 30° both sides, the thread (+ clearance) cut through it. */
export function nutSolid(o: NutBolt, at: V3 = [0, 0, 0]): Solid {
  checkNutBolt(o);
  const { d, pitch, hex, nut } = o.size;
  // (a normal cut, not glue: glue left the top / bottom faces' inner outline unrespected by the display mesh — a
  // triangle or two across the hole, the nut drawn without one; ~0.5–0.9 s)
  const out = boolean("cut", chamferedHex(hex, nut, at, true), [threadedRod(d / 2 + o.clearance, pitch, nut, at)]);
  if (!isValidShape(out)) throw new Error("Nut and bolt: the nut is not a valid solid");
  return out;
}

/**
 * The cutter for a threaded hole (Subtract it from a part): the bolt's thread made `clearance` bigger all round,
 * the thread's length (no thread: the bolt's), standing on `at` — the hole a printed bolt screws into.
 */
export function threadCutter(o: NutBolt, at: V3 = [0, 0, 0]): Solid {
  checkNutBolt(o);
  const { d, pitch } = o.size;
  return threadedRod(d / 2 + o.clearance, pitch, o.thread > 1e-6 ? o.thread : o.length, at);
}

/**
 * The nut trap (Subtract it from a part, press a metal nut in): a hex pocket (nut + clearance all round, the nut's
 * height + clearance deep) at the bottom, the bolt's clearance hole up through the bolt's length.
 */
export function nutTrap(o: NutBolt, at: V3 = [0, 0, 0]): Solid {
  checkNutBolt(o);
  const { hex, nut, hole } = o.size, c = o.clearance;
  const pocket = hexPrism(hex + 2 * c, nut + c, at);
  const out = booleanOp("union", pocket, [occCylinder(hole / 2, o.length, [at[0], at[1], at[2] + nut + c - 0.01], [0, 0, 1]) as Solid]);
  if (!isValidShape(out)) throw new Error("Nut and bolt: the nut trap is not a valid solid");
  return out;
}

/**
 * The thread cutter with its size ("M5") standing 0.4 mm on its top face, read along X, as big as fits inside the
 * thread's root (a printed tap shows what it cuts) — joined to it (letters on a thread's top: see slicedUnion).
 * The text font must be loaded (loadTextFont).
 */
export function labelledCutter(o: NutBolt, at: V3 = [0, 0, 0]): Solid {
  const cutter = threadCutter(o, at);
  const { d, pitch, name } = o.size;
  const top = at[2] + (o.thread > 1e-6 ? o.thread : o.length), inside = 2 * (d / 2 + o.clearance - threadDepth(pitch));
  const frame: Frame = { origin: [at[0], at[1], top], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
  // Capital height a third of the diameter, smaller if the text is wider than ~70% of the root circle
  const letters = (h: number) => makeTextFaces(frame, [at[0], at[1] - h / 2, top], name, { height: h, align: "center", lineSpacing: 1, font: "builtin:NotoSans-Bold" });
  let h = d / 3, faces = letters(h);
  const width = (fs: Face[]) => {
    let lo = Infinity, hi = -Infinity;
    for (const f of fs) for (const e of f.edges) for (const t of [0, 0.25, 0.5, 0.75, 1]) { const x = e.pointAt(t).x; lo = Math.min(lo, x); hi = Math.max(hi, x); }
    return hi - lo;
  };
  const w = width(faces), fit = 0.7 * inside * 0.95;
  if (w > fit) faces = letters((h *= fit / w));
  const solids = faces.map((f) => extrudeFace(f, f.faces[0].hashCode, 0.4));
  const out = booleanOp("union", cutter, solids);
  if (!isValidShape(out)) throw new Error("Nut and bolt: the labelled thread cutter is not a valid solid");
  return out;
}

/** All four, in this order: bolt, nut, thread cutter (labelled with its size: the font loaded), nut trap — each standing on its place in `at`. */
/** `parts`: which of bolt, nut, thread cutter, nut trap (0–3) — all by default (two kernels share them: see openNutBolt). */
export function nutBoltParts(o: NutBolt, at: V3[], parts: number[] = [0, 1, 2, 3]): Solid[] {
  const make = [() => boltSolid(o, at[0]), () => nutSolid(o, at[1]), () => labelledCutter(o, at[2]), () => nutTrap(o, at[3])];
  return parts.map((i) => make[i]());
}

/**
 * The four as quick stand-ins for the panel's preview (~tens of ms, against ~1.5 s): no thread — the bolt's a plain
 * rod, the nut's hole and the cutter plain at the thread's outside (+ clearance); the nut trap as made. Each threaded
 * part with a helix line where its thread goes (one turn a pitch), so the preview shows the coil.
 */
export function nutBoltPreview(o: NutBolt, at: V3[]): Shape[] {
  checkNutBolt(o);
  const { d, pitch, hex, head, nut } = o.size, r = d / 2, c = o.clearance;
  const up = (p: V3, h: number): V3 => [p[0], p[1], p[2] + h];
  const coil = (s: Solid, rad: number, from: V3, h: number): Shape => (h > 1e-6 ? (makeCompound([s, makeHelix(pitch, h, rad, from, [0, 0, 1])]) as unknown as Shape) : s);
  const bolt = joinTouching("fuse", chamferedHex(hex, head, at[0], false), [occCylinder(r, o.length, up(at[0], head), [0, 0, 1]) as Solid]);
  const hole = occCylinder(r + c, nut + 2, up(at[1], -1), [0, 0, 1]) as Solid;
  const nutS = booleanOp("subtract", chamferedHex(hex, nut, at[1], true), [hole]);
  const cutLen = o.thread > 1e-6 ? o.thread : o.length;
  const cutter = occCylinder(r + c, cutLen, at[2], [0, 0, 1]) as Solid;
  return [
    coil(bolt, r, up(at[0], head + o.length - o.thread), o.thread),
    coil(nutS, r + c, at[1], nut),
    coil(cutter, r + c, at[2], cutLen),
    nutTrap(o, at[3]),
  ];
}

/**
 * Nut and bolt's coil path, for a spring (a circle swept along it — made longer / wider with Scale, fewer turns with its
 * end grips): round the bolt's thread, one turn a pitch, the thread's length (no thread: the bolt's), standing on `at`.
 */
export function nutBoltCoil(o: NutBolt, at: V3): Wire {
  return makeHelix(o.size.pitch, o.thread > 1e-6 ? o.thread : o.length, o.size.d / 2, at, [0, 0, 1]) as Wire;
}

function checkNutBolt(o: NutBolt): void {
  if (!(o.length > 0)) throw new Error("Nut and bolt: the bolt length must be more than 0 mm");
  if (!(o.thread >= 0)) throw new Error("Nut and bolt: the thread length can't be below 0 mm");
  if (o.thread > o.length + 1e-9) throw new Error("Nut and bolt: the thread can't be longer than the bolt");
  if (o.thread > 1e-6 && o.thread < o.size.pitch) throw new Error(`Nut and bolt: the thread must be at least one turn (${fmtMm(o.size.pitch)} mm) long, or 0`);
  if (!(o.clearance >= 0 && o.clearance <= 1)) throw new Error("Nut and bolt: the clearance must be 0 to 1 mm");
  if (o.length > 300) throw new Error("Nut and bolt: at most 300 mm long");
}

const fmtMm = (v: number) => String(Math.round(v * 100) / 100);

/** Gridfinity (Macro menu): the standard's fixed sizes (mm) — a grid square, a height unit, the gap round a bin. */
export const GRIDFINITY = { grid: 42, unit: 7, gap: 0.5, radius: 3.75, foot: 4.75, lip: 4.4, magnet: { d: 6.5, depth: 2.4, from: 13 } } as const;

/** A Gridfinity bin (Macro menu): `width` × `depth` grid squares, `height` units tall (the lip on top of that). */
export interface GridfinityBin {
  width: number;
  depth: number;
  height: number;
  /** Compartments: columns along the width × rows along the depth (1 × 1: none). */
  columns: number;
  rows: number;
  /** The stacking lip: the next bin's feet sit in it. */
  lip: boolean;
  /** Round holes under each grid square's corners for 6 × 2 mm magnets. */
  magnets: boolean;
  /** Walls and dividers (mm); the floor is as thick, above the feet. */
  wall: number;
}

/**
 * The inside sizes of a Gridfinity bin: its outside (W × D, height H not counting the lip), where its floor is, and a
 * compartment's size (for the panel's measurements — the same numbers gridfinityBin builds from).
 */
export function gridfinitySizes(o: GridfinityBin): { w: number; d: number; h: number; floor: number; cellW: number; cellD: number } {
  const g = GRIDFINITY, w = Math.round(o.width) * g.grid - g.gap, d = Math.round(o.depth) * g.grid - g.gap, h = Math.round(o.height) * g.unit;
  const columns = Math.round(o.columns), rows = Math.round(o.rows);
  const inW = w - 2 * o.wall, inD = d - 2 * o.wall;
  return { w, d, h, floor: g.foot + o.wall, cellW: (inW - (columns - 1) * o.wall) / columns, cellD: (inD - (rows - 1) * o.wall) / rows };
}

/**
 * A Gridfinity bin, its bottom centred on `at`: a foot under each grid square (sloped 0.8, straight 1.8, sloped 2.15 mm
 * — it drops into a baseplate), a rounded body over them, the inside cut out above a floor, divider walls, the
 * stacking lip (the feet's shape turned inside out, a 45° slope under it so it prints without supports) and magnet
 * holes. One solid.
 */
export function gridfinityBin(o: GridfinityBin, at: V3 = [0, 0, 0]): Solid {
  const g = GRIDFINITY;
  const nx = Math.round(o.width), ny = Math.round(o.depth), nz = Math.round(o.height), columns = Math.round(o.columns), rows = Math.round(o.rows);
  if (!(nx >= 1 && ny >= 1)) throw new Error("Gridfinity bin: width and depth must be 1 grid square or more");
  if (!(nz >= 2)) throw new Error("Gridfinity bin: the height must be 2 units (14 mm) or more");
  if (!(columns >= 1 && rows >= 1)) throw new Error("Gridfinity bin: compartments must be 1 or more each way");
  if (!(o.wall >= 0.4 && o.wall <= 2.5)) throw new Error("Gridfinity bin: the wall must be 0.4 to 2.5 mm");
  const { w, d, h, floor, cellW, cellD } = gridfinitySizes(o);
  if (cellW < 3 || cellD < 3) throw new Error("Gridfinity bin: no room for that many compartments — fewer, or a bigger bin");
  // A rounded rectangle `inset` in from a W × D outline (its corners following the outer 3.75 mm round), at height z
  const ring = (cx: number, cy: number, W: number, D: number, inset: number, z: number) =>
    drawRoundedRectangle(W - 2 * inset, D - 2 * inset, g.radius - inset).sketchOnPlane(new Plane([at[0] + cx, at[1] + cy, at[2] + z], [1, 0, 0], [0, 0, 1])) as Sketch;
  const loft = (cx: number, cy: number, W: number, D: number, steps: [number, number][]) => {
    const [first, ...rest] = steps.map(([inset, z]) => ring(cx, cy, W, D, inset, z));
    return first.loftWith(rest, { ruled: true }) as Solid;
  };
  // The feet: one per grid square
  const sq = g.grid - g.gap, x0 = -w / 2 + sq / 2, y0 = -d / 2 + sq / 2;
  const feet: Solid[] = [];
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) feet.push(loft(x0 + i * g.grid, y0 + j * g.grid, sq, sq, [[2.95, 0], [2.15, 0.8], [2.15, 2.6], [0, g.foot]]));
  }
  // The body: from the feet's top to the bin's height (with the lip a little past its top: the lip's slope cuts
  // through the outside at the lip's height, a sharp edge — the body's top face is cut away whole)
  const top = o.lip ? h + g.lip + 0.3 : h;
  const body = ring(0, 0, w, d, 0, g.foot).extrude(top - g.foot) as Solid;
  // The inside: straight walls up from the floor; with the lip, a 45° slope in under it, then the lip's shape (0.7
  // sloped, 1.8 straight, 1.9 sloped out to the outside at the lip's top)
  const t = o.wall, inside = o.lip
    ? loft(0, 0, w, d, [[t, floor], [t, h - (2.6 - t)], [2.6, h], [1.9, h + 0.7], [1.9, h + 2.5], [-0.5, h + g.lip + 0.5]])
    : loft(0, 0, w, d, [[t, floor], [t, h + 1]]);
  let bin = booleanOp("union", body, feet);
  // Dividers: slabs across the inside, clipped to it (round corners), joined before the inside is cut out; with the
  // lip they stop 1 mm below the bin's height (the next bin's feet come down to 0.35 mm below it)
  const walls: Solid[] = [];
  const wallTop = o.lip ? h - 1 : h, X = (x: number): V3 => [at[0] + x, at[1], at[2] + floor - 1];
  const frame: Frame = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
  for (let i = 1; i < columns; i++) walls.push(makeBox(frame, X(-w / 2 + t + i * cellW + (i - 0.5) * t), t, d, wallTop - floor + 1));
  for (let j = 1; j < rows; j++) {
    const y = -d / 2 + t + j * cellD + (j - 0.5) * t;
    walls.push(makeBox(frame, [at[0], at[1] + y, at[2] + floor - 1], w, t, wallTop - floor + 1));
  }
  bin = booleanOp("subtract", bin, [inside]);
  if (walls.length) {
    const grid = walls.length > 1 ? booleanOp("union", walls[0], walls.slice(1)) : walls[0];
    bin = booleanOp("union", bin, [booleanOp("intersect", grid, [inside])]);
  }
  // Magnet holes: 4 under each grid square, 13 mm from its centre each way
  if (o.magnets) {
    const m = g.magnet, holes: Solid[] = [];
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) holes.push(occCylinder(m.d / 2, m.depth + 1, [at[0] + x0 + i * g.grid + sx * m.from, at[1] + y0 + j * g.grid + sy * m.from, at[2] - 1], [0, 0, 1]));
      }
    }
    bin = booleanOp("subtract", bin, holes);
  }
  if (!isValidShape(bin)) throw new Error("Gridfinity bin: the result is not a valid solid");
  return bin;
}

/** A Gridfinity baseplate (Macro menu): `width` × `depth` grid squares, bins drop into its pockets. */
export interface GridfinityBaseplate {
  width: number;
  depth: number;
  /** Fill a drawer (mm, 0 = off): the plate this size less 0.5 mm all round, as many squares as fit, the rest a border. */
  drawerWidth: number;
  drawerDepth: number;
  /** A floor under the pockets with round holes for 6 × 2 mm magnets (4 per square); off: an open frame. */
  magnets: boolean;
}

/** Sizes of a baseplate: its outside, the grid's squares and size, the border round the grid each way, its height. */
export function gridfinityBaseplateSizes(o: GridfinityBaseplate): { w: number; d: number; nx: number; ny: number; gridW: number; gridD: number; padX: number; padY: number; h: number; floor: number } {
  const g = GRIDFINITY;
  const fit = (drawer: number, squares: number) => {
    if (!(drawer > 0)) return { size: Math.round(squares) * g.grid, n: Math.round(squares) };
    const size = drawer - 1;
    return { size, n: Math.floor(size / g.grid + 1e-9) };
  };
  const x = fit(o.drawerWidth, o.width), y = fit(o.drawerDepth, o.depth);
  const floor = o.magnets ? g.magnet.depth + 0.8 : 0;
  return { w: x.size, d: y.size, nx: x.n, ny: y.n, gridW: x.n * g.grid, gridD: y.n * g.grid, padX: (x.size - x.n * g.grid) / 2, padY: (y.size - y.n * g.grid) / 2, h: floor + GRIDFINITY_POCKET, floor };
}

/** A baseplate pocket's depth (sloped 0.7, straight 1.8, sloped 2.15 mm) and its corners' radius at the top. */
const GRIDFINITY_POCKET = 4.65, GRIDFINITY_PLATE_RADIUS = 4;

/**
 * A Gridfinity baseplate, its bottom centred on `at`: a pocket per grid square (a bin's foot drops in), the pockets
 * meeting in sharp ridges; a border to fill a drawer; with magnets a floor under the pockets, 4 holes in each. One solid.
 */
export function gridfinityBaseplate(o: GridfinityBaseplate, at: V3 = [0, 0, 0]): Solid {
  const g = GRIDFINITY, R = GRIDFINITY_PLATE_RADIUS;
  const { w, d, nx, ny, gridW, gridD, h, floor } = gridfinityBaseplateSizes(o);
  if (o.drawerWidth > 0 && nx < 1 || o.drawerDepth > 0 && ny < 1) throw new Error(`Gridfinity baseplate: the drawer is too small for one grid square (${g.grid + 1} mm or more)`);
  if (!(nx >= 1 && ny >= 1)) throw new Error("Gridfinity baseplate: width and depth must be 1 grid square or more");
  const ring = (cx: number, cy: number, W: number, D: number, inset: number, z: number) =>
    drawRoundedRectangle(W - 2 * inset, D - 2 * inset, R - inset).sketchOnPlane(new Plane([at[0] + cx, at[1] + cy, at[2] + z], [1, 0, 0], [0, 0, 1])) as Sketch;
  // The pockets are 0.05 mm in from the grid lines: the ridges between them (and round the grid) have a 0.1 mm flat
  // top — OpenCascade can't cut two pockets meeting in a ridge with no width (bins sit 0.05 mm higher: nothing)
  const top = h, plate = ring(0, 0, w, d, 0, 0).extrude(top) as Solid, e = 0.05;
  const x0 = -gridW / 2 + g.grid / 2, y0 = -gridD / 2 + g.grid / 2;
  const pockets: Solid[] = [], holes: Solid[] = [];
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      const cx = x0 + i * g.grid, cy = y0 + j * g.grid;
      const steps: [number, number][] = [[2.85 + e, floor > 0 ? floor : -0.5], [2.85 + e, floor], [2.15 + e, floor + 0.7], [2.15 + e, floor + 2.5], [e, top], [e - 0.5, top + 0.5]];
      const [first, ...rest] = (floor > 0 ? steps.slice(1) : steps).map(([inset, z]) => ring(cx, cy, g.grid, g.grid, inset, z));
      pockets.push(first.loftWith(rest, { ruled: true }) as Solid);
      if (o.magnets) for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) holes.push(occCylinder(g.magnet.d / 2, g.magnet.depth + 0.5, [at[0] + cx + sx * g.magnet.from, at[1] + cy + sy * g.magnet.from, at[2] + floor - g.magnet.depth], [0, 0, 1]));
    }
  }
  let out = booleanOp("subtract", plate, [...pockets, ...holes]);
  if (!isValidShape(out)) {
    // (the pockets all at once can fail where their tops overlap: one at a time)
    out = plate;
    for (const p of [...pockets, ...holes]) out = booleanOp("subtract", out, [p]);
  }
  if (!isValidShape(out)) throw new Error("Gridfinity baseplate: the result is not a valid solid");
  return out;
}

/** The point of `face` nearest `p` and the face's outward normal there. */
function onFace(face: Face, p: V3): { p: V3; n: V3 } {
  const pnt = new oc.gp_Pnt(...p), surface = oc.BRep_Tool.Surface(face.wrapped);
  const proj = new oc.GeomAPI_ProjectPointOnSurf(pnt, surface, oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad);
  const near = proj.NearestPoint(), { U, V } = proj.LowerDistanceParameters(0, 0) as { U: number; V: number };
  const at = new oc.gp_Pnt(), nv = new oc.gp_Vec(), props = new oc.BRepGProp_Face(face.wrapped, false);
  props.Normal(U, V, at, nv);
  const out = { p: [near.X(), near.Y(), near.Z()] as V3, n: norm3([nv.X(), nv.Y(), nv.Z()]) };
  for (const x of [pnt, proj, near, at, nv, props]) x.delete();
  return out;
}

/** Up along a face with normal `n` (the world Z laid on it; a face looking up or down: the world Y), and right of it. */
function upRightOn(n: V3): { up: V3; right: V3 } {
  const w: V3 = Math.abs(n[2]) > 0.95 ? [0, 1, 0] : [0, 0, 1];
  const k = dot3(w, n), up = norm3([w[0] - k * n[0], w[1] - k * n[1], w[2] - k * n[2]]);
  return { up, right: cross3(up, n) };
}

/**
 * Curve face: flat face(s) — a scanned logo — laid onto a solid's face where it was clicked, and pushed out of it by
 * `length` (one solid per face, not joined to it). Onto a curved face (a cup, a tapered glass, a vase): wrapped
 * round it, each outline drawn on the face — across the logo round it, up the logo along it, at their true lengths
 * from the click (letters keep their width; on a cylinder or a cone exactly, elsewhere as near the click's sizes as the
 * face allows). Onto a flat face: just laid flat on it. The logo's middle goes to the click; its up (the world Z along
 * its plane — lying flat: the world Y) to the up along the clicked face (the same rule). Throws for an extrusion's face.
 * `sink`: how far the solids reach into the face (their backs that far inside it), so a Union with the solid is a clean
 * overlap: backs lying exactly on a cup's side (the same surface) made the union fail — a logo of 86 curved sides on a
 * tapered cup, every way; sunk 0.2 mm it joined. `rotate`: the logo turned that many degrees on the face, about its
 * normal at the click (counter-clockwise, looking at the face).
 */
export function curveFacesOnto(faces: Face[], target: Shape, targetFaceId: number, at: V3, length: number, sink = 0, rotate = 0): Solid[] {
  if (!(length > 0)) throw new Error("Curve face: the length must be more than 0");
  if (!(sink >= 0)) throw new Error("Curve face: into the surface can't be less than 0");
  const tf = findFace(target, targetFaceId);
  if (!tf) throw new Error("Curve face: the face isn't there any more");
  if (tf.geomType === "EXTRUSION_SURFACE") throw new Error("Curve face: that face can't take it — click a round side (a cup, a glass, a bottle) or a flat face");
  // The logo's frame: its plane, up, right, and its middle
  const n0 = norm3(faces[0].normalAt().toTuple() as V3), p0 = faces[0].center.toTuple() as V3;
  for (const f of faces)
    if (f.geomType !== "PLANE" || Math.abs(Math.abs(dot3(norm3(f.normalAt().toTuple() as V3), n0)) - 1) > 1e-6 || Math.abs(dot3(sub3(f.center.toTuple() as V3, p0), n0)) > 1e-4)
      throw new Error("Curve face: the faces must be flat, on one plane (e.g. a scanned logo's faces)");
  const { up: upL, right: rightL } = upRightOn(n0);
  const pts = faces.flatMap((f) => f.edges.flatMap((e) => [0, 0.25, 0.5, 0.75, 1].map((t) => e.pointAt(t).toTuple() as V3)));
  const sr = pts.map((p) => dot3(p, rightL)), su = pts.map((p) => dot3(p, upL));
  const c = add3(add3(p0, rightL.map((x) => x * ((Math.min(...sr) + Math.max(...sr)) / 2 - dot3(p0, rightL))) as V3), upL.map((x) => x * ((Math.min(...su) + Math.max(...su)) / 2 - dot3(p0, upL))) as V3);
  const st = (p: V3): [number, number] => [dot3(sub3(p, c), rightL), dot3(sub3(p, c), upL)];
  // Where it goes: the clicked point on the face, facing out of it
  const hit = onFace(tf, at), nT = hit.n, frameT = upRightOn(nT);
  const ca = Math.cos((rotate * Math.PI) / 180), sa = Math.sin((rotate * Math.PI) / 180);
  const rightT = add3(frameT.right.map((x) => x * ca) as V3, frameT.up.map((x) => x * sa) as V3);
  const upT = add3(frameT.up.map((x) => x * ca) as V3, frameT.right.map((x) => -x * sa) as V3);
  if (tf.geomType === "PLANE") {
    // Flat: turned and moved so its plane lies on the face, its middle on the click — then pushed out
    const M = [rightT, upT, nT].map((col) => col) as [V3, V3, V3], L = [rightL, upL, n0];
    const m = (i: number, j: number) => M[0][i] * L[0][j] + M[1][i] * L[1][j] + M[2][i] * L[2][j]; // [rT uT nT]·[rL uL nL]ᵀ
    const t: V3 = [0, 1, 2].map((i) => hit.p[i] - (m(i, 0) * c[0] + m(i, 1) * c[1] + m(i, 2) * c[2])) as V3;
    const trsf = new oc.gp_Trsf();
    trsf.SetValues(m(0, 0), m(0, 1), m(0, 2), t[0], m(1, 0), m(1, 1), m(1, 2), t[1], m(2, 0), m(2, 1), m(2, 2), t[2]);
    try {
      return faces.map((f) => {
        const b = new oc.BRepBuilderAPI_Transform(f.wrapped, trsf, true);
        let g = cast(b.Shape()) as Face;
        b.delete();
        if (dot3(g.normalAt().toTuple() as V3, nT) < 0) g = g.flipOrientation();
        if (sink > 0) g = translateShape(g, [-nT[0] * sink, -nT[1] * sink, -nT[2] * sink]);
        return extrudeFace(g, g.hashCode, length + sink);
      });
    } finally {
      trsf.delete();
    }
  }
  // A curved face: each outline's curves drawn on the face's surface, pushed out. The logo laid out by its true
  // distances along the surface from the click — across it round the face (along the u lines), up it along the v lines.
  // A cylinder or a cone: those are even (control points mapped: exact); else (a lofted glass, a vase) each curve is
  // given more control points first, then mapped (as close as makes no difference).
  const tmp: { delete(): void }[] = [];
  const keep = <T>(o: T): T => (tmp.push(o as unknown as { delete(): void }), o);
  try {
    const v3 = (d: { X(): number; Y(): number; Z(): number }): V3 => [d.X(), d.Y(), d.Z()];
    // (not freed: the new edges and faces use it) — a closed B-spline not marked periodic (a loft's side) made so: the
    // logo can run over its seam
    let surf = oc.BRep_Tool.Surface(tf.wrapped) as any;
    if (tf.geomType === "BSPLINE_SURFACE" && ((surf.IsUClosed() && !surf.IsUPeriodic()) || (surf.IsVClosed() && !surf.IsVPeriodic()))) {
      try {
        const bs = oc.GeomConvert.SurfaceToBSplineSurface(surf) as any;
        if (bs.IsUClosed() && !bs.IsUPeriodic()) bs.SetUPeriodic();
        if (bs.IsVClosed() && !bs.IsVPeriodic()) bs.SetVPeriodic();
        surf = bs;
      } catch {
        // kept as it was: a logo over the seam is refused below
      }
    }
    const b = surf.Bounds(0, 0, 0, 0) as { U1: number; U2: number; V1: number; V2: number };
    const pu = surf.IsUPeriodic() as boolean, pv = surf.IsVPeriodic() as boolean;
    // (u0, v0): the click on the surface
    const proj = keep(new oc.GeomAPI_ProjectPointOnSurf(keep(new oc.gp_Pnt(...hit.p)), surf, oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad));
    if (!proj.IsDone() || proj.NbPoints() < 1) throw new Error("Curve face: the click couldn't be found on that face");
    const { U: u0, V: v0 } = proj.LowerDistanceParameters(0, 0) as { U: number; V: number };
    const P = keep(new oc.gp_Pnt()), DU = keep(new oc.gp_Vec()), DV = keep(new oc.gp_Vec());
    const d1 = (u: number, v: number): [V3, V3] => (surf.D1(u, v, P, DU, DV), [v3(DU), v3(DV)]);
    const [Su, Sv] = d1(u0, v0), lu = Math.hypot(...Su), lv = Math.hypot(...Sv);
    if (!(lu > 1e-9 && lv > 1e-9)) throw new Error("Curve face: that point of the face is a tip — click elsewhere on it");
    // The logo's right and up on the face, as distances along the u line (α) and the v line (β) through the click
    const eu = Su.map((x) => x / lu) as V3, ev = Sv.map((x) => x / lv) as V3, g = dot3(eu, ev), det = 1 - g * g;
    if (!(det > 1e-6)) throw new Error("Curve face: that face is folded at the click — click elsewhere on it");
    const split = (d: V3): [number, number] => {
      const x = dot3(d, eu), y = dot3(d, ev);
      return [(x - g * y) / det, (y - g * x) / det];
    };
    const [ar, br] = split(rightT), [au, bu] = split(upT);
    const ab = (p: V3): [number, number] => {
      const [s, t] = st(p);
      return [s * ar + t * au, s * br + t * bu];
    };
    // Distance along a parameter line → the parameter: even (its speed the same all along: a cylinder, a cone) a
    // straight line; else a table of the distance run, both ways, as far as the logo needs
    const lengths = pts.map(ab), need = (k: 0 | 1) => [Math.min(...lengths.map((l) => l[k])), Math.max(...lengths.map((l) => l[k]))];
    const along = (k: 0 | 1): [(d: number) => number, boolean] => {
      const p0 = k ? v0 : u0, sp0 = k ? lv : lu, [lo, hi] = need(k), [first, last] = k ? [b.V1, b.V2] : [b.U1, b.U2], periodic = k ? pv : pu;
      const speed = (q: number) => Math.hypot(...d1(k ? u0 : q, k ? q : v0)[k]);
      const reach = Math.max(-lo, hi) * 1.05 + 1e-6, h0 = Math.min(0.25, reach / 64) / sp0;
      if ([-1, -0.5, 0.5, 1].every((f) => Math.abs(speed(p0 + f * reach / sp0) - sp0) < 1e-9 * sp0)) return [(d) => p0 + d / sp0, true];
      const side = (dir: 1 | -1): { d: number[]; q: number[] } => {
        const d = [0], q = [p0];
        let s = sp0;
        while (d[d.length - 1] < reach) {
          const a = q[q.length - 1], z = a + dir * h0;
          if (!periodic && (z < first - 1e-9 || z > last + 1e-9)) throw new Error("Curve face: the logo runs over the edge of that face — move it or make it smaller (S)");
          if (q.length > 20000) throw new Error("Curve face: that face is too pinched there — click elsewhere on it");
          const sm = speed((a + z) / 2), sz = speed(z); // (Simpson's rule)
          d.push(d[d.length - 1] + (h0 / 6) * (s + 4 * sm + sz));
          q.push(z);
          s = sz;
        }
        return { d, q };
      };
      const fw = side(1), bw = side(-1);
      const at = (x: number) => {
        const { d, q } = x >= 0 ? fw : bw, a = Math.abs(x);
        let i = 1;
        while (i < d.length - 1 && d[i] < a) i++;
        return q[i - 1] + ((a - d[i - 1]) / (d[i] - d[i - 1] || 1)) * (q[i] - q[i - 1]);
      };
      return [at, false];
    };
    const [U, evenU] = along(0), [V, evenV] = along(1), linear = evenU && evenV;
    const uv = (p: V3): [number, number] => {
      const [a, c] = ab(p);
      return [U(a), V(c)];
    };
    const us = lengths.map(([a]) => U(a));
    if (pu && Math.max(...us) - Math.min(...us) > 0.95 * surf.UPeriod()) throw new Error("Curve face: the logo goes almost all the way round — make it smaller (S)");
    const edgeOn = (e: Edge): unknown => {
      const cv = oc.BRep_Tool.Curve(e.wrapped, 0, 0) as unknown as { returnValue: unknown; First: number; Last: number };
      const bs = keep(oc.GeomConvert.CurveToBSplineCurve(keep(new oc.Geom_TrimmedCurve(cv.returnValue as never, cv.First, cv.Last, true, true)) as never));
      if (bs.IsPeriodic()) bs.SetNotPeriodic();
      if (!linear) {
        // (more control points, about one a millimetre along its control polygon — mapped one by one they follow the curve)
        if (bs.Degree() < 3) bs.IncreaseDegree(3);
        let len = 0;
        for (let i = 2; i <= bs.NbPoles(); i++) len += bs.Pole(i).Distance(bs.Pole(i - 1));
        const n = Math.min(64, Math.ceil(len)), f0 = bs.FirstParameter(), f1 = bs.LastParameter();
        for (let i = 1; i < n; i++) bs.InsertKnot(f0 + ((f1 - f0) * i) / n, 1, 1e-9, true);
      }
      const n = bs.NbPoles(), nk = bs.NbKnots();
      const poles = keep(new oc.NCollection_Array1_gp_Pnt2d(1, n)), w = keep(new oc.NCollection_Array1_double(1, n));
      for (let i = 1; i <= n; i++) {
        const p = keep(bs.Pole(i));
        const [qu, qv] = uv([p.X(), p.Y(), p.Z()]);
        poles.SetValue(i, keep(new oc.gp_Pnt2d(qu, qv)));
        w.SetValue(i, bs.Weight(i));
      }
      const kn = keep(new oc.NCollection_Array1_double(1, nk)), km = keep(new oc.NCollection_Array1_int(1, nk));
      for (let i = 1; i <= nk; i++) {
        kn.SetValue(i, bs.Knot(i));
        km.SetValue(i, bs.Multiplicity(i));
      }
      const c2 = new oc.Geom2d_BSplineCurve(poles, w, kn, km, bs.Degree(), false);
      const mk = keep(new oc.BRepBuilderAPI_MakeEdge(c2 as never, surf as never));
      if (!mk.IsDone()) throw new Error("Curve face: an outline couldn't be drawn on the face");
      const edge = mk.Edge();
      return (e.wrapped as unknown as { Orientation(): unknown }).Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED ? oc.TopoDS.Edge(edge.Reversed()) : edge;
    };
    const wireOn = (w: unknown): unknown => {
      const mk = keep(new oc.BRepBuilderAPI_MakeWire());
      const ex = keep(new oc.TopExp_Explorer(w as never, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
      for (; ex.More(); ex.Next()) mk.Add(edgeOn(new Edge(oc.TopoDS.Edge(ex.Current()))) as never);
      if (!mk.IsDone()) throw new Error("Curve face: an outline didn't close on the face");
      const wire = mk.Wire();
      oc.BRepLib.BuildCurves3d(wire);
      return wire;
    };
    // Out of the face: along the clicked face's outward normal (the outside of a cup, or the inside of a bowl-like one)
    const outAt = (p: V3): V3 => {
      const pr = keep(new oc.GeomAPI_ProjectPointOnSurf(keep(new oc.gp_Pnt(...p)), surf, oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad));
      const { U: a, V: c } = pr.LowerDistanceParameters(0, 0) as { U: number; V: number };
      const [x, y] = d1(a, c), n = cross3(x, y), n0 = cross3(Su, Sv);
      // (the same side as the click's outward normal)
      return dot3(n0, nT) < 0 ? (n.map((k) => -k) as V3) : n;
    };
    return faces.map((f) => {
      const fwd = oc.TopoDS.Face((f.wrapped as unknown as { Oriented(o: unknown): unknown }).Oriented(oc.TopAbs_Orientation.TopAbs_FORWARD) as never);
      const outer = oc.BRepTools.OuterWire(fwd);
      const holes: unknown[] = [];
      const ex = keep(new oc.TopExp_Explorer(fwd, oc.TopAbs_ShapeEnum.TopAbs_WIRE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
      for (; ex.More(); ex.Next()) if (!(ex.Current() as unknown as { IsSame(o: unknown): boolean }).IsSame(outer)) holes.push(oc.TopoDS.Wire(ex.Current()));
      // Its holes (an "e", an "o"): laid on the face the outline is turned to run the right way round by MakeFace, the
      // holes not — when the laying turns them all over, they come out the same way as the outline (an invalid face, or
      // one the holes' size too big). The right face has about the flat one's area (exactly, round a cylinder): of
      // the two ways, the valid one nearer it
      const build = (flipHoles: boolean) => {
        const mk = keep(new oc.BRepBuilderAPI_MakeFace(surf as never, wireOn(outer) as never, true));
        for (const h of holes) {
          const w = wireOn(h) as { Reversed(): unknown };
          mk.Add((flipHoles ? oc.TopoDS.Wire(w.Reversed() as never) : w) as never);
        }
        if (!mk.IsDone()) throw new Error("Curve face: the face couldn't be made on the face clicked");
        const fix = keep(new oc.ShapeFix_Face(mk.Face()));
        fix.Perform();
        return new Face(fix.Face());
      };
      const flatArea = measureArea(f);
      const off = (w: Face) => (isValidShape(w) ? Math.abs(measureArea(w) - flatArea) / flatArea : Infinity);
      let wrapped = build(false);
      if (holes.length && !(off(wrapped) < 1e-3)) {
        const other = build(true);
        if (off(other) < off(wrapped)) wrapped = other;
      }
      if (!isValidShape(wrapped)) throw new Error("Curve face: the wrapped face isn't valid");
      const mid = wrapped.center.toTuple() as V3;
      if (dot3(normalAtUV(wrapped, 0.5, 0.5), outAt(mid)) < 0) wrapped = wrapped.flipOrientation();
      // (sunk: its back an offset of the wrapped face, that far into the face — then pushed out by length and that)
      let back: unknown = wrapped.wrapped;
      if (sink > 0) {
        const off = keep(new oc.BRepOffsetAPI_MakeOffsetShape());
        off.PerformBySimple(wrapped.wrapped, -sink);
        const ex = keep(new oc.TopExp_Explorer(off.Shape(), oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
        if (!ex.More()) throw new Error("Curve face: the face couldn't be sunk into the surface — try 0 for Into the surface");
        back = oc.TopoDS.Face(ex.Current());
      }
      const thick = keep(new oc.BRepOffsetAPI_MakeThickSolid());
      thick.MakeThickSolidBySimple(back as never, length + sink);
      let solid = cast(thick.Shape()) as Solid;
      // (the simple offset can make it inside out: turned the right way)
      if (solidVolume(solid) < 0) solid = cast(oc.TopoDS.Solid((solid.wrapped as unknown as { Reversed(): unknown }).Reversed() as never)) as Solid;
      if (!isValidShape(solid)) throw new Error("Curve face: pushing the wrapped face out failed");
      return solid;
    });
  } finally {
    for (const o of tmp) {
      try {
        o.delete();
      } catch {
        // already owned by OpenCascade
      }
    }
  }
}

/** `shape` moved by the frame (origin; x, y, z its axes): a point (a, b, c) goes to origin + a·x + b·y + c·z. */
function toFrame<T extends OcShape<any>>(shape: T, f: Frame): T {
  const t = new oc.gp_Trsf();
  t.SetValues(f.x[0], f.y[0], f.z[0], f.origin[0], f.x[1], f.y[1], f.z[1], f.origin[1], f.x[2], f.y[2], f.z[2], f.origin[2]);
  const b = new oc.BRepBuilderAPI_Transform(shape.wrapped, t, true);
  const out = cast(b.Shape()) as unknown as T;
  t.delete();
  b.delete();
  return out;
}

/**
 * Text wrapped on a curved face (Text tool, a click on a curved side — a cup, a round box): the text laid out flat,
 * each letter moved and turned to stand on the face at its distance along the surface from `at` (sideways round
 * it, level; upright: the world Z up the face), its centre on the face, facing out. Flat letters (one face per
 * outline), as the Text tool makes — Push/Pull makes them raised; they don't follow the curve within a letter.
 */
export function wrappedTextFaces(shape: Shape, faceId: number, at: V3, text: string, o: TextOptions): Face[] {
  const face = findFace(shape, faceId);
  if (!face) throw new Error("Text: the face isn't there any more");
  const flat = makeTextFaces({ origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, [0, 0, 0], text, o);
  // Up the face: the world Z laid on it (a face looking up or down: the world Y)
  const frameAt = (n: V3) => {
    const w: V3 = Math.abs(n[2]) > 0.95 ? [0, 1, 0] : [0, 0, 1];
    const k = dot3(w, n), up = norm3([w[0] - k * n[0], w[1] - k * n[1], w[2] - k * n[2]]);
    return { up, right: cross3(up, n) };
  };
  const move = (p: V3, d: V3, k: number): V3 => [p[0] + k * d[0], p[1] + k * d[1], p[2] + k * d[2]];
  const centres = flat.map((f) => {
    const [[x0, y0], [x1, y1]] = f.boundingBox.bounds;
    return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
  });
  // Walk sideways along the face from the click, in small steps, both ways: where each distance along it lands
  const start = onFace(face, at);
  const reach = Math.max(0, ...centres.map((c) => Math.abs(c.x))) + 1;
  const step = Math.min(0.5, o.height / 10);
  const walk = (dir: 1 | -1) => {
    const pts = [start];
    let cur = start;
    for (let s = step; s <= reach + step; s += step) {
      cur = onFace(face, move(cur.p, frameAt(cur.n).right, dir * step));
      pts.push(cur);
    }
    return pts;
  };
  const ahead = walk(1), behind = walk(-1);
  const along = (x: number) => (x >= 0 ? ahead : behind)[Math.min(Math.round(Math.abs(x) / step), ahead.length - 1)];
  return flat.map((f, i) => {
    // The letter's centre: up the face from the line it's on, back onto the face; the letter stood there, facing out
    const c = centres[i], base = along(c.x);
    const q = onFace(face, move(base.p, frameAt(base.n).up, c.y)), { up, right } = frameAt(q.n);
    return toFrame(f.clone().translate([-c.x, -c.y, 0]) as Face, { origin: q.p, x: right, y: up, z: q.n });
  });
}








