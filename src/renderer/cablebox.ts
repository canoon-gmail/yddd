/**
 * Help → Cable Storage Box: an open box with rounded corners and 4 compartments, a lid that fits over it and a
 * raised label on the lid (see tutorials.ts) — made with Box from Face, Box Lid and Text.
 */
import { booleanOp, boxFromFace, boxLid, extrudeFace, makeBox, makeRectFace, makeTextFaces, translateShape, type Shape, type Solid, type V3 } from "./kernel";
import type { Body, Doc, TextRecord } from "./document";
import { call } from "./kernelClient";
import { Scratch, boundsOf, firstFace, nativeMade, nativeStep, replaceNative, shapeArg } from "./macrosNative";
import { GROUND, addSolid, replaceShape, roleBody, type TutCtx, type Tutorial } from "./tutorials";

// Sizes (mm). The box is centred on the origin, standing on the ground, long side along X.
const L = 240, W = 120, H = 60, WALL = 4, CORNER = 8, DIVIDERS = 3;
const IN_L = L - 2 * WALL, IN_W = W - 2 * WALL, IN_H = H - WALL;
/** The inside corners' radius: the outside ones are that + the wall (CORNER). */
const IN_R = CORNER - WALL;
/** Width of each compartment: the inside length less the dividers, shared out evenly (55). */
const BAY = (IN_L - DIVIDERS * WALL) / (DIVIDERS + 1);
/** Centre X of divider `i` (0-based). */
const dividerX = (i: number) => -IN_L / 2 + (i + 1) * BAY + i * WALL + WALL / 2;
// The lid: over the box, its skirt round the outside; a label on it.
const LID = 3, SKIRT = 10, SKIRT_WALL = 2, CLEARANCE = 0.3;
const LABEL = "CABLES", LABEL_H = 16, LABEL_UP = 1.5, LABEL_FONT = "builtin:NotoSans-Bold";

/** makeBox's arguments for divider `i`. */
const dividerBox = (i: number): [typeof GROUND, V3, number, number, number] => [GROUND, [dividerX(i), 0, WALL], WALL, IN_W, IN_H];
const divider = (i: number): Solid => makeBox(...dividerBox(i));
const dividerNative = (i: number): Promise<Shape> => nativeMade("makeBox", dividerBox(i));

/** The label's text, on the lid's top (`top`: its height). */
const labelText = (top: number): TextRecord => ({ text: LABEL, font: LABEL_FONT, height: LABEL_H, align: "center", letterSpacing: 0, lineSpacing: 1, frame: { ...GROUND, origin: [0, -LABEL_H / 2, top] } });

/** The floor face, Box from Face's result, the dividers, the lid's letters: each step's commit. */
function floor(doc: Doc, ctx: TutCtx, label: string, face: Shape): void {
  const b = doc.makeBody(face, "Rectangle", "face");
  ctx.set("box", b.id);
  doc.commit([...doc.bodies, b], label);
}
function boxed(doc: Doc, ctx: TutCtx, label: string, box: Shape): void {
  const face = roleBody(doc, ctx, "box");
  doc.commit(doc.bodies.map((b) => (b.id === face.id ? ({ ...b, kind: "solid", name: "Box", shape: box } as Body) : b)), label);
}
function moreDividers(doc: Doc, ctx: TutCtx, label: string, shapes: Shape[]): void {
  const made = shapes.map((s) => doc.makeBody(s, "Divider"));
  made.forEach((b, k) => ctx.set(`divider ${k + 2}`, b.id));
  doc.commit([...doc.bodies, ...made], label);
}
function lettered(doc: Doc, ctx: TutCtx, label: string, text: TextRecord, shapes: Shape[]): void {
  const letters = shapes.map((s) => ({ ...doc.makeBody(s, "Text"), group: `Text "${LABEL}"`, text }));
  letters.forEach((b, k) => ctx.set(`letter ${k}`, b.id));
  ctx.set("letters", letters.length);
  doc.commit([...doc.bodies, ...letters], label);
}
/** Body `role` (named `name`) and the bodies `others` joined into one (its). */
function joined(doc: Doc, ctx: TutCtx, label: string, role: string, name: string, others: Body[], shape: Shape): void {
  const it = roleBody(doc, ctx, role), gone = new Set(others.map((d) => d.id));
  doc.commit(doc.bodies.filter((b) => !gone.has(b.id)).map((b) => (b.id === it.id ? ({ ...b, name, shape } as Body) : b)), label);
}
/** union(role's shape, others'): kernel.ts or the doc kernel's. */
const unionStep = (role: string, name: string, others: (doc: Doc, ctx: TutCtx) => (Body & { shape: Shape })[]) =>
  nativeStep(
    ["booleanOp"],
    (doc, ctx, label) => {
      const o = others(doc, ctx);
      joined(doc, ctx, label, role, name, o, booleanOp("union", roleBody(doc, ctx, role).shape as Solid, o.map((d) => d.shape as Solid)));
    },
    async (doc, ctx, label) => {
      const o = others(doc, ctx);
      const [it, ...refs] = await Promise.all([roleBody(doc, ctx, role), ...o].map((b) => shapeArg(b.shape)));
      joined(doc, ctx, label, role, name, o, await nativeMade("booleanOp", ["union", it, refs]));
    },
  );
const BOX_O = { wall: WALL, bottom: WALL, height: IN_H, radius: IN_R };
const LID_O = { over: true, thickness: LID, lipDepth: SKIRT, lipWall: SKIRT_WALL, clearance: CLEARANCE };

export const CABLE_STORAGE_BOX: Tutorial = {
  title: "Cable storage box",
  steps: [
    {
      title: "The inside floor",
      how: `<kbd>A</kbd> (Rectangle), hover the grid, <kbd>Tab</kbd>: Width <b>${IN_L}</b>, Depth <b>${IN_W}</b> → Create. This flat face is the box's <b>inside</b>: the walls grow out from it.`,
      run: nativeStep(
        ["makeRectFace"],
        (doc, ctx, label) => floor(doc, ctx, label, makeRectFace(GROUND, [0, 0, 0], IN_L, IN_W)),
        async (doc, ctx, label) => floor(doc, ctx, label, await nativeMade("makeRectFace", [GROUND, [0, 0, 0], IN_L, IN_W])),
      ),
    },
    {
      title: "Box from Face",
      how: `With the rectangle selected: <b>Macro → Box from Face…</b>, Wall <b>${WALL}</b>, Bottom <b>${WALL}</b>, Inside depth <b>${IN_H}</b>, tick <b>Round vertical edges</b>, Inside radius <b>${IN_R}</b> → Enter. A ${L} × ${W} box with ${WALL} mm walls; the outside corners are R ${CORNER}.`,
      run: nativeStep(
        ["boxFromFace"],
        (doc, ctx, label) => {
          const face = roleBody(doc, ctx, "box");
          boxed(doc, ctx, label, boxFromFace(face.shape, firstFace(face.shape)!.hashCode, BOX_O));
        },
        async (doc, ctx, label) => boxed(doc, ctx, label, await nativeMade("boxFromFace", [await shapeArg(roleBody(doc, ctx, "box").shape), 0, BOX_O])),
      ),
    },
    {
      title: "Stand it on the grid",
      how: `The bottom grew <i>down</i> from the floor face. <kbd>G</kbd> (Move), <kbd>Tab</kbd>: ΔZ <b>${WALL}</b> → Enter, then Enter again: the box stands on the grid, ${H} mm tall.`,
      run: nativeStep(
        ["translateShape"],
        (doc, ctx, label) => {
          const box = roleBody(doc, ctx, "box");
          replaceShape(doc, box.id, translateShape(box.shape, [0, 0, WALL]), label);
        },
        (doc, ctx, label) => replaceNative(doc, ctx, "box", "translateShape", (ref) => [ref, [0, 0, WALL]], label),
      ),
    },
    {
      title: "First divider",
      how: `<kbd>B</kbd> <kbd>B</kbd>, hold <kbd>Ctrl</kbd> and click the inside floor at the <b>back left</b>, the point where the back wall's flat inside starts (the round corner ends) — easy to see in the iso view, <kbd>5</kbd>; move the mouse a little into the box, <kbd>Tab</kbd>: Width <b>${WALL}</b>, Depth <b>${IN_W}</b>, Height <b>${IN_H}</b> → Create (flush with the rim). Then <kbd>G</kbd>, <kbd>Tab</kbd>: ΔX <b>${BAY - IN_R}</b> → Enter: the first compartment is ${BAY} mm wide.`,
      run: nativeStep(
        ["makeBox"],
        (doc, ctx, label) => addSolid(doc, ctx, "divider 1", divider(0), "Divider", label),
        async (doc, ctx, label) => addSolid(doc, ctx, "divider 1", await dividerNative(0), "Divider", label),
      ),
    },
    {
      title: "More dividers",
      how: `With the divider selected: <kbd>Shift</kbd>+<kbd>D</kbd> (Duplicate), <kbd>Tab</kbd>: ΔX <b>${BAY + WALL}</b> → Enter, then <kbd>Shift</kbd>+<kbd>R</kbd> (Repeat) for the third. Four equal compartments.`,
      run: nativeStep(
        ["makeBox"],
        (doc, ctx, label) => moreDividers(doc, ctx, label, [1, 2].map(divider)),
        async (doc, ctx, label) => moreDividers(doc, ctx, label, await Promise.all([1, 2].map(dividerNative))),
      ),
    },
    {
      title: "Join into one part",
      how: "<kbd>1</kbd>, click the box, <kbd>Shift</kbd>-click the three dividers, <kbd>+</kbd> (Union).",
      run: unionStep("box", "Cable box", (doc, ctx) => [1, 2, 3].map((i) => roleBody(doc, ctx, `divider ${i}`))),
    },
    {
      title: "A lid over it",
      how: `With the box selected: <b>Macro → Box Lid → Over the Box…</b>, Lid thickness <b>${LID}</b>, Skirt depth <b>${SKIRT}</b>, Skirt wall <b>${SKIRT_WALL}</b>, Clearance <b>${CLEARANCE}</b> (room to slide on after printing) → Enter. It's made closed on the box.`,
      run: nativeStep(
        ["boxLid"],
        (doc, ctx, label) => addSolid(doc, ctx, "lid", boxLid(roleBody(doc, ctx, "box").shape as Solid, LID_O), "Lid", label),
        async (doc, ctx, label) => addSolid(doc, ctx, "lid", await nativeMade("boxLid", [await shapeArg(roleBody(doc, ctx, "box").shape), LID_O]), "Lid", label),
      ),
    },
    {
      title: "A label on the lid",
      how: `<kbd>T</kbd> (Text), click the lid's top a little <b>below its middle</b>, type <b>${LABEL}</b>, Font <b>Noto Sans (built in)</b> Style <b>Bold</b>, Height <b>${LABEL_H}</b>, Align <b>Center</b> → Enter. Then <kbd>P</kbd> (Push/Pull), <kbd>Tab</kbd>: <b>${LABEL_UP}</b> → Enter: raised letters.`,
      run: nativeStep(
        ["bounds", "makeTextFaces", "extrudeFace"],
        (doc, ctx, label) => {
          const text = labelText(boundsOf(roleBody(doc, ctx, "lid").shape)[1][2]);
          lettered(doc, ctx, label, text, makeTextFaces(text.frame, text.frame.origin, LABEL, text).map((f) => extrudeFace(f, f.faces[0].hashCode, LABEL_UP)));
        },
        async (doc, ctx, label) => {
          const tmp = new Scratch();
          try {
            // (the built-in font: the doc kernel has it)
            const [, hi] = await call<[V3, V3]>("bounds", [await shapeArg(roleBody(doc, ctx, "lid").shape)]);
            const text = labelText(hi[2]);
            const faces = await tmp.makeAll("makeTextFaces", [text.frame, text.frame.origin, LABEL, text, false]);
            lettered(doc, ctx, label, text, await Promise.all(faces.map((f) => nativeMade("extrudeFace", [f, 0, LABEL_UP]))));
          } finally {
            tmp.done();
          }
        },
      ),
    },
    {
      title: "Join the label to the lid",
      how: `<kbd>1</kbd>, click the lid, <kbd>Shift</kbd>-click the <b>Text "${LABEL}"</b> row in the Bodies panel, <kbd>+</kbd> (Union). Done — <kbd>Ctrl</kbd>+<kbd>S</kbd> to save, File → Export STL to print (turn the lid upside down in the slicer).`,
      run: unionStep("lid", "Cable box lid", (doc, ctx) => Array.from({ length: ctx.get("letters") ?? 0 }, (_, k) => roleBody(doc, ctx, `letter ${k}`))),
    },
  ],
};
