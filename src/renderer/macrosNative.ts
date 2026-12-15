/**
 * What macros.ts and the example builders read off bodies' shapes, through the native doc kernel when a shape has a twin
 * there (kernelClient.ts twinView / twinOf; setting `kernel=native`), else with replicad as before (the Electron build,
 * `kernel=wasm`, a shape with no twin). The ids handed round stay the replicad shape's hashCodes either way.
 *
 * Sync readers (hover, a panel's checks) use the facade's facts (face types, edge ends) where they're enough; the
 * kernel queries are asked natively once per shape / face and kept: hasBoxRim (asked as Box Lid / Dividers open —
 * replicad answers a hover until it's come), faceSegments (Random waits for it before it uses the face), gearPlace.
 */
import { faceSegments, findFace, gearPlace, hasBoxRim, type Gear, type GearPlace, type Shape, type Solid, type V3 } from "./kernel";
import { call, nativeFunctions, release, twinOf, twinView, type Want } from "./kernelClient";
import type { Doc } from "./document";
import { replaceShape, roleBody, type TutCtx } from "./tutorials";
import { BODY, nativeBodies, nshape, nshapes, placeOf, refFor } from "./mainNative";
import * as kernelApi from "./kernelApi.gen";
import type { ShapeRef } from "./shapeRef";

/** A face's geomType ("PLANE", …) by its id; undefined if the shape hasn't that face. */
export function faceType(shape: Shape, faceId: number): string | undefined {
  const v = twinView(shape);
  return v ? v.face(faceId)?.geomType : findFace(shape, faceId)?.geomType;
}

/** A shape's first face (a face object's only one): its id and geomType. */
export function firstFace(shape: Shape): { hashCode: number; geomType: string } | undefined {
  return (twinView(shape) ?? shape).faces[0];
}

/** Its edges' ids and ends (the facade's when it has a twin). */
export function edgeEnds(shape: Shape): { hashCode: number; startPoint: { x: number; y: number; z: number }; endPoint: { x: number; y: number; z: number } }[] {
  return (twinView(shape) ?? shape).edges;
}

/** Its box (the native one when its full facts are here). */
export function boundsOf(shape: Shape): [V3, V3] {
  return (twinView(shape, true) ?? shape).boundingBox.bounds as [V3, V3];
}

// ---------------------------------------------------------------- kernel queries, asked natively once

/** Answers per twin (its root ShapeRef): done, or on the way. */
type Kept<T> = { done: true; value: T } | { done: false; p: Promise<T> };

const rims = new WeakMap<ShapeRef, Kept<boolean>>();

/**
 * kernel.ts hasBoxRim (an open-top box: Box Lid, Dividers), natively for a twin — false until its answer has come (ask
 * boxRimAsync to wait for it): not the WASM kernel's read meanwhile, which made a replicad copy of the solid — loading
 * WASM the first time ("try again in a moment"), and Push/Pull, Undo… reading the body through it after.
 */
export function boxRim(shape: Solid): boolean {
  const t = twinOf(shape)?.root;
  if (!t) return hasBoxRim(shape);
  const k = rims.get(t);
  if (k?.done) return k.value;
  if (!k) {
    const p = kernelApi.hasBoxRim(t).then(
      (value) => (rims.set(t, { done: true, value }), value),
      (e) => (rims.delete(t), console.warn(`[kernel] hasBoxRim natively: ${String(e)}`), false),
    );
    rims.set(t, { done: false, p });
  }
  return false;
}

/** Whether boxRim(shape) is the answer now (no twin: replicad's at once; a twin: its native answer has come). */
export function boxRimKnown(shape: Solid): boolean {
  const t = twinOf(shape)?.root;
  return !t || !!rims.get(t)?.done;
}

/** boxRim once its answer has come. */
export function boxRimAsync(shape: Solid): Promise<boolean> {
  const t = twinOf(shape)?.root;
  if (!t) return Promise.resolve(hasBoxRim(shape));
  boxRim(shape);
  const k = rims.get(t);
  return k ? (k.done ? Promise.resolve(k.value) : k.p) : Promise.resolve(false);
}

/** Ask the native kernel now, for later hovers (a panel opening: the solids it may be pointed at). */
export function boxRimsSoon(shapes: Solid[]): void {
  for (const s of shapes) {
    const t = twinOf(s)?.root;
    if (t && !rims.has(t)) void boxRim(s);
  }
}

export type FaceSegments = { normal: V3; point: V3; segs: [V3, V3][] };
const segments = new WeakMap<ShapeRef, Map<number, Kept<FaceSegments | null>>>();

/** Whether a face is flat (what faceSegments needs), cheaply: the facade's face type for a twin. */
export function isFlatFace(shape: Shape, faceId: number): boolean {
  const v = twinView(shape);
  return v ? v.face(faceId)?.geomType === "PLANE" : faceSegments(shape, faceId) !== null;
}

/** kernel.ts faceSegments (Random's face to scatter on): natively for a twin once it's been asked (faceSegmentsSoon). */
export function faceSegmentsOf(shape: Shape, faceId: number): FaceSegments | null {
  const v = twinView(shape);
  const face = v?.face(faceId);
  if (!v || !face) return faceSegments(shape, faceId);
  if (face.geomType !== "PLANE") return null;
  const k = segments.get(v.root)?.get(face.place);
  return k?.done ? k.value : faceSegments(shape, faceId); // (not asked yet / on the way: replicad's)
}

/**
 * Ask the native kernel for a face's faceSegments (a twin's): a promise to wait for before faceSegmentsOf, or null —
 * nothing to wait for (no twin, not flat, already here).
 */
export function faceSegmentsSoon(shape: Shape, faceId: number): Promise<unknown> | null {
  const v = twinView(shape);
  const face = v?.face(faceId);
  if (!v || !face || face.geomType !== "PLANE") return null;
  let m = segments.get(v.root);
  if (!m) segments.set(v.root, (m = new Map()));
  const k = m.get(face.place);
  if (k) return k.done ? null : k.p;
  const kept = m;
  const p = kernelApi.faceSegments(v.root, face).then(
    (value) => (kept.set(face.place, { done: true, value }), value),
    (e) => (kept.delete(face.place), console.warn(`[kernel] faceSegments natively: ${String(e)}`), null),
  );
  m.set(face.place, { done: false, p });
  return p;
}

/** kernel.ts gearPlace (Gear → Mate with …): natively for a twin (a promise), else replicad's now. */
export function gearPlaceOf(shape: Shape, g: Gear): GearPlace | null | Promise<GearPlace | null> {
  const t = twinOf(shape)?.root;
  if (!t) return gearPlace(shape, g);
  return kernelApi.gearPlace(t, g).catch((e) => {
    console.warn(`[kernel] gearPlace natively: ${String(e)}`);
    return gearPlace(shape, g);
  });
}

// ---------------------------------------------------------------- results made natively (kernel=native)

/** Whether `fn` makes bodies in the native doc kernel now (kernel=native, running, with the row). */
export const makesNatively = (...fns: string[]): boolean => nativeBodies() && fns.every((f) => nativeFunctions.has(f));

/** A body shape (or several) from the doc kernel's row `fn` (calls_macros.rs / calls_agent.rs …): native bodies' shapes. */
export async function nativeMade(fn: string, args: unknown[], want: Want = BODY): Promise<Shape> {
  return nshape(await call<ShapeRef>(fn, args, want));
}
export async function nativeMadeAll(fn: string, args: unknown[], want: Want = BODY): Promise<Shape[]> {
  return nshapes(await call<ShapeRef[]>(fn, args, want));
}

/** A body's shape in the doc kernel (its own, or a replicad shape read in) and a face's place in it by its id. */
export async function shapeArg(shape: Shape): Promise<ShapeRef> {
  return refFor(shape);
}
export function faceArg(shape: Shape, faceId: number): number {
  const p = placeOf(shape, "face", faceId);
  if (p < 0) throw new Error("the face isn't there any more");
  return p;
}

// ---------------------------------------------------------------- the example builders (Help walkthroughs), natively

export type StepRun = (doc: Doc, ctx: TutCtx, label: string) => void | Promise<void>;
type NativeRun = (doc: Doc, ctx: TutCtx, label: string) => Promise<void>;

/** Native steps run one after another (main.ts tutorialDo doesn't wait for a step yet: Do all calls them at once). */
let stepsDone: Promise<unknown> = Promise.resolve();

/**
 * A walkthrough step's run (tutorials.ts TutStep): natively — kernel=native with the rows `fns`; native bodies, after
 * the steps before it — else `wasm` (kernel.ts, as before). Both kept on it (`wasm`, `native`: web/macros-selftest.ts
 * runs each and compares).
 */
export function nativeStep(fns: string[], wasm: StepRun, native: NativeRun): StepRun & { wasm: StepRun; native: NativeRun } {
  const run = (doc: Doc, ctx: TutCtx, label: string): void | Promise<void> => {
    if (!makesNatively(...fns)) return wasm(doc, ctx, label);
    const p = stepsDone.then(() => native(doc, ctx, label));
    stepsDone = p.catch(() => {});
    return p;
  };
  return Object.assign(run, { wasm, native });
}

/** Shapes made on the way in the doc kernel (a drill, an offset face — no mesh, no facts), let go of by `done`. */
export class Scratch {
  private refs: ShapeRef[] = [];
  async make(fn: string, args: unknown[]): Promise<ShapeRef> {
    const r = await call<ShapeRef>(fn, args, { mesh: "none", info: null, brep: false });
    this.refs.push(r);
    return r;
  }
  async makeAll(fn: string, args: unknown[]): Promise<ShapeRef[]> {
    const r = await call<ShapeRef[]>(fn, args, { mesh: "none", info: null, brep: false });
    this.refs.push(...r);
    return r;
  }
  done(): void {
    release(this.refs.splice(0));
  }
}

/** tutorials.ts faceWith in a body's doc-kernel shape: the flat face with normal `n` (fast facts), its place. */
export function placeWith(ref: ShapeRef, n: V3): number {
  const p = ref.root.info.faces.findIndex((f) => f.type === "PLANE" && !!f.normal && f.normal.every((k, i) => Math.abs(k - n[i]) < 1e-6));
  if (p < 0) throw new Error("Face not found — go Back or start again");
  return p;
}

/** Places of a doc-kernel shape's edges whose ends pass `test` (fast facts). */
export function edgePlaces(ref: ShapeRef, test: (a: V3, b: V3) => boolean): number[] {
  return ref.root.info.edges.flatMap((e, k) => (e.start && e.end && test(e.start, e.end) ? [k] : []));
}

/** Body `role`'s shape replaced by row `fn`'s result (`args`: its arguments, from the body's doc-kernel shape). */
export async function replaceNative(doc: Doc, ctx: TutCtx, role: string, fn: string, args: (ref: ShapeRef) => unknown[] | Promise<unknown[]>, label: string): Promise<void> {
  const b = roleBody(doc, ctx, role), ref = await refFor(b.shape);
  replaceShape(doc, b.id, await nativeMade(fn, await args(ref)), label);
}

/** Body `role` with a tool made by row `fn` added / taken away (kind: booleanOp's). */
export async function toolNative(doc: Doc, ctx: TutCtx, role: string, kind: "union" | "subtract", fn: string, args: unknown[], label: string): Promise<void> {
  const tmp = new Scratch();
  try {
    const tool = await tmp.make(fn, args);
    await replaceNative(doc, ctx, role, "booleanOp", (ref) => [kind, ref, [tool]], label);
  } finally {
    tmp.done();
  }
}
