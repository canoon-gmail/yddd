/**
 * Development check of main.ts's native bodies (mainNative.ts / mainNativeOps.ts): with the setting
 * `yddd.mainSelftest` = an output path stem, the app runs a fixed session through its own commands — primitives (a
 * tool's finish), Move, Rotate, Subtract, Union, Duplicate, Mirror, Scale, undo / redo, Save, Open — and logs a report
 * of the bodies (read with replicad, so both kernel settings report alike) to the console (`[main-selftest]`), with
 * the time each step took and how many replicad views of native bodies were made. Run it with kernel=native and
 * kernel=wasm and compare the reports. Not used otherwise.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { makeBox, makeCone, makeCylinder, makePolygonPrism, makeRectFace, makeSphereAt, type Frame, type Shape } from "./kernel";
import { measureArea, measureVolume } from "replicad";
import { isNative, nativeReady } from "./kernelClient";
import { replicadOf, stats } from "./mainNative";
import { opStats } from "./mainNativeOps";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (...a: unknown[]) => console.info("[main-selftest]", ...a);
const Z: Frame = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

export async function mainSelftest(app: any, out: string): Promise<void> {
  await nativeReady();
  if (out === "probe") return probe(app);
  if (out === "bench") return bench(app);
  for (let k = 0; k < 200 && !app.bgKernel.ready; k++) await sleep(50);
  const mode = isNative() ? "native" : "wasm";
  log(`start (${mode})`);
  const times: Record<string, number> = {};
  /** Run `f`, then wait until the document changed (and nothing's busy). */
  const step = async (name: string, f: () => unknown) => {
    const v = app.doc.version, t0 = performance.now();
    await f();
    for (let k = 0; k < 400 && app.doc.version === v; k++) await sleep(5);
    await app.whenIdle();
    times[name] = Math.round((performance.now() - t0) * 10) / 10;
    if (app.doc.version === v) log(`step ${name}: no change`);
  };
  const byName = (n: string) => app.doc.bodies.find((b: any) => b.name === n);
  const sel = (...names: string[]) => {
    app.setMode("body");
    app.setSelection(names.map((n) => ({ kind: "body", body: byName(n).id, id: 0 })));
  };
  /** Open op panel: set fields, then apply. */
  const applyOp = async (set: Record<string, number>) => {
    for (let k = 0; k < 200 && !app.op; k++) await sleep(10);
    for (const [key, v] of Object.entries(set)) {
      const i = app.op.inputs.find((x: HTMLInputElement) => x.dataset.key === key);
      i.value = String(v);
      i.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await sleep(200);
    await app.applyOpWhenReady();
  };

  await step("box", () => app.finish(makeBox(Z, [0, 0, 10], 20, 20, 20), "Box", "solid"));
  await step("cylinder", () => app.finish(makeCylinder(Z, [10, 0, 10], 5, 40), "Cylinder", "solid"));
  await step("sphere", () => app.finish(makeSphereAt([0, 40, 10], 8), "Sphere", "solid"));
  await step("cone", () => app.finish(makeCone(Z, [6, 40, 10], 6, 2, 15), "Cone", "solid"));
  await step("prism", () => app.finish(makePolygonPrism(Z, [-40, 0, 0], 8, 6, 15, 12), "Polygon", "solid"));
  await step("rect", () => app.finish(makeRectFace(Z, [50, 0, 0], 10, 10), "Rectangle", "face"));
  sel("Cylinder 1");
  app.startTransform("translate");
  await step("move", () => app.applyTransform({ type: "translate", vector: [3, 1, 0] }));
  app.startTransform("rotate");
  await step("rotate", () => app.applyTransform({ type: "rotate", angleDeg: 30, center: [13, 1, 10], axis: [1, 0, 0] }));
  app.endInteractions();
  sel("Box 1", "Cylinder 1");
  await step("subtract", () => app.boolean("subtract"));
  sel("Sphere 1", "Cone 1");
  await step("union", () => app.boolean("union"));
  sel("Polygon 1");
  await step("duplicate", () => app.duplicate());
  app.endInteractions();
  sel("Polygon 1");
  app.mirrorCopy();
  await step("mirror", () => applyOp({ dir: 2 }));
  app.endInteractions();
  sel("Box 1");
  app.opScale();
  await step("scale", () => applyOp({ s: 150 }));
  app.endInteractions();
  const views = stats.views, viewMs = stats.viewMs;
  const before = report(app);
  await step("undo", () => app.doc.undo());
  await step("undo2", () => app.doc.undo());
  await step("redo", () => app.doc.redo());
  const afterUndo = report(app);
  await step("redo2", () => app.doc.redo());
  const path = `${out}-${mode}.yddd`;
  const t0 = performance.now();
  await app.saveTo(path);
  times.save = Math.round(performance.now() - t0);
  const t1 = performance.now();
  await app.openFrom(path);
  times.open = Math.round(performance.now() - t1);
  const reopened = report(app);
  log(JSON.stringify({ mode, times, replicadViews: { beforeReport: views, ms: Math.round(viewMs) }, ops: opStats, same: JSON.stringify(before) === JSON.stringify(reopened) }));
  log("REPORT " + JSON.stringify({ mode, before, afterUndo, reopened }));
  log("done");
}

/** Every body: name, kind, faces / edges, volume, area, box (replicad's reads). */
function report(app: any) {
  return app.doc.bodies.map((b: any) => {
    if (b.kind !== "solid" && b.kind !== "face") return { name: b.name, kind: b.kind };
    const s = replicadOf(b.shape) as Shape;
    const [lo, hi] = s.boundingBox.bounds;
    return { name: b.name, kind: b.kind, faces: s.faces.length, edges: s.edges.length, volume: b.kind === "solid" ? r6(measureVolume(s as never)) : 0, area: r6(measureArea(s as never)), box: [...lo, ...hi].map((x) => Math.round(x * 1e4) / 1e4) };
  });
}

/** "probe": the opened file's bodies — each native one's display mesh against its replicad shape. */
async function probe(app: any): Promise<void> {
  for (let k = 0; k < 400 && !app.doc.bodies.length; k++) await sleep(50);
  await sleep(1500);
  const { nativeView } = await import("./mainNative");
  for (const b of app.doc.bodies) {
    const v = nativeView(b.shape);
    if (!v) continue;
    const t = v.tessellation()!;
    const ids = new Set(t.faces.faceGroups.map((g: any) => g.faceId));
    const bad = [...ids].filter((id) => !v.face(id as number));
    const m = v.mesh!;
    log(`${b.name}: faces ${v.info.counts.faces} groups ${t.faces.faceGroups.length} tris ${m.indices.length / 3} standIn ${m.standIn} bad ${bad.length} bbox ${[...m.bbox].map((x) => x.toFixed(2))} view ${!!app.viewport.views?.get(b.id)}`);
  }
  log("probe done");
}

/** "bench": the opened file's biggest solid moved, rotated, copied, cut by a cylinder (each timed till drawn). */
async function bench(app: any): Promise<void> {
  for (let k = 0; k < 400 && !app.doc.bodies.length; k++) await sleep(50);
  await sleep(2000);
  const mode = isNative() ? "native" : "wasm";
  const { nativeView } = await import("./mainNative");
  const faces = (b: any) => nativeView(b.shape)?.info.counts.faces ?? (b.kind === "solid" ? b.shape.faces.length : 0);
  const big = [...app.doc.bodies].filter((b: any) => b.kind === "solid").sort((a: any, b: any) => faces(b) - faces(a))[0];
  const times: Record<string, number> = {};
  const step = async (name: string, f: () => unknown) => {
    const v = app.doc.version, t0 = performance.now();
    await f();
    for (let k = 0; k < 2000 && app.doc.version === v; k++) await sleep(2);
    await app.whenIdle();
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    times[name] = Math.round(performance.now() - t0);
  };
  const id = big.id;
  app.setMode("body");
  app.setSelection([{ kind: "body", body: id, id: 0 }]);
  app.startTransform("translate");
  await step("move", () => app.applyTransform({ type: "translate", vector: [5, 0, 0] }));
  app.startTransform("rotate");
  await step("rotate", () => app.applyTransform({ type: "rotate", angleDeg: 20, center: [0, 0, 0], axis: [0, 0, 1] }));
  app.endInteractions();
  app.setSelection([{ kind: "body", body: id, id: 0 }]);
  await step("duplicate", () => app.duplicate());
  app.endInteractions();
  const bb = app.doc.get(id).shape;
  const [lo, hi] = isNative() ? await (await import("./mainNativeOps")).boundsAsync(bb) : bb.boundingBox.bounds;
  const c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2] - 1];
  await step("cylinder", () => app.finish(makeCylinder(Z, c as [number, number, number], Math.min(hi[0] - lo[0], hi[1] - lo[1]) / 6, hi[2] - lo[2] + 2), "Cylinder", "solid"));
  const cyl = app.doc.bodies.at(-1).id;
  app.setSelection([{ kind: "body", body: id, id: 0 }, { kind: "body", body: cyl, id: 0 }]);
  await step("subtract", () => app.boolean("subtract"));
  await step("undo", () => app.doc.undo());
  await step("redo", () => app.doc.redo());
  const b2 = app.doc.get(id);
  const s2 = replicadOf(b2.shape) as Shape;
  log(`BENCH ${JSON.stringify({ mode, body: big.name, faces: faces(big), times, after: { faces: s2.faces.length, volume: r6(measureVolume(s2 as never)) }, views: stats.views, viewMs: Math.round(stats.viewMs), texts: stats.texts, textMs: Math.round(stats.textMs), ops: opStats })}`);
}
