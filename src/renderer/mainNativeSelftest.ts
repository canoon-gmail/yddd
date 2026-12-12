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
 *
 * `copy<stem>` (batch 3): Array copy (a row, changed, a grid on it), Circular copy (turned, only moved), Array along a
 * path, linked copies (one copy pushed / pulled: the rest follow), a row cut like its source, undo / redo — timed —
 * then the bodies' report; saved as <stem>-<mode>.yddd.
 *
 * `holes<stem>` (batch 3's leftovers): Resize hole / pin (rims selected, S), Delete with rims selected, a square
 * pocket resized and filled, Bump out / in, Punch, Fillet with faces selected, Cut by a guide lying on a face, and the
 * text letters made again (textLetters natively against kernel.ts's) — then the bodies' report.
 *
 * `sweep<stem>` (batch 4): Sweep (turn / size / twist / end size, a solid's face joined, a field dragged: latest wins),
 * Loft (wall + bulge, smooth through three, from a solid's face), Loft face (smooth), Scrape, Split face along a guide,
 * text placement (natively against kernel.ts's), Edit in sketch (a face object, a path) and Sketch on a solid's face
 * opened and closed — then the bodies' report and how many replicad views of native bodies were made on the way.
 *
 * `bg<stem>` (batch 5: what the background kernel did): Punch on 6 solids (heavy: the background job before), Scale
 * unevenly (curved), STEP import, Sketch on a curved face (the touching plane natively against kernel.ts's), pushed
 * text pushed again (drag frames: the instant preview), Array / Circular copies (their full facts moved from the
 * source's — no background full info each — against the doc kernel's own), a heavy solid's display mesh (a bolt:
 * the doc kernel's instead of a background job's) — then the bodies' report; every mode ends with a BGTRACE line
 * (background-kernel starts / jobs: kernel=native 0 / 0).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { deserialize, ensureWasm, lineWire, makeCircleFace, makeBox, makeCone, makeCylinder, makePolygonPrism, makeRectFace, makeSphereAt, type Frame, type Shape, type V3 } from "./kernel";
import { measureArea, measureVolume } from "replicad";
import { isNative, nativeReady } from "./kernelClient";
import { isNShape, nativeText, placeOf, replicadOf, stats } from "./mainNative";
import { opStats } from "./mainNativeOps";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (...a: unknown[]) => console.info("[main-selftest]", ...a);
const Z: Frame = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
/**
 * A replicad shape to report / check a body with (both kernel settings read alike): a native body's read afresh from
 * its BREP text — not its own replicad view (mainNative replicadOf: that would count as one, and the traces must show
 * none) — others as they are.
 */
function replicadCopy(s: unknown): Shape {
  const t = isNShape(s) ? nativeText(s) : undefined;
  return (t ? deserialize(t) : replicadOf(s)) as Shape;
}

export async function mainSelftest(app: any, out: string): Promise<void> {
  await nativeReady();
  // (the reports read bodies with replicad: WASM OpenCascade loaded for them — kernel=native loads it only on demand;
  // `undo…` checks that it isn't needed)
  if (!out.startsWith("undo") && !out.startsWith("arrayhover") && !out.startsWith("clicks") && out !== "curveface" && !out.startsWith("gmove") && !out.startsWith("uniontool") && !out.startsWith("ghostcolor") && out !== "fallbacks") await ensureWasm("main selftest");
  try {
    await runMode(app, out);
  } finally {
    // (batch 5: what the background kernel did — kernel=native none expected)
    const { bgTrace } = await import("./mainNativeBg");
    log(`BGTRACE ${JSON.stringify({ mode: isNative() ? "native" : "wasm", started: app.bgKernel.started, ...bgTrace })}`);
  }
}

async function runMode(app: any, out: string): Promise<void> {
  if (out.startsWith("bg")) return bgJobs(app, out).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out.startsWith("extend")) return extendPathCheck(app).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out.startsWith("picture")) return pictureCheck(app).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out.startsWith("shell")) return shellCheck(app, Number(out.slice(5) || 8)).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out === "probe") return probe(app);
  if (out === "bench") return bench(app);
  if (out === "editbench") return editBench(app).catch((e) => log(`FAIL ${e?.message ?? e}`));
  if (out.startsWith("edit")) return edit(app, out);
  if (out === "copybench") return copyBench(app).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out.startsWith("copy")) return copies(app, out).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out.startsWith("holes")) return holes(app, out).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out.startsWith("sweep")) return sweeps(app, out).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out === "fallbacks") return fallbacks(app).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out.startsWith("ghostcolor")) return ghostColor(app, out.slice(10)).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out.startsWith("uniontool")) return unionTool(app, out.slice(9)).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out.startsWith("gmove")) return gMove(app, out.slice(5)).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out === "curveface") return curveFace(app).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out.startsWith("clicks")) return clicks(app, out.slice(6)).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out.startsWith("arrayhover")) return arrayHover(app, out.slice(10)).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out.startsWith("undo")) return undoAll(app, out.slice(4)).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out.startsWith("pathsopen")) return pathsOpen(app).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  if (out.startsWith("paths")) return paths(app, out).catch((e) => log(`FAIL ${e?.message} ${e?.stack ?? e}`));
  for (let k = 0; k < 200 && !app.bgKernel.ready && app.bgKernel.started; k++) await sleep(50);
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
    const s = replicadCopy(b.shape);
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
  const s2 = replicadCopy(b2.shape);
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
  for (let k = 0; k < 200 && !app.bgKernel.ready && app.bgKernel.started; k++) await sleep(50);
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
  for (let k = 0; k < 200 && !app.bgKernel.ready && app.bgKernel.started; k++) await sleep(50);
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
  const s2 = replicadCopy(app.doc.get(big.id).shape);
  out.after = { faces: s2.faces.length, volume: r6(measureVolume(s2 as never)) };
  log(`EDITBENCH ${JSON.stringify({ ...out, ops: opStats, views: stats.views, viewMs: Math.round(stats.viewMs) })}`);
  log("done");
}

// ---------------------------------------------------------------- copy (batch 3)

async function copies(app: any, out: string): Promise<void> {
  for (let k = 0; k < 200 && !app.bgKernel.ready && app.bgKernel.started; k++) await sleep(50);
  const mode = isNative() ? "native" : "wasm";
  log(`copy start (${mode})`);
  const times: Record<string, number> = {};
  const byName = (n: string) => app.doc.bodies.find((b: any) => b.name === n);
  const ofGroup = (g: string) => app.doc.bodies.filter((b: any) => b.group === g);
  const settle = async (v: number) => {
    for (let k = 0; k < 2000 && app.doc.version === v; k++) await sleep(5);
    await app.whenIdle();
    await app.linking;
    await app.whenIdle();
  };
  const make = async (f: () => unknown) => {
    const v = app.doc.version;
    await f();
    await settle(v);
  };
  const setField = (key: string, v: number) => {
    const i = app.op.inputs.find((x: any) => x.dataset.key === key);
    if (!i) throw new Error(`no field ${key}`);
    if (i.type === "checkbox") i.checked = !!v;
    else i.value = String(v);
    i.dispatchEvent(new Event("input", { bubbles: true }));
    i.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const select = (ids: number[]) => {
    app.setMode("body");
    app.setSelection(ids.map((id) => ({ kind: "body", body: id, id: 0 })));
  };
  /** `cmd` on the selection, fields set, Apply — timed till the model changed (linked copies too). */
  const op = async (name: string, ids: number[], start: () => void, set: Record<string, number>) => {
    select(ids);
    const v = app.doc.version, t0 = performance.now();
    start();
    for (let k = 0; k < 500 && !app.op; k++) await sleep(10);
    if (!app.op) throw new Error(`${name}: the panel didn't open`);
    for (const [k, x] of Object.entries(set)) setField(k, x);
    await sleep(150);
    await app.applyOpWhenReady();
    await settle(v);
    times[name] = Math.round(performance.now() - t0);
    if (app.doc.version === v) log(`op ${name}: no change ${app.op ? `(panel: ${app.opPanel?.querySelector(".op-error")?.textContent})` : ""}`);
    app.endInteractions?.();
  };
  await make(() => app.finish(makeBox(Z, [0, 0, -10], 10, 10, 20), "Box", "solid")); // Box 1: a row along X
  await make(() => app.finish(makeCylinder(Z, [0, 40, 0], 3, 12), "Cylinder", "solid")); // Cylinder 1: a grid
  await make(() => app.finish(makePolygonPrism(Z, [30, -60, 0], 4, 6, 0, 8), "Polygon", "solid")); // Polygon 1: round Z
  await make(() => app.finish(makeBox(Z, [-40, -60, 0], 6, 4, 5), "Box", "solid")); // Box 2: round Z, only moved
  await make(() => app.finish(makeSphereAt([0, 100, 0], 3), "Sphere", "solid")); // Sphere 1: along a path
  await make(() => app.finish(lineWire([0, 100, 0], [80, 100, 0]) as never, "Path", "path")); // Path 1

  await op("array", [byName("Box 1").id], () => app.run("edit.array", false), { n: 4, gap: 5, total: 0, dir: 0 });
  const row = byName("Box 1").group;
  await op("array_change", ofGroup(row).map((b: any) => b.id), () => app.arrayCopy(true), { n: 5, gap: 3, total: 0, dir: 0 });
  await op("array_row", [byName("Cylinder 1").id], () => app.run("edit.array", false), { n: 3, gap: 4, total: 0, dir: 0 });
  const g2 = byName("Cylinder 1").group;
  await op("array_grid", ofGroup(g2).map((b: any) => b.id), () => app.run("edit.array", false), { n: 3, gap: 4, total: 0, dir: 2, stagger: 1, fewer: 1 });
  await op("array_total", [byName("Box 2").id], () => app.run("edit.array", false), { n: 3, gap: 0, total: 40, dir: 3, centre: 1 });
  app.doc.undo();
  await op("circular", [byName("Polygon 1").id], () => app.run("edit.circular", false), { n: 6, angle: 360, axis: 2, turn: 1 });
  await op("circular_moved", [byName("Box 2").id], () => app.run("edit.circular", false), { n: 5, angle: 180, axis: 2, turn: 0 });
  const ring = byName("Polygon 1").group;
  await op("circular_change", ofGroup(ring).map((b: any) => b.id), () => app.arrayCopy(true), { n: 8, angle: 360, turn: 1 });
  await op("path_array", [byName("Sphere 1").id, byName("Path 1").id], () => app.run("edit.array", false), { n: 5, fill: 0, gap: 15, turn: 1 });
  // Linked copies: one copy's top pushed up — the rest of the row follows (one undo step)
  {
    const copy = ofGroup(row)[2];
    const { nativeView } = await import("./mainNative");
    const view = nativeView(copy.shape) ?? copy.shape;
    if (nativeView(copy.shape) && !(view as any).full) await (await import("./kernelClient")).info(view as never);
    const top = (view as any).faces.find((f: any) => f.geomType === "PLANE" && nz(f)[2] > 0.99).hashCode;
    app.setMode("face");
    app.setSelection([{ kind: "face", body: copy.id, id: top }]);
    const v = app.doc.version, t0 = performance.now();
    app.run("op.pushpull", false);
    for (let k = 0; k < 500 && !app.op; k++) await sleep(10);
    setField("d", 4);
    await sleep(150);
    await app.applyOpWhenReady();
    await settle(v);
    times.linked = Math.round(performance.now() - t0);
    app.endInteractions?.();
  }
  // The row cut by the plane through the X axis: copies cut like their source
  {
    const v = app.doc.version, t0 = performance.now();
    app.opCut(ofGroup(row).map((b: any) => b.id), { axis: 0 });
    await settle(v);
    times.cut_row = Math.round(performance.now() - t0);
  }
  const views = stats.views, viewMs = Math.round(stats.viewMs);
  const rep = report(app);
  await make(() => app.doc.undo());
  await make(() => app.doc.undo());
  const undone = report(app);
  await make(() => app.doc.redo());
  await make(() => app.doc.redo());
  const redone = report(app);
  const path = `${out.slice(4)}-${mode}.yddd`;
  await app.saveTo(path);
  await app.openFrom(path);
  await sleep(300);
  const reopened = report(app);
  log(JSON.stringify({ mode, times, ops: opStats, replicadViews: views, replicadViewMs: viewMs, arrays: app.doc.arrays.length, redoSame: JSON.stringify(rep) === JSON.stringify(redone), reopenSame: JSON.stringify(rep) === JSON.stringify(reopened) }));
  // (a line each: the app's console lines are cut at ~8 kB)
  rep.forEach((b: unknown, i: number) => log(`COPY bodies ${i} ${JSON.stringify(b)}`));
  undone.forEach((b: unknown, i: number) => log(`COPY undone ${i} ${JSON.stringify(b)}`));
  log("done");
}

// ---------------------------------------------------------------- holes (batch 3's leftovers)

async function holes(app: any, out: string): Promise<void> {
  for (let k = 0; k < 200 && !app.bgKernel.ready && app.bgKernel.started; k++) await sleep(50);
  const mode = isNative() ? "native" : "wasm";
  log(`holes start (${mode})`);
  const times: Record<string, number> = {};
  const byName = (n: string) => app.doc.bodies.find((b: any) => b.name === n);
  const settle = async (v: number) => {
    for (let k = 0; k < 2000 && app.doc.version === v; k++) await sleep(5);
    await app.whenIdle();
  };
  /** Made: its name (names are numbered by what's there: a used-up "Cylinder 1"'s name comes back). */
  const make = async (f: () => unknown): Promise<string> => {
    const v = app.doc.version;
    await f();
    await settle(v);
    return app.doc.bodies.at(-1).name;
  };
  const setField = (key: string, v: number) => {
    const i = app.op.inputs.find((x: any) => x.dataset.key === key);
    if (!i) throw new Error(`no field ${key}`);
    if (i.type === "checkbox") i.checked = !!v;
    else i.value = String(v);
    i.dispatchEvent(new Event("input", { bubbles: true }));
    i.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const sel = (kind: string, items: [string, number][]) => {
    app.setMode(kind);
    app.setSelection(items.map(([n, id]) => ({ kind, body: byName(n).id, id })));
  };
  /** Timed till the model changed; `set`: an op panel's fields, then Apply. */
  const step = async (name: string, start: () => unknown, set?: Record<string, number>) => {
    const v = app.doc.version, t0 = performance.now();
    await start();
    if (set) {
      for (let k = 0; k < 500 && !app.op; k++) await sleep(10);
      if (!app.op) throw new Error(`${name}: the panel didn't open`);
      for (const [k, x] of Object.entries(set)) setField(k, x);
      await sleep(150);
      await app.applyOpWhenReady();
    }
    await settle(v);
    times[name] = Math.round(performance.now() - t0);
    if (app.doc.version === v) log(`step ${name}: no change ${app.op ? `(panel: ${app.opPanel?.querySelector(".op-error")?.textContent})` : ""}`);
    app.endInteractions?.();
  };
  const circleEdge = async (n: string, x: number, z: number) => {
    const v = await viewOf(byName(n));
    return v.edges.find((e: any) => e.geomType === "CIRCLE" && Math.abs(e.startPoint.z - z) < 1e-6 && Math.abs(e.pointAt(0.5).x - x) < 6).hashCode;
  };
  const sel1 = (n: string) => sel("body", [[n, 0]]);
  const two = (a: string, b: string) => {
    app.setMode("body");
    app.setSelection([a, b].map((x) => ({ kind: "body", body: byName(x).id, id: 0 })));
  };
  // A plate with a round hole and a pin; a plate with a square pocket
  await make(() => app.finish(makeBox(Z, [0, 0, 0], 40, 30, 8), "Plate", "solid")); // Plate 1
  two("Plate 1", await make(() => app.finish(makeCylinder(Z, [-10, 0, -1], 4, 10), "Cylinder", "solid")));
  await make(() => app.boolean("subtract"));
  two("Plate 1", await make(() => app.finish(makeCylinder(Z, [10, 0, 8], 3, 6), "Cylinder", "solid")));
  await make(() => app.boolean("union"));
  await make(() => app.finish(makeBox(Z, [0, 60, 0], 40, 30, 8), "Plate", "solid")); // Plate 2
  two("Plate 2", await make(() => app.finish(makeBox(Z, [0, 60, 3], 10, 8, 10), "Box", "solid")));
  await make(() => app.boolean("subtract"));
  const box2 = await make(() => app.finish(makeBox(Z, [80, 0, 0], 20, 20, 20), "Box", "solid")); // bump out
  const rect1 = await make(() => app.finish(makeRectFace(Z, [80, 0, 20], 6, 4), "Rectangle", "face"));
  const box3 = await make(() => app.finish(makeBox(Z, [80, 40, 0], 20, 20, 20), "Box", "solid")); // bump in
  const rect2 = await make(() => app.finish(makeRectFace(Z, [80, 40, 20], 6, 4), "Rectangle", "face"));
  const plate3 = await make(() => app.finish(makeBox(Z, [80, -40, 0], 30, 20, 6), "Plate", "solid")); // punch
  const circle1 = await make(() => app.finish(makeCircleFace(Z, [80, -40, 6], 2), "Circle", "face"));
  const rect3 = await make(() => app.finish(makeRectFace(Z, [90, -40, 6], 2, 60), "Rectangle", "face")); // punched through: in two
  const box4 = await make(() => app.finish(makeBox(Z, [140, 0, 0], 20, 20, 20), "Box", "solid")); // fillet by faces
  const box5 = await make(() => app.finish(makeBox(Z, [140, 50, 0], 20, 20, 20), "Box", "solid")); // cut by a guide on its top
  void [box2, box3, plate3];
  log(`bodies: ${app.doc.bodies.map((b: any) => b.name).join(", ")}`);

  const p1 = app.doc.bodies[0].name; // (the union named it after both)
  await step("resize_hole", async () => (sel("edge", [[p1, await circleEdge(p1, -10, 8)]]), app.opScale()), { d: 9 });
  await step("resize_pin", async () => (sel("edge", [[p1, await circleEdge(p1, 10, 14)]]), app.opScale()), { d: 5 });
  await step("fill_hole", async () => (sel("edge", [[p1, await circleEdge(p1, -10, 8)]]), app.deleteSelected()));
  const pocketEdge = async () => (await viewOf(byName("Plate 2"))).edges.find((e: any) => Math.abs(e.startPoint.z - 8) < 1e-6 && Math.abs(e.endPoint.z - 8) < 1e-6 && Math.abs(e.startPoint.x) < 6 && Math.abs(e.endPoint.x) < 6).hashCode;
  await step("resize_pocket", async () => (sel("edge", [["Plate 2", await pocketEdge()]]), app.opScale()), { c: 1 });
  await step("fill_pocket", async () => (sel("edge", [["Plate 2", await pocketEdge()]]), app.deleteSelected()));
  await step("bump_out", () => (sel1(rect1), app.opBump()), { d: 3, dir: 0 });
  await step("bump_in", () => (sel1(rect2), app.opBump()), { d: 5, dir: 1 });
  await step("punch", () => {
    app.setMode("body");
    app.setSelection([circle1, rect3].map((x) => ({ kind: "body", body: byName(x).id, id: 0 })));
    return app.opPunch();
  });
  await step("fillet_faces", async () => (sel("face", [[box4, await faceToward(byName(box4), [0, 0, 1])]]), app.run("op.fillet", false)), { r: 2 });
  // (a guide lying on Box 5's top, across X: the plane straight across that face)
  app.doc.setGuides([...app.doc.guides, { a: [130, 50, 20], b: [150, 50, 20] }], "Add guide");
  await step("cut_guide", () => app.opCut([byName(box5).id], app.doc.guides.length - 1));
  // Revolve: a face object about the Y axis; a solid's side face about one of its own edges, joined to it
  const rect4 = await make(() => app.finish(makeRectFace(Z, [200, 0, 0], 10, 6), "Rectangle", "face"));
  const box6 = await make(() => app.finish(makeBox(Z, [250, 0, 0], 10, 10, 10), "Box", "solid"));
  const pickOption = (key: string, text: string) => {
    const i = app.op.inputs.find((x: any) => x.dataset.key === key);
    const k = [...i.options].findIndex((o: any) => o.textContent.startsWith(text));
    if (k < 0) throw new Error(`no option ${text}`);
    setField(key, k);
  };
  const revolve = async (name: string, select: () => Promise<void>, axis: string, angle: number) => {
    await step(name, async () => {
      await select();
      app.run("op.revolve", false);
      for (let k = 0; k < 500 && !app.op; k++) await sleep(10);
      pickOption("axis", axis);
    }, { angle });
  };
  await revolve("revolve_face", async () => sel1(rect4), "Y axis", 270);
  await revolve("revolve_join", async () => sel("face", [[box6, await faceToward(byName(box6), [1, 0, 0])]]), "Face edge 1", 90);
  // Text letters made again: natively (as Push/Pull on pushed letters / the pencil do) against kernel.ts's
  {
    const K = await import("./kernel");
    const src = { text: "Ab1", font: "", height: 10, align: "left", letterSpacing: 0, lineSpacing: 1.2, frame: { origin: [0, -80, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } } as any;
    if (!K.textFontReady()) await K.loadTextFont();
    const want = K.textLetters(src, 2.5, false).map((x: any) => [x.faces.length, r6(measureVolume(x))]);
    const { textLettersNative } = await import("./mainNativeEdit");
    const t0 = performance.now();
    const got = isNative() ? await textLettersNative(src, 2.5, false) : null;
    times.text_letters = Math.round(performance.now() - t0);
    const gotV = got?.map((x: any) => replicadCopy(x)).map((x: any) => [x.faces.length, r6(measureVolume(x as never))]);
    log(`text letters: ${JSON.stringify(want)}${got ? ` native ${JSON.stringify(gotV)} same ${JSON.stringify(gotV) === JSON.stringify(want)}` : ""}`);
  }
  const views = stats.views;
  const rep = report(app);
  log(JSON.stringify({ mode, times, ops: opStats, replicadViews: views }));
  rep.forEach((b: unknown, i: number) => log(`HOLES bodies ${i} ${JSON.stringify(b)}`));
  await app.saveTo(`${out.slice(5)}-${mode}.yddd`);
  log("done");
}

async function sweeps(app: any, out: string): Promise<void> {
  for (let k = 0; k < 200 && !app.bgKernel.ready && app.bgKernel.started; k++) await sleep(50);
  const mode = isNative() ? "native" : "wasm";
  log(`sweep start (${mode})`);
  const K = await import("./kernel");
  const times: Record<string, number> = {};
  const byName = (n: string) => app.doc.bodies.find((b: any) => b.name === n);
  const settle = async (v: number) => {
    for (let k = 0; k < 3000 && app.doc.version === v; k++) await sleep(5);
    await app.whenIdle();
  };
  const make = async (f: () => unknown): Promise<string> => {
    const v = app.doc.version;
    await f();
    await settle(v);
    return app.doc.bodies.at(-1).name;
  };
  const setField = (key: string, v: number) => {
    const i = app.op.inputs.find((x: any) => x.dataset.key === key);
    if (!i) throw new Error(`no field ${key}`);
    if (i.type === "checkbox") i.checked = !!v;
    else i.value = String(v);
    i.dispatchEvent(new Event("input", { bubbles: true }));
    i.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const select = (items: [string, string, number][]) => {
    app.setMode(items.some(([k]) => k === "face") ? "face" : "body");
    app.setSelection(items.map(([kind, n, id]) => ({ kind, body: byName(n).id, id })));
  };
  /** Timed till the model changed; `set`: the panel's fields (each list: values one per frame — a drag), then Apply. */
  const step = async (name: string, start: () => unknown, set?: Record<string, number | number[]>) => {
    const v = app.doc.version, t0 = performance.now();
    await start();
    if (set) {
      for (let k = 0; k < 1000 && !app.op; k++) await sleep(10);
      if (!app.op) throw new Error(`${name}: the panel didn't open`);
      for (const [k, x] of Object.entries(set)) {
        for (const y of Array.isArray(x) ? x : [x]) {
          setField(k, y);
          app.previewOp();
          await new Promise((r) => requestAnimationFrame(r));
        }
      }
      await sleep(150);
      await app.applyOpWhenReady();
    }
    await settle(v);
    times[name] = Math.round(performance.now() - t0);
    if (app.doc.version === v) log(`step ${name}: no change ${app.op ? `(panel: ${app.opPanel?.querySelector(".op-error")?.textContent})` : ""}`);
    app.endInteractions?.();
  };
  const path = (segs: any[]) => make(() => app.finish(K.sketchPath(segs) as never, "Path", "path"));
  const at = (z: number): Frame => ({ ...Z, origin: [0, 0, z] });
  // Sweep: a rectangle along a bend (turned, smaller, ending smaller; the turn dragged), a box's top along a path, joined
  const s7 = Math.SQRT1_2 * 10;
  const bend = await path([{ kind: "line", a: [0, 0, 0], b: [0, 0, 20] }, { kind: "arc", a: [0, 0, 20], m: [10 - s7, 0, 20 + s7], b: [10, 0, 30] }]);
  const rect = await make(() => app.finish(makeRectFace(Z, [0, 0, 0], 6, 3), "Rectangle", "face"));
  await step("sweep_options", () => (select([["body", rect, 0], ["body", bend, 0]]), app.run("op.sweep", false)), { round: 1, size: 80, endSize: 50, turn: [0, 5, 10, 15, 20, 25, 30] });
  const box1 = await make(() => app.finish(makeBox(Z, [60, 0, 10], 20, 20, 20), "Box", "solid"));
  const onBox = await path([{ kind: "line", a: [60, 0, 30], b: [60, 0, 45] }, { kind: "arc", a: [60, 0, 45], m: [63, 0, 48], b: [68, 0, 49] }]);
  await step("sweep_join", async () => (select([["face", box1, await faceToward(byName(box1), [0, 0, 1])], ["body", onBox, 0]]), app.run("op.sweep", false)), { round: 1, size: 50 });
  const up = await path([{ kind: "line", a: [-40, 0, 0], b: [-40, 0, 30] }]);
  const rect2 = await make(() => app.finish(makeRectFace(Z, [-40, 0, 0], 6, 3), "Rectangle", "face"));
  await step("sweep_twist", () => (select([["body", rect2, 0], ["body", up, 0]]), app.run("op.sweep", false)), { twist: 90, endSize: 70 });
  // Loft: circle to rectangle (wall, bulge), three circles smooth, a box's top to a circle
  const c0 = await make(() => app.finish(makeCircleFace(at(0), [0, 60, 0], 5), "Circle", "face"));
  const r15 = await make(() => app.finish(makeRectFace(at(15), [0, 60, 15], 8, 4), "Rectangle", "face"));
  await step("loft_wall_bulge", () => (select([["body", c0, 0], ["body", r15, 0]]), app.run("op.loft", false)), { wall: 1, bulge: [5, 10, 15, 20] });
  const ca = await make(() => app.finish(makeCircleFace(at(0), [40, 60, 0], 5), "Circle", "face"));
  const cb = await make(() => app.finish(makeCircleFace(at(10), [40, 60, 10], 7), "Circle", "face"));
  const cc = await make(() => app.finish(makeCircleFace(at(20), [40, 60, 20], 4), "Circle", "face"));
  await step("loft_smooth3", () => (select([["body", ca, 0], ["body", cb, 0], ["body", cc, 0]]), app.run("op.loft", false)), { wall: 0, smooth: 1 });
  const box2 = await make(() => app.finish(makeBox(Z, [100, 0, 10], 20, 20, 20), "Box", "solid"));
  const c45 = await make(() => app.finish(makeCircleFace(at(45), [100, 0, 45], 4), "Circle", "face"));
  await step("loft_from_face", async () => {
    app.setMode("face");
    app.setSelection([{ kind: "face", body: byName(box2).id, id: await faceToward(byName(box2), [0, 0, 1]) }, { kind: "body", body: byName(c45).id, id: 0 }]);
    app.run("op.loft", false);
  }, { wall: 0 });
  // Loft face through three open paths, smooth
  const p1 = await path([{ kind: "line", a: [0, 100, 0], b: [20, 100, 0] }]);
  const p2 = await path([{ kind: "arc", a: [0, 110, 5], m: [10, 112, 5], b: [20, 110, 5] }]);
  const p3 = await path([{ kind: "line", a: [20, 120, 0], b: [10, 121, 2] }, { kind: "line", a: [10, 121, 2], b: [0, 120, 0] }]);
  await step("loft_face", () => (select([["body", p1, 0], ["body", p2, 0], ["body", p3, 0]]), app.run("op.loft", false)), { smooth: 1 });
  // Scrape: an arc slid along a line across a box's top
  const box3 = await make(() => app.finish(makeBox(Z, [0, -60, 10], 20, 20, 20), "Box", "solid"));
  const blade = await path([{ kind: "arc", a: [-15, -75, 25], m: [0, -75, 18], b: [15, -75, 25] }]);
  const route = await path([{ kind: "line", a: [0, -75, 18], b: [0, -45, 18] }]);
  void box3;
  await step("scrape", () => (select([["body", blade, 0], ["body", route, 0]]), app.run("op.scrape", false)), { big: 0 });
  // Split face: a box's top and front split by a guide's plane (x = 143)
  const box4 = await make(() => app.finish(makeBox(Z, [140, 0, 10], 20, 20, 20), "Box", "solid"));
  app.doc.setGuides([...app.doc.guides, { a: [143, -20, 30], b: [143, 20, 30] }], "Add guide");
  await step("split_face", async () => {
    const b = byName(box4);
    app.opSplitFace(new Map([[b.id, [await faceToward(b, [0, 0, 1]), await faceToward(b, [0, -1, 0])]]]), app.doc.guides.length - 1);
  });
  // Text placement: letters made, moved — found again natively and by kernel.ts
  {
    const src = { text: "Hi 8", font: "", height: 10, align: "left", letterSpacing: 0, lineSpacing: 1, frame: { origin: [1, 2, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } } as any;
    if (!K.textFontReady()) await K.loadTextFont();
    const letters = K.makeTextFaces(src.frame, src.frame.origin, src.text, src).map((f: any) => K.rotateShape(K.translateShape(f, [5, -3, 7]), 40, [0, 0, 0], [1, 1, 0]));
    const want = K.textPlacement(src, letters as never);
    const t0 = performance.now();
    const got = isNative() ? await app.textPlacementOf(src, await (await import("./mainNativeOps")).nativizedAll(letters as never)) : null;
    times.text_placement = Math.round(performance.now() - t0);
    const f6 = (p: any) => p && JSON.stringify({ o: p.frame.origin.map(r6), z: p.frame.z.map(r6), s: r6(p.scale), push: p.push, flip: p.flip });
    log(`text placement: ${f6(want)}${isNative() ? ` native ${f6(got)} same ${f6(got) === f6(want)}` : ""}`);
  }
  // Edit in sketch (a face object and a path), Sketch on a solid's face: opened, then closed
  const sketchOpen = async (name: string, start: () => unknown) => {
    const t0 = performance.now();
    await start();
    for (let k = 0; k < 500 && app.tool?.name !== "Sketch"; k++) await sleep(10);
    times[name] = Math.round(performance.now() - t0);
    log(`${name}: ${app.tool?.name === "Sketch" ? `open, taken ${JSON.stringify(app.tool.taken ?? [])}` : "NOT OPEN"}`);
    app.endSketch();
  };
  const circ = await make(() => app.finish(makeCircleFace(Z, [200, 0, 0], 6), "Circle", "face"));
  const line = await path([{ kind: "line", a: [190, 10, 0], b: [210, 12, 0] }]);
  await sketchOpen("edit_in_sketch", () => (select([["body", circ, 0], ["body", line, 0]]), app.startSketch()));
  await sketchOpen("sketch_on_face", async () => (select([["face", box2, await faceToward(byName(box2), [1, 0, 0])]]), app.startSketch()));
  const views = stats.views;
  const rep = report(app);
  log(JSON.stringify({ mode, times, ops: opStats, replicadViews: views }));
  rep.forEach((b: unknown, i: number) => log(`SWEEP bodies ${i} ${JSON.stringify(b)}`));
  await app.saveTo(`${out.slice(5)}-${mode}.yddd`);
  log("done");
}

/**
 * "copybench": the opened file's biggest solid — Array copy ×4 along X, Circular copy ×6 round Z (each Apply timed till
 * drawn), one copy of the row pushed / pulled (linked copies: the rest follow), the row cut across (copies cut like
 * their source) — natively and in WASM.
 */
async function copyBench(app: any): Promise<void> {
  for (let k = 0; k < 400 && !app.doc.bodies.length; k++) await sleep(50);
  await sleep(2000);
  for (let k = 0; k < 200 && !app.bgKernel.ready && app.bgKernel.started; k++) await sleep(50);
  const mode = isNative() ? "native" : "wasm";
  const { nativeView } = await import("./mainNative");
  const faces = (b: any) => nativeView(b.shape)?.info.counts.faces ?? (b.kind === "solid" ? b.shape.faces.length : 0);
  const big = [...app.doc.bodies].filter((b: any) => b.kind === "solid").sort((a: any, b: any) => faces(b) - faces(a))[0];
  const times: Record<string, number> = {};
  const setField = (key: string, v: number) => {
    const i = app.op.inputs.find((x: any) => x.dataset.key === key);
    if (i.type === "checkbox") i.checked = !!v;
    else i.value = String(v);
    i.dispatchEvent(new Event("input", { bubbles: true }));
    i.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const drawn = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  const op = async (name: string, ids: number[], start: () => void, set: Record<string, number>) => {
    app.setMode("body");
    app.setSelection(ids.map((id) => ({ kind: "body", body: id, id: 0 })));
    const t0 = performance.now();
    start();
    for (let k = 0; k < 1000 && !app.op; k++) await sleep(5);
    if (!app.op) return void (times[name] = -1);
    const opened = performance.now() - t0;
    for (const [k, x] of Object.entries(set)) setField(k, x);
    await sleep(100);
    const v = app.doc.version, t1 = performance.now();
    await app.applyOpWhenReady();
    for (let k = 0; k < 6000 && app.doc.version === v; k++) await sleep(5);
    await app.whenIdle();
    await app.linking;
    await drawn();
    times[name] = Math.round(performance.now() - t1);
    times[`${name}_open`] = Math.round(opened);
    app.endInteractions?.();
  };
  await op("array4", [big.id], () => app.run("edit.array", false), { n: 4, gap: 5, total: 0, dir: 0 });
  const row = app.doc.get(big.id).group;
  const members = app.doc.bodies.filter((b: any) => b.group === row).map((b: any) => b.id);
  {
    // (a level guide along X through the middle of the row's first solid: the plane every copy is cut by alike)
    const g0 = app.doc.get(big.id).shape;
    const [lo, hi] = isNative() ? await (await import("./mainNativeOps")).boundsAsync(g0) : g0.boundingBox.bounds;
    const z = (lo[2] + hi[2]) / 2, y = (lo[1] + hi[1]) / 2;
    app.doc.setGuides([...app.doc.guides, { a: [lo[0] - 10, y, z], b: [hi[0] + 10, y, z], n: [0, 0, 1] }], "Add guide");
    {
      // (the guide's plane over the row: kernel.ts's against the doc kernel's)
      const K = await import("./kernel"), gd = app.doc.guides.at(-1), shapes = members.map((id: number) => replicadCopy(app.doc.get(id).shape));
      const ta = performance.now();
      K.guidePlaneNormal(shapes as never, gd.a, gd.b, [0, 0, -1], gd.n);
      times.guide_kernel_ts = Math.round(performance.now() - ta);
      if (isNative()) {
        const tb = performance.now();
        await (await import("./mainNativeHoles")).guideNormal(members.map((id: number) => app.doc.get(id).shape), gd.a, gd.b, [0, 0, -1], gd.n);
        times.guide_native = Math.round(performance.now() - tb);
      }
    }
    const t0 = performance.now(), v = app.doc.version;
    app.opCut(members, app.doc.guides.length - 1);
    for (let k = 0; k < 12000 && app.doc.version === v; k++) await sleep(5);
    times.cut_row_committed = Math.round(performance.now() - t0);
    await app.whenIdle();
    await drawn();
    times.cut_row = Math.round(performance.now() - t0);
  }
  await op("circular6", [big.id], () => app.run("edit.circular", false), { n: 6, angle: 360, axis: 2, turn: 1 });
  const { copyStats } = await import("./mainNativeArray");
  log(`COPYBENCH ${JSON.stringify({ mode, copyCallMs: Math.round(copyStats.callMs), body: big.name, faces: faces(big), bodies: app.doc.bodies.length, times, ops: opStats, views: stats.views, viewMs: Math.round(stats.viewMs) })}`);
  log("done");
}

// ---------------------------------------------------------------- bg (batch 5)

async function bgJobs(app: any, out: string): Promise<void> {
  let where = "";
  try {
    await bgSession(app, out, (w) => (where = w));
  } catch (e: any) {
    throw new Error(`${where}: ${e?.message ?? e}`);
  }
}

async function bgSession(app: any, out: string, at_: (where: string) => void): Promise<void> {
  for (let k = 0; k < 200 && !app.bgKernel.ready && app.bgKernel.started; k++) await sleep(50);
  const mode = isNative() ? "native" : "wasm";
  log(`bg start (${mode})`);
  const K = await import("./kernel");
  const mb = await import("./mainNativeBg");
  const ma = await import("./mainNativeArray");
  const { nativeView, nshape, bodyWant } = await import("./mainNative");
  const kc = await import("./kernelClient");
  const times: Record<string, number> = {}, checks: Record<string, unknown> = {};
  const byName = (n: string) => app.doc.bodies.find((b: any) => b.name === n);
  const ofGroup = (g: string) => app.doc.bodies.filter((b: any) => b.group === g);
  const settle = async (v: number, max = 3000) => {
    for (let k = 0; k < max && app.doc.version === v; k++) await sleep(5);
    await app.whenIdle();
  };
  const step = async (name: string, f: () => unknown, max = 3000) => {
    const v = app.doc.version, t0 = performance.now();
    at_(name);
    await f();
    await settle(v, max);
    times[name] = Math.round(performance.now() - t0);
    if (app.doc.version === v) log(`step ${name}: no change ${app.op ? `(panel: ${app.opPanel?.querySelector(".op-error")?.textContent})` : ""}`);
  };
  const make = async (f: () => unknown): Promise<any> => {
    const v = app.doc.version;
    await f();
    await settle(v);
    return app.doc.bodies.at(-1);
  };
  const setField = (key: string, v: number) => {
    const i = app.op.inputs.find((x: any) => x.dataset.key === key);
    if (!i) throw new Error(`no field ${key}`);
    if (i.type === "checkbox") i.checked = !!v;
    else i.value = String(v);
    i.dispatchEvent(new Event("input", { bubbles: true }));
    i.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const select = (ids: number[], kind = "body", faces: number[] = []) => {
    app.setMode(kind);
    app.setSelection(ids.map((id, i) => ({ kind, body: id, id: faces[i] ?? 0 })));
  };
  const op = async (name: string, ids: number[], start: () => void, set: Record<string, number>) => {
    select(ids);
    await step(name, async () => {
      start();
      for (let k = 0; k < 500 && !app.op; k++) await sleep(10);
      if (!app.op) throw new Error(`${name}: the panel didn't open`);
      for (const [k, x] of Object.entries(set)) setField(k, x);
      await sleep(150);
      await app.applyOpWhenReady();
    });
    app.endInteractions?.();
  };
  const at = (z: number): Frame => ({ ...Z, origin: [0, 0, z] });

  // Punch: a circle on each of 6 boxes' tops — 6 hosts: heavy (the background kernel's job before)
  const boxes: any[] = [], circles: any[] = [];
  for (let i = 0; i < 6; i++) {
    boxes.push(await make(() => app.finish(makeBox(Z, [i * 30, 0, 10], 20, 20, 20), "Box", "solid")));
    circles.push(await make(() => app.finish(makeCircleFace(at(30), [i * 30 + 3, 2, 30], 3 + i * 0.5), "Circle", "face")));
  }
  select(circles.map((c) => c.id));
  await step("punch_heavy", () => app.opPunch());
  // Scale unevenly: a cylinder (curved: the background kernel's "scale" job before)
  const cyl = await make(() => app.finish(makeCylinder(Z, [0, 60, 0], 5, 12), "Cylinder", "solid"));
  await op("scale_uneven", [cyl.id], () => app.opScale(), { x: 150, y: 100, z: 80 });
  // STEP import (a file kernel.ts writes)
  const step1 = new Uint8Array(await K.exportStep([{ shape: makeBox(Z, [0, -60, 10], 10, 10, 10), name: "a" }, { shape: makeSphereAt([30, -60, 10], 5), name: "b" }, { shape: makeCone(Z, [60, -60, 0], 5, 2, 8), name: "c" }]));
  await step("import_step", () => app.importStepData(step1, "Imported"));
  // Sketch (K) on a curved face: a cylinder's wall
  at_("sketch_curved");
  const wall = await make(() => app.finish(makeCylinder(Z, [-40, 60, 0], 6, 10), "Cylinder", "solid"));
  const wallFace = await faceOfType(wall, "CYLINDRE");
  {
    select([wall.id], "face", [wallFace]);
    const t0 = performance.now();
    app.startSketch();
    for (let k = 0; k < 500 && app.tool?.name !== "Sketch"; k++) await sleep(10);
    times.sketch_curved = Math.round(performance.now() - t0);
    checks.sketch_curved = app.tool?.name === "Sketch" ? "open" : "NOT OPEN";
    app.endSketch();
  }
  // Pushed text pushed again: drag frames (the instant preview natively), then Apply
  at_("text_repush");
  {
    const src = { text: "Ab1", font: "", height: 10, align: "left", letterSpacing: 0, lineSpacing: 1.2, frame: { origin: [0, 120, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } } as any;
    if (!isNative() && !K.textFontReady()) await K.loadTextFont();
    const { textLettersNative } = await import("./mainNativeEdit");
    const letters = (isNative() ? await textLettersNative(src, 2.5, false) : K.textLetters(src, 2.5, false)) as Shape[];
    const v = app.doc.version;
    const bodies = letters.map((l, i) => ({ ...app.doc.makeBody(l, `Letter ${i + 1}`), text: src, group: "Text Ab1" }));
    app.doc.commit([...app.doc.bodies, ...bodies], "Text");
    await settle(v);
    select(ofGroup("Text Ab1").map((b: any) => b.id));
    const v2 = app.doc.version, t0 = performance.now();
    await app.pushTextAgain();
    for (let k = 0; k < 500 && !app.op; k++) await sleep(10);
    times.text_repush_open = Math.round(performance.now() - t0);
    if (app.op) {
      checks.text_repush_drag = await dragBench(app, "d", [0.4, 0.8, 1.2, 1.6, 2.0, 1.5, 1.0], setField);
      setField("d", 1);
      await sleep(150);
      const t1 = performance.now();
      await app.applyOpWhenReady();
      await settle(v2);
      times.text_repush_apply = Math.round(performance.now() - t1);
    } else log("text re-push: the panel didn't open");
    app.endInteractions?.();
  }
  // Copies: their full facts moved from the source's (kernel=native) — checked against the doc kernel's own
  at_("copies");
  const src1 = await make(() => app.finish(makePolygonPrism(Z, [0, 160, 0], 4, 6, 0, 8), "Polygon", "solid"));
  if (isNative()) await kc.info(nativeView(src1.shape)!.root);
  await op("array4", [src1.id], () => app.run("edit.array", false), { n: 4, gap: 5, total: 0, dir: 0 });
  const src2 = await make(() => app.finish(makeCylinder(Z, [40, 200, 0], 3, 12), "Cylinder", "solid"));
  if (isNative()) await kc.info(nativeView(src2.shape)!.root);
  await op("circular4", [src2.id], () => app.run("edit.circular", false), { n: 4, angle: 360, axis: 2, turn: 1 });
  if (isNative()) {
    const copies = [...ofGroup(byName(src1.name).group), ...ofGroup(byName(src2.name).group)].filter((b: any) => b.id !== src1.id && b.id !== src2.id);
    let full = 0, worst = 0;
    for (const c of copies) {
      const v = nativeView(c.shape)!;
      if (v.full) full++;
      const [bb, mp] = await Promise.all([kc.call<[V3, V3]>("bounds", [v.root]), kc.call<{ volume: number; area: number }>("massProps", [v.root])]);
      const box = v.info.bbox!;
      for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(bb[0][k] - box[0][k]), Math.abs(bb[1][k] - box[1][k]));
      worst = Math.max(worst, Math.abs(mp.volume - v.info.volume!) / mp.volume, Math.abs(mp.area - v.info.area!) / mp.area);
    }
    checks.copies = { n: copies.length, fullAtOnce: full, fullMoved: ma.copyStats.fullMoved, worstDiff: worst };
  }
  // A heavy solid (a bolt's thread): its display mesh from the doc kernel (a background job before)
  at_("heavy_mesh");
  {
    const o = { size: K.METRIC_SIZES[2], length: 16, thread: 12, clearance: 0.2 };
    const t0 = performance.now();
    const bolt = isNative() ? await nshape(await kc.call("boltSolid", [o.size.name, o.length, o.thread, o.clearance, [100, 100, 0]], bodyWant(0))) : K.boltSolid(o, [100, 100, 0]);
    await make(() => app.finish(bolt, "Bolt", "solid"));
    for (let k = 0; k < 6000 && app.viewport.standIns.length; k++) await sleep(10);
    times.heavy_mesh = Math.round(performance.now() - t0);
    checks.heavy_mesh = { standIns: app.viewport.standIns.length, ...(isNative() ? { doc: { ...mb.heavyMeshStats } } : {}) };
    // (moved, then turned: its display mesh moved with it — no stand-in, no heavy mesh made again)
    const n0 = mb.heavyMeshStats.n, b = app.doc.bodies.at(-1);
    select([b.id]);
    app.startTransform("translate");
    for (let k = 0; k < 200 && !app.viewport.transforming; k++) await sleep(10);
    const gizmo = app.viewport.transforming;
    let standIns = 0;
    const watch = setInterval(() => (standIns = Math.max(standIns, app.viewport.standIns.length)), 5);
    await step("heavy_move", () => app.applyTransform({ type: "translate", vector: [0, 20, 0] }));
    await step("heavy_turn", () => app.applyTransform({ type: "rotate", angleDeg: 30, center: [100, 120, 0], axis: [0, 0, 1] }));
    await sleep(1500);
    clearInterval(watch);
    app.endInteractions();
    checks.heavy_move = { standIns, gizmo, ...(isNative() ? { heavyMeshes: mb.heavyMeshStats.n - n0 } : {}) };
    // (another bolt moved and duplicated at once, its real mesh still being made: theirs is its, moved — one heavy mesh)
    const n1 = mb.heavyMeshStats.n;
    const bolt2 = isNative() ? await nshape(await kc.call("boltSolid", [o.size.name, o.length, o.thread, o.clearance, [140, 100, 0]], bodyWant(0))) : K.boltSolid(o, [140, 100, 0]);
    const b2 = await make(() => app.finish(bolt2, "Bolt", "solid"));
    select([b2.id]);
    app.startTransform("translate");
    for (let k = 0; k < 200 && !app.viewport.transforming; k++) await sleep(10);
    await step("heavy_move_early", () => app.applyTransform({ type: "translate", vector: [0, 30, 0] }));
    app.endInteractions();
    await step("heavy_dup_early", () => app.run("edit.duplicate", false));
    app.endInteractions();
    for (let k = 0; k < 6000 && app.viewport.standIns.length; k++) await sleep(10);
    checks.heavy_early = { standIns: app.viewport.standIns.length, ...(isNative() ? { heavyMeshes: mb.heavyMeshStats.n - n1 } : {}) };
  }
  const views = stats.views;
  // (the touching plane natively against kernel.ts's on the replicad view — after counting views)
  if (isNative()) {
    const wb = byName(wall.name);
    const got = await mb.tangentFrame(wb.shape, wallFace, [-34, 60, 5]);
    const rs = replicadCopy(wb.shape), place = placeOf(wb.shape, "face", wallFace);
    const want = K.tangentFaceFrame(rs, place >= 0 ? rs.faces[place].hashCode : wallFace, [-34, 60, 5]);
    const f6 = (t: any) => t && JSON.stringify({ o: t.frame.origin.map(r6), x: t.frame.x.map(r6), z: t.frame.z.map(r6), at: t.at.map(r6) });
    checks.tangent = { native: f6(got), same: f6(got) === f6(want) };
  }
  const rep = report(app);
  const path = `${out.slice(2)}-${mode}.yddd`;
  await app.saveTo(path);
  await app.openFrom(path);
  await sleep(300);
  const reopened = report(app);
  log(JSON.stringify({ mode, times, checks, ops: opStats, replicadViews: views, reopenSame: JSON.stringify(rep) === JSON.stringify(reopened) }));
  rep.forEach((b: unknown, i: number) => log(`BG bodies ${i} ${JSON.stringify(b)}`));
  log("done");
}


/**
 * Mode `extend`: the open file's first path lengthened through Scale (S) — its "Extend end" field, as the orange end
 * grip sets it — and its length before / after (the user found it not working in the Tauri build).
 */
async function extendPathCheck(app: any): Promise<void> {
  for (let k = 0; k < 300 && !app.doc.bodies.length; k++) await sleep(100);
  await sleep(1500);
  const path = app.doc.bodies.find((b: any) => b.kind === "path");
  if (!path) return log("extend: no path in the file");
  const len = (b: any) => r6((b.shape.edges as any[]).reduce((n: number, e: any) => n + e.length, 0));
  log(`extend: "${path.name}" ${len(path)} mm, ${path.shape.edges.length} edges`);
  app.setMode("body");
  app.setSelection([{ kind: "body", body: path.id, id: 0 }]);
  app.opScale();
  for (let k = 0; k < 300 && !app.op; k++) await sleep(10);
  if (!app.op) return log("extend: FAIL the Scale panel didn't open");
  const keys = app.op.inputs.map((i: any) => i.dataset.key);
  log(`extend: panel fields ${keys.join(",")}; grips ${(app.op.drags ?? app.op.def?.drags ?? []).length ?? "?"}`);
  const e1 = app.op.inputs.find((i: any) => i.dataset.key === "e1");
  if (!e1) return log("extend: FAIL no Extend end field");
  e1.value = "10";
  e1.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(500);
  try {
    await app.applyOpWhenReady();
  } catch (e) {
    return log(`extend: FAIL apply: ${(e as Error)?.message ?? e}`);
  }
  await sleep(500);
  const after = app.doc.bodies.find((b: any) => b.id === path.id) ?? app.doc.bodies.find((b: any) => b.name === path.name);
  log(`extend: after ${after ? len(after) : "?"} mm (want +10), undo label "${app.doc.undoLabel ?? ""}"`);
  log("extend: done");
}


/**
 * Mode `shell<place>`: the open file's first solid shelled through the Shell panel (thickness 5) with the face at that
 * place (default 8) opened — what the app does over time (busy, op panel, selection, toasts) — a user saw it go on and on.
 */
async function shellCheck(app: any, place: number): Promise<void> {
  for (let k = 0; k < 300 && !app.doc.bodies.length; k++) await sleep(100);
  await sleep(2000);
  const b = app.doc.bodies.find((x: any) => x.kind === "solid");
  if (!b) return log("shell: no solid");
  const { idAt } = await import("./mainNative");
  const fid = idAt(b.shape, "face", place);
  app.setMode("face");
  app.setSelection([{ kind: "face", body: b.id, id: fid }]);
  const toasts: string[] = [];
  const orig = app.toast.bind(app);
  app.toast = (m: string, k?: string) => (toasts.push(`${k ?? "info"}: ${m}`), orig(m, k));
  const t0 = performance.now();
  const at = () => `${Math.round(performance.now() - t0)} ms`;
  app.opShell();
  for (let k = 0; k < 300 && !app.op; k++) await sleep(10);
  if (!app.op) return log(`shell: no panel (${toasts.join(" | ")})`);
  const t = app.op.inputs.find((i: any) => i.dataset.key === "t");
  t.value = "5";
  t.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(500);
  log(`shell: panel open, applying at ${at()}`);
  let settled = false;
  void app.applyOpWhenReady().then(() => (settled = true), (e: any) => ((settled = true), log(`shell: apply threw ${e?.message ?? e} at ${at()}`)));
  for (let s = 0; s < 120; s++) {
    await sleep(1000);
    if (s % 5 === 4 || settled) log(`shell: ${at()} busy ${!!app.busyNow} op ${app.op ? app.op.def?.title ?? "open" : "none"} sel ${app.selection.length} ${app.mode} toasts ${toasts.length}`);
    if (settled && !app.busyNow) break;
  }
  log(`shell: toasts: ${toasts.join(" | ") || "none"}`);
  log("shell: done");
}


/** Mode `picture`: the first picture selected (as a click would), then Push/Pull — what opens, and whether Move started. */
async function pictureCheck(app: any): Promise<void> {
  for (let k = 0; k < 300 && !app.doc.bodies.length; k++) await sleep(100);
  await sleep(2000);
  const p = app.doc.bodies.find((b: any) => b.picture);
  if (!p) return log("picture: none in the file");
  const toasts: string[] = [];
  const orig = app.toast.bind(app);
  app.toast = (m: string, k?: string) => (toasts.push(`${k ?? "info"}: ${m}`), orig(m, k));
  log(`picture: "${p.name}" kind ${p.kind} native ${!!(p.shape as any)?.__nshape || typeof (p.shape as any)?.faces} xf before ${app.xf ? app.xf.mode : "none"}`);
  app.setMode("body");
  app.setSelection([{ kind: "body", body: p.id, id: 0 }]);
  await sleep(300);
  log(`picture: selected — xf ${app.xf ? app.xf.mode : "none"} (want translate: pictures bring up the move gizmo), op ${app.op ? "open" : "none"}`);
  // (back to a solid: the gizmo a picture brought up goes)
  const solid = app.doc.bodies.find((b: any) => b.kind === "solid");
  if (solid) {
    app.setSelection([{ kind: "body", body: solid.id, id: 0 }]);
    await sleep(200);
    log(`picture: a solid selected after — xf ${app.xf ? app.xf.mode : "none"} (want none)`);
    app.setSelection([{ kind: "body", body: p.id, id: 0 }]);
    await sleep(200);
  }
  app.opPushPull();
  for (let k = 0; k < 200 && !app.op; k++) await sleep(10);
  await sleep(500);
  log(`picture: after Push/Pull (want refused) — op ${app.op ? (app.op.def?.title ?? "open") : "none"}, toasts ${toasts.join(" | ") || "none"}`);
  log("picture: done");
}

// ---------------------------------------------------------------- paths (agent PM)

/** A path body's facts, read with replicad from its BREP text (both kernel settings alike): edges, length, ends, box. */
async function pathFacts(b: any): Promise<unknown> {
  const K = await import("./kernel");
  const w = replicadCopy(b.shape) as any;
  const r = (x: number) => Math.round(x * 1e6) / 1e6;
  const p3 = (p: any) => (Array.isArray(p) ? p : p.toTuple()).map(r);
  const [lo, hi] = w.boundingBox.bounds;
  return {
    name: b.name, kind: b.kind, native: isNShape(b.shape),
    edges: w.edges.length, types: w.edges.map((e: any) => e.geomType).join(","),
    length: r(w.edges.reduce((n: number, e: any) => n + e.length, 0)),
    ends: K.pathEnds(w).map((e: any) => p3(e.point)),
    box: [...lo, ...hi].map(r),
  };
}

/** Every body: a path's facts, else report()'s. */
async function pathReport(app: any): Promise<unknown[]> {
  const solids = report(app);
  return Promise.all(app.doc.bodies.map(async (b: any, i: number) => (b.kind === "path" ? pathFacts(b) : solids[i])));
}

async function pathsOpen(app: any): Promise<void> {
  for (let k = 0; k < 300 && !app.doc.bodies.length; k++) await sleep(100);
  await sleep(2000);
  const mode = isNative() ? "native" : "wasm";
  const views0 = stats.views;
  // (what the app reads of them on the way: drawn, snapped to, picked — the viewport's snap points of each)
  for (const b of app.doc.bodies.filter((b: any) => b.kind === "path")) {
    const v = app.viewport.views.get(b.id);
    if (v) app.viewport.snapsOf(v);
  }
  const rep = (await pathReport(app)).filter((x: any) => x.kind === "path");
  log(`PATHSOPEN ${JSON.stringify({ mode, paths: rep.length, native: rep.filter((x: any) => x.native).length, replicadViews: stats.views - views0 })}`);
  rep.forEach((x: any, i: number) => log(`PATHSOPEN path ${i} ${JSON.stringify({ ...x, native: undefined })}`));
  log("done");
}

async function paths(app: any, out: string): Promise<void> {
  for (let k = 0; k < 200 && !app.bgKernel.ready && app.bgKernel.started; k++) await sleep(50);
  const mode = isNative() ? "native" : "wasm";
  log(`paths start (${mode})`);
  // (toasts logged: refusals show there)
  const toast = app.toast.bind(app);
  app.toast = (m: string, k?: string) => (log(`toast${k ? ` (${k})` : ""}: ${m}`), toast(m, k));
  const K = await import("./kernel");
  const THREE = await import("three");
  const times: Record<string, number> = {};
  const viewsAt: Record<string, number> = {};
  const byName = (n: string) => app.doc.bodies.find((b: any) => b.name === n);
  const last = () => app.doc.bodies.at(-1);
  const settle = async (v: number) => {
    for (let k = 0; k < 3000 && app.doc.version === v; k++) await sleep(5);
    await app.whenIdle();
  };
  const setField = (key: string, v: number) => {
    const i = app.op.inputs.find((x: any) => x.dataset.key === key);
    if (!i) throw new Error(`no field ${key}`);
    if (i.type === "checkbox") i.checked = !!v;
    else i.value = String(v);
    i.dispatchEvent(new Event("input", { bubbles: true }));
    i.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const select = (items: [string, string, number][]) => {
    app.setMode(items.some(([k]) => k === "edge") ? "edge" : items.some(([k]) => k === "face") ? "face" : "body");
    app.setSelection(items.map(([kind, n, id]) => ({ kind, body: byName(n).id, id })));
  };
  /** Timed till the model changed; `set`: the panel's fields, then Apply. */
  const step = async (name: string, start: () => unknown, set?: Record<string, number>) => {
    const v = app.doc.version, t0 = performance.now(), v0 = stats.views;
    await start();
    if (set) {
      for (let k = 0; k < 1000 && !app.op; k++) await sleep(10);
      if (!app.op) throw new Error(`${name}: the panel didn't open`);
      for (const [k, x] of Object.entries(set)) setField(k, x);
      await sleep(150);
      await app.applyOpWhenReady();
    }
    await settle(v);
    times[name] = Math.round(performance.now() - t0);
    viewsAt[name] = stats.views - v0;
    if (app.doc.version === v) log(`step ${name}: no change ${app.op ? `(panel: ${app.opPanel?.querySelector(".op-error")?.textContent})` : ""}`);
    app.endInteractions?.();
  };
  const made = async (name: string, f: () => unknown): Promise<string> => (await step(name, f), last().name);
  const sketchDone = async (name: string, opens: any[][]) => {
    await step(name, async () => {
      app.setSelection([]);
      app.startSketch();
      for (let k = 0; k < 500 && app.tool?.name !== "Sketch"; k++) await sleep(10);
      app.tool.load([], opens);
      app.tool.finish();
    });
  };
  const S7 = Math.SQRT1_2 * 10;
  // Made: Sketch Done (a line, a bend), a tool's finish, Edge → Path (a box's top edges, a path's two lines)
  await sketchDone("sketch_done", [[{ kind: "line", a: [0, 0, 0], b: [20, 5, 0] }], [{ kind: "line", a: [0, 30, 0], b: [0, 50, 0] }, { kind: "arc", a: [0, 50, 0], m: [10 - S7, 50 + S7, 0], b: [10, 60, 0] }]]);
  const bend = last().name;
  const zig = await made("finish", () => app.finish(K.sketchPath([{ kind: "line", a: [40, 0, 0], b: [50, 0, 0] }, { kind: "line", a: [50, 0, 0], b: [50, 10, 2] }, { kind: "line", a: [50, 10, 2], b: [60, 10, 2] }]) as never, "Path", "path"));
  const box = await made("box", () => app.finish(makeBox(Z, [0, -40, 5], 10, 20, 10), "Box", "solid"));
  {
    const v = await viewOf(byName(box));
    const top = v.edges.filter((e: any) => Math.abs(e.startPoint.z - 15) < 1e-6 && Math.abs(e.endPoint.z - 15) < 1e-6).slice(0, 3).map((e: any) => e.hashCode);
    await step("edge_path_box", () => (select(top.map((id: number) => ["edge", box, id] as [string, string, number])), app.duplicate()));
  }
  {
    const z = byName(zig);
    await step("edge_path_path", () => (app.setMode("edge"), app.setSelection(z.shape.edges.slice(0, 2).map((e: any) => ({ kind: "edge", body: z.id, id: e.hashCode }))), app.duplicate()));
  }
  // Edited: Move, Rotate, Duplicate, Mirror, Scale, Extend end, Array copy, Array along a path
  select([["body", zig, 0]]);
  app.startTransform("translate");
  await step("move", () => app.applyTransform({ type: "translate", vector: [3, 1, 0] }));
  app.startTransform("rotate");
  await step("rotate", () => app.applyTransform({ type: "rotate", angleDeg: 30, center: [50, 5, 1], axis: [1, 0, 0] }));
  app.endInteractions();
  select([["body", zig, 0]]);
  await step("duplicate", () => app.duplicate());
  app.endInteractions();
  select([["body", bend, 0]]);
  app.mirrorCopy();
  await step("mirror", async () => {
    for (let k = 0; k < 200 && !app.op; k++) await sleep(10);
    setField("dir", 2);
    await sleep(200);
    await app.applyOpWhenReady();
  });
  const line = app.doc.bodies.find((b: any) => b.kind === "path" && b.shape.edges.length === 1)?.name;
  select([["body", line, 0]]);
  await step("scale", () => app.opScale(), { s: 150 });
  select([["body", line, 0]]);
  await step("extend", () => app.opScale(), { e1: 10, e0: -2 });
  select([["body", zig, 0]]);
  await step("array", () => app.run("edit.array", false), { n: 3, gap: 5, total: 0, dir: 1 });
  const ball = await made("sphere", () => app.finish(makeSphereAt([0, 30, 0], 2), "Sphere", "solid"));
  await step("array_along", () => (select([["body", ball, 0], ["body", bend, 0]]), app.arrayCopy()), { n: 4, fill: 1, gap: 10, turn: 1 });
  // Used: Sweep, Loft face, Scrape, Cut by a straight path
  const rect = await made("rect", () => app.finish(makeRectFace({ origin: [0, 30, 0], x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] }, [0, 30, 0], 6, 3), "Rectangle", "face"));
  await step("sweep", () => (select([["body", rect, 0], ["body", bend, 0]]), app.run("op.sweep", false)), { round: 1 });
  const p1 = await made("p1", () => app.finish(K.sketchPath([{ kind: "line", a: [0, 100, 0], b: [20, 100, 0] }]) as never, "Path", "path"));
  const p2 = await made("p2", () => app.finish(K.sketchPath([{ kind: "arc", a: [0, 110, 5], m: [10, 112, 5], b: [20, 110, 5] }]) as never, "Path", "path"));
  await step("loft_face", () => (select([["body", p1, 0], ["body", p2, 0]]), app.run("op.loft", false)), {});
  const box3 = await made("box3", () => app.finish(makeBox(Z, [0, -80, 10], 20, 20, 20), "Box", "solid"));
  const blade = await made("blade", () => app.finish(K.sketchPath([{ kind: "arc", a: [-15, -95, 25], m: [0, -95, 18], b: [15, -95, 25] }]) as never, "Path", "path"));
  const route = await made("route", () => app.finish(K.sketchPath([{ kind: "line", a: [0, -95, 18], b: [0, -65, 18] }]) as never, "Path", "path"));
  void box3;
  await step("scrape", () => (select([["body", blade, 0], ["body", route, 0]]), app.run("op.scrape", false)), { big: 0 });
  const box4 = await made("box4", () => app.finish(makeBox(Z, [80, 0, 10], 20, 20, 20), "Box", "solid"));
  const cutter = await made("cutter", () => app.finish(K.sketchPath([{ kind: "line", a: [83, -20, 30], b: [83, 20, 30] }]) as never, "Path", "path"));
  await step("cut_by_path", () => app.opCut([byName(box4).id], { path: byName(cutter).id }));
  // Fit to paths (two circles, one above the paths: left as it was), then a path moved: the circle follows (followFits)
  const fa = await made("fit_a", () => app.finish(K.sketchPath([{ kind: "line", a: [300, 0, 0], b: [300, 0, 12] }, { kind: "line", a: [300, 0, 12], b: [298, 1, 30] }]) as never, "Path", "path"));
  const fb = await made("fit_b", () => app.finish(K.sketchPath([{ kind: "line", a: [308, 0, 0], b: [310, 0, 15] }, { kind: "arc", a: [310, 0, 15], m: [311, 0, 22], b: [310, 0, 30] }]) as never, "Path", "path"));
  const c1 = await made("circle1", () => app.finish(makeCircleFace(Z, [305, 0, 5], 2), "Circle", "face"));
  const c2 = await made("circle2", () => app.finish(makeCircleFace(Z, [304, 0, 50], 3), "Circle", "face"));
  await step("fit", () => (select([["body", c1, 0], ["body", c2, 0], ["body", fa, 0], ["body", fb, 0]]), app.run("op.fitPaths", false)));
  select([["body", fb, 0]]);
  app.startTransform("translate");
  await step("fit_follow", async () => (await app.applyTransform({ type: "translate", vector: [2, 0, 1] }), await app.doc.whenRelinked()));
  app.endInteractions();
  // Duplicate / Ctrl+C of a closed loop of a box's top edges, of its top and a side face (as face objects)
  const box5 = await made("box5", () => app.finish(makeBox(Z, [300, -40, 5], 10, 20, 10), "Box", "solid"));
  {
    const v = await viewOf(byName(box5));
    const top = v.edges.filter((e: any) => Math.abs(e.startPoint.z - 15) < 1e-6 && Math.abs(e.endPoint.z - 15) < 1e-6).map((e: any) => e.hashCode);
    const faces = [await faceToward(byName(box5), [0, 0, 1]), await faceToward(byName(box5), [1, 0, 0])];
    const parts = async (name: string) => {
      const ps = await app.partCopies();
      log(`PARTS ${name} ${JSON.stringify(ps.map((p: any) => ({ kind: p.kind, area: r6(measureArea(replicadCopy(p.shape) as never)) })))}`);
    };
    select(top.map((id: number) => ["edge", box5, id] as [string, string, number]));
    await parts("loop");
    await step("duplicate_loop", () => app.duplicate());
    app.endInteractions();
    select(faces.map((id: number) => ["face", box5, id] as [string, string, number]));
    await parts("faces");
    await step("duplicate_faces", () => app.duplicate());
    app.endInteractions();
  }
  // Edit in sketch of a path: opened and Done (the path given back, its name kept)
  await step("edit_in_sketch", async () => {
    select([["body", zig, 0]]);
    app.startSketch();
    for (let k = 0; k < 500 && app.tool?.name !== "Sketch"; k++) await sleep(10);
    if (app.tool?.name !== "Sketch") throw new Error("edit in sketch: not open");
    app.tool.finish();
  });
  // Read: snapping to a path's ends (the draw tools' frame), the viewport's snap points of every path
  const v0 = stats.views;
  const snaps: unknown[] = [];
  for (const b of app.doc.bodies.filter((b: any) => b.kind === "path")) {
    const f: any = await pathFacts(b);
    const e = f.ends[0];
    const dir = e ? app.pathEndAt(new THREE.Vector3(...e)) : null;
    const v = app.viewport.views.get(b.id);
    snaps.push({ name: b.name, endDir: dir ? dir.toArray().map(r6) : null, snaps: v ? app.viewport.snapsOf(v).kinds.length : -1 });
  }
  viewsAt.read = stats.views - v0;
  // Deleted, undo / redo
  select([["body", route, 0]]);
  await step("delete", () => app.run("edit.delete", false));
  await step("undo", () => app.doc.undo());
  await step("redo", () => app.doc.redo());
  await step("undo2", () => app.doc.undo());
  const views = stats.views;
  const before = await pathReport(app);
  const path = `${out.slice(5) || "/tmp/pm/paths"}-${mode}.yddd`;
  await app.saveTo(path);
  await app.openFrom(path);
  await sleep(1000);
  const reopened = await pathReport(app);
  log(JSON.stringify({ mode, times, viewsAt, replicadViews: views, ops: opStats, same: JSON.stringify(before.map((b: any) => ({ ...b, native: undefined }))) === JSON.stringify(reopened.map((b: any) => ({ ...b, native: undefined }))) }));
  log(`PATHS snaps ${JSON.stringify(snaps)}`);
  before.forEach((b: unknown, i: number) => log(`PATHS bodies ${i} ${JSON.stringify(b)}`));
  log(`PATHS reopened native ${reopened.filter((b: any) => b.kind === "path" && b.native).length} of ${reopened.filter((b: any) => b.kind === "path").length}`);
  log("done");
}

/**
 * `undo<file>`: kernel=native without WASM OpenCascade — the file opened, every undo step taken back one by one (each
 * step's bodies drawn: the history's are read by the doc kernel without meshes, made when shown), then redone; a
 * line per step (bodies, stand-ins left, ms till drawn) and whether WASM OpenCascade was loaded on the way (UNDO).
 */
async function undoAll(app: any, file: string): Promise<void> {
  const { wasmReady } = await import("./kernel");
  await app.openFrom(file);
  for (let k = 0; k < 600 && app.viewport.standIns.length; k++) await sleep(50);
  const drawn = async () => {
    const t0 = performance.now();
    await app.whenIdle?.();
    for (let k = 0; k < 1200 && app.viewport.standIns.length; k++) await sleep(25);
    return Math.round(performance.now() - t0);
  };
  const steps = app.doc.undoStack.length;
  log(`UNDO opened ${file}: ${app.doc.bodies.length} bodies, ${steps} undo steps, wasm ${wasmReady()}`);
  let n = 0;
  while (app.doc.canUndo) {
    const label = app.doc.undoLabel ?? "";
    app.doc.undo();
    const ms = await drawn();
    const tris = [...app.viewport.views.values()].reduce((a: number, v: any) => a + ((v.mesh.geometry.index?.count ?? 0) / 3), 0);
    log(`UNDO step ${++n} ${label}: ${app.doc.bodies.length} bodies, ${app.viewport.standIns.length} stand-ins, ${tris} triangles, ${ms} ms`);
    if (n > 200) break;
  }
  while (app.doc.canRedo) {
    app.doc.redo();
    await drawn();
  }
  log(`UNDO done: ${n} steps back and redone, ${app.doc.bodies.length} bodies, wasm ${wasmReady()}, replicad views ${stats.views}`);
  log("done");
}

/**
 * `arrayhover<file>`: kernel=native without WASM OpenCascade — the file's first solid selected, Array copy opened,
 * its hover asked over the solid's edges (their middles on screen) and again once their boxes came (the edgeBounds
 * row: main.ts spanAt made a replicad copy of the body on every hover before); a line per edge read (the HUD) and
 * whether WASM OpenCascade was loaded / a replicad copy made (ARRAYHOVER).
 */
async function arrayHover(app: any, file: string): Promise<void> {
  const THREE = await import("three");
  const { wasmReady } = await import("./kernel");
  const { nativeView } = await import("./mainNative");
  await app.openFrom(file);
  for (let k = 0; k < 600 && app.viewport.standIns.length; k++) await sleep(50);
  const b = app.doc.bodies.find((x: any) => x.kind === "solid");
  if (!b) throw new Error("no solid");
  app.setMode("body");
  app.setSelection([{ kind: "body", body: b.id, id: 0 }]);
  app.run("edit.array", false);
  for (let k = 0; k < 200 && !app.op; k++) await sleep(10);
  if (!app.op) throw new Error("Array copy didn't open");
  await sleep(300);
  const v = nativeView(b.shape)!;
  await (await import("./kernelClient")).info(v);
  const rect = app.viewport.canvas.getBoundingClientRect();
  const screen = (p: number[]) => {
    const q = new THREE.Vector3(...p).project(app.viewport.camera);
    return { clientX: rect.left + ((q.x + 1) / 2) * rect.width, clientY: rect.top + ((1 - q.y) / 2) * rect.height } as PointerEvent;
  };
  const v0 = stats.views;
  let read = 0;
  for (const [i, e] of (v.info.edges as any[]).entries()) {
    if (!e.mid || read >= 12) continue;
    const ev = screen(e.mid);
    app.op.spec.hover(ev);
    await sleep(120);
    app.op.spec.hover(ev);
    const hud = app.hudEl.hidden ? "" : app.hudEl.textContent;
    if (hud) log(`ARRAYHOVER edge ${i} (${e.type}): ${hud}`), read++;
  }
  log(`ARRAYHOVER done: ${read} edges read, replicad copies ${stats.views - v0}, wasm ${wasmReady()}`);
  app.endInteractions?.();
  log("done");
}

/**
 * `clicks<file>`: kernel=native without WASM OpenCascade — main.ts click() at a solid's faces' centres and edges'
 * middles on screen: Face mode (a face; again on its edges: selectedEdgeHit; a smooth surface's face: wholeSolidOf),
 * Edge mode double clicks (edgeChain), Solid mode second clicks (drill down), Face mode on outline edges
 * (outlineFaceAt) — what got selected, how many replicad copies were made and whether WASM OpenCascade was loaded (CLICKS).
 */
async function clicks(app: any, file: string): Promise<void> {
  const THREE = await import("three");
  const { wasmReady } = await import("./kernel");
  const { nativeView } = await import("./mainNative");
  await app.openFrom(file);
  for (let k = 0; k < 600 && app.viewport.standIns.length; k++) await sleep(50);
  await sleep(1500); // (full facts asked on open: here by now for small solids)
  const rect = app.viewport.canvas.getBoundingClientRect();
  const at = (p: number[], t: number) => {
    const q = new THREE.Vector3(...p).project(app.viewport.camera);
    return { clientX: rect.left + ((q.x + 1) / 2) * rect.width, clientY: rect.top + ((1 - q.y) / 2) * rect.height, timeStamp: t, shiftKey: false, ctrlKey: false, altKey: false, button: 0 } as unknown as PointerEvent;
  };
  const v0 = stats.views;
  const got: Record<string, number> = {};
  const note = (k: string) => (got[k] = (got[k] ?? 0) + 1);
  let t = 1000;
  for (const b of app.doc.bodies.filter((x: any) => x.kind === "solid").slice(0, 6)) {
    const v = nativeView(b.shape);
    if (!v) continue;
    await (await import("./kernelClient")).info(v);
    const faces = (v.info.faces as any[]).flatMap((f, i) => (f.center ? [[i, f.center]] : [])).slice(0, 6);
    const edges = (v.info.edges as any[]).flatMap((e, i) => (e.mid ? [[i, e.mid]] : [])).slice(0, 6);
    app.setMode("face");
    for (const [, c] of faces) {
      app.setSelection([]);
      app.click(at(c, (t += 1000)));
      if (app.selection.length) note(`face mode: ${app.selection[0].kind}`);
      // (again near its edges: selectedEdgeHit)
      for (const [, m] of edges.slice(0, 2)) app.click(at(m, (t += 1000)));
    }
    app.setMode("face");
    for (const [, m] of edges) {
      app.setSelection([]);
      app.click(at(m, (t += 1000)));
      if (app.selection.length) note(`face mode on an edge: ${app.selection[0].kind}`);
    }
    app.setMode("edge");
    for (const [, m] of edges) {
      app.setSelection([]);
      app.click(at(m, (t += 1000)));
      app.click(at(m, (t += 100)));
      await sleep(150);
      if (app.selection.length) note(`edge double click: ${app.selection.length > 1 ? "chain" : "one edge"}`);
    }
    app.setMode("body");
    for (const [, c] of faces.slice(0, 2)) {
      app.setSelection([]);
      app.click(at(c, (t += 1000)));
      app.click(at(c, (t += 1000)));
      if (app.selection.length) note(`solid second click: ${app.selection[0].kind}`);
    }
  }
  log(`CLICKS ${JSON.stringify(got)}`);
  log(`CLICKS done: replicad copies ${stats.views - v0}, wasm ${wasmReady()}`);
  log("done");
}

/**
 * `curveface`: kernel=native without WASM OpenCascade — a cylinder and a flat face made natively (the primitive rows),
 * Curve face on the face, the cylinder's side picked, the preview worked out (the curveFacesOnto row), Applied: the
 * curved solid made, how many replicad copies were made and whether WASM OpenCascade was loaded (CURVEFACE).
 */
async function curveFace(app: any): Promise<void> {
  const THREE = await import("three");
  const { wasmReady } = await import("./kernel");
  const { nativePrimitive } = await import("./toolsNative");
  const v0 = stats.views;
  const XY = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
  const cup = await nativePrimitive("makeCylinder", [XY, [0, 0, 0], 20, 40]);
  const logo = await nativePrimitive("makeRectFace", [{ origin: [0, -40, 20], x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] }, [0, -40, 20], 12, 6]);
  if (!cup || !logo) throw new Error("no native primitives");
  app.finish(cup, "Cup", "solid");
  const cupId = app.doc.bodies.at(-1).id;
  app.finish(logo, "Logo", "face");
  const logoId = app.doc.bodies.at(-1).id;
  await sleep(300);
  app.setMode("body");
  app.setSelection([{ kind: "body", body: logoId, id: 0 }]);
  const n0 = app.doc.bodies.length;
  app.run("op.curveFace", false);
  for (let k = 0; k < 200 && !app.op; k++) await sleep(10);
  if (!app.op) throw new Error("Curve face didn't open");
  // (the cylinder's side facing the logo: y = −20 at mid height)
  app.viewport.frameAll?.();
  await sleep(200);
  const rect = app.viewport.canvas.getBoundingClientRect();
  const q = new THREE.Vector3(0, -20, 20).project(app.viewport.camera);
  app.op.spec.pick({ clientX: rect.left + ((q.x + 1) / 2) * rect.width, clientY: rect.top + ((1 - q.y) / 2) * rect.height } as PointerEvent);
  for (let k = 0; k < 300 && !app.op?.result; k++) await sleep(20);
  const err = app.opPanel?.querySelector(".op-error")?.textContent;
  log(`CURVEFACE preview: ${app.op?.result ? `${app.op.result.ghost.size} piece(s)` : `none (${err})`} on ${app.doc.get(cupId)?.name}`);
  await app.applyOpWhenReady();
  for (let k = 0; k < 300 && app.doc.bodies.length === n0; k++) await sleep(20);
  const made = app.doc.bodies.filter((b: any) => b.name.startsWith("Curved"));
  const { nativeView } = await import("./mainNative");
  log(`CURVEFACE applied: ${made.length} curved solid(s) ${made.map((b: any) => `${b.name} native=${!!nativeView(b.shape)} faces=${nativeView(b.shape)?.info.counts.faces}`).join(", ")}; logo kept: ${!!app.doc.get(logoId)}`);
  log(`CURVEFACE done: replicad copies ${stats.views - v0}, wasm ${wasmReady()}`);
  log("done");
}

/**
 * `gmove<file>`: kernel=native without WASM OpenCascade — Move (G) on the file's first solid: slideEdgeAt over its
 * edges (the hover / click that turns the gizmo to a slanted or round edge: asked twice, a B-spline edge's
 * straightness comes from the doc kernel), a click on them; Move / Rotate from a point started (their marks:
 * the faceMarks row) — what came, how many replicad copies were made and whether WASM OpenCascade loaded (GMOVE).
 */
async function gMove(app: any, file: string): Promise<void> {
  const THREE = await import("three");
  const { wasmReady } = await import("./kernel");
  const { nativeView } = await import("./mainNative");
  await app.openFrom(file);
  for (let k = 0; k < 600 && app.viewport.standIns.length; k++) await sleep(50);
  const b = app.doc.bodies.find((x: any) => x.kind === "solid");
  if (!b) throw new Error("no solid");
  const v = nativeView(b.shape)!;
  await (await import("./kernelClient")).info(v);
  const rect = app.viewport.canvas.getBoundingClientRect();
  const at = (p: number[], t = 0) => {
    const q = new THREE.Vector3(...p).project(app.viewport.camera);
    return { clientX: rect.left + ((q.x + 1) / 2) * rect.width, clientY: rect.top + ((1 - q.y) / 2) * rect.height, timeStamp: t, shiftKey: false, ctrlKey: false, button: 0 } as unknown as PointerEvent;
  };
  const v0 = stats.views;
  app.setMode("body");
  app.setSelection([{ kind: "body", body: b.id, id: 0 }]);
  app.startTransform("translate");
  const got: Record<string, number> = {};
  const note = (k: string) => (got[k] = (got[k] ?? 0) + 1);
  const edges = (v.info.edges as any[]).flatMap((e, i) => (e.mid ? [[i, e.mid, e.type]] : []));
  for (const [, m] of edges) app.slideEdgeAt(at(m));
  await sleep(400);
  for (const [, m, type] of edges) {
    const r = app.slideEdgeAt(at(m));
    note(`slide ${type}: ${r ? "turned" : "none"}`);
  }
  for (const [, m] of edges.slice(0, 8)) {
    app.startTransform("translate");
    app.click(at(m, performance.now()));
  }
  app.endInteractions?.();
  for (const [what, start] of [["move from point", "startPointMove"], ["rotate from point", "startPointRotate"]] as const) {
    app.setMode("body");
    app.setSelection([{ kind: "body", body: b.id, id: 0 }]);
    app[start]();
    for (let k = 0; k < 200 && !app.tool; k++) await sleep(10);
    note(`${what}: ${app.tool ? `${app.tool.extra?.length ?? "?"} face marks` : "didn't start"}`);
    app.endTool?.();
  }
  app.setMode("face");
  const face = (v.info.faces as any[]).findIndex((f) => f.type !== "PLANE");
  if (face >= 0) {
    app.setSelection([{ kind: "face", body: b.id, id: app.viewport ? (await import("./mainNative")).idAt(b.shape, "face", face) : face }]);
    app.startPointMove();
    for (let k = 0; k < 200 && !app.tool; k++) await sleep(10);
    note(`move from point on a curved face: ${app.tool ? `${app.tool.extra?.length ?? "?"} face marks` : "didn't start"}`);
    app.endTool?.();
  }
  log(`GMOVE ${JSON.stringify(got)}`);
  log(`GMOVE done: replicad copies ${stats.views - v0}, wasm ${wasmReady()}`);
  log("done");
}

/**
 * `uniontool<file>`: kernel=native without WASM OpenCascade — Union's pick tool on the file's first solid: hovered over
 * the other solids (touches: the doc kernel's answer — not-allowed for those apart), then clicked on one that touches
 * (apartOf, the join) — what the hover said, how many replicad copies were made and whether WASM OpenCascade loaded
 * (UNIONTOOL).
 */
async function unionTool(app: any, file: string): Promise<void> {
  const THREE = await import("three");
  const { wasmReady } = await import("./kernel");
  const { nativeView } = await import("./mainNative");
  await app.openFrom(file);
  for (let k = 0; k < 600 && app.viewport.standIns.length; k++) await sleep(50);
  const solids = app.doc.bodies.filter((x: any) => x.kind === "solid" && nativeView(x.shape));
  if (solids.length < 2) throw new Error("fewer than two solids");
  const rect = app.viewport.canvas.getBoundingClientRect();
  const v0 = stats.views, n0 = app.doc.bodies.length;
  app.pickBooleanTool("union", solids[0].id, "Union");
  if (!app.tool) throw new Error("no pick tool");
  const said: Record<string, number> = {};
  let target: any = null;
  for (const b of solids.slice(1, 25)) {
    const info = await (await import("./kernelClient")).info(nativeView(b.shape)!);
    const f = (info.faces as any[]).find((x) => x.center);
    if (!f) continue;
    const q = new THREE.Vector3(...f.center).project(app.viewport.camera);
    const e = { clientX: rect.left + ((q.x + 1) / 2) * rect.width, clientY: rect.top + ((1 - q.y) / 2) * rect.height, button: 0 } as unknown as PointerEvent;
    app.tool.move(e);
    await sleep(150);
    const cur = app.viewport.canvas.style.cursor;
    said[cur] = (said[cur] ?? 0) + 1;
    if (cur === "pointer" && !target) target = e;
  }
  log(`UNIONTOOL hover cursors ${JSON.stringify(said)}`);
  if (target) {
    app.tool.down(target);
    for (let k = 0; k < 300 && app.doc.bodies.length === n0; k++) await sleep(20);
    log(`UNIONTOOL joined: bodies ${n0} → ${app.doc.bodies.length}`);
  }
  app.endTool?.();
  log(`UNIONTOOL done: replicad copies ${stats.views - v0}, wasm ${wasmReady()}`);
  log("done");
}

/**
 * `ghostcolor<file>`: Push/Pull on the file's first coloured solid's flat face — the exact preview (viewport.ts
 * showGhost) drawn in the solid's own colour, as the instant drag preview is (it was drawn in the default colour:
 * the drag flickered between the two). GHOSTCOLOR: the solid's colour and the preview's.
 */
async function ghostColor(app: any, file: string): Promise<void> {
  const { nativeView } = await import("./mainNative");
  await app.openFrom(file);
  for (let k = 0; k < 600 && app.viewport.standIns.length; k++) await sleep(50);
  const b = app.doc.bodies.find((x: any) => x.kind === "solid" && x.look?.color && nativeView(x.shape));
  if (!b) throw new Error("no coloured solid");
  const v = nativeView(b.shape)!;
  const flat = (v.info.faces as any[]).findIndex((f) => f.type === "PLANE");
  const { idAt } = await import("./mainNative");
  app.setMode("face");
  app.setSelection([{ kind: "face", body: b.id, id: idAt(b.shape, "face", flat) }]);
  app.run("op.pushpull", false);
  for (let k = 0; k < 200 && !app.op; k++) await sleep(10);
  if (!app.op) throw new Error("Push/Pull didn't open");
  const d = app.op.inputs.find((i: any) => i.dataset.key === "d");
  d.value = "3";
  d.dispatchEvent(new Event("input", { bubbles: true }));
  for (let k = 0; k < 300 && !app.op?.result; k++) await sleep(20);
  await sleep(300);
  const hex = (m: any) => "#" + (Array.isArray(m) ? m[0] : m).color.getHexString();
  const own = app.viewport.views.get(b.id);
  const ghosts: string[] = [];
  app.viewport.ghostRoot.traverse((o: any) => o.isMesh && o.material && ghosts.push(hex(o.material)));
  log(`GHOSTCOLOR "${b.name}" look ${b.look.color}, drawn ${own ? hex(own.mesh.material) : "?"}, preview ${JSON.stringify(ghosts)}`);
  app.cancelOp?.();
  log("done");
}

/**
 * `fallbacks`: kernel=native without WASM OpenCascade — main.ts's last commands that went to WASM (2026-12-12), each on
 * native primitives through its own command: Thicken, Hull, Pull to a point (a face's centre dot), Round tip (a cone's),
 * Project, Move edge (preview, Apply), the Guide tool's edge sides, a side wall's double click. FALLBACKS: a line each
 * (bodies before → after, what it made), then replicad copies made and whether WASM OpenCascade loaded.
 */
async function fallbacks(app: any): Promise<void> {
  const { wasmReady } = await import("./kernel");
  const { nativePrimitive } = await import("./toolsNative");
  const { nativeView, idAt } = await import("./mainNative");
  const kc = await import("./kernelClient");
  const v0 = stats.views;
  const XY = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
  const add = async (fn: string, args: unknown[], name: string, kind: string) => {
    const s = await nativePrimitive(fn, args);
    if (!s) throw new Error(`no native ${fn}`);
    app.finish(s, name, kind);
    await sleep(100);
    return app.doc.bodies.at(-1);
  };
  const faceToward = async (b: any, z: number) => {
    const v = nativeView(b.shape)!;
    await kc.info(v);
    const p = (v.info.faces as any[]).findIndex((f) => f.type === "PLANE" && Math.abs((f.normal?.[2] ?? 0) - z) < 1e-6);
    return idAt(b.shape, "face", p);
  };
  const setField = (key: string, v: number) => {
    const i = app.op.inputs.find((x: any) => x.dataset.key === key);
    if (i.type === "checkbox") i.checked = !!v;
    else i.value = String(v);
    i.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const panel = async (what: string, open: () => unknown, set: Record<string, number> = {}) => {
    const n0 = app.doc.bodies.length, ver = app.doc.version;
    await open();
    for (let k = 0; k < 300 && !app.op; k++) await sleep(10);
    if (!app.op) return log(`FALLBACKS ${what}: the panel didn't open`);
    for (const [k, v] of Object.entries(set)) setField(k, v);
    for (let k = 0; k < 400 && !app.op?.result; k++) await sleep(20);
    const err = app.opPanel?.querySelector(".op-error")?.textContent;
    await app.applyOpWhenReady();
    for (let k = 0; k < 400 && app.doc.version === ver; k++) await sleep(20);
    const last = app.doc.bodies.at(-1);
    log(`FALLBACKS ${what}: bodies ${n0} → ${app.doc.bodies.length}${app.doc.version === ver ? ` — nothing changed (${err})` : ""}; last "${last?.name}" native=${!!nativeView(last?.shape)}`);
  };
  const box = await add("makeBox", [XY, [0, 0, 0], 20, 20, 10], "Box", "solid");
  // Thicken: the box's top face
  app.setMode("face");
  app.setSelection([{ kind: "face", body: box.id, id: await faceToward(box, 1) }]);
  await panel("thicken", () => app.run("op.thicken", false), { t: 2 });
  // Hull: two spheres
  const s1 = await add("makeSphereAt", [[50, 0, 0], 5], "Sphere", "solid"), s2 = await add("makeSphereAt", [[62, 0, 0], 1], "Sphere", "solid");
  app.setMode("body");
  app.setSelection([{ kind: "body", body: s1.id, id: 0 }, { kind: "body", body: s2.id, id: 0 }]);
  await panel("hull", () => app.run("op.hull", false));
  // Pull to a point: a box's top face's centre dot
  const b2 = await add("makeBox", [XY, [0, 40, 0], 10, 10, 10], "Box", "solid");
  app.setMode("face");
  app.setSelection([{ kind: "face", body: b2.id, id: await faceToward(b2, 1) }]);
  for (let k = 0; k < 200 && !app.dots.some((d: any) => d.face !== undefined); k++) await sleep(20);
  app.selDot = app.dots.findIndex((d: any) => d.face !== undefined);
  await panel("pull to a point", () => app.run("xf.move", false), { h: 5 });
  // Round tip: a cone's point
  const cone = await add("makeCone", [XY, [0, 80, 0], 6, 0, 10], "Cone", "solid");
  app.setMode("body");
  app.setSelection([{ kind: "body", body: cone.id, id: 0 }]);
  for (let k = 0; k < 200 && !app.dots.some((d: any) => d.tip); k++) await sleep(20);
  app.selDot = app.dots.findIndex((d: any) => d.tip);
  await panel("round tip", () => app.run("op.fillet", false), { r: 1 });
  // Project: a rectangle above a box
  const b3 = await add("makeBox", [XY, [0, 120, 0], 20, 20, 10], "Box", "solid");
  const rect = await add("makeRectFace", [XY, [0, 120, 15], 6, 4], "Rectangle", "face");
  app.setMode("body");
  app.setSelection([{ kind: "body", body: rect.id, id: 0 }, { kind: "body", body: b3.id, id: 0 }]);
  await panel("project", () => app.run("op.project", false), { height: 0.4 });
  // Move edge: one of a box's top edges, up 3
  const b4 = await add("makeBox", [XY, [60, 60, 0], 10, 10, 10], "Box", "solid");
  const v4 = nativeView(b4.shape)!;
  await kc.info(v4);
  const ep = (v4.info.edges as any[]).findIndex((e) => e.start && Math.abs(e.start[2] - 10) < 1e-9 && Math.abs(e.end[2] - 10) < 1e-9);
  app.setMode("edge");
  app.setSelection([{ kind: "edge", body: b4.id, id: idAt(b4.shape, "edge", ep) }]);
  app.run("xf.move", false);
  for (let k = 0; k < 200 && !app.xf?.edges; k++) await sleep(10);
  if (!app.xf?.edges) log("FALLBACKS move edge: didn't start");
  else {
    app.previewEdgeMove([0, 0, 3]);
    await sleep(500);
    const ver = app.doc.version, faces0 = v4.info.counts.faces;
    app.applyEdgeMove([0, 0, 3]);
    for (let k = 0; k < 300 && app.doc.version === ver; k++) await sleep(20);
    const nb = app.doc.get(b4.id), nv = nativeView(nb.shape);
    log(`FALLBACKS move edge: ${app.doc.version === ver ? "nothing changed" : `faces ${faces0} → ${nv?.info.counts.faces}, native=${!!nv}, selected ${app.selection.length} edge(s)`}`);
    app.endInteractions?.();
  }
  // Guide tool: a box edge's sides (asked, then known)
  const e0 = idAt(box.shape, "edge", 0);
  app.edgeSides(box.id, e0);
  await sleep(300);
  const sides = app.edgeSides(box.id, e0);
  log(`FALLBACKS edge sides: ${sides ? `${sides.faces.length} face(s)` : "none"}`);
  // Side wall: a pushed-up hexagon's side, double-clicked in Face mode
  const prism = await add("makePolygonPrism", [XY, [0, 160, 0], 6, 6, 0, 5], "Prism", "solid");
  const vp = nativeView(prism.shape)!;
  await kc.info(vp);
  const side = (vp.info.faces as any[]).findIndex((f) => f.type === "PLANE" && Math.abs(f.normal?.[2] ?? 1) < 1e-6);
  app.setMode("face");
  app.setSelection([{ kind: "face", body: prism.id, id: idAt(prism.shape, "face", side) }]);
  app.viewport.canvas.dispatchEvent(new MouseEvent("dblclick", { button: 0, bubbles: true }));
  for (let k = 0; k < 100 && app.selection.length < 2; k++) await sleep(20);
  log(`FALLBACKS side wall: ${app.selection.length} face(s) selected`);
  // Divide face: a box's top face split along a line across it (the tool's onDivide: main.ts divideFace)
  const b5 = await add("makeBox", [XY, [100, 100, 0], 20, 10, 10], "Box", "solid");
  const v5 = nativeView(b5.shape)!;
  await kc.info(v5);
  const topF = (v5.info.faces as any[]).find((f) => f.type === "PLANE" && f.normal?.[2] > 0.999);
  const tb = (v5.info.bbox ?? (await kc.info(v5, "full")).bbox)!;
  const zTop = topF?.center?.[2] ?? tb[1][2], xMid = (tb[0][0] + tb[1][0]) / 2;
  const f0 = v5.info.counts.faces;
  const ok = await app.divideFace(b5.id, [xMid, tb[0][1], zTop], [xMid, tb[1][1], zTop]);
  const nv5 = nativeView(app.doc.get(b5.id).shape);
  log(`FALLBACKS divide face: ${ok ? `faces ${f0} → ${nv5?.info.counts.faces}, native=${!!nv5}` : "refused"}`);
  // Cut: a rectangle face body cut by a guide across it (main.ts cutBodies' face part)
  const r6 = await add("makeRectFace", [XY, [200, 0, 0], 20, 10], "Rectangle", "face");
  app.doc.setGuides([...app.doc.guides, { a: [200, -20, 0], b: [200, 20, 0], n: [1, 0, 0] }], "Add guide");
  const n6 = app.doc.bodies.length;
  await app.cutBodies([r6.id], app.doc.guides.length - 1, null);
  const cut6 = app.doc.bodies.slice(n6 - 1).filter((b: any) => b.kind === "face");
  log(`FALLBACKS cut face: bodies ${n6} → ${app.doc.bodies.length}, native=${cut6.every((b: any) => !!nativeView(b.shape))}`);
  log(`FALLBACKS done: replicad copies ${stats.views - v0}, wasm ${wasmReady()}`);
  log("done");
}
