/**
 * tools.ts's reads through the native doc kernel (step 3.5; kernelClient.ts `twinView`): a body's planar face frames, its
 * exact box, and the exact point on an edge under the cursor (Divide face). Each returns `undefined` when the shape has
 * no native twin (or its facts aren't here yet) — the caller reads the replicad shape as before (kernel=wasm: always).
 *
 * Exact edge points: an async call (nearestOnEdge / axisCrossEdge — BRepExtrema, as the WASM kernel: it measures to the
 * edge's vertices too, which can stand ~1e-7 off its curve), latest wins; `pending` resolves when it has come (ask
 * again). Meanwhile a straight edge's point is worked out here from its exact ends (`guess`), else the display mesh's.
 */
import { twinView } from "./kernelClient";
import { axisCrossEdge, nearestOnEdge } from "./kernelApi.gen";
import type { EdgeRef, Frame, V3 } from "./shapeRef";

/** planarFaceFrame(shape, faceId) from the twin's full facts; undefined: not known natively. */
export function nativePlanarFrame(shape: unknown, faceId: number): Frame | null | undefined {
  const t = twinView(shape, true);
  if (!t) return undefined;
  const f = t.face(faceId);
  if (!f) return null;
  return f.geomType === "PLANE" ? (f.frame ?? undefined) : null;
}

/** Whether the face is flat (planarFaceFrame(…) !== null) from the twin's fast facts; undefined: not known natively. */
export function nativeIsPlanar(shape: unknown, faceId: number): boolean | undefined {
  const t = twinView(shape);
  if (!t) return undefined;
  const f = t.face(faceId);
  return f ? f.geomType === "PLANE" : false;
}

/** shape.boundingBox.bounds from the twin's full facts; undefined: not known natively. */
export function nativeBounds(shape: unknown): [V3, V3] | undefined {
  const t = twinView(shape, true);
  return t?.info.bbox ?? undefined;
}

/** An exact point (`value`), or one on its way (`pending`; `guess`: a straight edge's point worked out here meanwhile). */
type Got = { value: V3 | null; pending?: undefined; guess?: undefined } | { value?: undefined; pending: Promise<void>; guess?: V3 | null };

/**
 * Async exact points, one call at a time: results kept by key (the last few); asked keys queued — a `latest` ask
 * (pointer moves) replaces the queued latest one, others (clicks) wait their turn.
 */
class Exact {
  private done = new Map<string, V3 | null>();
  private running: string | null = null;
  private queue: { key: string; ask: () => Promise<V3 | null>; latest: boolean }[] = [];
  private waiters = new Map<string, (() => void)[]>();

  get(key: string, ask: () => Promise<V3 | null>, latest: boolean): Got {
    if (this.done.has(key)) return { value: this.done.get(key)! };
    const pending = new Promise<void>((res) => {
      const w = this.waiters.get(key);
      if (w) w.push(res);
      else this.waiters.set(key, [res]);
    });
    if (this.running !== key && !this.queue.some((q) => q.key === key)) {
      if (latest) {
        for (const q of this.queue.filter((q) => q.latest)) this.waiters.delete(q.key);
        this.queue = this.queue.filter((q) => !q.latest);
      }
      this.queue.push({ key, ask, latest });
      if (!this.running) this.next();
    }
    return { pending };
  }

  private next(): void {
    const q = this.queue.shift();
    if (!q) return void (this.running = null);
    this.running = q.key;
    void q
      .ask()
      .catch(() => null)
      .then((v) => {
        this.done.set(q.key, v);
        if (this.done.size > 16) this.done.delete(this.done.keys().next().value!);
        const w = this.waiters.get(q.key) ?? [];
        this.waiters.delete(q.key);
        this.next();
        for (const res of w) res();
      });
  }
}

const exact = new Exact();
const k3 = (p: V3) => p.map((x) => x.toPrecision(12)).join(",");

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const along = (a: V3, d: V3, t: number): V3 => [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t];

/** The straight edge's ends (exact), or null for any other edge. */
function lineOf(e: EdgeRef | undefined): [V3, V3] | null {
  if (!e || e.geomType !== "LINE" || !e.facts.start || !e.facts.end) return null;
  return [e.facts.start, e.facts.end];
}

/**
 * kernel.ts nearestOnEdge(shape, edgeId, p) natively: undefined — no twin (read the replicad shape); `latest`: a
 * pointer move (a newer one replaces it while waiting).
 */
export function nativeNearestOnEdge(shape: unknown, edgeId: number, p: V3, latest: boolean): Got | undefined {
  const t = twinView(shape);
  if (!t) return undefined;
  const e = t.edge(edgeId);
  if (!e) return { value: null };
  const got = exact.get(`n:${t.id}:${e.place}:${k3(p)}`, () => nearestOnEdge(t, e, p), latest);
  const line = lineOf(e);
  if (got.pending && line) {
    const [a, b] = line, d = sub(b, a), l2 = dot(d, d);
    got.guess = l2 > 0 ? along(a, d, Math.min(1, Math.max(0, dot(sub(p, a), d) / l2))) : a;
  }
  return got;
}

/** kernel.ts axisCrossEdge(shape, edgeId, origin, k) natively (see nativeNearestOnEdge). */
export function nativeAxisCrossEdge(shape: unknown, edgeId: number, origin: V3, k: number, latest: boolean): Got | undefined {
  const t = twinView(shape);
  if (!t) return undefined;
  const e = t.edge(edgeId);
  if (!e) return { value: null };
  const got = exact.get(`a:${t.id}:${e.place}:${k3(origin)}:${k}`, () => axisCrossEdge(t, e, origin, k), latest);
  const line = lineOf(e);
  if (got.pending && line) {
    // The guess: the point of the segment nearest the axis line through origin, if within 1e-6 of it
    const [a, b] = line, d = sub(b, a), u: V3 = [0, 0, 0];
    u[k] = 1;
    const w = sub(a, origin), dd = dot(d, d), ud = dot(u, d), den = dd - ud * ud;
    if (den > 1e-4 * dd) {
      const s = Math.min(1, Math.max(0, (ud * dot(u, w) - dot(d, w)) / den));
      const q = along(a, d, s), off = sub(q, origin), t1 = dot(off, u);
      got.guess = Math.hypot(off[0] - u[0] * t1, off[1] - u[1] * t1, off[2] - u[2] * t1) <= 1e-6 ? q : null;
    }
  }
  return got;
}

/** A native answer (null included), else `wasm()`'s (undefined: not known natively). */
export const nativeOr = <T>(v: T | undefined, wasm: () => T): T => (v !== undefined ? v : wasm());
