/**
 * The page's side of the native doc kernel (docs/phase3-tauri.md step 3.5; rustocc crates/kernel-host, doc role): one
 * kernel process per window holding live shapes, the page holding `ShapeRef` handles (shapeRef.ts). The thin client
 * replaces kernel.ts's in-page WASM kernel file by file; each file's native path is on with the setting
 * `kernel = native | wasm`:
 *  - `yddd.kernel` in the settings (localStorage), or `?kernel=` in the page's URL (the Tauri build: YDDD_KERNEL=…);
 *  - default: native where there is a native kernel (the Tauri build: window.yddd.kernelDoc), else wasm — always
 *    wasm in the Electron build, so that build stays as it is. A native kernel that fails to start → wasm.
 *
 * Calls: `read(text)` (BREP text → ShapeRef with its info and display mesh), `write(ref)`, `info`, `mesh`, `call(f,
 * args)` — the table's functions, typed in kernelApi.gen.ts (`await nearestOnEdge(ref, edge, p)`) — `release`,
 * `cancel` (Esc during a doc op: the kernel restarted, its shapes restored lazily from the app's cache).
 *
 * Twins (until the app's bodies hold ShapeRefs — main.ts is migrated last): a replicad shape read from the same BREP text
 * as a ShapeRef gets it as its twin (`setTwin`, the Tauri build's open: web/display-mesh.ts). Code migrated to the
 * facade asks `twinView(shape)`: the ShapeRef with the replicad shape's face / edge hashCodes, so ids handed round the
 * app don't change. A twin is released once no replicad shape holds it (FinalizationRegistry).
 */
import { decode, encode } from "./ykb1";
import { EdgeRef, FaceRef, ShapeRef, readMesh, type MeshView, type ShapeInfo } from "./shapeRef";

export type KernelMode = "native" | "wasm";

interface DocApi {
  kernelDoc(frame: Uint8Array): Promise<ArrayBuffer>;
  kernelDocStart(): Promise<{ epoch: number; functions: string[]; threads: number; pid: number }>;
  kernelDocCancel(): Promise<void>;
  kernelDocStats?(): Promise<{ epoch: number; pid: number | null; cached: number; cachedBytes: number }>;
  onKernelDocGone?(cb: (reason: string) => void): void;
}

const api = (): DocApi | null => {
  const y = (window as unknown as { yddd?: Partial<DocApi> }).yddd;
  return y?.kernelDoc && y.kernelDocStart && y.kernelDocCancel ? (y as DocApi) : null;
};

/** The `kernel` setting (see the top). */
export function kernelMode(): KernelMode {
  const asked = new URLSearchParams(location.search).get("kernel") ?? localStorage.getItem("yddd.kernel");
  if (asked === "wasm") return "wasm";
  if (asked === "native") return api() ? "native" : "wasm";
  return api() ? "native" : "wasm";
}

/** Set the `kernel` setting (from the next start). */
export function setKernelMode(m: KernelMode): void {
  localStorage.setItem("yddd.kernel", m);
}

let started: Promise<boolean> | null = null;
let up = false;
/** The functions the native kernel has (its hello). */
export let nativeFunctions: ReadonlySet<string> = new Set();

/** Whether the native doc kernel is on and running (starting it the first time). */
export function nativeReady(): Promise<boolean> {
  started ??= (async () => {
    const a = api();
    if (kernelMode() !== "native" || !a) return false;
    try {
      const hello = await a.kernelDocStart();
      nativeFunctions = new Set(hello.functions);
      a.onKernelDocGone?.((reason) => console.warn(`the native kernel stopped (${reason}) — restarted; its shapes are restored as they're used`));
      console.info(`[kernel] native doc kernel: epoch ${hello.epoch}, ${hello.functions.length} functions`);
      return (up = true);
    } catch (e) {
      console.warn(`no native kernel (${String(e)}) — the WASM one`);
      return false;
    }
  })();
  return started;
}

/** Native and running now (false until nativeReady() has resolved true). */
export const isNative = (): boolean => up;

// ---------------------------------------------------------------- requests

interface NewShape {
  $shape: number;
  kind: ShapeInfo["kind"];
  type: string;
  info?: ShapeInfo;
  mesh?: Uint8Array;
  /** its BREP text, as `write` gives it (asked with `brep`) */
  text?: string;
}

/** BREP texts that came with new shapes (Want.brep): `write` answers from here, no round trip. */
const texts = new WeakMap<ShapeRef, string>();

/** The ShapeRef of a NewShape (asked with info: null, an empty fast info — `await info(ref)` for its facts). */
function refOf(n: NewShape): ShapeRef {
  const info = n.info ?? ({ level: "fast", kind: n.kind, type: n.type, counts: { faces: 0, edges: 0, vertices: 0 }, heavy: false, faces: [], edges: [], seamEdges: [], nearSmoothEdges: [] } as ShapeInfo);
  const ref = new ShapeRef(n.$shape, info, n.mesh ? readMesh(n.mesh) : null);
  if (typeof n.text === "string") texts.set(ref, n.text);
  live.add(ref.id);
  return ref;
}

/** Results with NewShapes in them → ShapeRefs. */
function adopt(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(adopt);
  if (v && typeof v === "object" && !ArrayBuffer.isView(v)) {
    if ("$shape" in v) return refOf(v as NewShape);
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = adopt(x);
    return o;
  }
  return v;
}

/** Arguments: ShapeRefs as ids, faces / edges as places, arrays inside. */
function arg(v: unknown): unknown {
  if (v instanceof ShapeRef) {
    if (v.released) throw new Error("that shape was let go of (released)");
    return v.id;
  }
  if (v instanceof FaceRef || v instanceof EdgeRef) return v.place;
  if (Array.isArray(v)) return v.map(arg);
  return v;
}

/** Ids of the ShapeRefs this page made and hasn't released. */
const live = new Set<number>();

/** Setting yddd.docTrace = 1: each doc-kernel request's time on the console. */
const traceDoc = (): boolean => {
  try {
    return localStorage.getItem("yddd.docTrace") === "1";
  } catch {
    return false;
  }
};

let inFlight = 0;

/** A preview that has run this long when a new preview comes is stopped (Esc's kill): it was for a panel or values gone by. */
const STALE_PREVIEW_MS = 3000;
/** The previews in flight (requests with a `limit`, Want.limit): when each was sent. */
const previews = new Set<{ t0: number }>();

async function request<T>(req: Record<string, unknown>): Promise<T> {
  const a = api();
  if (!a || !(await nativeReady())) throw new Error("the native kernel isn't running");
  const t0 = performance.now(), others = inFlight++;
  // (a new preview: an old one still going after STALE_PREVIEW_MS stopped — not queued behind, up to its limit)
  const preview = typeof req.limit === "number" ? { t0 } : null;
  if (preview) {
    if ([...previews].some((p) => t0 - p.t0 > STALE_PREVIEW_MS)) cancel();
    previews.add(preview);
  }
  const r = decode<{ error?: string } & Record<string, unknown>>(await a.kernelDoc(encode({ doc: req })).finally(() => (inFlight--, preview && previews.delete(preview))));
  if (traceDoc()) {
    // (sent at t0 with `others` in flight; total = waiting behind them + the kernel's own time (`ms`) + the trip)
    // (`waitMs`: of that, waiting in the doc kernel — an op for reads to end, a read for a reader)
    const total = performance.now() - t0, ms = typeof r.ms === "number" ? r.ms : NaN, wait = typeof r.waitMs === "number" ? r.waitMs : 0;
    console.info(`[kernel] ${String(req.op)}${req.f ? " " + String(req.f) : ""}${req.level ? " " + String(req.level) : ""}${req.bg ? " (bg)" : ""}: ${total.toFixed(1)} ms (kernel ${ms.toFixed(1)}, waited there ${wait.toFixed(1)}, else ${(total - ms - wait).toFixed(1)}; ${others} ahead) at ${t0.toFixed(0)}`);
  }
  if (r.error !== undefined) throw new Error(r.error);
  return r as T;
}

export interface Want {
  /** the display mesh: "auto" (default: display, or a quick stand-in if heavy), "display", "preview", "standIn", "none" */
  mesh?: "auto" | "display" | "preview" | "standIn" | "none";
  /** ShapeInfo level: "fast" (default), "full", or null (none) — shapeRef.ts ShapeInfo */
  info?: "fast" | "full" | null;
  /**
   * New shapes' BREP text in the same reply (then `write(ref)` needs no round trip — mainNative.ts nshape fetches it
   * for each body). Default for `call`: on when `info` is given (the wants of results that become bodies:
   * mainNative.ts BODY / bodyWant), else off. `read` never sends it back (the page has the text).
   */
  brep?: boolean;
  /**
   * A preview's own watchdog (seconds; the doc kernel's 2 minutes otherwise — rustocc doc_hub.rs): stopped after it,
   * "it took over … s without finishing". A new preview stops one that has run over STALE_PREVIEW_MS.
   */
  limit?: number;
}

/** BREP text (a .yddd body, the clipboard) → a ShapeRef (kernel.ts deserialize). */
export async function read(text: string, want: Want = {}): Promise<ShapeRef> {
  const r = await request<{ shape: NewShape }>({ op: "read", text, ...want, brep: false });
  return refOf(r.shape);
}

/** BREP text of a shape (kernel.ts serializeShape: save, copy). */
export async function write(ref: ShapeRef): Promise<string> {
  const id = arg(ref), t = texts.get(ref.root);
  if (t !== undefined) return t;
  return (await request<{ text: string }>({ op: "write", id })).text;
}

const fetching = new WeakMap<ShapeRef, Promise<ShapeInfo>>();
/** Full facts being fetched in the background (asked with `background`, no one waiting for them yet). */
const fetchingBg = new WeakSet<ShapeRef>();

/**
 * Its ShapeInfo at `level` (full: the centres, areas, box…), kept on the ref; asked once at a time. `background`:
 * asked ahead, no one waits for it now (a new shape's full facts, mainNative nshapeOf; twinView) — the doc kernel
 * does it when no op or other read waits, and stops it for an op that comes (rustocc kernel-host main.rs serve_doc);
 * a later ask that waits for it (no `background`) moves it up.
 */
export function info(ref: ShapeRef, level: "fast" | "full" = "full", opts: { background?: boolean } = {}): Promise<ShapeInfo> {
  const root = ref.root, bg = !!opts.background;
  if (level === "full" && root.full) return Promise.resolve(root.info);
  let p = level === "full" ? fetching.get(root) : undefined;
  // (asked in the background, now waited for: asked again without — the doc kernel merges the two, answers both)
  if (p && !bg && fetchingBg.has(root)) {
    fetchingBg.delete(root);
    void request({ op: "info", id: arg(root), level }).catch(() => {});
  }
  if (!p) {
    p = request<{ info: ShapeInfo }>({ op: "info", id: arg(root), level, ...(bg ? { bg: true } : {}) }).then((r) => {
      if (level === "full" || !root.full) root.info = r.info;
      return r.info;
    });
    if (level === "full") {
      fetching.set(root, p);
      if (bg) fetchingBg.add(root);
      void p.finally(() => (fetching.delete(root), fetchingBg.delete(root))).catch(() => {});
    }
  }
  return p;
}

/** Its full facts asked ahead, in the background (see `info`): nothing waits for them now. */
export const infoSoon = (ref: ShapeRef): void => void info(ref, "full", { background: true }).catch(() => {});

/** Its display mesh (quality: display / preview / standIn), kept on the ref. */
export async function mesh(ref: ShapeRef, quality: "display" | "preview" | "standIn" = "display"): Promise<MeshView> {
  const m = readMesh((await request<{ mesh: Uint8Array }>({ op: "mesh", id: arg(ref), quality })).mesh);
  if (quality === "display") ref.root.mesh = m;
  return m;
}

/**
 * One function of the native kernel's table (typed wrappers: kernelApi.gen.ts). ShapeRefs / FaceRefs / EdgeRefs in
 * `args` go as ids / places; new shapes in the result come back as ShapeRefs (their info / mesh as `want` asks).
 */
export async function call<T>(f: string, args: unknown[], want: Want = {}): Promise<T> {
  const r = await request<{ value: unknown }>({ op: "call", f, args: args.map(arg), ...want, brep: want.brep ?? want.info !== undefined });
  return adopt(r.value) as T;
}

/** Let the native kernel drop these shapes (bodies gone from the document, undo and the clipboard). */
export function release(refs: ShapeRef[]): void {
  const ids = refs.map((r) => r.root).filter((r) => !r.released).map((r) => ((r.released = true), r.id));
  for (const id of ids) live.delete(id);
  if (ids.length && up) void request({ op: "release", ids }).catch(() => {});
}

/** Esc during a doc-kernel op: the kernel stopped (that call fails "stopped — nothing changed"), restarted lazily. */
export function cancel(): void {
  void api()?.kernelDocCancel();
}

/** The doc kernel's state: epoch, pid, restore copies held; and the ShapeRefs live here. */
export async function stats(): Promise<{ epoch: number; pid: number | null; cached: number; cachedBytes: number; live: number } | null> {
  const s = await api()?.kernelDocStats?.();
  return s ? { ...s, live: live.size } : null;
}

// ---------------------------------------------------------------- twins (replicad shape ↔ ShapeRef)

interface ReplicadLike {
  faces: { hashCode: number }[];
  edges: { hashCode: number }[];
}

const twins = new WeakMap<object, ShapeRef>();
let twinsOn = true;
/** Twins read or not (tests: the same reads with replicad, to compare). */
export function useTwins(on: boolean): void {
  twinsOn = on;
}
const views = new WeakMap<object, ShapeRef>();
/** Replicad shapes holding each twin (several bodies can share one BREP text). */
const holders = new Map<number, number>();
const gone = new FinalizationRegistry<ShapeRef>((ref) => {
  const n = (holders.get(ref.id) ?? 1) - 1;
  if (n > 0) return void holders.set(ref.id, n);
  holders.delete(ref.id);
  releaseSoon(ref);
});
let toRelease: ShapeRef[] = [];
function releaseSoon(ref: ShapeRef): void {
  if (!toRelease.length) setTimeout(() => release(toRelease.splice(0)), 1000);
  toRelease.push(ref);
}

/** `shape` (a replicad shape read from the same BREP text as `ref`) gets `ref` as its twin. */
export function setTwin(shape: object, ref: ShapeRef): void {
  if (twins.get(shape) === ref) return;
  twins.set(shape, ref.root);
  views.delete(shape);
  holders.set(ref.root.id, (holders.get(ref.root.id) ?? 0) + 1);
  gone.register(shape, ref.root);
}

/**
 * Native bodies (mainNative.ts, kernel=native): a body's shape held by the doc kernel — a replicad-shaped stand-in whose
 * replicad shape is only made when something asks for it — with its ShapeRef view (ids: `base` + place).
 */
const natives = new WeakMap<object, ShapeRef>();
/** Natives whose full facts aren't asked for by twinView (big: seconds in the doc kernel — the replicad shape is read instead). */
const noFull = new WeakSet<object>();
/** `shape` (mainNative.ts's stand-in) is the doc kernel's shape `view` (a ShapeRef view with the ids the app uses). */
export function setNative(shape: object, view: ShapeRef, askFull = true): void {
  natives.set(shape, view);
  if (!askFull) noFull.add(shape);
}

/** The ShapeRef twin of a replicad shape, if it has one (ids: places). A ShapeRef: itself. */
export function twinOf(shape: unknown): ShapeRef | null {
  if (shape instanceof ShapeRef) return shape;
  if (!shape || typeof shape !== "object") return null;
  return natives.get(shape)?.root ?? twins.get(shape) ?? null;
}

/**
 * The facade to read `shape` through, natively: a ShapeRef as is, a replicad shape's twin as a view with its
 * hashCodes (worked out once per shape) — null if it has none (read it with replicad then). `full`: only if its full
 * facts are here (else they're asked for, for next time, and null — a ShapeRef is returned anyway: its reader copes
 * with what's missing; `whenFull` says when they've come).
 */
export function twinView(shape: unknown, full = false): ShapeRef | null {
  if (!twinsOn && !(shape instanceof ShapeRef)) return null;
  if (shape instanceof ShapeRef) {
    if (full && !shape.full) infoSoon(shape);
    return shape;
  }
  const nat = shape && typeof shape === "object" ? natives.get(shape) : undefined;
  if (nat) {
    // (as a twin: its full facts asked for, the replicad shape read meanwhile — mainNative.ts asks for them early)
    if (full && !nat.full) {
      if (!noFull.has(shape as object)) infoSoon(nat);
      return null;
    }
    return nat;
  }
  const t = twinOf(shape);
  if (!t) return null;
  if (full && !t.full) {
    infoSoon(t);
    return null;
  }
  let v = views.get(shape as object);
  if (!v) {
    const r = shape as ReplicadLike;
    const faces = r.faces.map((f) => f.hashCode), edges = r.edges.map((e) => e.hashCode);
    // (its lists must be the same lengths, else the places don't match — the replicad shape is read then)
    if (faces.length !== t.info.faces.length || edges.length !== t.info.edges.length) {
      twins.delete(shape as object);
      console.warn(`[kernel] a twin's faces / edges don't match (${faces.length}/${edges.length} vs ${t.info.faces.length}/${t.info.edges.length}) — read with replicad`);
      return null;
    }
    v = t.withIds({ faces, edges });
    views.set(shape as object, v);
  }
  return v;
}

/** Resolves when `shape`'s native facts are full (a ShapeRef's, or a twin's); null if it has none. */
export function whenFull(shape: unknown): Promise<ShapeInfo> | null {
  const t = twinOf(shape);
  return t ? info(t) : null;
}
