/**
 * The Macro menu: ready-made parts and box tools (Box from Face, Box Lid, Dividers, Battery case, Nut and bolt,
 * Random, Gridfinity bin / baseplate, Gear), each an op panel on the App.
 */
import {
  translateShape,
  boxFromFace,
  boxLid,
  boxDividers,
  batteryCase,
  gridfinityBin,
  gridfinitySizes,
  METRIC_SIZES,
  nutBoltParts,
  nutBoltPreview,
  nutBoltCoil,
  loadTextFont,
  textFontReady,
  errorMessage,
  type NutBolt,
  gridfinityBaseplate,
  gridfinityBaseplateSizes,
  gearFace,
  gearSizes,
  gearMate,
  type Gear,
  type GearPlace,
  type GridfinityBin,
  type GridfinityBaseplate,
  GRIDFINITY,
  type V3,
  type Solid,
  type Shape,
  type Geom,
  type Wire,
} from "./kernel";
import { randomCopies, randomCopiesAsync, type RandomCopy, type RandomCopyAsync } from "./randomCopies";
import { boxRim, boxRimAsync, boxRimKnown, boxRimsSoon, faceArg, faceSegmentsOf, faceSegmentsSoon, faceType, firstFace, gearPlaceOf, isFlatFace, makesNatively, nativeMade, nativeMadeAll, shapeArg } from "./macrosNative";
import { call, release } from "./kernelClient";
import { BODY, nshape, nshapeOf } from "./mainNative";
import * as kn from "./kernelApi.gen";
import type { ShapeRef } from "./shapeRef";
import { isBrep, withShape, type Body } from "./document";
import { type SelItem, type ShownDimension } from "./viewport";
import { JobCancelled, KernelWorker, solidFrom } from "./kernelWorker";
import { escapeHtml, fmt, isPro } from "./ui";
import { OpWaiting, type OpField, type OpOutcome, type OpSpec } from "./ops";
import { inGroupOf } from "./bodies";
import type { App } from "./main";

/** Macro → Battery case: the batteries everyone has (diameter × length, mm), and the Pro layout's more. */
const BATTERIES = [{ name: "AA", diameter: 14.5, length: 50.5 }, { name: "AAA", diameter: 10.5, length: 44.5 }, { name: "18650", diameter: 18.6, length: 65.2 }];
const PRO_BATTERIES = [{ name: "C", diameter: 26.2, length: 50 }, { name: "D", diameter: 34.2, length: 61.5 }];

/**
 * Macro → Box from Face: an open-top box round a flat face — the face is its inside (floor and inner outline);
 * walls grow out from it, the bottom down under it (a face object becomes the box; on a solid's face, a new
 * solid) — wall, bottom, inside depth, and optionally round vertical edges. The panel opens at once and
 * waits for the face if none is selected; a click on another flat face (or a face object's row) changes it.
 */
export function opBoxFromFace(app: App): void {
  openBoxFromFace(app, app.oneFaceTarget());
}

export function openBoxFromFace(app: App, target: { bodyId: number; faceId: number } | null): void {
  const tb = target && app.doc.get(target.bodyId);
  const body = tb && isBrep(tb) && faceType(tb.shape, target!.faceId) === "PLANE" ? tb : null;
  const faceId = body ? target!.faceId : 0;
  // What a click picks: a flat face (of a face object or a solid), or something it can't use
  type Target = { bodyId: number; faceId: number } | "bad" | null;
  const targetAt = (e: PointerEvent): Target => {
    const hit = app.viewport.pick(e.clientX, e.clientY, "face");
    const b = hit && app.doc.get(hit.body);
    if (!hit || !b) return null;
    return hit.kind === "face" && isBrep(b) && faceType(b.shape, hit.id) === "PLANE" ? { bodyId: b.id, faceId: hit.id } : "bad";
  };
  const targetOf = (id: number): Target => {
    const b = app.doc.get(id), f = b?.kind === "face" ? firstFace(b.shape) : undefined;
    return b && f?.geomType === "PLANE" ? { bodyId: b.id, faceId: f.hashCode } : "bad";
  };
  const take = (t: Target) => {
    if (!t) return;
    if (t === "bad") return app.toast("Box from Face: click a flat face — of a face object (Rectangle, Circle, a sketch...) or a solid", "error");
    spec.remember!(app.opValues().values); // (the panel opens again with them)
    openBoxFromFace(app, t);
  };
  const picked: SelItem[] = body ? [body.kind === "face" ? { kind: "body", body: body.id, id: 0 } : { kind: "face", body: body.id, id: faceId }] : [];
  const todo = "click a flat face: it's the box's inside (floor and inner outline)";
  const d = app.boxDefaults;
  const outcome = (solid: Solid): OpOutcome => {
    // A face object becomes the box; on a solid's face it's a new solid
    const replace = body!.kind === "face";
    return {
      ghost: new Map([[replace ? body!.id : -1, solid]]),
      commit: () => {
        const nb = inGroupOf(app.doc.makeBody(solid, "Box"), body!);
        app.doc.commit(replace ? app.doc.bodies.map((b) => (b.id === body!.id ? nb : b)) : [...app.doc.bodies, nb], "Box from Face");
        return { select: [nb.id], solidMode: true };
      },
    };
  };
  const spec: OpSpec = {
    title: "Box from Face",
    label: "Box from Face",
    note: `Face: ${body ? escapeHtml(body.kind === "face" ? body.name : `a face of ${body.name}`) : "—"}`,
    hint: `Box from Face: ${body ? "click another flat face to change it · Enter apply · " : `${todo} · `}Esc cancel`,
    fields: [
      { key: "wall", label: "Wall (mm)", value: d.wall, step: 0.5, min: 0 },
      { key: "bottom", label: "Bottom (mm)", value: d.bottom, step: 0.5, min: 0 },
      { key: "height", label: "Inside depth (mm)", value: d.height, step: 1, min: 0 },
      { key: "round", label: "Round vertical edges", value: d.round, type: "checkbox" },
      { key: "radius", label: "Inside radius (mm)", value: d.radius, step: 0.5, min: 0 },
    ],
    compute: ({ wall, bottom, height, round, radius }) => {
      if (!body) throw new OpWaiting(todo[0].toUpperCase() + todo.slice(1));
      return outcome(boxFromFace(body.shape, faceId, { wall, bottom, height, radius: round ? radius : 0 }));
    },
    // (in the background kernel: a scanned outline's box can take seconds)
    computeAsync: async ({ wall, bottom, height, round, radius }) => {
      if (!body) throw new OpWaiting(todo[0].toUpperCase() + todo.slice(1));
      // (kernel=native: in the doc kernel — a native body)
      if (makesNatively("boxFromFace")) return outcome((await nativeMade("boxFromFace", [await shapeArg(body.shape), faceArg(body.shape, faceId), { wall, bottom, height, radius: round ? radius : 0 }])) as Solid);
      return outcome(solidFrom(await app.bgKernel.run({ op: "boxFromFace", ...app.brepFor(body.shape, faceId), o: { wall, bottom, height, radius: round ? radius : 0 } })));
    },
    remember: ({ wall, bottom, height, round, radius }) => (app.boxDefaults = { wall, bottom, height, round, radius }),
    pick: (e) => take(targetAt(e)),
    pickBody: (id) => take(targetOf(id)),
    hover: (e) => {
      const t = targetAt(e);
      app.viewport.setHighlight(picked, t && t !== "bad" ? { kind: "face", body: t.bodyId, id: t.faceId } : null);
      app.viewport.canvas.style.cursor = t === "bad" ? "not-allowed" : t ? "pointer" : "crosshair";
    },
  };
  app.startOp(spec);
  app.viewport.setHighlight(picked, null);
}

/** The one selected solid (or a face of it), for Box Lid; null for anything else. */
export function selectedLidBox(app: App): number | null {
  const ids = [...new Set(app.selection.map((s) => s.body))];
  return ids.length === 1 && app.doc.get(ids[0])?.kind === "solid" ? ids[0] : null;
}

/**
 * Macro → Box Lid: a lid for an open-top box (Box from Face, Shell...), closed on it — `over` false: a plate on the
 * rim with a lip fitting in the opening; true: a cap, bigger, its skirt round the box's outside. The panel waits for
 * the box if none is selected; a click on another one changes it.
 */
export function openBoxLid(app: App, over: boolean, boxId: number | null): void {
  const tb = boxId === null ? undefined : app.doc.get(boxId);
  // (the selected solid's rim asked of the native kernel: opened on it once the answer has come — a few ms)
  if (tb?.kind === "solid" && !boxRimKnown(tb.shape as Solid)) return void boxRimAsync(tb.shape as Solid).then(() => app.doc.get(tb.id) === tb && openBoxLid(app, over, boxId));
  const box = tb?.kind === "solid" ? tb : null;
  boxRimsSoon(app.doc.bodies.flatMap((b) => (b.kind === "solid" ? [b.shape as Solid] : [])));
  const kind = over ? "Lid over the box" : "Lid with inside lip";
  // What a click picks: a solid with an open top, or something it can't use
  const targetOf = (id: number | null | undefined): number | "bad" | null => {
    if (id === null || id === undefined) return null;
    const b = app.doc.get(id);
    // (one not known yet natively: taken — opened on it once known, see the top)
    return b?.kind === "solid" && (boxRim(b.shape as Solid) || !boxRimKnown(b.shape as Solid)) ? b.id : "bad";
  };
  const take = (t: number | "bad" | null) => {
    if (t === null) return;
    if (t === "bad") return app.toast(`${kind}: click an open-top box — a solid with a flat rim round its opening (Box from Face, Shell...)`, "error");
    spec.remember!(app.opValues().values); // (the panel opens again with them)
    openBoxLid(app, over, t);
  };
  const at = (e: PointerEvent) => targetOf(app.viewport.pick(e.clientX, e.clientY, "body")?.body);
  const d = over ? app.lidDefaults.over : app.lidDefaults.in;
  const part = over ? "Skirt" : "Lip";
  const todo = "click the open-top box to make it for";
  const outcome = (lid: Solid): OpOutcome => ({
    ghost: new Map([[-1, lid]]),
    commit: () => {
      const nb = inGroupOf(app.doc.makeBody(lid, "Lid"), box!);
      app.doc.commit([...app.doc.bodies, nb], kind);
      return { select: [nb.id], solidMode: true };
    },
  });
  const spec: OpSpec = {
    title: over ? "Box Lid — over the box" : "Box Lid — inside lip",
    label: kind,
    note: `Box: ${box ? escapeHtml(box.name) : "—"}`,
    hint: `${kind}: ${box ? "click another box to change it · Enter apply · " : `${todo} · `}Esc cancel`,
    fields: [
      { key: "thickness", label: "Lid thickness (mm)", value: d.thickness, step: 0.5, min: 0 },
      { key: "depth", label: `${part} depth (mm${over ? "" : ", 0: none"})`, value: d.depth, step: 0.5, min: 0 },
      { key: "wall", label: `${part} wall (mm${over ? "" : ", 0: solid"})`, value: d.wall, step: 0.5, min: 0 },
      { key: "clearance", label: "Clearance (mm)", value: d.clearance, step: 0.1, min: 0 },
    ],
    compute: ({ thickness, depth, wall, clearance }) => {
      if (!box) throw new OpWaiting(todo[0].toUpperCase() + todo.slice(1));
      return outcome(boxLid(box.shape as Solid, { over, thickness, lipDepth: depth, lipWall: wall, clearance }));
    },
    // (in the background kernel)
    computeAsync: async ({ thickness, depth, wall, clearance }) => {
      if (!box) throw new OpWaiting(todo[0].toUpperCase() + todo.slice(1));
      if (makesNatively("boxLid")) return outcome((await nativeMade("boxLid", [await shapeArg(box.shape), { over, thickness, lipDepth: depth, lipWall: wall, clearance }])) as Solid);
      return outcome(solidFrom(await app.bgKernel.run({ op: "boxLid", brep: app.brepFor(box.shape).brep, o: { over, thickness, lipDepth: depth, lipWall: wall, clearance } })));
    },
    remember: ({ thickness, depth, wall, clearance }) => (app.lidDefaults[over ? "over" : "in"] = { thickness, depth, wall, clearance }),
    pick: (e) => take(at(e)),
    pickBody: (id) => take(targetOf(id)),
    hover: (e) => {
      const t = at(e);
      app.viewport.setHighlight(box ? [{ kind: "body", body: box.id, id: 0 }] : [], typeof t === "number" ? { kind: "body", body: t, id: 0 } : null);
      app.viewport.canvas.style.cursor = t === "bad" ? "not-allowed" : t !== null ? "pointer" : "crosshair";
    },
  };
  app.startOp(spec);
  app.viewport.setHighlight(box ? [{ kind: "body", body: box.id, id: 0 }] : [], null);
}

/**
 * Macro → Dividers: walls in an open-top box (Box from Face, Shell...) — a grid of equal compartments, columns along
 * its long side, rows across it; the walls from the floor up to a gap under the rim (room for a lid's lip), fused into
 * the box. The panel waits for the box if none is selected; a click on another one changes it.
 */
export function openDividers(app: App, boxId: number | null): void {
  const tb = boxId === null ? undefined : app.doc.get(boxId);
  // (as openBoxLid: the selected solid's native answer first)
  if (tb?.kind === "solid" && !boxRimKnown(tb.shape as Solid)) return void boxRimAsync(tb.shape as Solid).then(() => app.doc.get(tb.id) === tb && openDividers(app, boxId));
  const box = tb?.kind === "solid" && boxRim(tb.shape as Solid) ? tb : null;
  boxRimsSoon(app.doc.bodies.flatMap((b) => (b.kind === "solid" ? [b.shape as Solid] : [])));
  const targetOf = (id: number | null | undefined): number | "bad" | null => {
    if (id === null || id === undefined) return null;
    const b = app.doc.get(id);
    // (one not known yet natively: taken — opened on it once known, see the top)
    return b?.kind === "solid" && (boxRim(b.shape as Solid) || !boxRimKnown(b.shape as Solid)) ? b.id : "bad";
  };
  const take = (t: number | "bad" | null) => {
    if (t === null) return;
    if (t === "bad") return app.toast("Dividers: click an open-top box — a solid with a flat rim round its opening (Box from Face, Shell...)", "error");
    spec.remember!(app.opValues().values); // (the panel opens again with them)
    openDividers(app, t);
  };
  const at = (e: PointerEvent) => targetOf(app.viewport.pick(e.clientX, e.clientY, "body")?.body);
  const d = app.dividerDefaults;
  const todo = "click the open-top box to divide";
  const outcome = (solid: Solid): OpOutcome => ({
    ghost: new Map([[box!.id, solid]]),
    commit: () => {
      app.doc.commit(app.doc.bodies.map((b) => (b.id === box!.id ? withShape(b, solid) : b)), "Dividers");
      return { select: [box!.id], solidMode: true };
    },
  });
  const spec: OpSpec = {
    title: "Dividers",
    label: "Dividers",
    note: `Box: ${box ? escapeHtml(box.name) : "—"}`,
    hint: `Dividers: ${box ? "click another box to change it · Enter apply · " : `${todo} · `}Esc cancel`,
    fields: [
      { key: "columns", label: "Columns (along the long side)", value: d.columns, step: 1, min: 1 },
      { key: "rows", label: "Rows (across it)", value: d.rows, step: 1, min: 1 },
      { key: "wall", label: "Wall (mm)", value: d.wall, step: 0.2, min: 0 },
      { key: "topGap", label: "Below the rim (mm, room for a lid's lip)", value: d.topGap, step: 0.5, min: 0 },
    ],
    compute: ({ columns, rows, wall, topGap }) => {
      if (!box) throw new OpWaiting(todo[0].toUpperCase() + todo.slice(1));
      return outcome(boxDividers(box.shape as Solid, { columns, rows, wall, topGap }));
    },
    // (in the background kernel: many walls fused into the box can take seconds)
    computeAsync: async ({ columns, rows, wall, topGap }) => {
      if (!box) throw new OpWaiting(todo[0].toUpperCase() + todo.slice(1));
      if (makesNatively("boxDividers")) return outcome((await nativeMade("boxDividers", [await shapeArg(box.shape), { columns, rows, wall, topGap }])) as Solid);
      return outcome(solidFrom(await app.bgKernel.run({ op: "boxDividers", brep: app.brepFor(box.shape).brep, o: { columns, rows, wall, topGap } })));
    },
    remember: ({ columns, rows, wall, topGap }) => (app.dividerDefaults = { columns, rows, wall, topGap }),
    pick: (e) => take(at(e)),
    pickBody: (id) => take(targetOf(id)),
    hover: (e) => {
      const t = at(e);
      app.viewport.setHighlight(box ? [{ kind: "body", body: box.id, id: 0 }] : [], typeof t === "number" ? { kind: "body", body: t, id: 0 } : null);
      app.viewport.canvas.style.cursor = t === "bad" ? "not-allowed" : t !== null ? "pointer" : "crosshair";
    },
  };
  app.startOp(spec);
  app.viewport.setHighlight(box ? [{ kind: "body", body: box.id, id: 0 }] : [], null);
}

/**
 * Macro → Battery case: a block with a grid of holes the batteries stand in (AA, AAA, 18650), beside what's
 * there. The Pro layout has more: C and D cells, a custom size, the hole depth, clearance, wall and floor.
 */
export function openBatteryCase(app: App): void {
  const pro = isPro(), d = app.batteryDefaults;
  const types = pro ? [...BATTERIES, ...PRO_BATTERIES] : BATTERIES;
  const options = types.map((t) => `${t.name} (${fmt(t.diameter)} × ${fmt(t.length)} mm)`);
  if (pro) options.push("Custom (size below)");
  const fields: OpField[] = [
    { key: "battery", label: "Battery", type: "select", options, value: Math.min(d.battery, options.length - 1) },
    { key: "columns", label: "Columns", value: d.columns, step: 1, min: 1 },
    { key: "rows", label: "Rows", value: d.rows, step: 1, min: 1 },
  ];
  if (pro) {
    fields.push(
      { key: "depth", label: "Hole depth (% of the battery)", value: d.depth, step: 5, min: 1 },
      { key: "clearance", label: "Clearance (mm, added to the hole)", value: d.clearance, step: 0.1, min: 0 },
      { key: "wall", label: "Wall (mm)", value: d.wall, step: 0.2, min: 0.4 },
      { key: "floor", label: "Floor (mm)", value: d.floor, step: 0.2, min: 0.4 },
      { key: "diameter", label: "Custom diameter (mm)", value: d.diameter, step: 0.5, min: 1 },
      { key: "length", label: "Custom length (mm)", value: d.length, step: 1, min: 1 },
    );
  }
  // Beside the solids already there (the right of them), else at the origin.
  const right = app.rightOfBodies();
  const params = (v: Record<string, number>) => {
    const t = types[v.battery];
    return {
      diameter: t ? t.diameter : v.diameter, length: t ? t.length : v.length, columns: v.columns, rows: v.rows,
      depth: pro ? v.depth : d.depth, clearance: pro ? v.clearance : d.clearance, wall: pro ? v.wall : d.wall, floor: pro ? v.floor : d.floor,
    };
  };
  app.startOp({
    title: "Battery case",
    label: "Battery case",
    fields,
    compute: (v) => {
      const p = params(v);
      let solid = batteryCase(p);
      if (right > -Infinity) solid = translateShape(solid, [right + 10 - solid.boundingBox.bounds[0][0], 0, 0]);
      return outcome(v, solid);
    },
    // (kernel=native: in the doc kernel — a native body; beside the others: made, then moved by its box)
    computeAsync: makesNatively("batteryCase", "translateShape") ? async (v) => {
      const p = params(v);
      if (right === -Infinity) return outcome(v, (await nativeMade("batteryCase", [p, [0, 0, 0]])) as Solid);
      const at0 = await call<ShapeRef>("batteryCase", [p, [0, 0, 0]], { mesh: "none", info: null });
      try {
        const [lo] = await kn.bounds(at0);
        return outcome(v, (await nativeMade("translateShape", [at0, [right + 10 - lo[0], 0, 0]])) as Solid);
      } finally {
        release([at0]);
      }
    } : undefined,
    remember: (v) => (app.batteryDefaults = { ...d, ...v }),
  });
  function outcome(v: Record<string, number>, solid: Solid): OpOutcome {
    const p = params(v), t = types[v.battery];
    return {
      ghost: new Map([[-1, solid]]),
      commit: () => {
        const b = app.doc.makeBody(solid, `Battery case ${t ? t.name : `${fmt(p.diameter)} mm`}`);
        app.doc.commit([...app.doc.bodies, b], "Battery case");
        return { select: [b.id], solidMode: true };
      },
    };
  }
}

/**
 * Macro → Nut and bolt: an ISO metric coarse size (M5 to M24) as four solids side by side, in a group of their own —
 * the bolt (standing on its head; Thread length of its length threaded, the rest a plain shank), the nut, a thread
 * cutter (Subtract it from a part: a threaded hole a printed bolt screws into) and a nut trap (Subtract it: a hex
 * pocket a metal nut presses into, and the bolt's hole). Clearance makes the nut's thread, the cutter and the trap
 * that much bigger all round. The parts not wanted are deleted by hand. Made in the background kernel.
 */
export function openNutBolt(app: App): void {
  const d = app.nutBoltDefaults;
  const right = app.rightOfBodies();
  const params = (v: Record<string, number>): NutBolt => ({ size: METRIC_SIZES[Math.round(v.size)] ?? METRIC_SIZES[2], length: v.length, thread: v.thread, clearance: v.clearance });
  // Left to right, 5 mm apart (a big size: half its diameter), from beside what's there
  const places = (o: NutBolt): V3[] => {
    const corner = (2 * o.size.hex) / Math.sqrt(3) + 2 * o.clearance, gap = Math.max(5, o.size.d / 2);
    const widths = [corner, corner, o.size.d + 2 * o.clearance, corner, o.size.d];
    let x = right > -Infinity ? right + 10 : 0;
    return widths.map((w) => {
      const at: V3 = [x + w / 2, 0, 0];
      x += w + gap;
      return at;
    });
  };
  // The panel previews quick stand-ins (no thread: nutBoltPreview); Apply makes the real ones in the background
  // kernel behind the busy dialog — Stop: nothing added. A second kernel, started as the panel opens (it loads in ~1–2 s,
  // ready by Apply), makes the nut, thread cutter and trap while the first makes the bolt — the two big ones side by side
  // (M8: bolt 3.3 s, cutter 2.8 s, nut 0.7 s one after another 6.8 s → ~3.5 s); ended when the panel closes / Apply's done.
  let extra: KernelWorker | null = app.bgKernel.ready ? new KernelWorker(1) : null, applying = false;
  const endExtra = () => {
    extra?.dispose();
    extra = null;
  };
  const outcome = (o: NutBolt, solids: Shape[], coil: Shape = nutBoltCoil(o, places(o)[4]) as unknown as Shape): OpOutcome => ({
    ghost: new Map([...solids, coil].map((s, i) => [-1 - i, s])),
    commit: () => ((applying = true), { select: [], then: () => make(o) }),
  });
  const make = (o: NutBolt) =>
    app.runBusy(true, `Making the ${o.size.name} nut and bolt…`, async () => {
      let solids: Solid[];
      try {
        // (the thread cutter's size label, made here: not when the doc kernel makes the parts — it has its own fonts)
        if (!makesNatively("nutBoltParts") && !app.bgKernel.ready && !textFontReady()) await loadTextFont();
        const at = places(o);
        // (kernel=native: in the doc kernel — native bodies)
        if (makesNatively("nutBoltParts")) solids = (await nativeMadeAll("nutBoltParts", [o, at.slice(0, 4), null])) as Solid[];
        else if (app.bgKernel.ready && extra?.ready) {
          const [bolt, rest] = await Promise.all([app.bgKernel.run({ op: "nutbolt", o, at, parts: [0] }), extra.run({ op: "nutbolt", o, at, parts: [1, 2, 3] })]);
          solids = [...bolt.solids, ...rest.solids].map(solidFrom);
        } else solids = app.bgKernel.ready ? (await app.bgKernel.run({ op: "nutbolt", o, at })).solids.map(solidFrom) : nutBoltParts(o, at);
      } catch (err) {
        return app.toast(err instanceof JobCancelled ? "Nut and bolt stopped — nothing added" : errorMessage(err), err instanceof JobCancelled ? undefined : "error");
      } finally {
        endExtra();
      }
      const { name } = o.size, group = app.uniqueGroupName(`Nut and bolt ${name}`);
      const names = [`Bolt ${name}×${fmt(o.length)}`, `Nut ${name}`, `Thread cutter ${name}`, `Nut trap ${name}`];
      const made = solids.map((s, i) => ({ ...app.doc.makeBody(s, names[i]), group }) as Body);
      // (and a coil path for a spring: quick, made here — kernel=native: in the doc kernel, a native path body)
      const coil = makesNatively("nutBoltCoil") ? ((await nativeMade("nutBoltCoil", [o, places(o)[4]])) as unknown as Wire) : nutBoltCoil(o, places(o)[4]);
      made.push({ ...app.doc.makeBody(coil, `Coil ${name}`, "path"), group } as Body);
      app.doc.commit([...app.doc.bodies, ...made], `Nut and bolt ${name}`);
      app.setMode("body");
      app.setSelection(made.map((b) => ({ kind: "body", body: b.id, id: 0 })));
      app.toast(`"${group}" in the Bodies panel: bolt, nut, thread cutter, nut trap, coil path — delete the ones you don't need`);
    }, endExtra);
  app.startOp({
    title: "Nut and bolt",
    label: "Nut and bolt",
    note: `<span class="op-help">Bolt, nut, thread cutter, nut trap and a coil path — delete the ones you don't need. Subtract the thread cutter from a part for a threaded hole, the nut trap for a pocket a metal nut presses into. For a spring, sweep a circle along the coil (Scale it longer / wider; its end grips take turns off). The preview draws the thread as a line — Apply makes it, the size on the thread cutter's top</span>`,
    fields: [
      { key: "size", label: "Size (ISO metric coarse)", type: "select", options: METRIC_SIZES.map((m) => `${m.name} (pitch ${fmt(m.pitch)})`), value: Math.min(d.size, METRIC_SIZES.length - 1) },
      { key: "length", label: "Bolt length (mm, under the head)", value: d.length, step: 1, min: 1 },
      { key: "thread", label: "Thread length (mm, 0: none)", value: d.thread, step: 1, min: 0 },
      { key: "clearance", label: "Clearance (mm, nut / cutter / trap bigger all round)", value: d.clearance, step: 0.05, min: 0 },
    ],
    compute: (v) => {
      const o = params(v);
      return outcome(o, nutBoltPreview(o, places(o)));
    },
    // (kernel=native: the stand-ins and the coil from the doc kernel — drawn only, no BREP text)
    computeAsync: makesNatively("nutBoltPreview", "nutBoltCoil") ? async (v) => {
      const o = params(v), at = places(o), want = { mesh: "auto", info: "fast", brep: false } as const;
      const [parts, coil] = await Promise.all([call<ShapeRef[]>("nutBoltPreview", [o, at.slice(0, 4)], want), call<ShapeRef>("nutBoltCoil", [o, at[4]], want)]);
      return outcome(o, parts.map((r) => nshapeOf(r, null, null, false)), nshapeOf(coil, null, null, false));
    } : undefined,
    remember: (v) => (app.nutBoltDefaults = { ...d, ...v }),
    // (Cancel / another tool: the second kernel ended; Apply ends it when its parts are made)
    closed: () => {
      if (!applying) endExtra();
    },
  });
}

/**
 * Macro → Gridfinity bin: width × depth grid squares (42 mm), height in 7 mm units, compartments, the stacking lip,
 * magnet holes — beside what's there, its sizes measured on the preview. The Pro layout adds the wall.
 */
/**
 * Macro → Random: copies of the selected object (several: each copy one of them, at random) scattered on a flat face (clicked, or a flat face selected with
 * it) — Count, sizes between Smallest and Biggest %, each standing on the face (its Z along the face's normal):
 * on it, half in or sunk in; spun at random about the normal; kept on the face and, unless Allow overlap, apart.
 * Seed: the same one, the same spots. The copies: a new group, one undo step; the object itself stays as it is.
 */
export function openRandom(app: App): void {
  const bodies = app.selectedBodyIds().map((id) => app.doc.get(id)!).filter(Boolean);
  const sources = bodies.filter((b) => b.kind === "solid" || b.kind === "mesh");
  if (!sources.length) return app.toast("Random: select the object to copy first (a solid or an STL mesh), then Macro → Random", "error");
  // (the face's outline: natively for a twin, waited for — soon — before the face is taken)
  const faceOf = (body: number, id: number) => {
    const b = app.doc.get(body);
    return b && isBrep(b) ? faceSegmentsOf(b.shape, id) : null;
  };
  const soon = (t: { body: number; face: number }) => {
    const b = app.doc.get(t.body);
    return b && isBrep(b) ? faceSegmentsSoon(b.shape, t.face) : null;
  };
  const isFlat = (body: number, id: number) => {
    const b = app.doc.get(body);
    return !!b && isBrep(b) && isFlatFace(b.shape, id);
  };
  /** The face to scatter on: a flat face selected with it, else clicked. */
  let target: { body: number; face: number } | null = null;
  const flat = bodies.find((b) => b.kind === "face");
  const flatFace = flat && isBrep(flat) ? firstFace(flat.shape) : undefined;
  if (flat && flatFace) target = { body: flat.id, face: flatFace.hashCode };
  const faceAt = (e: PointerEvent) => {
    const p = app.viewport.pick(e.clientX, e.clientY, "face");
    return p && p.kind === "face" && isFlat(p.body, p.id) ? { body: p.body, face: p.id } : null;
  };
  const names = sources.map((source) => source.name.replace(/\s+\d+$/, ""));
  const d = app.randomDefaults;
  const ALIGN = ["On the face", "Half in", "Sunk in"]; // (its bottom / middle / top on the face)
  const native = makesNatively("edgePoints", "bounds", "scaleShape", "transformShape");
  const asked = ({ count, smallest, biggest, align, spin, overlap, seed }: Record<string, number>) => {
    const face = target && faceOf(target.body, target.face);
    if (!face) throw new OpWaiting("Click the flat face to scatter the copies on");
    if (!(count >= 1) || count !== Math.round(count)) throw new Error("Count must be a whole number, 1 or more");
    if (count > 500) throw new Error("At most 500 copies");
    if (!(smallest > 0) || !(biggest > 0)) throw new Error("Sizes must be more than 0 %");
    if (biggest < smallest) throw new Error("Biggest must be at least Smallest");
    return { face, o: { count, smallest: smallest / 100, biggest: biggest / 100, align, spin: !!spin, overlap: !!overlap, seed } };
  };
  const outcome = (copies: (RandomCopy & Partial<RandomCopyAsync>)[], { count, overlap }: Record<string, number>): OpOutcome => {
    if (!copies.length) throw new Error("None fit on that face — smaller sizes, or a bigger face");
    const commitWith = (shapes: Geom[]) => {
      const group = app.newGroupName("Random");
      const made = copies.map((c, i) => ({ ...app.doc.makeBody(shapes[i], names[c.pick], sources[c.pick].kind), group }) as Body);
      app.doc.commit([...app.doc.bodies, ...made], `Random ×${made.length}`);
      return { made, group };
    };
    return {
      ghost: new Map(),
      placed: copies.map((c) => ({ id: sources[c.pick].id, matrix: c.matrix })),
      warn: copies.length < count ? { text: `${copies.length} of ${count} fit — fewer, smaller, or Allow overlap`, action: overlap ? undefined : { label: "Allow overlap", set: { overlap: 1 } } } : undefined,
      commit: () => {
        const { made, group } = commitWith(copies.map((c) => c.build()));
        return { select: made.map((b) => b.id), solidMode: true, then: () => app.toast(`${made.length} copies of ${sources.map((b) => b.name).join(", ")} as "${group}" in the Bodies panel`) };
      },
      // (built in the doc kernel: native bodies)
      commitAsync: copies.every((c) => c.buildAsync) ? async () => {
        const { made } = commitWith(await Promise.all(copies.map((c) => c.buildAsync!())));
        return { select: made.map((b) => b.id), solidMode: true };
      } : undefined,
    };
  };
  const open = () => app.startOp({
    title: "Random",
    label: "Random",
    note: `Copies of <b>${sources.map((b) => escapeHtml(b.name)).join(", ")}</b>${sources.length > 1 ? " (each one of them, at random)" : ""} scattered on a flat face<span class="op-help"> — click one (a solid's or a flat face)</span>`,
    fields: [
      { key: "count", label: "Count", value: d.count, step: 1, min: 1 },
      { key: "smallest", label: "Smallest (%)", value: d.smallest, step: 10, min: 1 },
      { key: "biggest", label: "Biggest (%)", value: d.biggest, step: 10, min: 1 },
      { key: "align", label: "Align", type: "select", options: ALIGN, value: d.align },
      { key: "spin", label: "Random spin (about the face's normal)", type: "checkbox", value: d.spin },
      { key: "overlap", label: "Allow overlap", type: "checkbox", value: d.overlap },
      { key: "seed", label: "Seed (change it: a new layout)", value: d.seed, step: 1, min: 0 },
    ],
    hint: "Random: click the flat face to scatter on · Count, sizes, Align · Seed: a new layout · Enter or Apply · Esc cancel",
    pick: (e) => {
      const t = faceAt(e);
      if (!t) return app.toast("Random: click a flat face", "error");
      const take = () => {
        target = t;
        app.previewOp();
      };
      const wait = soon(t);
      if (wait) void wait.then(take);
      else take();
    },
    hover: (e) => {
      const t = faceAt(e);
      app.viewport.setHighlight(app.selection, t ? { kind: "face", body: t.body, id: t.face } : null);
      app.viewport.canvas.style.cursor = t ? "pointer" : "crosshair";
    },
    compute: (v) => {
      const { face, o } = asked(v);
      return outcome(randomCopies(sources, face, o), v);
    },
    // (kernel=native: the sources' boxes / footprints read in the doc kernel and the copies built there — native
    // bodies; randomCopies.ts randomCopiesAsync)
    computeAsync: native ? async (v) => {
      const { face, o } = asked(v);
      return outcome(await randomCopiesAsync(sources, face, o), v);
    } : undefined,
    remember: (v) => (app.randomDefaults = { ...d, ...v }),
  });
  // (a face selected with it, natively: its outline first)
  const wait = target ? soon(target) : null;
  if (wait) void wait.then(open);
  else open();
}

export function openGridfinityBin(app: App): void {
  const pro = isPro(), d = app.gridfinityDefaults, g = GRIDFINITY;
  const fields: OpField[] = [
    { key: "width", label: `Width (grid squares of ${g.grid} mm)`, value: d.width, step: 1, min: 1 },
    { key: "depth", label: `Depth (grid squares of ${g.grid} mm)`, value: d.depth, step: 1, min: 1 },
    { key: "height", label: `Height (units of ${g.unit} mm)`, value: d.height, step: 1, min: 2 },
    { key: "columns", label: "Compartments across", value: d.columns, step: 1, min: 1 },
    { key: "rows", label: "Compartments front to back", value: d.rows, step: 1, min: 1 },
    { key: "lip", label: "Stacking lip", type: "checkbox", value: d.lip },
    { key: "magnets", label: `Magnet holes (${g.magnet.d} × ${g.magnet.depth} mm, 4 per square)`, type: "checkbox", value: d.magnets },
  ];
  if (pro) fields.push({ key: "wall", label: "Wall (mm)", value: d.wall, step: 0.1, min: 0.4 });
  const squares = (n: number) => `${n} square${n === 1 ? "" : "s"}`;
  const params = (v: Record<string, number>) => ({
    width: Math.round(v.width), depth: Math.round(v.depth), height: Math.round(v.height), columns: Math.round(v.columns), rows: Math.round(v.rows),
    lip: !!v.lip, magnets: !!v.magnets, wall: pro ? v.wall : d.wall,
  });
  const right = app.rightOfBodies();
  const place = (p: GridfinityBin): V3 => [right > -Infinity ? right + 10 + gridfinitySizes(p).w / 2 : 0, 0, 0];
  const outcome = (p: GridfinityBin, at: V3, solid: Solid): OpOutcome => {
    // Measured on the preview: width along the front, depth down the right side, height (and the lip) up the
    // back right corner (clear of those two, and of the panel on the left), a compartment across the top
    const { w, d: dd, h, cellW, cellD } = gridfinitySizes(p);
    const x0 = at[0] - w / 2, x1 = at[0] + w / 2, y0 = -dd / 2, y1 = dd / 2, gap = 8;
    const dims: ShownDimension[] = [
      { a: [x0, y0, 0], b: [x1, y0, 0], o: [0, -gap, 0], text: `${squares(p.width)} · ${fmt(w)} mm` },
      { a: [x1, y0, 0], b: [x1, y1, 0], o: [gap, 0, 0], text: `${squares(p.depth)} · ${fmt(dd)} mm` },
      { a: [x1, y1, 0], b: [x1, y1, h], o: [gap * 0.7, gap * 0.7, 0], text: `${p.height} units · ${fmt(h)} mm` },
    ];
    if (p.lip) dims.push({ a: [x1, y1, h], b: [x1, y1, h + g.lip], o: [gap * 0.7, gap * 0.7, 0], text: `lip ${fmt(g.lip)}` });
    if (p.columns > 1 || p.rows > 1) {
      const cx = x0 + p.wall, cy = y1 - p.wall, top = p.lip ? h + g.lip : h;
      dims.push({ a: [cx, cy, top], b: [cx + cellW, cy, top], o: [0, 0, gap * 0.6], text: `compartment ${fmt(cellW)} × ${fmt(cellD)} mm` });
    }
    return {
      ghost: new Map([[-1, solid]]),
      dims,
      commit: () => {
        const b = app.doc.makeBody(solid, `Gridfinity bin ${p.width}×${p.depth}×${p.height}`);
        app.doc.commit([...app.doc.bodies, b], "Gridfinity bin");
        return { select: [b.id], solidMode: true };
      },
    };
  };
  app.startOp({
    title: "Gridfinity bin",
    label: "Gridfinity bin",
    note: `<span class="op-help">Fits Gridfinity baseplates; bins stack on the lip</span>`,
    fields,
    compute: (v) => {
      const p = params(v), at = place(p);
      return outcome(p, at, gridfinityBin(p, at));
    },
    // (in the background kernel: a big bin takes a second or more)
    computeAsync: async (v) => {
      const p = params(v), at = place(p);
      if (makesNatively("gridfinityBin")) return outcome(p, at, (await nativeMade("gridfinityBin", [p, at])) as Solid);
      return outcome(p, at, solidFrom(await app.bgKernel.run({ op: "gridfinity", bin: p, at })));
    },
    remember: (v) => (app.gridfinityDefaults = { ...d, ...v }),
  });
}

/**
 * Macro → Gridfinity baseplate: width × depth grid squares the bins drop into — or as many as fit a drawer, a border
 * filling the rest; magnet holes (a floor under the pockets). Beside what's there, measured on the preview.
 */
export function openGridfinityBaseplate(app: App): void {
  const d = app.baseplateDefaults, g = GRIDFINITY, BED = 256;
  const fields: OpField[] = [
    { key: "width", label: `Width (grid squares of ${g.grid} mm)`, value: d.width, step: 1, min: 1, off: (v) => v.drawerWidth > 0 },
    { key: "depth", label: `Depth (grid squares of ${g.grid} mm)`, value: d.depth, step: 1, min: 1, off: (v) => v.drawerDepth > 0 },
    { key: "drawerWidth", label: "Or fill a drawer: width (mm, 0 = off)", value: d.drawerWidth, step: 1, min: 0 },
    { key: "drawerDepth", label: "Fill a drawer: depth (mm, 0 = off)", value: d.drawerDepth, step: 1, min: 0 },
    { key: "magnets", label: `Magnet holes (${g.magnet.d} × ${g.magnet.depth} mm, 4 per square)`, type: "checkbox", value: d.magnets },
  ];
  const squares = (n: number) => `${n} square${n === 1 ? "" : "s"}`;
  const params = (v: Record<string, number>): GridfinityBaseplate => ({ width: Math.round(v.width), depth: Math.round(v.depth), drawerWidth: v.drawerWidth, drawerDepth: v.drawerDepth, magnets: !!v.magnets });
  const right = app.rightOfBodies();
  const place = (p: GridfinityBaseplate): V3 => [right > -Infinity ? right + 10 + gridfinityBaseplateSizes(p).w / 2 : 0, 0, 0];
  const outcome = (p: GridfinityBaseplate, at: V3, solid: Solid): OpOutcome => {
    // Measured: the outside along the front and down the right side (squares, and the drawer border if any), the
    // height up the back right corner
    const z = gridfinityBaseplateSizes(p);
    const x0 = at[0] - z.w / 2, x1 = at[0] + z.w / 2, y0 = -z.d / 2, y1 = z.d / 2, gap = 8;
    const side = (n: number, size: number, pad: number) => `${squares(n)}${pad > 1e-6 ? ` + border ${fmt(pad)}` : ""} · ${fmt(size)} mm`;
    const dims: ShownDimension[] = [
      { a: [x0, y0, 0], b: [x1, y0, 0], o: [0, -gap, 0], text: side(z.nx, z.w, z.padX) },
      { a: [x1, y0, 0], b: [x1, y1, 0], o: [gap, 0, 0], text: side(z.ny, z.d, z.padY) },
      { a: [x1, y1, 0], b: [x1, y1, z.h], o: [gap * 0.7, gap * 0.7, 0], text: `${fmt(z.h)} mm` },
    ];
    return {
      ghost: new Map([[-1, solid]]),
      dims,
      ...(Math.max(z.w, z.d) > BED ? { warn: { text: `Bigger than most print beds (${BED} mm): print it in parts — e.g. two plates side by side` } } : {}),
      commit: () => {
        const b = app.doc.makeBody(solid, `Gridfinity baseplate ${z.nx}×${z.ny}`);
        app.doc.commit([...app.doc.bodies, b], "Gridfinity baseplate");
        return { select: [b.id], solidMode: true };
      },
    };
  };
  app.startOp({
    title: "Gridfinity baseplate",
    label: "Gridfinity baseplate",
    note: `<span class="op-help">Gridfinity bins drop into its squares</span>`,
    fields,
    compute: (v) => {
      const p = params(v), at = place(p);
      return outcome(p, at, gridfinityBaseplate(p, at));
    },
    // (in the background kernel: a drawer-sized plate takes a second or more)
    computeAsync: async (v) => {
      const p = params(v), at = place(p);
      if (makesNatively("gridfinityBaseplate")) return outcome(p, at, (await nativeMade("gridfinityBaseplate", [p, at])) as Solid);
      return outcome(p, at, solidFrom(await app.bgKernel.run({ op: "gridfinity", baseplate: p, at })));
    },
    remember: (v) => (app.baseplateDefaults = { ...d, ...v }),
  });
}

/**
 * Macro → Gear: a spur gear's outline as a flat face on the ground (beside what's there) — teeth, module (or the
 * outside diameter), pressure angle, clearance; the outside and pitch diameters measured on the preview. The
 * rest is by hand: Push/Pull it into a solid, a hole in the middle... With a gear selected (made here, flat or pushed
 * up): a gear to mesh with it instead — see openGearMate.
 */
export function openGear(app: App): void {
  const from = [...new Set(app.selection.map((s) => s.body))].map((id) => app.doc.get(id)).find((b) => b?.gear && isBrep(b));
  if (from) return openGearMate(app, from);
  const d = app.gearDefaults;
  const fields: OpField[] = [
    { key: "teeth", label: "Teeth", value: d.teeth, step: 1, min: 4 },
    { key: "module", label: "Module (mm of pitch diameter per tooth)", value: d.module, step: 0.25, min: 0.1, off: (v) => v.outside > 0 },
    { key: "outside", label: "Or outside diameter (mm, 0 = off)", value: d.outside, step: 1, min: 0 },
    { key: "angle", label: "Pressure angle (°)", value: d.angle, step: 1, min: 10 },
    { key: "clearance", label: "Clearance (mm, thinner teeth so printed gears don't bind)", value: d.clearance, step: 0.05, min: 0 },
  ];
  const params = (v: Record<string, number>): Gear => {
    const teeth = Math.round(v.teeth);
    return { teeth, module: v.outside > 0 ? v.outside / (teeth + 2) : v.module, pressureAngle: v.angle, clearance: v.clearance };
  };
  const right = app.rightOfBodies();
  app.startOp({
    title: "Gear",
    label: "Gear",
    note: `<span class="op-help">A flat outline: Push/Pull (P) it into a gear. Two gears mesh with the same module and pressure angle, their centres the two pitch radii apart</span>`,
    fields,
    compute: (v) => shown(v, null),
    // (kernel=native: in the doc kernel — a native body)
    computeAsync: makesNatively("gearFace") ? async (v) => shown(v, await nativeMade("gearFace", [params(v), atOf(params(v)), null])) : undefined,
    remember: (v) => (app.gearDefaults = { ...d, ...v }),
  });
  function atOf(p: Gear): V3 {
    return [right > -Infinity ? right + 10 + gearSizes(p).ra : 0, 0, 0];
  }
  function shown(v: Record<string, number>, made: Shape | null): OpOutcome {
    const p = params(v), z = gearSizes(p);
    const at = atOf(p);
    const face = made ?? gearFace(p, at);
    const gap = 6;
    const dims: ShownDimension[] = [
      { a: [at[0] - z.ra, at[1] - z.ra, 0], b: [at[0] + z.ra, at[1] - z.ra, 0], o: [0, -gap, 0], text: `outside Ø ${fmt(2 * z.ra)} mm` },
      { a: [at[0] - z.rp, at[1] + z.ra, 0], b: [at[0] + z.rp, at[1] + z.ra, 0], o: [0, gap, 0], text: `pitch Ø ${fmt(2 * z.rp)} mm · module ${fmt(p.module)}` },
    ];
    return {
      ghost: new Map([[-1, face]]),
      dims,
      commit: () => {
        const b = { ...app.doc.makeBody(face, `Gear ${p.teeth} teeth`, "face"), gear: { teeth: p.teeth, module: p.module, angle: p.pressureAngle, clearance: p.clearance } };
        app.doc.commit([...app.doc.bodies, b], "Gear");
        return { select: [b.id], solidMode: true };
      },
    };
  }
}

/**
 * Macro → Gear with a gear selected: "Mate with …" — a gear meshing with it (its module, pressure angle and clearance,
 * scaled as it is now): teeth, or a ratio of its teeth; placed the two pitch radii away (Around: which side, from the
 * world X along its plane), turned so the teeth sit in each other's gaps, a flat face on its lowest end face.
 */
function openGearMate(app: App, from: Body): void {
  const r = from.gear!, g: Gear = { teeth: r.teeth, module: r.module, pressureAngle: r.angle, clearance: r.clearance };
  // (natively for a twin: the panel opens when it's come)
  const place = gearPlaceOf((from as Extract<Body, { kind: "solid" | "face" }>).shape, g);
  if (place instanceof Promise) void place.then((p) => openGearMateAt(app, from, g, p), (e) => app.toast(errorMessage(e), "error"));
  else openGearMateAt(app, from, g, place);
}

function openGearMateAt(app: App, from: Body, g: Gear, place: GearPlace | null): void {
  const r = from.gear!;
  if (!place) return app.toast(`Gear: can't find the teeth of "${from.name}" any more (changed, or scaled unevenly) — a new gear: Macro → Gear with nothing selected`, "error");
  const d = app.gearMateDefaults;
  const fields: OpField[] = [
    { key: "teeth", label: "Teeth", value: d.teeth, step: 1, min: 4, off: (v) => v.ratio > 0 },
    { key: "ratio", label: `Or ratio (its teeth ÷ ${r.teeth}, 0 = off)`, value: d.ratio, step: 0.5, min: 0 },
    { key: "around", label: "Around (°, 0 = to the right)", value: d.around, step: 15 },
  ];
  const teethOf = (v: Record<string, number>) => Math.max(4, Math.round(v.ratio > 0 ? r.teeth * v.ratio : v.teeth));
  app.startOp({
    title: `Mate with ${escapeHtml(from.name)}`,
    label: "Gear",
    note: `<span class="op-help">Module ${fmt(r.module * place.scale)}, ${fmt(r.angle)}°, clearance ${fmt(r.clearance * place.scale)} — as the selected gear. A new gear of its own: Macro → Gear with nothing selected</span>`,
    fields,
    compute: (v) => shown(v, gearMate(g, place, teethOf(v), v.around)),
    // (kernel=native: in the doc kernel — a native body)
    computeAsync: makesNatively("gearMate") ? async (v) => {
      const m = await call<{ face: ShapeRef; gear: Gear; center: V3; distance: number }>("gearMate", [g, place, teethOf(v), v.around], BODY);
      return shown(v, { ...m, face: await nshape(m.face) });
    } : undefined,
    remember: (v) => (app.gearMateDefaults = { ...d, ...v }),
  });
  function shown(v: Record<string, number>, m: { face: Shape; gear: Gear; center: V3; distance: number }): OpOutcome {
    const n = teethOf(v);
    const z = gearSizes(m.gear), gap = 6, c = place!.center;
    const dims: ShownDimension[] = [
      { a: c, b: m.center, o: place!.normal.map((k) => k * gap) as V3, text: `centres ${fmt(m.distance)} mm · ratio ${fmt(n / r.teeth)} : 1` },
      { a: [m.center[0] - z.ra, m.center[1] - z.ra, m.center[2]], b: [m.center[0] + z.ra, m.center[1] - z.ra, m.center[2]], o: [0, -gap, 0], text: `${n} teeth · outside Ø ${fmt(2 * z.ra)} mm` },
    ];
    return {
      ghost: new Map([[-1, m.face]]),
      dims,
      commit: () => {
        const b = { ...app.doc.makeBody(m.face, `Gear ${n} teeth`, "face"), gear: { teeth: n, module: m.gear.module, angle: m.gear.pressureAngle, clearance: m.gear.clearance } };
        app.doc.commit([...app.doc.bodies, b], "Gear");
        return { select: [b.id], solidMode: true };
      },
    };
  }
}
