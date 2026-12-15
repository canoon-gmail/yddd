/**
 * main.ts without the background kernel (kernel=native, step 3.5 main.ts batch 5). main.ts's `bgKernel` (kernelWorker.ts
 * KernelWorker — in the Tauri build web/kernel-port.ts: a kernel-host job process, and a WASM worker for jobs it lacks)
 * is a `LazyKernel` here: with kernel=native nothing is started until a job is sent to it — the doc kernel does main.ts's
 * work (Punch, Scale, STEP import, heavy display meshes, Sketch on a curved face below), so a session starts none.
 * `ready` is false until then (callers that check it work without it, as they did when it failed to start); `run`
 * starts it (each start and job counted: `bgTrace`, `[bg-kernel]` lines on the console — what still uses it: export).
 * kernel=wasm (and always in the Electron build), or the doc kernel failing to start: started at once, as before.
 *
 * Also here: the doc-kernel rows those commands use (rustocc crates/kernel-host/src/calls_main.rs importStep,
 * tangentFaceFrame) and the heavy display mesh of a native body (the doc kernel's display-quality mesh instead of a
 * stand-in's: meshLaterNative).
 */
import { isPolyhedral, type Frame, type Shape, type Tessellation, type V3 } from "./kernel";
import { call, mesh as docMesh, nativeReady, release, type Want } from "./kernelClient";
import { KernelWorker, type KernelJob, type ResultOf } from "./kernelWorker";
import { bodyWant, idAt, isNShape, nativeBodies, nativeView, nshape } from "./mainNative";
import { places } from "./mainNativeEdit";
import { timed } from "./mainNativeOps";
import { meshTessellation, type MeshView, type ShapeRef } from "./shapeRef";

/** Background-kernel starts and jobs this session (kernel=native: none expected but exports). */
export const bgTrace = { starts: 0, runs: 0, ops: {} as Record<string, number> };

/** The background kernel, started at once (kernel=wasm) or when its first job comes (kernel=native). */
export class LazyKernel {
  private k: KernelWorker | null = null;
  /** Font files sent (KernelWorker.fonts) — kept here while it isn't started. */
  private readonly early = new Set<string>();

  constructor(lazy: boolean) {
    // (YDDD_KERNEL_SELFTEST=1 checks the background kernel itself: started at once)
    const selftest = new URLSearchParams(location.search).get("kernelSelftest");
    if (!lazy || selftest === "1") this.start();
    // (the native doc kernel didn't start after all: bodies are replicad shapes — the background kernel as before)
    else void nativeReady().then((ok) => ok || this.start());
  }

  /** Started (KernelWorker made: loading or loaded). */
  get started(): boolean {
    return !!this.k;
  }

  private start(why = "start-up"): KernelWorker {
    if (this.k) return this.k;
    bgTrace.starts++;
    if (why !== "start-up") console.info(`[bg-kernel] started for "${why}" (kernel=native: the doc kernel does main.ts's work — this job has no native path yet)`);
    this.k = new KernelWorker();
    for (const f of this.early) this.k.fonts.add(f);
    return this.k;
  }

  get ready(): boolean {
    return this.k?.ready ?? false;
  }
  get restarting(): boolean {
    return this.k?.restarting ?? false;
  }
  get threads(): number {
    return this.k?.threads ?? 1;
  }
  get fonts(): Set<string> {
    return this.k?.fonts ?? this.early;
  }
  get busy(): boolean {
    return this.k?.busy ?? false;
  }
  get jobs(): number {
    return this.k?.jobs ?? 0;
  }
  get stuckMs(): number {
    return this.k?.stuckMs ?? 0;
  }
  set stuckMs(ms: number) {
    if (this.k) this.k.stuckMs = ms;
  }

  run<J extends KernelJob>(job: J): Promise<ResultOf<J>> {
    bgTrace.runs++;
    bgTrace.ops[job.op] = (bgTrace.ops[job.op] ?? 0) + 1;
    if (nativeBodies()) console.info(`[bg-kernel] job "${job.op}" (kernel=native)`);
    return this.start(job.op).run(job);
  }

  whenReady(): Promise<void> {
    return this.k?.whenReady() ?? Promise.resolve();
  }

  cancel(): void {
    this.k?.cancel();
  }
}

// ---------------------------------------------------------------- STEP import

/** A STEP file as base64 in pieces (a call's strings: one blob each if long — the doc kernel reads them as text). */
function base64Pieces(data: Uint8Array): string[] {
  const out: string[] = [];
  // (3 · 2^16 bytes a piece: whole base64 quads, no padding but at the end)
  const PIECE = 3 * 65536;
  for (let i = 0; i < data.length; i += PIECE) {
    const part = data.subarray(i, i + PIECE);
    let s = "";
    for (let k = 0; k < part.length; k += 0x8000) s += String.fromCharCode(...part.subarray(k, k + 0x8000));
    out.push(btoa(s));
  }
  return out;
}

/** main.ts importStepData natively: kernel.ts importStep in the doc kernel — the file's solids as native body shapes. */
export const importedStep = (data: Uint8Array): Promise<Shape[]> =>
  timed("importStep", async () => {
    const want: Want = { ...bodyWant(0), info: "fast" };
    const refs = await call<ShapeRef[]>("importStep", [base64Pieces(data)], want);
    return Promise.all(refs.map((r) => nshape(r)));
  });

/** The Open window's picture of a STEP file (openDialog.ts): its solids read by the doc kernel with quick meshes, let go of at once. */
export async function stepPictureMeshes(data: Uint8Array): Promise<MeshView[]> {
  const refs = await call<ShapeRef[]>("importStep", [base64Pieces(data)], { mesh: "preview", info: null, brep: false });
  try {
    return refs.flatMap((r) => (r.mesh ? [r.mesh] : []));
  } finally {
    release(refs);
  }
}

// ---------------------------------------------------------------- Sketch (K) on a curved face

/** kernel.ts tangentFaceFrame of a native body's face (null: no such face). */
export async function tangentFrame(shape: Shape, faceId: number, near?: V3): Promise<{ frame: Frame; at: V3 } | null> {
  const v = nativeView(shape);
  if (!v) return null;
  return call<{ frame: Frame; at: V3 } | null>("tangentFaceFrame", [v.root, places(shape, "face", [faceId])[0], near ?? null]);
}

// ---------------------------------------------------------------- heavy display meshes

/** Stats: heavy meshes made in the doc kernel (count, ms). */
export const heavyMeshStats = { n: 0, ms: 0 };
const lateMeshes = new WeakMap<object, Promise<Tessellation | null>>();

/**
 * A native body's real display mesh (its doc-kernel mesh was the quick stand-in of a heavy shape — kernel.ts
 * needsBackgroundMesh) made by the doc kernel at display quality — not a background kernel's job on its BREP text —,
 * ids by place → the body's ids; kept on its ShapeRef (later views draw it). Asked again: the same promise. The doc
 * kernel meshes a copy on a thread of its own (rustocc kernel-host main.rs `mesher`), so ops sent meanwhile don't wait
 * for it; an Esc / crash meanwhile (the kernel restarted, the shape restored from the app's cache) asks again.
 */
export function meshLaterNative(shape: Shape): Promise<Tessellation | null> {
  let p = lateMeshes.get(shape);
  if (!p) {
    p = (async () => {
      const v = isNShape(shape) ? nativeView(shape) : null;
      if (!v) return null;
      for (let tries = 0; ; tries++) {
        try {
          const t0 = performance.now();
          const m = await docMesh(v.root, "display");
          heavyMeshStats.n++;
          heavyMeshStats.ms += performance.now() - t0;
          return meshTessellation(m, (pl) => idAt(shape, "face", pl), (pl) => idAt(shape, "edge", pl)) as unknown as Tessellation;
        } catch (e) {
          // (stopped by an Esc of an op beside it, or the kernel died: again, twice at most)
          const again = /stopped — nothing changed|the native kernel stopped/.test(String((e as Error)?.message ?? e));
          if (again && tries < 2 && !v.root.released) continue;
          lateMeshes.delete(shape);
          return null;
        }
      }
    })();
    lateMeshes.set(shape, p);
  }
  return p;
}

// ---------------------------------------------------------------- export's checks (main.ts printProblems, Convert to mesh)

/**
 * main.ts printProblems for a native solid, in the doc kernel: "open" — kernel.ts solidPieces finds no solid in it (an
 * open surface) —, "broken" — isValidShape false —, else null.
 */
export async function solidProblem(shape: Shape): Promise<"open" | "broken" | null> {
  const v = nativeView(shape)!.root;
  if (v.info.type !== "solid") {
    const pieces = await call<ShapeRef[]>("solidPieces", [v], { mesh: "none", info: null, brep: false });
    release(pieces);
    if (!pieces.length) return "open";
  }
  return (await call<boolean>("isValid", [v])) ? null : "broken";
}

/** Convert to mesh's "big" test (count triangles only when asked): > 150 faces, or a B-spline face on a curved solid — native ones from their facts. */
export function bigToMesh(solids: Shape[]): boolean {
  let faces = 0, bspline = false;
  for (const s of solids) {
    const v = isNShape(s) ? nativeView(s) : null;
    const types = v ? v.info.faces.map((f) => f.type) : s.faces.map((f) => f.geomType as string);
    faces += types.length;
    const flat = v ? types.every((t) => t === "PLANE") && v.info.edges.every((e) => e.type === "LINE") : isPolyhedral(s);
    bspline ||= !flat && types.includes("BSPLINE_SURFACE");
  }
  return faces > 150 || bspline;
}
