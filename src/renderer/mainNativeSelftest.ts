/**
 * Development check of main.ts's native bodies (mainNative.ts / mainNativeOps.ts): with the setting
 * `yddd.mainSelftest` = an output path stem, the app runs a fixed session through its own commands — primitives (a
 * tool's finish), Move, Rotate, Subtract, Union, Duplicate, Mirror, Scale, undo / redo, Save, Open — and logs a report
 * of the bodies (read with replicad, so both kernel settings report alike) to the console (`[main-selftest]`), with
 * the time each step took and how many replicad views of native bodies were made. Run it with kernel=native and
 * kernel=wasm and compare the reports. Not used otherwise.
 *
 * `edit<stem>` (batch 2): Push/Pull (a face, a curved wall, several faces, a new solid, face objects extruded — plain
 * and scaled), Fillet / Chamfer (some edges too big), Shell, Tube, Offset (a face, a ring, several faces, edges), Cut
 * through their panels — drags simulated (a value per frame, the preview asked for each frame: the latest-wins queue
 * natively, worked out at once in WASM) and timed — then the bodies' report; saved as <stem>-<mode>.yddd.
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
  if (out === "editbench") return editBench(app).catch((e) => log(`FAIL ${e?.message ?? e}`));
  if (out.startsWith("edit")) return edit(app, out);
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

// ---------------------------------------------------------------- edit (batch 2)

type AnyShape = { faces: any[]; edges: any[] };
/** A body's faces / edges as the app's ids see them (native: the ShapeRef view; WASM: replicad's). */
async function viewOf(b: any): Promise<AnyShape> {
  const { nativeView } = await import("./mainNative");
  const v = nativeView(b.shape);
  if (v && !v.full) await (await import("./kernelClient")).info(v); // (centres: full facts)
  return (v as unknown as AnyShape) ?? b.shape;
}
const nz = (f: any) => (f.normalAt().toTuple ? f.normalAt().toTuple() : [f.normalAt().x, f.normalAt().y, f.normalAt().z]) as number[];
/** Id of the flat face whose normal is most along `dir`. */
async function faceToward(b: any, dir: number[]): Promise<number> {
  const v = await viewOf(b);
  let best = -1, at = -Infinity;
  for (const f of v.faces) {
    if (f.geomType !== "PLANE") continue;
    const n = nz(f), d = n[0] * dir[0] + n[1] * dir[1] + n[2] * dir[2];
    if (d > at) [best, at] = [f.hashCode, d];
  }
  return best;
}
async function faceOfType(b: any, type: string): Promise<number> {
  return (await viewOf(b)).faces.find((f: any) => f.geomType === type).hashCode;
}
/** Ids of edges whose both ends are at height z. */
async function edgesAt(b: any, z: number): Promise<number[]> {
  const v = await viewOf(b);
  return v.edges.filter((e: any) => Math.abs(e.startPoint.z - z) < 1e-6 && Math.abs(e.endPoint.z - z) < 1e-6).map((e: any) => e.hashCode);
}

async function edit(app: any, out: string): Promise<void> {
  for (let k = 0; k < 200 && !app.bgKernel.ready; k++) await sleep(50);
  const mode = isNative() ? "native" : "wasm";
  log(`edit start (${mode})`);
  const times: Record<string, number> = {}, drags: Record<string, unknown> = {};
  const byName = (n: string) => app.doc.bodies.find((b: any) => b.name === n);
  const waitOp = async () => {
    for (let k = 0; k < 500 && !app.op; k++) await sleep(10);
    if (!app.op) throw new Error("the panel didn't open");
  };
  const setField = (key: string, v: number) => {
    const i = app.op.inputs.find((x: any) => x.dataset.key === key);
    if (!i) throw new Error(`no field ${key}`);
    if (i.type === "checkbox") i.checked = !!v;
    else i.value = String(v);
    i.dispatchEvent(new Event("input", { bubbles: true }));
    i.dispatchEvent(new Event("change", { bubbles: true }));
  };
  /** Run `cmd` on a selection, set the fields, Apply; timed till the document changed (and nothing's busy). */
  const op = async (name: string, select: () => Promise<void>, cmd: string, set: Record<string, number>, drag?: { key: string; values: number[] }) => {
    await select();
    const v = app.doc.version, t0 = performance.now();
    app.run(cmd, false);
    await waitOp();
    if (drag) drags[name] = await dragBench(app, drag.key, drag.values, setField);
    const t1 = performance.now();
    for (const [k, x] of Object.entries(set)) setField(k, x);
    await sleep(150);
    await app.applyOpWhenReady();
    for (let k = 0; k < 2000 && app.doc.version === v; k++) await sleep(5);
    await app.whenIdle();
    times[name] = Math.round(performance.now() - (drag ? t1 : t0));
    if (app.doc.version === v) log(`op ${name}: no change ${app.op ? `(panel: ${app.opPanel?.querySelector(".op-error")?.textContent})` : ""}`);
    app.endInteractions?.();
  };
  const faceSel = (body: string, ids: () => Promise<number[]>) => async () => {
    const b = byName(body), f = await ids();
    app.setMode("face");
    app.setSelection(f.map((id) => ({ kind: "face", body: b.id, id })));
  };
  const bodySel = (...names: string[]) => async () => {
    app.setMode("body");
    app.setSelection(names.map((n) => ({ kind: "body", body: byName(n).id, id: 0 })));
  };
  const edgeSel = (body: string, ids: () => Promise<number[]>) => async () => {
    const b = byName(body), e = await ids();
    app.setMode("edge");
    app.setSelection(e.map((id) => ({ kind: "edge", body: b.id, id })));
  };
  const make = async (f: () => unknown) => {
    const v = app.doc.version;
    await f();
    for (let k = 0; k < 400 && app.doc.version === v; k++) await sleep(5);
    await app.whenIdle();
  };
  await make(() => app.finish(makeBox(Z, [0, 0, 10], 20, 20, 20), "Box", "solid")); // Box 1
  await make(() => app.finish(makeCylinder(Z, [40, 0, 0], 5, 12), "Cylinder", "solid")); // Cylinder 1
  await make(() => app.finish(makeRectFace(Z, [0, 40, 0], 10, 10), "Rectangle", "face")); // Rectangle 1
  await make(() => app.finish(makeRectFace(Z, [20, 40, 0], 10, 10), "Rectangle", "face")); // Rectangle 2
  await make(() => app.finish(makeBox(Z, [0, -40, 0], 30, 20, 6), "Plate", "solid")); // Plate 1
  await make(() => app.finish(makeBox(Z, [60, 0, 10], 20, 20, 20), "Box", "solid")); // Box 2
  await make(() => app.finish(makeBox(Z, [60, 40, 10], 20, 20, 20), "Box", "solid")); // Box 3
  await make(() => app.finish(makeCylinder(Z, [60, -40, 0], 8, 20), "Cylinder", "solid")); // Cylinder 2
  await make(() => app.finish(makeRectFace(Z, [100, 0, 0], 10, 10), "Rectangle", "face")); // Rectangle 3
  await make(() => app.finish(makeRectFace(Z, [111, 0, 0], 10, 10), "Rectangle", "face")); // Rectangle 4
  await make(() => app.finish(makeBox(Z, [100, 40, 10], 20, 20, 20), "Box", "solid")); // Box 4
  await make(() => app.finish(makeRectFace(Z, [100, -40, 0], 10, 10), "Rectangle", "face")); // Rectangle 5
  await make(() => app.finish(makeRectFace(Z, [111, -40, 0], 10, 10), "Rectangle", "face")); // Rectangle 6
  const ramp = (a: number, b: number, n = 30) => Array.from({ length: n }, (_, k) => +(a + ((b - a) * k) / (n - 1)).toFixed(3));

  await op("pushpull", faceSel("Box 1", async () => [await faceToward(byName("Box 1"), [0, 0, 1])]), "op.pushpull", { d: 7 }, { key: "d", values: ramp(0.5, 10) });
  await op("pushpull_curved", faceSel("Cylinder 1", async () => [await faceOfType(byName("Cylinder 1"), "CYLINDRE")]), "op.pushpull", { d: 2 });
  await op("pushpull_many", faceSel("Box 1", async () => [await faceToward(byName("Box 1"), [0, 0, 1]), await faceToward(byName("Box 1"), [1, 0, 0])]), "op.pushpull", { d: 3 }, { key: "d", values: ramp(0.5, 5, 15) });
  await op("pushpull_newbody", faceSel("Box 2", async () => [await faceToward(byName("Box 2"), [0, 0, 1])]), "op.pushpull", { newBody: 1, d: 4 });
  await op("extrude", bodySel("Rectangle 1"), "op.pushpull", { d: 5 }, { key: "d", values: ramp(1, 8, 15) });
  await op("extrude_scaled", bodySel("Rectangle 2"), "op.pushpull", { scale: 50, d: 6 });
  await op("extrude_many", bodySel("Rectangle 3", "Rectangle 4"), "op.pushpull", { d: 2 });
  await op("fillet", bodySel("Box 1"), "op.fillet", { which: 0, r: 1.5 }, { key: "r", values: ramp(0.5, 2, 15) });
  await op("chamfer", bodySel("Cylinder 1"), "op.chamfer", { r: 1 });
  await op("fillet_too_big", bodySel("Plate 1"), "op.fillet", { which: 0, r: 4 });
  await op("fillet_vertical", bodySel("Box 4"), "op.fillet", { which: 1, r: 2 });
  await op("shell", faceSel("Box 3", async () => [await faceToward(byName("Box 3"), [0, 0, 1])]), "op.shell", { t: 2 });
  await op("tube", faceSel("Cylinder 2", async () => [await faceToward(byName("Cylinder 2"), [0, 0, 1])]), "op.tube", { t: 1 });
  await op("offset", faceSel("Box 2", async () => [await faceToward(byName("Box 2"), [0, 0, 1])]), "op.offset", { round: 1, ring: 0, d: 3 }, { key: "d", values: ramp(0.5, 4, 15) });
  await op("offset_ring", faceSel("Box 2", async () => [await faceToward(byName("Box 2"), [0, 0, 1])]), "op.offset", { round: 0, ring: 1, d: -2 });
  await op("offset_many", bodySel("Rectangle 5", "Rectangle 6"), "op.offset", { round: 0, ring: 0, d: 1 }, { key: "d", values: ramp(0.5, 3, 15) });
  await op("offset_edge", edgeSel("Box 4", async () => (await edgesAt(byName("Box 4"), 30)).slice(0, 1)), "op.offset", { d: 3 });
  await op("offset_loop", edgeSel("Box 4", async () => await edgesAt(byName("Box 4"), 10)), "op.offset", { d: 2 });
  // Cut by the plane through the X axis (seen most square-on: the same view both ways)
  await make(() => app.finish(makeBox(Z, [150, 0, -10], 20, 20, 20), "Box", "solid")); // Box 5
  await make(() => app.finish(makeCylinder(Z, [180, 0, -6], 5, 12), "Cylinder", "solid")); // Cylinder 3
  {
    const v = app.doc.version, t0 = performance.now();
    app.opCut([byName("Box 5").id, byName("Cylinder 3").id], { axis: 0 });
    for (let k = 0; k < 2000 && app.doc.version === v; k++) await sleep(5);
    await app.whenIdle();
    times.cut = Math.round(performance.now() - t0);
    if (app.doc.version === v) log("op cut: no change");
  }
  const rep = report(app);
  const path = `${out.slice(4)}-${mode}.yddd`;
  await app.saveTo(path);
  log(JSON.stringify({ mode, times, drags, ops: opStats, replicadViews: stats.views, replicadViewMs: Math.round(stats.viewMs) }));
  log("EDIT " + JSON.stringify({ mode, bodies: rep }));
  log("done");
}

/**
 * A drag: one value per frame, the preview asked for each frame (as opDrag's requestAnimationFrame does; natively the
 * queue sends the newest when the one before is back). Main-thread time per frame, results shown, and how long after
 * the last value its preview was on screen.
 */
async function dragBench(app: any, key: string, values: number[], set: (k: string, v: number) => void) {
  const opn = app.op, frames: number[] = [];
  let shown = 0, last = opn.result;
  const t0 = performance.now();
  let tLast = t0;
  // (as App.opDrag: an op worked out in a kernel with an instant preview draws that each frame and the real one once
  // the drag pauses 150 ms; others ask for the real one each frame — queued if it's worked out in a kernel)
  const instant = !!opn.spec.fastDrag && app.asyncOn(opn.spec);
  for (const v of values) {
    set(key, v);
    clearTimeout(opn.timer); // (the panel's typed-value timer: this is a drag)
    tLast = performance.now();
    if (instant) {
      if (opn.spec.fastDrag(app.opValues().values)) opn.key = "";
      clearTimeout(opn.dragTimer);
      opn.dragTimer = setTimeout(() => app.op === opn && app.previewOp(), 150);
    } else app.previewOp();
    frames.push(performance.now() - tLast);
    await new Promise((r) => requestAnimationFrame(r));
    if (opn.result !== last) (shown++, (last = opn.result));
  }
  const want = app.opValues().key;
  let error = "";
  for (let k = 0; k < 3000 && app.op === opn && !(opn.key === want && opn.result); k++) {
    await sleep(2);
    const el = app.opPanel?.querySelector(".op-error");
    if (k > 20 && el?.textContent && !el.classList.contains("waiting") && !opn.job) {
      error = el.textContent;
      break;
    }
    if (opn.result !== last) (shown++, (last = opn.result));
  }
  const settle = performance.now() - tLast;
  const r1 = (x: number) => Math.round(x * 10) / 10;
  return { ...(error ? { error } : {}), frames: values.length, instant, shown, maxFrameMs: r1(Math.max(...frames)), meanFrameMs: r1(frames.reduce((a, b) => a + b, 0) / frames.length), totalMs: Math.round(performance.now() - t0), lastShownAfterMs: r1(settle) };
}

/**
 * "editbench": the opened file's biggest solid — its topmost flat face pushed / pulled (a drag, then Apply) and two of
 * that face's edges filleted (a drag of the radius, then Apply); each timed (the drag as in edit).
 */
async function editBench(app: any): Promise<void> {
  for (let k = 0; k < 400 && !app.doc.bodies.length; k++) await sleep(50);
  await sleep(2000);
  for (let k = 0; k < 200 && !app.bgKernel.ready; k++) await sleep(50);
  const mode = isNative() ? "native" : "wasm";
  const { nativeView } = await import("./mainNative");
  const faces = (b: any) => nativeView(b.shape)?.info.counts.faces ?? (b.kind === "solid" ? b.shape.faces.length : 0);
  const big = [...app.doc.bodies].filter((b: any) => b.kind === "solid").sort((a: any, b: any) => faces(b) - faces(a))[0];
  const v = await viewOf(big);
  const out: Record<string, unknown> = { mode, body: big.name, faces: faces(big) };
  // (the flat face facing up highest: its centre's z)
  let top = -1, zTop = -Infinity;
  for (const f of v.faces) if (f.geomType === "PLANE" && nz(f)[2] > 0.99 && f.center.z > zTop) [top, zTop] = [f.hashCode, f.center.z];
  // (none facing up: the flat face facing most up)
  if (top < 0) for (const f of v.faces) if (f.geomType === "PLANE" && nz(f)[2] > zTop) [top, zTop] = [f.hashCode, nz(f)[2]];
  out.face = top;
  const setField = (key: string, x: number) => {
    const i = app.op.inputs.find((y: any) => y.dataset.key === key);
    i.value = String(x);
    i.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const run = async (name: string, select: () => void, cmd: string, key: string, values: number[], final: number) => {
    select();
    const t0 = performance.now();
    app.run(cmd, false);
    for (let k = 0; k < 1000 && !app.op; k++) await sleep(5);
    if (!app.op) return void (out[name] = "no panel");
    const opened = performance.now() - t0;
    for (let k = 0; k < 2000 && !(app.op.result || app.op.key); k++) await sleep(5); // (the first preview)
    const first = performance.now() - t0;
    const drag = await dragBench(app, key, values, setField);
    setField(key, final);
    const vv = app.doc.version, t1 = performance.now();
    await app.applyOpWhenReady();
    for (let k = 0; k < 4000 && app.doc.version === vv; k++) await sleep(5);
    await app.whenIdle();
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    out[name] = { opened: Math.round(opened), firstPreview: Math.round(first), drag, apply: Math.round(performance.now() - t1), changed: app.doc.version !== vv };
    app.endInteractions?.();
  };
  const ramp = (a: number, b: number, n = 20) => Array.from({ length: n }, (_, k) => +(a + ((b - a) * k) / (n - 1)).toFixed(3));
  if (top >= 0) {
    await run("pushpull", () => (app.setMode("face"), app.setSelection([{ kind: "face", body: big.id, id: top }])), "op.pushpull", "d", ramp(0.2, 3), 2);
    const b2 = app.doc.get(big.id), v2 = await viewOf(b2);
    let z2 = -Infinity;
    for (const f of v2.faces) if (f.geomType === "PLANE" && nz(f)[2] > 0.99 && f.center.z > z2) z2 = f.center.z;
    const es = v2.edges.filter((e: any) => Math.abs(e.startPoint.z - z2) < 1e-6 && Math.abs(e.endPoint.z - z2) < 1e-6 && e.geomType === "LINE").slice(0, 2).map((e: any) => e.hashCode);
    if (es.length) await run("fillet", () => (app.setMode("edge"), app.setSelection(es.map((id: number) => ({ kind: "edge", body: big.id, id })))), "op.fillet", "r", ramp(0.01, 0.025, 10), 0.02);
  }
  const s2 = replicadOf(app.doc.get(big.id).shape) as Shape;
  out.after = { faces: s2.faces.length, volume: r6(measureVolume(s2 as never)) };
  log(`EDITBENCH ${JSON.stringify({ ...out, ops: opStats, views: stats.views, viewMs: Math.round(stats.viewMs) })}`);
  log("done");
}
