/**
 * main.ts's editing commands in the native doc kernel (kernel=native, step 3.5 main.ts batch 2): Push/Pull, extrude,
 * Fillet / Chamfer (roundSome), Shell / Tube, Offset — each a row of rustocc crates/kernel-host/src/calls_main.rs (or
 * calls_agent.rs), the shapes kept in the doc kernel, results body shapes straight from it (mainNative.ts stand-ins).
 *
 * Previews: `preview*` results are stand-ins without their BREP text (nothing fetched: only drawn); `withText` fetches
 * it when one is kept (Apply). Their doc-kernel shapes are let go of when the stand-in is (mainNative.ts).
 *
 * Facts main.ts reads synchronously while a panel is open (a face's axis, Push/Pull's moved faces, the depth behind a
 * face, the handles' axes) are asked for once before the panel opens (`*Async`) and then read from the cache
 * (`cached*`: undefined while not asked for yet). Callers check mainNativeOps `goesNative` first.
 */
import type { Shape, TextSource, V3 } from "./kernel";
import { textFontReady } from "./kernelApi.gen";
import { call, mesh, nativeFunctions, type Want } from "./kernelClient";
import { bodyWant, drop, idAt, isNShape, nativeBodies, nativeText, nativeView, nshape, nshapeOf, placeOf, refFor } from "./mainNative";
import { nativeTextFaces, sendFont, withTexts } from "./toolsNative";
import { timed } from "./mainNativeOps";
import type { ShapeRef } from "./shapeRef";

/** Places of the ids on a body shape (throws if one isn't on it any more). */
export function places(s: Shape, kind: "face" | "edge", ids: Iterable<number>): number[] {
  return [...ids].map((id) => {
    const p = placeOf(s, kind, id);
    if (p < 0) throw new Error(`that ${kind} isn't there any more`);
    return p;
  });
}

/** A made shape as a body shape: kept (BREP text fetched — Apply) or a preview (drawn only). */
export async function asBody(r: ShapeRef, keep: boolean): Promise<Shape> {
  if (keep) return nshape(r);
  // (a heavy preview's quick stand-in mesh would need the replicad shape to draw a real one — which it hasn't the text
  // for: a "preview" quality mesh instead, asked for now)
  if (r.mesh?.standIn) r.mesh = await mesh(r, "preview");
  return nshapeOf(r, null, null, false);
}

/** How long a preview may take (s): OpenCascade can stay in one for good (a tiny fillet), and every op waits behind it. */
export const PREVIEW_LIMIT_S = 20;

/** Want for a result about `faces` big: kept — bodyWant (its BREP text in the reply); a preview — no text, PREVIEW_LIMIT_S. */
export const wantFor = (faces: number, keep: boolean): Want => (keep ? bodyWant(faces, "auto", true) : { ...bodyWant(faces, "auto", false), limit: PREVIEW_LIMIT_S });

/** A preview stand-in kept after all (Apply took the preview's shape): its BREP text fetched first. */
export async function withText(s: Shape): Promise<Shape> {
  const v = nativeView(s);
  if (!v || !isNShape(s) || nativeText(s) !== undefined) return s;
  return nshape(v.root);
}

// ---------------------------------------------------------------- Push/Pull, extrude

/** kernel.ts pushPullMany (pushPull: one face) — `preview`: asPreview's quick booleans, the result not kept. */
export const pushPulled = (shape: Shape, faceIds: number[], d: number, preview: boolean): Promise<Shape> =>
  timed(preview ? "pushPull preview" : "pushPull", async () => {
    const src = await refFor(shape);
    const r = await call<ShapeRef>("pushPullMany", [src, places(shape, "face", faceIds), d, preview], wantFor(src.info.counts.faces, !preview));
    return asBody(r, !preview);
  });

/** kernel.ts extrudeFaceScaled (endScale 1: extrudeFace) — a new solid from a face. */
export const extruded = (shape: Shape, faceId: number, d: number, endScale: number, keep: boolean): Promise<Shape> =>
  timed(keep ? "extrude" : "extrude preview", async () => {
    const src = await refFor(shape);
    const r = await call<ShapeRef>("extrudeFaceScaled", [src, places(shape, "face", [faceId])[0], d, endScale], wantFor(src.info.counts.faces + 2, keep));
    return asBody(r, keep);
  });

// ---------------------------------------------------------------- facts asked for before a panel opens

type Moves = { moves: Map<number, V3>; prism: boolean } | Error;
const facts = new WeakMap<object, Map<string, unknown>>();
export const factOf = (s: Shape, k: string): unknown => facts.get(s)?.get(k);
function keepFact(s: Shape, k: string, v: unknown): void {
  let m = facts.get(s);
  if (!m) facts.set(s, (m = new Map()));
  m.set(k, v);
}
/** Ask once (the answer — or the error — kept). */
export async function fact<T>(s: Shape, k: string, ask: (ref: ShapeRef) => Promise<T>): Promise<T> {
  if (facts.get(s)?.has(k)) return factOf(s, k) as T;
  let v: unknown;
  try {
    v = await ask(await refFor(s));
  } catch (e) {
    v = e instanceof Error ? e : new Error(String(e));
  }
  keepFact(s, k, v);
  return v as T;
}

/** kernel.ts faceAxis (centre point, normal); null: no such face. */
export const faceAxisAsync = (s: Shape, faceId: number): Promise<{ center: V3; normal: V3 } | null | Error> =>
  fact(s, `axis:${faceId}`, async (ref) => {
    const p = placeOf(s, "face", faceId);
    if (p < 0) return null;
    const [center, normal] = await call<[V3, V3]>("faceAxis", [ref, p]);
    return { center, normal };
  });
export const cachedFaceAxis = (s: Shape, faceId: number): { center: V3; normal: V3 } | null | undefined => {
  const v = factOf(s, `axis:${faceId}`) as { center: V3; normal: V3 } | null | Error | undefined;
  return v instanceof Error ? null : v;
};

/** kernel.ts pushPullMoves (ids → ways; an Error for a curved wall: no instant preview). */
export const movesAsync = (s: Shape, faceIds: number[]): Promise<Moves> =>
  fact(s, `moves:${faceIds.join()}`, async (ref) => {
    const r = await call<{ moves: [number, V3][]; prism: boolean }>("pushPullMoves", [ref, places(s, "face", faceIds)]);
    return { moves: new Map(r.moves.map(([p, n]) => [idAt(s, "face", p), n])), prism: r.prism };
  });
export const cachedMoves = (s: Shape, faceIds: number[]): Moves | undefined => factOf(s, `moves:${faceIds.join()}`) as Moves | undefined;

/** kernel.ts pushPullPointMoves for these points (as many ways). */
export const pointMovesAsync = (s: Shape, faceIds: number[], pts: V3[]): Promise<V3[] | Error> =>
  fact(s, `pmoves:${faceIds.join()}:${pts.join(";")}`, (ref) => call<V3[]>("pushPullPointMoves", [ref, places(s, "face", faceIds), pts]));
export const cachedPointMoves = (s: Shape, faceIds: number[], pts: V3[]): V3[] | Error | undefined => factOf(s, `pmoves:${faceIds.join()}:${pts.join(";")}`) as V3[] | Error | undefined;

/** kernel.ts throughDepth. */
export const throughDepthAsync = (s: Shape, faceId: number): Promise<number | null | Error> =>
  fact(s, `through:${faceId}`, (ref) => call<number | null>("throughDepth", [ref, places(s, "face", [faceId])[0]]));
export const cachedThroughDepth = (s: Shape, faceId: number): number | null | undefined => {
  const v = factOf(s, `through:${faceId}`) as number | null | Error | undefined;
  return v instanceof Error ? null : v;
};

type Axis = { origin: V3; dir: V3 } | null;
/** kernel.ts offsetDragAxis. */
export const offsetAxisAsync = (s: Shape, faceId: number): Promise<Axis | Error> =>
  fact(s, `oaxis:${faceId}`, (ref) => call<Axis>("offsetDragAxis", [ref, places(s, "face", [faceId])[0]]));
export const cachedOffsetAxis = (s: Shape, faceId: number): Axis | undefined => {
  const v = factOf(s, `oaxis:${faceId}`) as Axis | Error | undefined;
  return v instanceof Error ? null : v;
};

/** kernel.ts filletDragAxis (edges: ids, null: all). */
export const filletAxisAsync = (s: Shape, edgeIds: Set<number> | null): Promise<Axis | Error> =>
  fact(s, `faxis:${edgeIds ? [...edgeIds].join() : "all"}`, (ref) => call<Axis>("filletDragAxis", [ref, edgeIds ? places(s, "edge", edgeIds) : null]));
export const cachedFilletAxis = (s: Shape, edgeIds: Set<number> | null): Axis | undefined => {
  const v = factOf(s, `faxis:${edgeIds ? [...edgeIds].join() : "all"}`) as Axis | Error | undefined;
  if (v instanceof Error) throw v;
  return v;
};

/** kernel.ts edgesAlong (ids). */
export const edgesAlongAsync = (s: Shape, w: "vertical" | "horizontal"): Promise<Set<number> | Error> =>
  fact(s, `along:${w}`, async (ref) => new Set((await call<number[]>("edgesAlong", [ref, w === "vertical"])).map((p) => idAt(s, "edge", p))));
export const cachedEdgesAlong = (s: Shape, w: "vertical" | "horizontal"): Set<number> | undefined => {
  const v = factOf(s, `along:${w}`) as Set<number> | Error | undefined;
  if (v instanceof Error) throw v;
  return v;
};

/** kernel.ts tubeOtherEnd (an id; null: none). */
export const tubeOtherEndAsync = (s: Shape, faceId: number): Promise<number | null> =>
  timed("tubeOtherEnd", async () => {
    const p = await call<number | null>("tubeOtherEnd", [await refFor(s), places(s, "face", [faceId])[0]]);
    return p === null ? null : idAt(s, "face", p);
  });

// ---------------------------------------------------------------- fillet / chamfer, shell, offset

/** kernel.ts roundSome (edges: ids, null: every real edge): skipped as ids. A preview unless `keep`. */
export const roundedSome = (kind: "fillet" | "chamfer", shape: Shape, edgeIds: Set<number> | null, size: number, keep: boolean): Promise<{ shape: Shape; skipped: number[]; asked: number; largest: number | null; crease: number | null }> =>
  timed(keep ? kind : `${kind} preview`, async () => {
    const src = await refFor(shape);
    const r = await call<{ shape: ShapeRef; skipped: number[]; asked: number; largest: number | null; crease: number | null }>("roundSome", [kind, src, edgeIds ? places(shape, "edge", edgeIds) : null, size], wantFor(src.info.counts.faces * 2, keep));
    return { shape: await asBody(r.shape, keep), skipped: r.skipped.map((p) => idAt(shape, "edge", p)), asked: r.asked, largest: r.largest, crease: r.crease };
  });

/** kernel.ts shellSolid (faces left open) and the way that made it. */
export const shelled = (shape: Shape, faceIds: Iterable<number>, t: number): Promise<{ shape: Shape; steps: string[] }> =>
  timed("shell", async () => {
    const src = await refFor(shape);
    const r = await call<{ shape: ShapeRef; steps: string[] }>("shellSolidWay", [src, places(shape, "face", faceIds), t], bodyWant(src.info.counts.faces * 2));
    return { shape: await nshape(r.shape), steps: r.steps };
  });

/** Shell2 (rustocc shell2::mesh_shell): hollowed through one flat face by its mesh — any solid, the inside in steps;
 * `inside` its cavity's faces and edges by place (Body.inside). */
export const shelled2 = (shape: Shape, faceId: number, t: number): Promise<{ shape: Shape; inside: { faces: number[]; edges: number[] } }> =>
  timed("shell2", async () => {
    const src = await refFor(shape);
    const r = await call<{ shape: ShapeRef; inside: { faces: number[]; edges: number[] } }>("shell2", [src, places(shape, "face", [faceId])[0], t], bodyWant(src.info.counts.faces * 2));
    return { shape: await nshape(r.shape), inside: r.inside };
  });

/** Tube2 (rustocc shell2::mesh_tube): Shell2 open at both ends — `faceId` and the far end's `otherId`. */
export const tubed2 = (shape: Shape, faceId: number, otherId: number, t: number): Promise<{ shape: Shape; inside: { faces: number[]; edges: number[] } }> =>
  timed("tube2", async () => {
    const src = await refFor(shape);
    const [f, o] = places(shape, "face", [faceId, otherId]);
    const r = await call<{ shape: ShapeRef; inside: { faces: number[]; edges: number[] } }>("tube2", [src, f, o, t], bodyWant(src.info.counts.faces * 2));
    return { shape: await nshape(r.shape), inside: r.inside };
  });

/** Close (kernel.ts closeShapes — rustocc loops::close_shapes): face objects that leave openings, closed into a solid. */
export const closed = (shapes: Shape[]): Promise<Shape> =>
  timed("close", async () => {
    const refs = await Promise.all(shapes.map((s) => refFor(s)));
    return asBody(await call<ShapeRef>("closeShapes", [refs], bodyWant(refs.reduce((n, r) => n + r.info.counts.faces, 0) + 4)), true);
  });

/** Thread's plan of a round face (rustocc thread::plan): outside (a stud) / inside (a bore), ISO size, pitch, ends. */
export type ThreadPlan = {
  outside: boolean; diameter: number; radius: number; faces: number[]; axis: V3; origin: V3; lo: V3; hi: V3; pitch: number;
  pitches: number[]; depth: number; fromHi: boolean; free: [boolean, boolean]; length: number; maxLength: number; label: string;
};
/** Thread's settings (rustocc kernel-host thread_opts). */
export type ThreadOpts = { pitch: number; length: number; clearance: number; raised: boolean; bottle: boolean; left: boolean; fromHi?: boolean; depth?: number };

/** Thread's plan of round face `faceId` (`near`: where it was clicked — the end the thread starts from, both free). */
export const threadPlanOf = (shape: Shape, faceId: number, bottle: boolean, near: V3 | null): Promise<ThreadPlan> =>
  timed("threadPlan", async () => call<ThreadPlan>("threadPlan", [await refFor(shape), places(shape, "face", [faceId])[0], bottle, near]));

/** Thread's preview: a helix where the thread goes (drawn only). */
export const threadPreviewed = (shape: Shape, faceId: number, o: ThreadOpts, near: V3 | null): Promise<Shape> =>
  timed("thread preview", async () => {
    const r = await call<ShapeRef>("threadPreview", [await refFor(shape), places(shape, "face", [faceId])[0], o, near], wantFor(1, false));
    return asBody(r, false);
  });

/** Thread on one round face (rustocc thread::thread): the solid with it. */
export const threaded = (shape: Shape, faceId: number, o: ThreadOpts, near: V3 | null): Promise<Shape> =>
  timed("thread", async () => {
    const src = await refFor(shape);
    const r = await call<ShapeRef>("thread", [src, places(shape, "face", [faceId])[0], o, near], bodyWant(src.info.counts.faces * 4));
    return asBody(r, true);
  });

/** A thread pair (rustocc thread::thread_pair): a stud's outside and a bore, either order — both solids back, as given. */
export const threadedPair = (a: Shape, faceA: number, b: Shape, faceB: number, o: ThreadOpts, near: V3 | null, fromBore: boolean): Promise<[Shape, Shape]> =>
  timed("thread pair", async () => {
    const [ra, rb] = await Promise.all([refFor(a), refFor(b)]);
    const r = await call<ShapeRef[]>("threadPair", [ra, places(a, "face", [faceA])[0], rb, places(b, "face", [faceB])[0], o, near, fromBore], bodyWant((ra.info.counts.faces + rb.info.counts.faces) * 4));
    const [x, y] = await Promise.all(r.map((s) => asBody(s, true)));
    return [x, y];
  });

/** kernel.ts offsetFace / offsetRing: new face(s) from a flat face (`keep`: their texts fetched). */
export const offsetFaced = (shape: Shape, faceId: number, d: number, round: boolean, ring: boolean, keep: boolean): Promise<Shape[]> =>
  timed(keep ? "offset" : "offset preview", async () => {
    const src = await refFor(shape), p = places(shape, "face", [faceId])[0];
    const want = wantFor(1, keep);
    const r = ring ? await call<ShapeRef[]>("offsetRing", [src, p, d, round], want) : [await call<ShapeRef>("offsetFace", [src, p, d, round], want)];
    return Promise.all(r.map((x) => asBody(x, keep)));
  });

/** kernel.ts offsetFaces (`quick`: offsetFacesQuick, a preview) of faces given by body shape and id. */
export const offsetFacesOf = (items: { shape: Shape; faceId: number }[], d: number, o: { round: boolean; fill: boolean; ring: boolean; join: boolean }, quick: boolean): Promise<Shape[]> =>
  timed(quick ? "offsetFaces preview" : "offsetFaces", async () => {
    const refs = await Promise.all(items.map((x) => refFor(x.shape)));
    const ps = items.map((x) => places(x.shape, "face", [x.faceId])[0]);
    const r = await call<ShapeRef[]>(quick ? "offsetFacesQuickOf" : "offsetFacesOf", [refs, ps, d, o.round, o.fill, o.ring, o.join], wantFor(items.length, !quick));
    return Promise.all(r.map((x) => asBody(x, !quick)));
  });

/** main.ts opOffsetEdges' set-up (rustocc calls_main.rs offsetEdgesSetup): faces (ids, most horizontal first) and the rest by face id. */
export type OffsetEdgesSetup = { faces: number[]; check: string | null; loops: boolean; quick: { o: V3; x: V3; y: V3; loops: [number, number][][] } | null; axes: Map<number, { origin: V3; dir: V3 } | null> };
export const offsetEdgesSetup = (shape: Shape, edgeIds: number[]): Promise<OffsetEdgesSetup> =>
  timed("offsetEdges setup", async () => {
    type Got = { faces: number[]; check?: string | null; loops?: boolean; quick?: OffsetEdgesSetup["quick"]; axes?: ({ origin: V3; dir: V3 } | null)[] };
    const r = await call<Got>("offsetEdgesSetup", [await refFor(shape), places(shape, "edge", edgeIds)]);
    const faces = r.faces.map((p) => idAt(shape, "face", p));
    return { faces, check: r.check ?? null, loops: !!r.loops, quick: r.quick ?? null, axes: new Map(faces.map((f, i) => [f, r.axes?.[i] ?? null])) };
  });

/** kernel.ts offsetEdges: new face(s) (`keep`: their texts fetched). */
export const offsetEdged = (shape: Shape, edgeIds: number[], faceId: number, d: number, keep: boolean): Promise<Shape[]> =>
  timed(keep ? "offsetEdges" : "offsetEdges preview", async () => {
    const r = await call<ShapeRef[]>("offsetEdges", [await refFor(shape), places(shape, "edge", edgeIds), places(shape, "face", [faceId])[0], d], wantFor(1, keep));
    return Promise.all(r.map((x) => asBody(x, keep)));
  });

// ---------------------------------------------------------------- cut

/** main.ts cutBodies' solid part (rustocc calls_main.rs cutBody): each side's pieces (`loose`: apart, largest first); null: none that side. */
export const cutBody = (shape: Shape, point: V3, normal: V3, loose: boolean): Promise<{ above: Shape[] | null; below: Shape[] | null }> =>
  timed("cut", async () => {
    const src = await refFor(shape);
    const r = await call<{ above: ShapeRef[] | null; below: ShapeRef[] | null }>("cutBody", [src, point, normal, loose], bodyWant(src.info.counts.faces));
    const side = async (x: ShapeRef[] | null) => (x ? Promise.all(x.map((p) => nshape(p))) : null);
    return { above: await side(r.above), below: await side(r.below) };
  });

// ---------------------------------------------------------------- text letters made again

/**
 * kernel.ts textLetters natively: the textLetters row (kernel::text text_letters — flat, pushed `push` along frame.z,
 * turned over first if `flip`; a system font sent first). An older kernel-host without it: the letters from the
 * makeTextFaces row (toolsNative nativeTextFaces) each pushed by the extrudeFace row — not turned over (null then:
 * kernel.ts makes them). null also with kernel=wasm.
 */
export async function textLettersNative(src: TextSource, push: number | null, flip: boolean): Promise<Shape[] | null> {
  if (nativeBodies() && nativeFunctions.has("textLetters")) {
    return timed("textLetters", async () => {
      const font = src.font ?? "";
      if (font && !font.startsWith("builtin:") && !(await textFontReady(font))) await sendFont(font, true);
      const refs = await call<ShapeRef[]>("textLetters", [src, push, flip], bodyWant(push === null ? 1 : 3));
      return Promise.all(refs.map((r) => nshape(r)));
    });
  }
  if (flip) return null;
  const faces = nativeTextFaces({ text: src.text, o: { height: src.height, align: src.align, lineSpacing: src.lineSpacing, letterSpacing: src.letterSpacing, font: src.font }, frame: src.frame, anchor: src.frame.origin, curved: null });
  if (!faces) return null;
  return timed("textLetters", async () => {
    const fs = await faces;
    if (push === null) return withTexts(fs);
    const out = await Promise.all(fs.map(async (f) => nshape(await call<ShapeRef>("extrudeFace", [nativeView(f)!, 0, push], bodyWant(3)))));
    drop(fs.map((f) => nativeView(f)));
    return out;
  });
}

// ---------------------------------------------------------------- Curve face

/**
 * kernel.ts curveFacesOnto natively (main.ts Curve face): the face bodies' faces (in order) put on `host`'s face
 * `faceId` at `at` — wrapped round a curved side or flat on a flat face — and pushed out `length`. A preview unless
 * `keep` (then each solid's BREP text fetched: they become bodies).
 */
export const curvedOnto = (logo: Shape[], host: Shape, faceId: number, at: V3, length: number, sink: number, rotate: number, keep: boolean): Promise<Shape[]> =>
  timed(keep ? "curveFace" : "curveFace preview", async () => {
    const [refs, target] = await Promise.all([Promise.all(logo.map(refFor)), refFor(host)]);
    const made = await call<ShapeRef[]>("curveFacesOnto", [refs, target, places(host, "face", [faceId])[0], at, length, sink, rotate], wantFor(8, keep));
    return Promise.all(made.map((r) => asBody(r, keep)));
  });

// ---------------------------------------------------------------- revolve

/**
 * kernel.ts revolveFace (the face by id, axis: origin + dir), joined to `joinTo` (booleanOp union: main.ts
 * profileOutcome's join) if given — as the background kernel's "revolve" job, in the doc kernel. A preview unless `keep`.
 */
export const revolved = (shape: Shape, faceId: number, axis: { origin: V3; dir: V3 }, angle: number, joinTo: Shape | null, keep: boolean): Promise<Shape> =>
  timed(keep ? "revolve" : "revolve preview", async () => {
    const src = await refFor(shape), p = places(shape, "face", [faceId])[0];
    if (!joinTo) return asBody(await call<ShapeRef>("revolveFace", [src, p, axis.origin, axis.dir, angle], wantFor(8, keep)), keep);
    const solid = await call<ShapeRef>("revolveFace", [src, p, axis.origin, axis.dir, angle], { mesh: "none", info: null });
    try {
      const target = await refFor(joinTo);
      return await asBody(await call<ShapeRef>("booleanOp", ["union", target, [solid]], wantFor(target.info.counts.faces + 8, keep)), keep);
    } finally {
      drop([solid]);
    }
  });

/**
 * main.ts applyFaceBoolean natively: Union / Subtract / Intersect of flat face objects on one plane in the doc kernel
 * (kernel.ts flatFaceBoolean) — the result's faces as body shapes (kept), largest first. Was the WASM kernel's, which
 * read every face object again there (a Union of two sketches loaded it: "try again in a moment" once).
 */
export async function faceBooleanNative(op: string, target: Shape, tools: Shape[]): Promise<Shape[]> {
  const [t, ...ts] = await Promise.all([target, ...tools].map(refFor));
  const refs = await call<ShapeRef[]>("flatFaceBoolean", [op, t, ts], bodyWant(1));
  const area = (r: ShapeRef) => r.info.area ?? 0;
  return Promise.all([...refs].sort((a, b) => area(b) - area(a)).map((r) => nshape(r)));
}

/**
 * A native face object that is one flat disc — its edges all on one circle (from its quick facts): Union of two
 * separate ones makes the belt round them (rustocc flat_face_boolean). Null: not one (or not a native one).
 */
export function nativeDisc(shape: Shape): { center: V3; radius: number } | null {
  const v = nativeView(shape);
  if (!v || v.info.faces.length !== 1 || v.info.faces[0].type !== "PLANE" || !v.info.edges.length) return null;
  const c = v.info.edges[0].circle;
  const same = (x: { center: V3; radius: number } | undefined) =>
    !!x && !!c && Math.hypot(x.center[0] - c.center[0], x.center[1] - c.center[1], x.center[2] - c.center[2]) <= 1e-6 * Math.max(1, c.radius) && Math.abs(x.radius - c.radius) <= 1e-6 * Math.max(1, c.radius);
  return c && v.info.edges.every((e) => e.type === "CIRCLE" && same(e.circle)) ? { center: c.center, radius: c.radius } : null;
}

/** Whether a native face object's faces are all flat (from its quick facts); undefined: not a native one. */
export function nativeAllFlat(shape: Shape): boolean | undefined {
  const v = nativeView(shape);
  return v ? v.info.faces.every((f) => f.type === "PLANE") : undefined;
}
