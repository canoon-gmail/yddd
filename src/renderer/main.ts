/**
 * YDDD application controller: wires the document, viewport, tools,
 * operation panel, outliner, file I/O, keyboard shortcuts and native menu.
 */
import ClipperLib from "clipper-lib";
import manifoldModule from "manifold-3d";
import manifoldWasm from "manifold-3d/manifold.wasm?url";
import "./settings";
import "./migrate";
import "./style.css";
import * as THREE from "three";
import {
  initKernel,
  lazyKernel,
  type WasmReport,
  circleOf,
  curveBounds,
  isValidShape,
  mended,
  faceEdgeIds,
  moveEdges,
  splitFaceByLine,
  throughDepth,
  guideSpans,
  splitFacesByPlane,
  cutFaceByPlane,
  edgeEnds,
  edgeBetween,
  edgesOnSegment,
  linkSimilarCopies,
  canMoveEdges,
  edgeLoopFace,
  edgePaths,
  isEdgeLoop,
  MOVE_EDGE_REFUSED,
  errorMessage,
  loadTextFont,
  makeTextFaces,
  textPlacement,
  textLetters,
  type TextPlacement,
  BUILT_IN_FONTS,
  textFontReady,
  filletEdges,
  roundSome,
  type RoundResult,
  filletDragAxis,
  chamferEdges,
  pushPull,
  pushPullMany,
  shellSolid,
  shellSharpEdges,
  openRimSharpEdges,
  shellWallReport,
  sectionShell,
  shellSteps,
  curveFacesOnto,
  embossProject,
  flatFaceBoolean,
  sewFaces,
  booleanOp,
  tessellate,
  translateShape,
  isPolyhedral,
  rotateShape,
  mirrorShape,
  cloneShape,
  serializeShape,
  deserialize,
  exportStep,
  exportStl,
  meshForExport,
  solidToMesh,
  stlTriangleCount,
  type StlQuality,
  importStep,
  importStl,
  boundingSize,
  findFace,
  extrudeFace,
  extrudeFaceScaled,
  makeSphereAt,
  seamEdgeIds,
  smoothSurfaceFaces,
  standInTessellation,
  needsBackgroundMesh,
  takeMesh,
  type Tessellation,
  kindOf,
  faceAxis,
  edgeFaceIds,
  facesBorderEdgeIds,
  sideWallFaceIds,
  closeShapes,
  liesOnSolid,
  punchHoles,
  walkPath,
  type PathWalk,
  planarFaceFrame,
  frameOnPlane,
  sketchOfShape,
  type SketchLoop,
  type SketchSeg,
  tangentFaceFrame,
  faceInfo,
  faceRefEdges,
  offsetFace,
  boxFromFace,
  boxLid,
  boxDividers,
  gridfinityBin,
  gridfinityBaseplate,
  boltSolid,
  nutSolid,
  threadCutter,
  labelledCutter,
  nutTrap,
  roughBounds,
  optimalBounds,
 
  METRIC_SIZES,
  wrappedTextFaces,
  offsetRing,
  offsetFaces,
  offsetFacesQuick,
  scaleShape,
  guidePlaneNormal,
  pushPullMoves,
  pushPullPointMoves,
  edgesAlong,
  asPreview,
  splitByPlane,
  roundRim,
  resizeRounds,
  fillRounds,
  holeAt,
  edgeChain,
  circleOfEdge,
  lineOfEdge,
  fillHoles,
  removeFaces,
  resizeHoles,
  type HoleLoop,
  type RoundRim,
  offsetDragAxis,
  offsetEdges,
  offsetEdgesAxis,
  edgeOffsetFaces,
  edgesMakeLoops,
  loopOutlines,
  faceLineEdges,
  revolveFace,
  revolveRefusal,
  sweepFace,
  profileOnPath,
  pathEnds,
  lineWire,
  type Axis,
  type V3,
  makeBox,
  makeCylinder,
  makeCone,
  pointCenter,
  pullToPoint,
  solidTips,
  roundTip,
  tipRadiusMax,
  noteMoved,
  boundsOf,
  exactSide,
  type Tip,
  makeCircleFace,
  makeRectFace,
  makePolygonFace,
  sketchPath,
  solidPieces,
  solidVolume,
  openEdgeCount,
  shapesTouch,
  type Frame,
  type BodyKind,
  type BooleanOp,
  type Geom,
  type Shape,
  type Solid,
  type Wire,
  TriMesh,
  isMesh,
  probePoints,
  movedIds,
  parseStl,
  facePrint,
  edgePrint,
  loftOutlines,
  loftFace,
  isWire,
  loftPipe,
  fitCirclesToPaths,
  isBeltFace,
  tubeOtherEnd,
  beltFace,
  thickenFaces,
  hullSpheres,
  sphereOf,
  type ShapePrint,
  extendEnds,
  extendPath,
  scrapeSurface,
  scrapeSplit,
  extendStraight,
} from "./kernel";
import { selectByName, selectByNameAsync } from "./selectors";
import { Agent } from "./agent";
import { Doc, copySlots, isBrep, lookOf, withShape, type ArrayRecord, type Body, type BodyGeom, type Dimension, type FaceColors, type GearRecord, type GroupLooks, type Guide, type HistoryEntry, type Look, type PathBody, type ShapeBody, type TextRecord } from "./document";
import { Viewport, sameItem, type Pick as VpPick, type SelItem, type SelMode, type TransformResult, type GizmoFrame, type SnapKind } from "./viewport";
import { DrawTool, BoxTool, CylinderTool, SphereTool, ConeTool, PolygonTool, TextTool, PointMoveTool, GuideTool, DivideFaceTool, type EdgeSides, type GuideState, type TextSettings, type TextJob, type Tool, type ToolHost, type PropField } from "./tools";
import { KeyCast } from "./keycast";
import { Stopwatch } from "./stopwatch";
import { Calculator } from "./calculator";
import { ICONS, KNIFE_CURSOR, MEASURE_CURSOR, TAPE_CURSOR } from "./icons";
import { BIRD_HOUSE } from "./birdhouse";
import { CABLE_STORAGE_BOX } from "./cablebox";
import { write3mf } from "./threemf";
import { JobCancelled, solidFrom, type JobShape, type KernelJob } from "./kernelWorker";
import { HOUSE } from "./house";
import { PLANTER } from "./planter";
import { PROPELLER } from "./propeller";
import { MeasureTool } from "./measure";
import { LABEL_TEXT, LabelTool } from "./label";
import { SketchTool, type SketchFrame } from "./sketch";
import { MenuBar } from "./menubar";
import { applyToolbarText, byDiameter, circleSize, CIRCLE_SIZE_KEY, opacitySetting, SOLID_OPACITY_KEY, TB_TEXT_KEY, toolbarTextSetting, XRAY_OPACITY_KEY } from "./format";
import { COMMANDS, dragGesture, eventKey, isDefault, navAction, keyTable, keysPanelOpen, keysText, loadKeys, toolbarKeysText, menuAccelerators, mouseKey, navGestures, openKeysPanel, saveKeys, type Keys } from "./keymap";
import type { TutCtx, Tutorial } from "./tutorials";
import * as macros from "./macros";
import { $, escapeHtml, fmt, inchFields, isPro } from "./ui";
import { lastUnfinished, logged, opBegin, opEnd, openOps, opNote } from "./oplog";
import { dragsOf, OpWaiting, parsePercent, type OpDrag, type OpField, type OpInput, type OpOutcome, type OpSpec } from "./ops";
import { extrudedFrom, inGroupOf, LOOK_PRESETS, movedDims, notEditable, notMesh, relinkDimensions, relinkDimensionsAsync, swatchStyle, withTextOf, type DimMove } from "./bodies";
import { brepText, isNShape, nativeBodies, nativeView, nshapeOf } from "./mainNative";
import * as kn from "./kernelApi.gen";
import * as mn from "./mainNativeOps";
import * as nx from "./mainNativeEdit";
import * as ma from "./mainNativeArray";
import * as mh from "./mainNativeHoles";
import * as ms from "./mainNativeSweep";
import * as mb from "./mainNativeBg";
import { dataUrlBytes, openDialog, openDialogAvailable } from "./openDialog";
import * as mp from "./mainNativePaths";
import * as nf from "./mainNativeFallback";
import { exportsNatively, exportStepNative, exportStlNative, meshForExportNative, solidToMeshNative, stlTriangleCountNative } from "./agentNative";
import { cancel as docCancel, info as kinfo, kernelMode, nativeReady, read as docRead, twinOf } from "./kernelClient";
import { rustBoolean, rustShell } from "./rustmesh";
import { closeGaps, cutMesh, smoothFaces, growToSolid, smoothTip, meshTipOf, edgeFaces, manifoldReady, meshBoolean, meshEdgeChain, meshEdges, meshHasFaces, meshPieces, roundMeshEdges, sandMesh, shellLayers, meshTubeOtherEnd, meshFlatFace, facesOf, SandStroke, strokeTessellation, presetTessellation, useManifold, type RawMesh } from "./meshops";
import { HISTORY_BYTES, SAVED_HISTORY, type SavedHistory, type SavedStep } from "./savefile";
import { closeSymbols, openSymbols } from "./symbols";
import { addImage, imagesOf, loadImages, PICTURE_TYPES, type PictureRecord } from "./picture";
import { EDGE_CURSOR, loadRecent, MODE_HINTS, RECENT_ITEMS, RECENT_MAX, RECENT_USE_KEY, RECENT_KEY, SKETCH_COMMANDS, TOOLBAR, TOOLBAR_ITEMS, type ToolbarItem } from "./toolbar";





/** The Text tool's last font (a built-in one's key or a system font's file; "" = Noto Sans), localStorage. */
const TEXT_FONT_KEY = "yddd.textFont";
/** The fonts that come with YDDD, first in the Text tool's Font list; the first one is the default. */
const BUILT_IN_FAMILY = (family: string) => `${family} (built in)`;

/** Longest text a Text group's name shows (in quotes), the rest cut short with "…". */
const TEXT_NAME_MAX = 16;


/** Menu command prefix for File → Open Recent (the file's path follows). */
const OPEN_RECENT = "file.openRecent:";


/** What Cut cuts along: a guide line (its index), a world axis line (0 = X, 1 = Y, 2 = Z), or a straight path (its body id). */
type CutLine = number | { axis: number } | { path: number };

/** What Sweep runs along: a path object or a guide line (its index). */
type Spine = { path: number } | { guide: number };

/** Fillet / Chamfer on this many edges or more: the panel shows before the (slow) preview. */
const SLOW_EDGES = 60;
/** A panel's background preview for values since changed is stopped once it has run this long (ms); a quicker one finishes. */
const STOP_STALE_JOB_MS = 1500;

/** Cut: more upper pieces than this go in a new group of their own. */
const CUT_GROUP_OVER = 4;

/** Undo / Redo that will take longer than this (ms) to draw shows the busy dialog. */
const BUSY_DRAW_MS = 300;
/** Pasting objects from another window with more B-rep text than this (bytes): meshed in the background first, behind the busy dialog. */
const PASTE_BUSY_BYTES = 300_000;

/** Op previews slower than this (ms) are not redone on every drag frame. */
const SLOW_PREVIEW_MS = 60;
/** Offset's quick outline (offsetFacesQuick, the doc kernel's — ~90 ms on a heavy face): followed as dragged up to this. */
const QUICK_OUTLINE_MS = 200;
/** A Push/Pull's exact preview slower than this (a letter cut into a gear: ~1.2 s): typed values get the instant drag preview, the exact result on Apply. */
const SLOW_PUSHPULL_MS = 250;
/** Push/Pull's Apply in the background kernel (behind the busy dialog, Stop / Esc) for a solid this many faces or more — or one slow to preview. */
const BG_PUSHPULL_FACES = 100;
/** The view a model was saved in: the camera's place, what it looks at, its up, its field of view (a flat view: its direction). */
interface SavedView {
  position: V3;
  target: V3;
  up: V3;
  fov: number;
  ortho?: V3;
}

/** Keys that apply an open Push/Pull, then start that command (a drag, then G: the result moved). */
const PUSHPULL_THEN = ["xf.move", "xf.moveFrom", "xf.rotate", "xf.rotateFrom", "xf.scale"];
/** A gizmo handle's arm on screen (px, see OpDrag.gizmo) — about the move gizmo's. */
const GIZMO_PX = 72;
/** Bodies panel: the paths and the pictures not in a group of their own, listed together at the end (see olGroupOf). */
const AUTO_PATHS = "\u0001paths", AUTO_PICTURES = "\u0001pictures";
const isAutoGroup = (g: string) => g === AUTO_PATHS || g === AUTO_PICTURES;




/** localStorage: Pro layout on ("1"). */
const PRO_KEY = "yddd.pro";
/** The right panel's width: localStorage key and limits (px). */
const SIDEBAR_KEY = "yddd.sidebarWidth", SIDEBAR_MIN = 180, SIDEBAR_MAX = 600;
/** localStorage: Auto snap off ("0"); on by default. */
const AUTO_SNAP_KEY = "yddd.autoSnap";
/** File → Settings → Orbit around: "selection" — orbit and the view keys turn about the selection; else the view's centre. */
const ORBIT_KEY = "yddd.orbitAround";
/**
 * Fillet / Chamfer on a shallow crease (`crease`: roundSome's, the faces' normals that many degrees apart at most): the
 * round at `r` is a strip about r × angle wide — under 0.3 mm on a crease under 30°: its `width` and the size that makes
 * it about 1 mm wide (`wide`); else null.
 */
function shallowRound(crease: number, r: number): { width: number; wide: number } | null {
  const a = (crease * Math.PI) / 180, width = r * a;
  if (crease >= 30 || width >= 0.3 || a <= 0) return null;
  const s = 1 / a;
  return { width: Math.round(width * 100) / 100, wide: s >= 2 ? Math.ceil(s) : Math.ceil(s * 10) / 10 };
}

/**
 * The mouse wheel over a number field (op panels, tool panels): up / down by its step (Shift: ×10), kept within its
 * min / max, then an "input" event as if typed. `read`: the field's value (op panels: "+10mm" and the like too).
 */
function wheelScrub(input: HTMLInputElement, read: (i: HTMLInputElement) => number = (i) => Number(i.value)): void {
  input.addEventListener("wheel", (e) => {
    const step = Number(input.step || input.dataset.step) * (e.shiftKey ? 10 : 1);
    if (!(step > 0)) return; // (no step — "any": the wheel left to the page)
    e.preventDefault();
    let v = (read(input) || 0) + (e.deltaY < 0 ? step : -step);
    if (input.min !== "") v = Math.max(Number(input.min), v);
    if (input.max !== "") v = Math.min(Number(input.max), v);
    input.value = fmt(v);
    input.dispatchEvent(new Event("input", { bubbles: true })); // (as if typed: previews, and ops listening see it)
  });
}

/** The last custom colours applied (not the presets), newest first — the colour pop-up's Recent row. */
const RECENT_COLORS_KEY = "yddd.recentColors";
const RECENT_COLORS_MAX = 10;
function recentColors(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_COLORS_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((c): c is string => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c)).slice(0, RECENT_COLORS_MAX) : [];
  } catch {
    return [];
  }
}
/** More guides than this from one Guide tool run are grouped (Bodies panel). */
const GUIDE_GROUP_MIN = 4;
/** The Bodies panel: a list longer than this shows only the rows in view (thousands of rows made every change slow). */
const OL_VIRTUAL_MIN = 400;

/** The Snap step (status bar), remembered for next time. */
const SNAP_STEP_KEY = "yddd.snapStep";


/** A text field keeps these (its own select all, copy, paste, cut, undo, redo). */
const FIELD_KEYS = new Set(["Ctrl+A", "Ctrl+C", "Ctrl+V", "Ctrl+X", "Ctrl+Z", "Ctrl+Shift+Z", "Ctrl+Y"]);
/** A two-key shortcut's second key counts this long (ms) after the first. */
const CHORD_MS = 1500;

/** Face mode: how close (px) a click must be to a selected face's edge to switch to Edge mode. */
const FACE_EDGE_PICK_PX = 14;
/** Largest STL (triangles) imported as editable solids; bigger ones stay meshes. */
const STL_SOLID_MAX = 20000;

/** Last STL export quality (localStorage). */
const STL_QUALITY_KEY = "yddd.stlQuality";
/** Convert to mesh's last quality (its own: an export's needn't be a mesh's). */
const MESH_QUALITY_KEY = "yddd.meshQuality";


/** A body as saved in a .yddd file (see App.savedBody). */
type SavedBody = { name: string; kind?: BodyKind; brep?: string; mesh?: string; group?: string; text?: TextRecord; look?: Look; locked?: true; picture?: PictureRecord; gear?: GearRecord; fit?: Body["fit"]; soft?: readonly number[]; inside?: Body["inside"]; faceColors?: FaceColors };

/** What Ctrl+C leaves for every YDDD window (see App.copySelection). */
type CopiedObjects = { format: "yddd-copy"; version: number; from: string; bodies: SavedBody[]; looks?: GroupLooks; images?: Record<string, string> };

export class App implements ToolHost {
  readonly doc = new Doc();
  readonly viewport: Viewport;

  private mode: SelMode = "body";
  selection: SelItem[] = [];
  private hover: SelItem | null = null;
  private hidden = new Set<number>();
  private tool: Tool | null = null;
  /** Every command's keys (keymap.ts: the defaults, or the user's own — "/" changes them). */
  private keys: Keys = loadKeys();
  private calculator!: Calculator;
  /**
   * Pending two-key chord (e.g. B C): its second-key map, when the first key was pressed and the tool it started (B: Box) —
   * while that tool is still open and not clicked in, the second key counts however long after (B, a pause, S: Sphere).
   */
  private chord: { keys: Record<string, string>; at: number; tool: Tool | null } | null = null;
  /** Toasts already shown when a chord's first key ran (its own, newer error toasts go if the chord goes on). */
  private chordToasts = new Set<Element>();
  /** An op's hover (see OpSpec.hover): one per frame, with the latest pointer position. */
  private opHoverQueued = false;
  private lastPointer: PointerEvent | null = null;
  private op: {
    spec: OpSpec;
    inputs: OpInput[];
    timer: number;
    result: OpOutcome | null;
    key: string;
    /** Drag reference: line parameter and field value when the mouse first moved. */
    anchor?: { x: number; y: number; v: number; /** where along the drag axis the cursor was (see opDrag) */ s?: number | null; /** the `also` fields' values then */ also?: number[]; /** a gizmo handle (OpDrag.gizmo): its middle and arm's way on screen then */ g?: { cx: number; cy: number; ux: number; uy: number }; /** a gizmo's fine drag (Shift): on, and the value / the plain one when it began, the last value */ fine?: { on: boolean; base: number; raw: number; last: number } };
    /** Full-precision value of a snapped drag; used while the field still shows its rounded text. */
    exact?: { key: string; shown: string; value: number };
    dragQueued?: boolean;
    /** Index (into dragsOf(spec)) of the handle being dragged. */
    active?: number;
    /** How long the last preview took (ms); slow previews are only redone once the drag pauses. */
    previewMs?: number;
    dragTimer?: number;
    /** Its background job (computeAsync) under way, for the values `key`; `wanted`: the values changed meanwhile. */
    job?: { key: string; done: Promise<void>; started: number };
    wanted?: boolean;
    /** The values its last background job failed for (Apply then stops there — not asking again and again). */
    failedKey?: string;
    /** Waiting for the background kernel to load again (after a stopped job). */
    waitingKernel?: boolean;
  } | null = null;
  /**
   * The background kernel (a second OpenCascade in a worker) for slow operations: see kernelWorker.ts. kernel=native:
   * started only if a job is sent to it (mainNativeBg LazyKernel — the doc kernel does the work; export still uses it).
   */
  bgKernel = new mb.LazyKernel(kernelMode() === "native");
  /** Move/rotate gizmo session; with `edges` it moves those edges (reshaping their solids) instead of whole bodies. */
  /** The move / rotate gizmo session; `frame`: a move along turned axes (G / Shift+G on a round or slanted edge: Z along its circle's axis / along the edge). */
  private xf: { mode: "translate" | "rotate"; ids: number[]; pivot?: V3; frame?: GizmoFrame; edges?: SelItem[]; guide?: number } | null = null;
  /** The move gizmo came up by itself for a picture selected (see setSelection): it goes again when something else is. */
  private xfForPictures = false;
  /** Latest edge-move drag offset waiting for its (once per frame) preview. */
  private edgePreview: V3 | null = null;
  /**
   * The last edge / guide move dragged with the gizmo and the document version right after it (and,
   * for edges, where they were and are), so Tab can show and replace it.
   */
  private lastEdgeMove: { v: V3; edges: SelItem[]; after: SelItem[]; version: number } | null = null;
  private lastGuideMove: { v: V3; guide: number; version: number } | null = null;
  private snap = 1;
  private downAt: { x: number; y: number } | null = null;
  private recent: string[] = loadRecent();
  /** The strip's commands, least recently used first (older saves: the strip's order). */
  private recentUse: string[] = (() => {
    try {
      const v = JSON.parse(localStorage.getItem(RECENT_USE_KEY) ?? "[]");
      const use = Array.isArray(v) ? v.filter((c) => this.recent.includes(c)) : [];
      return [...this.recent.filter((c) => !use.includes(c)), ...use];
    } catch {
      return [...this.recent];
    }
  })();
  private selEdgeCache: { sel: SelItem[]; edges: Map<number, Set<number>> } | null = null;
  private rightDownAt: { x: number; y: number } | null = null;
  private hoverQueued: PointerEvent | null = null;
  /** Box from Face (Macro menu): the last values. */
  boxDefaults = { wall: 2, bottom: 2, height: 30, round: 0, radius: 3 };
  /** Box Lid (Macro menu): the last values, per type (inside lip / over the box). */
  lidDefaults = {
    in: { thickness: 2, depth: 3, wall: 1.5, clearance: 0 },
    over: { thickness: 2, depth: 5, wall: 1.5, clearance: 0 },
  };
  /** Dividers (Macro menu): the last values. */
  dividerDefaults = { columns: 3, rows: 2, wall: 1.2, topGap: 0 };
  randomDefaults = { count: 20, smallest: 50, biggest: 150, align: 0, spin: 1, overlap: 0, seed: 1 };
  gridfinityDefaults = { width: 2, depth: 1, height: 6, columns: 1, rows: 1, lip: 1, magnets: 0, wall: 1.2 };
  baseplateDefaults = { width: 3, depth: 3, drawerWidth: 0, drawerDepth: 0, magnets: 0 };
  gearDefaults = { teeth: 20, module: 2, outside: 0, angle: 20, clearance: 0.1 };
  gearMateDefaults = { teeth: 12, ratio: 0, around: 0 };
  nutBoltDefaults = { size: 2, length: 30, thread: 20, clearance: 0.3 };
  batteryDefaults = { battery: 0, columns: 4, rows: 2, depth: 60, clearance: 0.6, wall: 1.6, floor: 1.6, diameter: 20, length: 50 };
  private defaults = { fillet: 1, chamfer: 1, bumpIn: false, bumpLength: 1, shell: 1, offset: 5, offsetRound: false, offsetRing: false, offsetFill: true, offsetJoin: true, edgesWhich: 0, revolveAngle: 360, joinNew: false, sweepRound: 0, sweepTurn: 0, curveFaceLength: 1, curveFaceSink: 0.2, curveFaceRotate: 0, projectHeight: 0.4, projectCut: false, projectBoth: false, projectJoin: false, loftWall: 0, thicken: 2, thickenSide: 0, sand: 3, sandSize: 2, tip: 0.5, threadClearance: 0.3, threadProfile: 0, threadRaised: 0, threadLeft: 0, threadSizeFrom: 0, threadLength: 0, threadDia: 0 };

  private hudEl = $("hud");
  private hudAnchor: THREE.Vector3 | null = null;
  private handlesEl = $("op-handles");
  private choicesEl = $("op-choices");
  /** The op whose choice marks are shown (rebuilt for another one). */
  private choicesOf: OpSpec | null = null;
  private linesEl = $("op-lines") as unknown as SVGSVGElement;
  private opPanel = $("op-panel");

  constructor() {
    document.body.classList.toggle("pro", localStorage.getItem(PRO_KEY) === "1");
    this.bindSidebarGrip();
    const container = $("viewport");
    this.viewport = new Viewport(container);
    this.viewport.nav = navGestures(this.keys);
    this.viewport.orbitPivot = () => this.turnPivot();
    this.viewport.meshLater = (shape) => this.meshInBackground(shape);
    this.viewport.setOpacity(opacitySetting(SOLID_OPACITY_KEY, 100) / 100, opacitySetting(XRAY_OPACITY_KEY, 80) / 100);
    applyToolbarText(toolbarTextSetting());
    this.viewport.onDimensionClick = (i) => this.selectDimension(i);
    this.viewport.onLabelDoubleClick = (i) => this.editLabel(i);
    this.viewport.onViewChange = () => this.positionHud();
    // (a change a preview showed: its dimensions where the preview had them, so they're found again — a rotated edge isn't where it was)
    this.doc.relinkDims = (dims, prev, next) => relinkDimensions(this.liveDims(dims), prev, next);
    // (native bodies: their edges found again in the doc kernel — the dimensions change when the answer comes; after a
    // relink still out, from its answer — as the preview had them now: the mover is taken before the step bumps version)
    this.doc.relinkDimsAsync = (dims, prev, next, after) => {
      if (!nativeBodies()) return null;
      const byId = new Map(prev.map((b) => [b.id, b])), live = this.dimsMover();
      const native = next.some((b) => dims.some((d) => d.body === b.id) && byId.get(b.id)?.shape !== b.shape && (isNShape(b.shape) || isNShape(byId.get(b.id)?.shape)));
      const relink = (d: readonly Dimension[]) => (native ? relinkDimensionsAsync(live(d), prev, next) : relinkDimensions(live(d), prev, next));
      return after ? after.then(relink) : native ? relinkDimensionsAsync(live(dims), prev, next) : null;
    };
    this.viewport.onBodiesMoved = (ids, m) => {
      if (m) this.setDimMove(new Map(ids.map((id) => [id, { matrix: m }])), true);
      else if (this.dimMove?.xf) this.setDimMove(null);
    };
    this.doc.linkCopies = (prev, next, arrays, label) => this.linkCopies(prev, next, arrays, label);
    this.doc.followFits = (prev, next, label) => this.followFits(prev, next, label);
    this.doc.followFitsAsync = (prev, next, label, after) => this.followFitsAsync(prev, next, label, after);
    this.buildToolbar();
    this.buildCornerTools();
    this.renderRecent();
    $("recent").addEventListener("contextmenu", (e) => this.recentMenu(e));
    $("bodies-title").addEventListener("contextmenu", (e) => this.bodiesMenu(e));
    $("props").addEventListener("click", (e) => {
      const cmd = ((e.target as HTMLElement).closest?.(".tip-job") as HTMLElement | null)?.dataset.cmd;
      if (cmd) this.run(cmd);
    });
    this.bindViewportEvents();
    new KeyCast($("viewport"), () => this.tool instanceof DrawTool); // (hidden: Ctrl + Shift + F1)
    new Stopwatch($("viewport")); // (hidden: Ctrl + Shift + F5)
    this.calculator = new Calculator($("viewport"));
    this.bindKeys();
    this.bindStatusBar();

    this.doc.onChange(() => this.onDocChange());
    this.doc.onChange(() => this.scheduleAutosave());
    window.yddd?.setMenuKeys?.(menuAccelerators(this.keys));
    window.yddd?.onMenu((cmd) => (cmd.startsWith(OPEN_RECENT) ? void this.openRecent(cmd.slice(OPEN_RECENT.length)) : this.run(cmd)));
    // The menu bar: YDDD's own (menubar.ts) — the shortcuts as they are now, Undo / Redo greyed with nothing to do
    this.menubar = new MenuBar($("menubar"), {
      run: (cmd) => this.run(cmd),
      action: (act) => window.yddd?.appAction(act),
      keyOf: (cmd) => (this.keys[cmd] ?? []).find((k) => !/Mouse\d|Drag$/.test(k)) ?? "",
      enabled: (cmd) => (this.tool instanceof SketchTool ? true : cmd === "edit.undo" ? this.doc.canUndo : cmd === "edit.redo" ? this.doc.canRedo : true),
      recentFiles: () => window.yddd?.recentFiles() ?? Promise.resolve([]),
      openRecent: (file) => void this.openRecent(file),
      clearRecent: () => void window.yddd?.clearRecent(),
    });
    // Unsaved-changes prompt on close is handled by the main process (see setDirty);
    // a beforeunload handler would silently block closing in Electron.

    this.onDocChange();
    this.viewport.fit();
  }

  // ================================================================ ToolHost

  snapStep(e: { ctrlKey: boolean } | null): number {
    return this.viewport.snapping(e) ? this.snap : 0; // Auto snap: unless Ctrl is held; else only while it's held
  }

  hint(text: string): void {
    // Pro layout: just the first part of a hint ("Tool: what to do"), not the list of extras after it.
    $("status-hint").textContent = isPro() ? text.split(" · ")[0] : text;
  }

  /** Pro layout (Ctrl+Shift+P, remembered — a secret: not listed anywhere): less help text — a one-row sketch panel, a small text-only Recent strip, short hints. */
  private togglePro(): void {
    const on = !isPro();
    document.body.classList.toggle("pro", on);
    localStorage.setItem(PRO_KEY, on ? "1" : "0");
    this.toast(on ? "Pro layout" : "Beginner layout");
    if (this.tool instanceof SketchTool) this.tool.refresh();
    else if (!this.tool && !this.op) this.refreshSelection();
  }

  /** The right panel's left edge: drag to resize it (remembered), double-click for the default width. */
  private bindSidebarGrip(): void {
    const grip = $("sidebar-grip"), side = $("sidebar");
    const set = (w: number) => {
      side.style.width = `${Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w)))}px`; // (the viewport follows: it watches its size)
    };
    const saved = Number(localStorage.getItem(SIDEBAR_KEY));
    if (saved) set(saved);
    grip.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      grip.classList.add("drag");
      const x0 = e.clientX, w0 = side.getBoundingClientRect().width;
      const move = (m: PointerEvent) => set(w0 + x0 - m.clientX);
      const up = () => {
        grip.classList.remove("drag");
        grip.removeEventListener("pointermove", move);
        grip.removeEventListener("pointerup", up);
        localStorage.setItem(SIDEBAR_KEY, String(side.getBoundingClientRect().width));
      };
      grip.addEventListener("pointermove", move);
      grip.addEventListener("pointerup", up);
    });
    grip.addEventListener("dblclick", () => {
      side.style.width = "";
      localStorage.removeItem(SIDEBAR_KEY);
    });
  }


  hud(text: string | null, at?: THREE.Vector3, away?: THREE.Vector3): void {
    if (!text || !at) {
      this.hudEl.hidden = true;
      this.hudAnchor = null;
      return;
    }
    this.hudEl.textContent = text;
    this.hudEl.hidden = false;
    this.hudAnchor = at.clone();
    this.hudAway = away?.clone() ?? null;
    this.positionHud();
  }
  /** The label keeps clear of this point's side (see hud). */
  private hudAway: THREE.Vector3 | null = null;

  /** World mm per field unit of `drag`, including its `mul` field. */
  private dragUnit(drag: OpDrag): number {
    const m = drag.mul && this.op?.inputs.find((i) => i.dataset.key === drag.mul);
    return ((this.dragShifted(drag) ? drag.shift!.unit : drag.unit) ?? 1) * (m ? (this.opNum(m) || 0) / 100 : 1);
  }

  /** An op field's number (a % field also takes sizes — see OpField.mm). */
  private opNum(i: OpInput): number {
    return i.dataset.mm !== undefined ? parsePercent(i.value, Number(i.dataset.mm)) : Number(i.value);
  }

  /** Whether the drag's Shift checkbox (see OpDrag.shift) is on. */
  private dragShifted(drag: OpDrag): boolean {
    const box = drag.shift && this.op?.inputs.find((i) => i.dataset.key === drag.shift!.key);
    return !!box && (box as HTMLInputElement).checked;
  }

  /** A drag's `sets` (e.g. Scale's fixed point for the grip grabbed, Shift: the centre) put in its fields; true: one changed. */
  private applyDragSets(drag: OpDrag | undefined, shift: boolean): boolean {
    const given = drag?.sets;
    const sets = typeof given === "function" ? given(this.opValues().values, shift) : given;
    let changed = false;
    for (const [k, v] of Object.entries(sets ?? {})) {
      const input = this.op?.inputs.find((x) => x.dataset.key === k);
      // (a checkbox: ticked or not — e.g. Scale's "From the centre", the gizmo grabbed)
      if (input instanceof HTMLInputElement && input.type === "checkbox") {
        if (input.checked !== !!v) {
          input.checked = !!v;
          changed = true;
        }
      } else if (input && input.value !== String(v)) {
        input.value = String(v);
        changed = true;
      }
    }
    return changed;
  }

  private dragOrigin(drag: OpDrag): V3 {
    return this.dragShifted(drag) ? drag.shift!.origin : drag.origin;
  }

  private dragDir(drag: OpDrag): V3 {
    return this.dragShifted(drag) ? drag.shift!.dir : drag.dir;
  }

  /** (Re)create one handle element per op drag, wired to start a drag on that handle. */
  private buildHandles(n: number): void {
    const c = this.viewport.canvas;
    this.handlesEl.innerHTML = "";
    for (let i = 0; i < n; i++) {
      const h = document.createElement("div");
      h.className = "op-handle";
      h.hidden = true;
      h.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || !this.op?.spec.drag) return;
        e.preventDefault();
        e.stopPropagation();
        h.setPointerCapture(e.pointerId);
        h.classList.add("dragging");
        this.op.anchor = undefined;
        this.op.active = i;
        if (this.applyDragSets(dragsOf(this.op.spec)[i], e.shiftKey)) this.scheduleOpPreview();
        this.opDrag(e);
      });
      h.addEventListener("pointermove", (e) => {
        if (h.hasPointerCapture(e.pointerId) && this.op?.spec.drag) {
          this.opDrag(e);
          this.positionHandle();
        }
      });
      const release = (e: PointerEvent) => {
        if (h.hasPointerCapture(e.pointerId)) h.releasePointerCapture(e.pointerId);
        this.viewport.showSnapMarker(null);
        h.classList.remove("dragging");
        if (this.op) this.op.anchor = undefined;
      };
      h.addEventListener("pointerup", release);
      h.addEventListener("pointercancel", release);
      h.addEventListener("dblclick", (e) => {
        const drag = this.op ? dragsOf(this.op.spec)[i] : undefined, input = drag && this.op!.inputs.find((x) => x.dataset.key === drag.key);
        if (!drag?.dblclick || !input) return;
        e.preventDefault();
        e.stopPropagation();
        const v = drag.dblclick();
        if (typeof v === "string") return this.toast(v, "error");
        input.value = fmt(v);
        this.op!.exact = { key: drag.key, shown: input.value, value: v };
        this.applyOp();
      });
      h.addEventListener("wheel", (e) => c.dispatchEvent(new WheelEvent("wheel", e)), { passive: true });
      this.handlesEl.appendChild(h);
    }
  }


  /** Place each op drag handle at origin + dir * value, rotated to the axis' screen direction. */
  private positionHandle(): void {
    const drags = this.op ? dragsOf(this.op.spec) : [];
    if (this.handlesEl.childElementCount !== drags.length) this.buildHandles(drags.length);
    const r = $("viewport").getBoundingClientRect();
    let lines = "";
    const values = this.op && (drags.some((d) => d.at) || this.op.spec.outline) ? this.opValues().values : {};
    for (const [a, b] of (this.op?.spec.outline?.(values) ?? [])) {
      const sa = this.viewport.toScreen(new THREE.Vector3(...a)), sb = this.viewport.toScreen(new THREE.Vector3(...b));
      lines += `<line x1="${sa.x - r.left}" y1="${sa.y - r.top}" x2="${sb.x - r.left}" y2="${sb.y - r.top}" stroke="#ffd84a" stroke-width="1.5" stroke-opacity="0.8"/>`;
    }
    drags.forEach((drag, i) => {
      const el = this.handlesEl.children[i] as HTMLElement;
      const input = this.op!.inputs.find((inp) => inp.dataset.key === drag.key);
      if (!input) {
        el.hidden = true;
        return;
      }
      // A gizmo handle (OpDrag.gizmo): screen-sized, as the move gizmo — an arm from the middle with its head (stretched
      // while dragged: by how much the value's grown since grabbed), or the ring at the middle
      if (drag.gizmo) {
        const C = new THREE.Vector3(...(drag.at ? drag.at(values) : this.dragOrigin(drag))), sc = this.viewport.toScreen(C);
        const dragging = el.classList.contains("dragging"), pl = drag.plane ? this.gizmoPlane(C, drag) : null;
        const u = drag.look === "ring" ? { x: 0, y: 0 } : drag.plane ? (pl ? { x: 0, y: 0 } : null) : this.gizmoArm(C, drag);
        const grabbed = dragging && this.op!.anchor?.g ? this.op!.anchor : null;
        const stretch = grabbed && grabbed.v > 1e-9 ? Math.min(4, Math.max(0.15, (this.opNum(input) || 0) / grabbed.v)) : 1;
        const cx = (grabbed?.g?.cx ?? sc.x) - r.left, cy = (grabbed?.g?.cy ?? sc.y) - r.top;
        // (a two-axis square: in its plane, halfway along both arms — as the move gizmo's)
        const mx = pl ? (pl[0].x + pl[1].x) * 0.5 * stretch : 0, my = pl ? (pl[0].y + pl[1].y) * 0.5 * stretch : 0;
        const hx = cx + (u?.x ?? 0) * GIZMO_PX * stretch + mx, hy = cy + (u?.y ?? 0) * GIZMO_PX * stretch + my;
        el.className = `op-handle ${drag.look ?? "square"} gizmo${dragging ? " dragging" : ""}`;
        el.textContent = "";
        el.title = drag.title ?? "Drag to change the value";
        el.style.setProperty("--c", drag.color ?? "#1e88ff");
        el.style.left = `${hx}px`;
        el.style.top = `${hy}px`;
        el.style.transform = "";
        el.hidden = !u || (C.clone().project(this.viewport.camera).z > 1 && !dragging);
        if (pl && !el.hidden) {
          const k = 0.14, pts = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([a, b]) => `${hx + k * (a * pl[0].x + b * pl[1].x)},${hy + k * (a * pl[0].y + b * pl[1].y)}`).join(" ");
          lines += `<polygon points="${pts}" fill="${dragging ? "#ff9f1c" : drag.color ?? "#1e88ff"}" fill-opacity="${dragging ? 0.8 : 0.5}" stroke="${dragging ? "#ff9f1c" : drag.color ?? "#1e88ff"}" stroke-opacity="0.9" stroke-width="1"/>`;
        }
        if (u && !el.hidden && drag.look === "square") lines += `<line x1="${cx}" y1="${cy}" x2="${hx}" y2="${hy}" stroke="${dragging ? "#ff9f1c" : drag.color ?? "#1e88ff"}" stroke-width="3" stroke-opacity="0.9" stroke-linecap="round"/>`;
        return;
      }
      const O = new THREE.Vector3(...this.dragOrigin(drag)), D = new THREE.Vector3(...this.dragDir(drag)).normalize();
      const P = drag.at ? new THREE.Vector3(...drag.at(values)) : O.clone().addScaledVector(D, (this.opNum(input) || 0) * this.dragUnit(drag));
      const s = this.viewport.toScreen(P), s1 = this.viewport.toScreen(P.clone().add(D));
      const look = drag.look ?? "arrow";
      const ang = Math.atan2(s1.y - s.y, s1.x - s.x) * (180 / Math.PI) + 90;
      // Off the viewport (the edge's middle out of sight): held just inside its edge, towards where it is — the drag
      // works by how far the mouse moves, not from where; behind the camera: hidden (unless being dragged)
      const M = 18, x = s.x - r.left, y = s.y - r.top;
      const hx = Math.min(Math.max(x, M), r.width - M), hy = Math.min(Math.max(y, M), r.height - M);
      const behind = P.clone().project(this.viewport.camera).z > 1, dragging = el.classList.contains("dragging");
      el.className = `op-handle ${look}${dragging ? " dragging" : ""}${hx !== x || hy !== y ? " pinned" : ""}`;
      el.textContent = look === "arrow" ? "\u21D5" : "";
      el.title = drag.title ?? "Drag to change the value";
      el.style.setProperty("--c", drag.color ?? "#1e88ff");
      el.style.left = `${hx}px`;
      el.style.top = `${hy}px`;
      el.style.transform = look === "arrow" ? `rotate(${ang}deg)` : "";
      // (a grip behind a solid shows too — a path's end grips under Scale: picked through the solid)
      el.hidden = behind && !dragging;
      if (drag.line) {
        const o = this.viewport.toScreen(O);
        lines += `<line x1="${o.x - r.left}" y1="${o.y - r.top}" x2="${s.x - r.left}" y2="${s.y - r.top}" stroke="${drag.color ?? "#1e88ff"}" stroke-width="2" stroke-opacity="0.85"/>`;
      }
    });
    lines += this.positionChoices(r);
    this.linesEl.innerHTML = lines;
  }

  /** Place the op's choice marks (built once per op); returns their lines (SVG) from `from`. */
  private positionChoices(r: DOMRect): string {
    const spec = this.op?.spec ?? null, list = spec?.choices ?? [];
    if (this.choicesOf !== spec) {
      this.choicesOf = spec;
      this.choicesEl.innerHTML = "";
      for (const c of list) {
        const b = document.createElement("button");
        b.className = "op-choice";
        b.textContent = c.label;
        b.title = c.title ?? c.label;
        b.style.setProperty("--c", c.color);
        b.addEventListener("pointerdown", (e) => e.stopPropagation()); // (not a click in the view)
        b.addEventListener("click", () => {
          if (c.pick) return c.pick();
          const input = this.op?.inputs.find((i) => i.dataset.key === c.key);
          if (!input) return;
          input.value = String(c.value);
          input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
          this.positionHandle();
        });
        this.choicesEl.appendChild(b);
      }
    }
    let lines = "";
    list.forEach((c, i) => {
      const el = this.choicesEl.children[i] as HTMLElement;
      const input = this.op!.inputs.find((inp) => inp.dataset.key === c.key);
      el.classList.toggle("on", c.pick ? !!c.on : !!input && Number(input.value) === c.value);
      // (kept inside the view — e.g. +Z above an object filling it — still clickable, its line pointing the way)
      const p = this.viewport.toScreen(new THREE.Vector3(...c.at)), m = 18;
      const s = { x: Math.min(Math.max(p.x, r.left + m), r.right - m), y: Math.min(Math.max(p.y, r.top + m), r.bottom - m) };
      el.style.left = `${s.x - r.left}px`;
      el.style.top = `${s.y - r.top}px`;
      if (c.from) {
        const o = this.viewport.toScreen(new THREE.Vector3(...c.from));
        lines += `<line x1="${o.x - r.left}" y1="${o.y - r.top}" x2="${s.x - r.left}" y2="${s.y - r.top}" stroke="${c.color}" stroke-width="1.5" stroke-opacity="0.45" stroke-dasharray="4 3"/>`;
      }
    });
    return lines;
  }

  private positionHud(): void {
    this.positionHandle();
    if (!this.hudAnchor) return;
    const s = this.viewport.toScreen(this.hudAnchor);
    const r = $("viewport").getBoundingClientRect();
    this.hudEl.style.left = `${s.x - r.left}px`;
    this.hudEl.style.top = `${s.y - r.top}px`;
    // In the quarter beyond the cursor, away from the line coming to it (else: up and right, as the stylesheet has it)
    const a = this.hudAway && this.viewport.toScreen(this.hudAway);
    const dx = a ? s.x - a.x : 0, dy = a ? s.y - a.y : 0;
    this.hudEl.style.transform = a && Math.hypot(dx, dy) > 1 ? `translate(${dx >= 0 ? "14px" : "calc(-100% - 14px)"}, ${dy >= 0 ? "14px" : "calc(-100% - 14px)"})` : "";
  }

  finish(shape: Shape, baseName: string, kind: BodyKind): void {
    // (kernel=native: the tool's shape — made by tools.ts in WASM — read into the doc kernel: a native body)
    if (mn.goesNative(shape) && !isNShape(shape)) {
      this.endTool();
      void mn.nativized(shape).then((s) => this.finish(s, baseName, kind), (e) => this.fail(e));
      return;
    }
    const body = this.doc.makeBody(shape, baseName, kind);
    this.endTool();
    this.doc.commit([...this.doc.bodies, body], `Create ${baseName}`);
    this.setMode("body");
    this.setSelection([{ kind: "body", body: body.id, id: 0 }]);
    this.toast(kind === "face" ? `${body.name} created — press P to push/pull it into a solid` : `${body.name} created`);
  }

  fail(e: unknown): void {
    this.toast(`Failed: ${errorMessage(e)}`, "error");
  }

  /** Shapes made by code not migrated yet (a sketch's faces, the Text tool's letters): native bodies' (kernel=native). */
  private async nativeShapes<T extends Geom>(shapes: T[]): Promise<T[]> {
    if (!nativeBodies()) return shapes;
    return Promise.all(shapes.map((g) => (mn.goesNative(g) && !isNShape(g) ? (mn.nativized(g) as Promise<unknown> as Promise<T>) : g)));
  }

  /** nativeShapes of a map's shapes. */
  private async nativeShapeMap<T extends Geom>(m: Map<number, T>): Promise<Map<number, T>> {
    const ks = [...m.keys()], vs = await this.nativeShapes([...m.values()]);
    return new Map(ks.map((k, i) => [k, vs[i]]));
  }

  /** The open value dialog (Tab properties, STL quality), if any. */
  private valueDialog(): HTMLElement | null {
    return document.getElementById("props-dlg");
  }

  propsDialog(title: string, fields: PropField[], onOk: (values: number[]) => void, okLabel = "Create"): void {
    document.getElementById("props-dlg")?.remove();
    const dlg = document.createElement("form");
    dlg.id = "props-dlg";
    dlg.noValidate = true; // step is only for arrow keys; any value is allowed
    dlg.innerHTML =
      `<h4>${title}</h4>` +
      fields
        .map((f, i) => `<label${f.more ? ` class="more" style="display:none"` : ""}><span>${f.label}</span><input type="number" data-i="${i}" value="${f.value}" step="${f.step ?? "any"}"${f.min !== undefined ? ` min="${f.min}"` : ""}></label>`)
        .join("") +
      (fields.some((f) => f.more) ? `<button type="button" class="more-link" data-act="more" style="background:none;border:0;padding:2px 0;color:inherit;opacity:.7;text-decoration:underline;cursor:pointer;font:inherit;font-size:12px">More…</button>` : "") +
      `<div class="op-buttons"><button type="button" class="btn" data-act="cancel">Cancel</button><button type="submit" class="btn primary">${okLabel}</button></div>`;
    const inputs = [...dlg.querySelectorAll<HTMLInputElement>("input")];
    const close = (): void => {
      dlg.remove();
      $("viewport").focus?.();
    };
    dlg.addEventListener("submit", (e) => {
      e.preventDefault();
      const vals = inputs.map((i) => parseFloat(i.value));
      if (vals.some((v) => !Number.isFinite(v))) return this.toast("Enter a number in every field", "error");
      close();
      onOk(vals);
    });
    dlg.querySelector("[data-act=cancel]")!.addEventListener("click", close);
    dlg.querySelector("[data-act=more]")?.addEventListener("click", (e) => {
      for (const l of dlg.querySelectorAll<HTMLElement>("label.more")) l.style.display = "";
      (e.currentTarget as HTMLElement).remove();
    });
    dlg.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") close();
    });
    $("viewport").appendChild(dlg);
    const at = Math.max(0, fields.findIndex((f) => f.focus));
    if (fields[at]?.more) dlg.querySelector<HTMLElement>("[data-act=more]")?.click(); // (it's behind More…: shown)
    inputs[at]?.focus();
    inputs[at]?.select();
  }

  // ================================================================ commands

  run(cmd: string, recordRecent = true): void {
    // While sketching, only the view may change: Ctrl+Z undoes a sketch step, Exit Sketch ends it.
    if (this.tool instanceof SketchTool && !SKETCH_COMMANDS.has(cmd)) {
      if (cmd === "edit.undo") return this.tool.undo();
      if (cmd === "edit.redo") return this.tool.redo();
      if (cmd === "edit.clearGuides") return this.tool.clearGuides(); // (the sketch's own — on its plane)
      return this.toast("Sketch: click Exit Sketch first (keeps the outlines as faces)", "error");
    }
    // (the operations log: what changes the model — not the view, select modes or help)
    const b = /^(view|mode|help|nav)\./.test(cmd) ? null : opBegin(`command ${cmd}`, undefined, this.opLogOn());
    try {
      this.dispatch(cmd);
      if (recordRecent) this.pushRecent(cmd);
      if (b) opEnd(b);
    } catch (e) {
      if (b) opEnd(b, e);
      this.fail(e);
    }
  }

  /** For the operations log: what's selected — the objects (a mesh: its triangles), and how many faces / edges. */
  private opLogOn(): string {
    if (!this.selection.length) return "";
    const ids = [...new Set(this.selection.map((s) => s.body))], kinds = new Set(this.selection.map((s) => s.kind));
    const names = ids.slice(0, 3).map((id) => {
      const b = this.doc.get(id);
      return b ? `"${b.name.slice(0, 60)}" (${b.kind}${b.kind === "mesh" ? ` ${b.shape.triangleCount} triangles` : ""})` : `#${id}`;
    });
    const parts = kinds.has("body") ? "" : ` — ${this.selection.length} ${[...kinds].join("/")}${this.selection.length > 1 ? "s" : ""}`;
    return names.join(", ") + (ids.length > 3 ? ` + ${ids.length - 3} more` : "") + parts;
  }

  /** Rarely used tools (Revolve / Circular copy / Sweep / Loft / Array copy / Scrape) as small buttons in the viewport's bottom-left corner. */
  private buildCornerTools(): void {
    const box = $("corner-tools");
    const items: [string, string, string][] = [
      ["op.revolve", "revolve", "Revolve a flat face about a line or axis"],
      ["edit.circular", "circular", "Circular copy: copies round an axis — the X / Y / Z axis, a guide line or a circle edge"],
      ["op.sweep", "sweep", "Sweep a flat face along a path or guide line"],
      ["op.loft", "loft", "Loft: a solid through two or more closed outlines — paths or flat faces (a circle to a slot above it)"],
      ["edit.array", "array", "Array copy: several copies in a row — copies, gap between them, direction (to change an array later: its icon in the Bodies panel); with a path selected too (or click a path in its panel): copies along the path"],
      ["op.scrape", "scrape", "Scrape: like a clay loop tool — select a path (the blade), then click the path to slide it along (the route): the solid is cut there"],
    ];
    for (const [cmd, icon, title] of items) {
      const b = document.createElement("button");
      b.dataset.cmd = cmd;
      b.title = title;
      b.innerHTML = ICONS[icon];
      b.addEventListener("click", () => {
        b.blur();
        this.run(cmd);
      });
      box.appendChild(b);
    }
  }

  /**
   * Recent-commands strip (left border). Slots stay put, so a command is always found in the same place:
   * a new one goes at the bottom, or — strip full — takes the slot of the least recently used one.
   */
  private pushRecent(cmd: string): void {
    if (!RECENT_ITEMS.has(cmd)) return;
    this.recentUse = [...this.recentUse.filter((c) => c !== cmd && this.recent.includes(c)), cmd];
    localStorage.setItem(RECENT_USE_KEY, JSON.stringify(this.recentUse));
    if (this.recent.includes(cmd)) return;
    if (this.recent.length < RECENT_MAX) this.recent = [...this.recent, cmd];
    else {
      const old = this.recentUse.find((c) => c !== cmd) ?? this.recent[0];
      this.recent = this.recent.map((c) => (c === old ? cmd : c));
      this.recentUse = this.recentUse.filter((c) => c !== old);
    }
    localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent));
    this.renderRecent();
  }

  /** Take one command (or, with none given, all) off the recent strip; saved. */
  private clearRecent(cmd?: string): void {
    if (!cmd && !this.recent.length) return this.toast("The recent tools strip is already empty");
    this.recent = cmd ? this.recent.filter((c) => c !== cmd) : [];
    this.recentUse = this.recentUse.filter((c) => this.recent.includes(c));
    localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent));
    localStorage.setItem(RECENT_USE_KEY, JSON.stringify(this.recentUse));
    this.renderRecent();
  }

  /** Right-click on the recent strip: a menu at the cursor — remove the tool clicked on (if any), clear them all. */
  private recentMenu(e: MouseEvent): void {
    e.preventDefault();
    const cmd = ((e.target as HTMLElement).closest?.("#recent-list .tb-btn") as HTMLElement | null)?.dataset.cmd;
    const items: { label: string; act: () => void }[] = [];
    if (cmd) items.push({ label: `Remove ${RECENT_ITEMS.get(cmd)?.label ?? "it"}`, act: () => this.clearRecent(cmd) });
    items.push({ label: "Clear recent", act: () => this.clearRecent() });
    this.popupMenu("Recent", items, e.clientX, e.clientY);
  }

  /**
   * The Bodies panel title's menu: every group folded (unfolded when all are), all the paths / all the pictures hidden
   * (shown when all are) — as their group rows' carets and eyes, for all of them at once.
   */
  private bodiesMenu(e: MouseEvent): void {
    e.preventDefault();
    const groups = new Set(this.doc.bodies.map((b) => this.olGroupOf(b)).filter((g): g is string => g !== undefined));
    const items: { label: string; act: () => void }[] = [];
    if (groups.size || this.kept.length) {
      const allShut = [...groups].every((g) => this.olCollapsed.has(g)) && (!this.kept.length || !this.keptOpen);
      items.push({
        label: allShut ? "Expand groups" : "Collapse groups",
        act: () => {
          for (const g of groups) allShut ? this.olCollapsed.delete(g) : this.olCollapsed.add(g);
          if (this.kept.length) this.keptOpen = allShut;
          this.renderOutliner();
        },
      });
    }
    const hideAll = (what: string, ms: Body[]) => {
      if (!ms.length) return;
      const hide = ms.some((b) => !this.hidden.has(b.id));
      items.push({
        label: `${hide ? "Hide" : "Show"} all ${what}`,
        act: () => {
          if (hide && !this.sketchGiveBack(ms.map((b) => b.id), "hidden")) return;
          for (const b of ms) hide ? this.hidden.add(b.id) : this.hidden.delete(b.id);
          this.showHidden();
          this.renderOutliner();
        },
      });
    };
    hideAll("paths", this.doc.bodies.filter((b) => b.kind === "path"));
    hideAll("pictures", this.doc.bodies.filter((b) => b.picture));
    if (!items.length) return;
    this.popupMenu("Bodies", items, e.clientX, e.clientY);
  }

  /** A small pop-up menu at (x, y) (like the view menu): a click picks an item; a click elsewhere or a key closes it. */
  private popupMenu(title: string, items: { label: string; act: () => void }[], x: number, y: number): void {
    document.getElementById("popup-menu")?.remove();
    const menu = document.createElement("div");
    menu.id = "popup-menu";
    menu.className = "popup-menu";
    menu.innerHTML = `<h5>${title}</h5>` + items.map((it, i) => `<button data-i="${i}"><span>${it.label}</span></button>`).join("");
    document.body.appendChild(menu);
    const r = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(x, innerWidth - r.width - 4)}px`;
    menu.style.top = `${Math.min(y, innerHeight - r.height - 4)}px`;
    const close = () => {
      menu.remove();
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Shift") return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    const onDown = (e: PointerEvent) => {
      const b = (e.target as HTMLElement).closest?.("#popup-menu button") as HTMLElement | null;
      if (b && e.button === 0) {
        e.preventDefault();
        e.stopPropagation();
        close();
        items[Number(b.dataset.i)].act();
      } else if (!menu.contains(e.target as Node)) close();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
  }

  /** Put `cmd` just above (or below) `target` in the strip (dragged there); saved. */
  private moveRecent(cmd: string, target: string, after: boolean): void {
    if (cmd === target || !this.recent.includes(cmd) || !this.recent.includes(target)) return;
    const rest = this.recent.filter((c) => c !== cmd);
    rest.splice(rest.indexOf(target) + (after ? 1 : 0), 0, cmd);
    this.recent = rest;
    localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent));
    this.renderRecent();
  }

  private renderRecent(): void {
    const box = $("recent-list");
    box.innerHTML = "";
    for (const cmd of this.recent) {
      const it = RECENT_ITEMS.get(cmd)!;
      const b = document.createElement("button");
      b.className = "tb-btn";
      b.dataset.cmd = cmd;
      b.title = this.toolTitle(it) + " · drag to reorder · right-click: remove / clear";
      b.innerHTML = `${ICONS[it.icon]}<span>${it.label}</span>`;
      b.addEventListener("click", () => {
        b.blur();
        this.run(cmd); // (counts as a use; the slots don't move)
      });
      // Drag onto another button to reorder: drops above or below it (the line shows which).
      b.draggable = true;
      b.addEventListener("dragstart", (e) => {
        e.dataTransfer!.setData("text/yddd-recent", cmd);
        e.dataTransfer!.effectAllowed = "move";
        // (a small drag image — just the icon, the label in the pro layout — not the whole button)
        const ghost = document.createElement("div");
        ghost.className = "recent-drag-ghost";
        ghost.innerHTML = document.body.classList.contains("pro") ? `<span>${it.label}</span>` : ICONS[it.icon];
        document.body.appendChild(ghost);
        e.dataTransfer!.setDragImage(ghost, 8, 8);
        window.setTimeout(() => ghost.remove(), 0);
        b.classList.add("dragging");
      });
      b.addEventListener("dragend", () => b.classList.remove("dragging"));
      const below = (e: DragEvent) => {
        const r = b.getBoundingClientRect();
        return e.clientY > r.top + r.height / 2;
      };
      b.addEventListener("dragover", (e) => {
        if (!e.dataTransfer?.types.includes("text/yddd-recent")) return;
        e.preventDefault();
        b.classList.toggle("drop-before", !below(e));
        b.classList.toggle("drop-after", below(e));
      });
      b.addEventListener("dragleave", () => b.classList.remove("drop-before", "drop-after"));
      b.addEventListener("drop", (e) => {
        e.preventDefault();
        b.classList.remove("drop-before", "drop-after");
        const moved = e.dataTransfer!.getData("text/yddd-recent");
        if (moved) this.moveRecent(moved, cmd, below(e));
      });
      box.appendChild(b);
    }
    this.renderToolbarState();
  }

  private dispatch(cmd: string): void {
    switch (cmd) {
      case "mode.body": return this.setMode("body");
      case "mode.face": return this.setMode("face");
      case "mode.edge": return this.setMode("edge");

      case "tool.box": return this.startTool(new BoxTool(this).start());
      case "tool.cylinder": return this.startTool(new CylinderTool(this).start());
      case "tool.sphere": return this.startTool(new SphereTool(this).start());
      case "tool.cone": return this.startTool(new ConeTool(this).start());
      case "tool.rectangle": return this.startTool(new BoxTool(this, true).start());
      case "tool.circle": return this.startTool(new CylinderTool(this, true).start());
      case "tool.polygon": return this.startTool(new PolygonTool(this, true).start());
      case "tool.text": return void this.startText();
      case "tool.sketch": return this.startSketch();

      case "op.pushpull": return this.opPushPull();
      case "macro.box": return macros.opBoxFromFace(this);
      case "macro.lidIn": return macros.openBoxLid(this, false, macros.selectedLidBox(this));
      case "macro.lidOver": return macros.openBoxLid(this, true, macros.selectedLidBox(this));
      case "macro.dividers": return macros.openDividers(this, macros.selectedLidBox(this));
      case "macro.battery": return macros.openBatteryCase(this);
      case "macro.nutBolt": return macros.openNutBolt(this);
      case "macro.gridfinity": return macros.openGridfinityBin(this);
      case "macro.baseplate": return macros.openGridfinityBaseplate(this);
      case "macro.gear": return macros.openGear(this);
      case "macro.random": return macros.openRandom(this);
      case "op.fillet": return this.selDot >= 0 ? this.opRoundTip() : this.opEdges("fillet");
      case "op.chamfer": return this.opEdges("chamfer");
      case "op.shell": return this.opShell();
      case "op.tube": return this.opTube();
      case "op.shell2": return this.opShell2();
      case "op.tube2": return this.opTube2();
      case "op.thread": return this.opThread();
      case "op.curveFace": return this.opCurveFace();
      case "op.project": return this.opProject();
      case "op.close": return this.closeOpenings();
      case "op.offset": return this.opOffset();
      case "op.revolve": return this.opRevolve();
      case "op.sweep": return this.opSweep();
      case "op.loft": return this.opLoft();
      case "op.fitPaths": return this.fitToPaths();
      case "op.thicken": return this.opThicken();
      case "op.sand": return this.opSand();
      case "op.smoothFaces": return this.smoothSelectedFaces();
      case "op.growToSolid": return this.growSelectedFaces();
      case "op.smoothTip": return this.smoothTipOp();
      case "op.hull": return this.opHull();
      case "op.scrape": return this.opScrape();
      case "op.cut": return this.startCut();
      case "op.splitFace": return this.startSplitFace();
      case "tool.guide": return this.startGuide();
      case "tool.measure": return this.startMeasure();
      case "tool.label": return this.startLabel();
      case "tool.divideFace": return this.startDivideFace();
      case "edit.clearGuides":
        if (!this.doc.guides.length) return this.toast("No guide lines");
        this.selGuide = -1;
        return this.doc.setGuides([], "Clear guides");

      case "op.bump": return this.opBump();
      case "op.punch": return this.opPunch();
      case "bool.union": return this.boolean("union");
      case "bool.unionHollow": return this.boolean("union", undefined, true);
      case "bool.subtract": return this.boolean("subtract");
      case "bool.intersect": return this.boolean("intersect");

      case "xf.move":
        if (this.selDot >= 0) return this.opPullToPoint();
        if (this.selGuide >= 0 && !this.selection.length) return this.startGuideMove();
        // (a path's lines in Edge mode: the whole path moves — it is only its lines)
        return this.mode === "edge" && this.selection.some((s) => s.kind === "edge" && this.doc.get(s.body)?.kind !== "path") ? this.startEdgeMove() : this.startTransform("translate");
      case "xf.rotate": return this.startTransform("rotate");
      case "xf.scale": return this.opScale();
      case "xf.moveFrom": return this.startPointMove();
      case "xf.rotateFrom": return this.startPointRotate();
      case "xf.repeat": return this.repeatLast();

      case "edit.undo": return this.undoRedo("undo");
      case "edit.redo": return this.undoRedo("redo");
      case "edit.delete": return this.deleteSelected();
      case "edit.duplicate": return this.duplicate();
      case "edit.copy": return this.copySelection();
      case "edit.paste": return void this.paste();
      case "edit.array": return this.arrayCopy();
      case "edit.circular": return this.circularCopy();
      case "edit.mirror": return this.mirrorCopy();
      case "edit.arrayChange": return this.arrayCopy(true);
      case "edit.group": return this.groupSelected();
      case "edit.ungroup": return this.ungroupSelected();
      case "edit.hide": return this.hideSelected();
      case "edit.toMesh": return this.convertToMesh();
      case "edit.faceColor": return this.colorFaces();
      case "body.unlock": return this.located !== null ? this.lockBodies([this.located], false) : undefined;
      case "edit.selectAll":
        this.setMode("body");
        return this.setSelection(this.doc.bodies.filter((b) => !this.hidden.has(b.id) && !b.locked).map((b) => ({ kind: "body", body: b.id, id: 0 })));

      case "view.fit": return this.viewport.fit();
      case "view.fitSelection": return this.viewport.fit(this.selectedBodyIds());
      // (Settings → Orbit around: Selection — about it, as an orbit is: it keeps its place on screen)
      case "view.top": return this.viewport.setView("top", this.turnPivot());
      case "view.front": return this.viewport.setView("front", this.turnPivot());
      case "view.right": return this.viewport.setView("right", this.turnPivot());
      case "view.iso": return this.viewport.setView("iso", this.turnPivot());
      case "view.flip": return this.viewport.flipView(this.turnPivot());
      case "view.xray":
        this.viewport.setXray(!this.viewport.xray);
        this.toast(this.viewport.xray ? "X-ray on (semi-transparent solids)" : "X-ray off (opaque solids)");
        this.renderToolbarState();
        return;

      case "file.new": void this.fileNew(); return;
      case "file.open": void this.fileOpen(); return;
      case "file.openPicture": void this.fileOpenPicture(); return;
      case "file.save": void this.fileSave(false); return;
      case "file.saveAs": void this.fileSave(true); return;
      case "file.saveAndClose":
        void this.fileSave(false).then(() => {
          if (!this.doc.dirty) window.yddd.closeNow();
        });
        return;
      case "file.importStep": void this.fileImportStep(); return;
      case "file.importStl": void this.fileImportStl(); return;
      case "file.exportStep": void this.fileExport("step"); return;
      case "file.exportStl": void this.fileExport("stl"); return;
      case "file.export3mf": void this.fileExport("3mf"); return;
      case "file.exportImage": void this.fileExportImage(); return;
      case "file.settings": return this.settingsDialog();

      case "help.shortcuts": return this.toggleHelp();
      case "help.keys": return openKeysPanel({ keys: () => this.keys, setKeys: (k) => this.setKeys(k), run: (cmd) => this.run(cmd) });
      case "help.birdhouse": return this.toggleTutorial(BIRD_HOUSE);
      case "help.calculator": return this.calculator.toggle();
      case "help.cablebox": return this.toggleTutorial(CABLE_STORAGE_BOX);
      case "help.house": return this.toggleTutorial(HOUSE);
      case "help.planter": return this.toggleTutorial(PLANTER);
      case "help.propeller": return this.toggleTutorial(PROPELLER);
      case "view.hidePaths": return this.showAllOf("path", false);
      case "view.showPaths": return this.showAllOf("path", true);
      case "view.hidePictures": return this.showAllOf("picture", false);
      case "view.showPictures": return this.showAllOf("picture", true);
      case "view.menu": return this.showViewMenu();
      case "view.pro": return this.togglePro();
      case "view.clearRecent": return this.clearRecent();
    }
  }

  /** Leave whatever interactive state we're in (tool, op panel, gizmo). */
  private endInteractions(): void {
    this.endTool();
    this.cancelOp();
    this.stopTransform();
  }

  // ================================================================ selection

  /** The canvas cursor when no tool is picking: in Edge mode, the arrow with an "E". */
  private selCursor(): string {
    return this.mode === "edge" ? EDGE_CURSOR : "default";
  }

  setMode(mode: SelMode): void {
    if (mode !== this.mode) {
      if (this.xf?.edges) this.stopTransform();
      if (mode === "body") {
        const ids = [...new Set(this.selection.map((s) => s.body))];
        this.selection = ids.map((id) => ({ kind: "body", body: id, id: 0 }));
      } else {
        this.selection = this.selection.filter((s) => s.kind === mode);
      }
      this.mode = mode;
      this.hover = null;
      if (!this.tool && !this.op) this.viewport.canvas.style.cursor = this.selCursor();
    }
    this.refreshSelection();
  }

  setSelection(items: SelItem[]): void {
    const before = new Set(this.selection.map((s) => s.body));
    this.selection = items.filter((s) => !this.doc.get(s.body)?.locked);
    // Picked anywhere but the Bodies panel (the view, a tool, Select all…): its row to the panel's middle
    const added = this.selection.find((s) => !before.has(s.body));
    if (added && !this.olFromPanel) this.olScrollTo = added.body;
    this.located = null;
    if (items.length) this.selDot = -1;
    if (items.length) this.clearGuideGroup();
    this.refreshSelection();
    if (this.xf?.guide !== undefined) {
      // Clicking another guide moves the gizmo to it; anything else ends the guide move.
      if (this.selGuide >= 0 && !items.length) this.startGuideMove(true);
      else this.stopTransform();
    } else if (this.xf?.edges) {
      if (items.some((s) => s.kind === "edge")) this.startEdgeMove(true);
      else this.stopTransform();
    } else if (this.xf) {
      const ids = this.selectedBodyIds();
      // (the gizmo a picture brought up: gone when the selection isn't only pictures any more)
      if (this.xfForPictures && !this.onlyPicturesSelected()) {
        this.xfForPictures = false;
        this.stopTransform();
      } else if (ids.length) this.startTransform(this.xf.mode, true);
      else this.stopTransform();
    } else if (!this.op && !this.tool && this.onlyPicturesSelected()) {
      // Pictures are placed, not modelled: selected, the move gizmo comes up at once (its own move session)
      this.startTransform("translate");
      this.xfForPictures = !!this.xf;
    }
  }

  /** The selection is only pictures (selected whole — a picture always is). */
  private onlyPicturesSelected(): boolean {
    return this.selection.length > 0 && this.selection.every((s) => s.kind === "body" && !!this.doc.get(s.body)?.picture);
  }

  selectedBodyIds(): number[] {
    return [...new Set(this.selection.map((s) => s.body))];
  }

  private click(e: PointerEvent): void {
    // (a move / turn still being made — a heavy solid's, seconds in the doc kernel: the click waits for it — clicking
    // the empty space, which ends the move, ended it before it was in and it was dropped — user 2026-12-17)
    if (this.xfPending) {
      this.xfClickAfter = e;
      return;
    }
    if (this.mode === "body") this.bodyClick = { at: e.timeStamp, body: this.viewport.pick(e.clientX, e.clientY, "body")?.body ?? -1 };
    this.clearGuideGroup();
    if (this.selDim >= 0) {
      this.selDim = -1;
      this.showDimensions();
    }
    // The selected flat face's centre dot: select it (G then pulls the face to a point).
    const dot = this.xf || e.shiftKey || e.ctrlKey ? -1 : this.dotAt(e);
    if (dot >= 0) {
      if (this.selGuide >= 0) {
        this.selGuide = -1;
        this.showGuides();
      }
      this.selDot = dot;
      this.setSelection([]);
      this.hint(this.dots[dot].tip ? "Tip selected · F rounds it · Esc deselects" : "Centre point selected · G pulls the face to a point: a cone (a circle) or a pyramid · Esc deselects");
      return;
    }
    this.selDot = -1;
    const g = this.viewport.guideAt(e.clientX, e.clientY);
    if (g !== this.selGuide) {
      this.selGuide = g;
      this.showGuides();
    }
    if (g >= 0) {
      this.setSelection([]);
      this.hint("Guide line selected · G moves it · Shift+D copies it · Shift+P divides the faces it runs across · Del removes it");
      return;
    }
    // Moving solids (G): a click on a round / slanted edge turns the gizmo to it — slide along its axis / the edge.
    if (this.xf?.mode === "translate" && this.xf.ids.length && !this.xf.edges && this.xf.guide === undefined && !e.shiftKey && !e.ctrlKey) {
      const round = this.slideEdgeAt(e);
      if (round) return this.startTransform("translate", true, round.point, round.frame);
    }
    const pick = this.pickInMode(e);
    let item: SelItem | null = pick ? { kind: pick.kind, body: pick.body, id: pick.id } : null;
    // Two solids in the same place (e.g. a copy not moved yet): stay on the selected one instead of flipping to its twin.
    const sel = this.selection.length === 1 && this.selection[0].kind === "body" ? this.selection[0].body : null;
    if (pick && item && this.mode === "body" && sel !== null && item.body !== sel && !e.shiftKey && !e.ctrlKey) {
      const own = this.viewport.pick(e.clientX, e.clientY, "body", sel);
      const tol = (1e-4 * Math.max(1, this.viewport.camera.position.distanceTo(pick.point))) / this.viewport.depthScale;
      if (own && own.point.distanceTo(pick.point) < tol) item = { kind: "body", body: sel, id: 0 };
    }
    if (!item) {
      // (on a selected face's edge where it's the solid's outline on screen, the click can just miss the solid)
      const edge = e.shiftKey || e.ctrlKey ? null : this.selectedEdgeHit(e);
      if (edge) {
        this.setMode("edge");
        this.setSelection([edge]);
        return;
      }
      // Face mode, on an edge where it's the outline: the face along it turned most towards the camera.
      const face = this.mode === "face" ? this.outlineFaceAt(e) : null;
      if (face) this.setSelection(e.shiftKey || e.ctrlKey ? [...this.selection.filter((s) => !sameItem(s, face)), face] : [face]);
      else if (!e.shiftKey) this.setSelection([]);
      return;
    }
    // Face mode, on a piece of a smoothly joined surface (a tube swept along a Curve): the whole solid, in Solid mode.
    const whole = this.wholeSolidOf(item);
    if (whole) {
      this.setMode("body");
      const exists = this.selection.some((s) => sameItem(s, whole));
      this.setSelection(!(e.shiftKey || e.ctrlKey) ? [whole] : exists ? this.selection.filter((s) => !sameItem(s, whole)) : [...this.selection, whole]);
      return;
    }
    // Edge mode, on a line of a path: the whole path, all its lines / arcs (Shift: added / taken off).
    const pathBody = item.kind === "edge" ? this.doc.get(item.body) : undefined;
    if (pathBody?.kind === "path") {
      const all: SelItem[] = pathBody.shape.edges.map((x) => ({ kind: "edge", body: pathBody.id, id: x.hashCode }));
      const rest = this.selection.filter((s) => s.body !== pathBody.id);
      const add = e.shiftKey || e.ctrlKey, had = this.selection.some((s) => s.body === pathBody.id);
      this.setSelection(add ? (had ? rest : [...rest, ...all]) : all);
      if (!add || !had) this.hint(`Path "${pathBody.name}" (${all.length} ${all.length === 1 ? "line" : "lines / arcs"}) · G move · Del delete · Shift+click another: add it`);
      return;
    }
    // Edge mode, a double click on an edge: it and the edges running on from it smoothly (the short pieces of a long
    // curve, e.g. where a spout meets a pot), all selected (Shift: added to the selection).
    const twice = item.kind === "edge" && this.lastEdgeClick?.body === item.body && this.lastEdgeClick.id === item.id && e.timeStamp - this.lastEdgeClick.at < 450;
    this.lastEdgeClick = item.kind === "edge" && !twice ? { body: item.body, id: item.id, at: e.timeStamp } : null;
    if (twice && this.mode === "edge") {
      const add = e.shiftKey || e.ctrlKey;
      const take = (chain: SelItem[]) => {
        this.setSelection(add ? [...this.selection.filter((s) => !chain.some((c) => sameItem(c, s))), ...chain] : chain);
        this.hint(`${chain.length} connected edges · F fillet · Shift+F chamfer · double-click another edge: add Shift`);
      };
      const cb = this.doc.get(item.body);
      if (cb && isBrep(cb) && mn.goesNative(cb.shape)) {
        // (kernel=native: the chain from the doc kernel — the click selects as usual now, the chain once it has come,
        // if that edge is still selected)
        void mp.edgeChainIds(cb.shape, item.id).then((ids) => {
          if (ids.length > 1 && this.doc.get(item.body) === cb && this.selection.some((s) => sameItem(s, item))) take(ids.map((id) => ({ kind: "edge" as const, body: item.body, id })));
        }, (err) => console.warn("edge chain:", err));
      } else {
        const chain = this.edgeChainOf(item);
        if (chain.length > 1) return take(chain);
      }
    }
    // Edge mode, on an edge of a hole's rim: the whole rim (Shift: added); a click on an edge of the
    // selected rim: just that edge (e.g. to fillet one side).
    const rim = item.kind === "edge" && this.mode === "edge" ? this.holeRimOf(item) : null;
    if (rim && rim.length > 1) {
      const inSel = (x: SelItem) => this.selection.some((s) => sameItem(s, x));
      const add = e.shiftKey || e.ctrlKey;
      if (!add && this.selection.length === rim.length && rim.every(inSel)) {
        this.setSelection([item]);
        this.hint("One edge of the hole's rim · click another edge of it for the whole rim again");
        return;
      }
      if (!add || !inSel(item)) {
        this.setSelection(add ? [...this.selection.filter((s) => !rim.some((r) => sameItem(r, s))), ...rim] : rim);
        this.hint(`Hole rim (${rim.length} edges) · S resize · Del fill · F fillet the rim · click an edge of it again: just that edge · Shift+click another hole: add it`);
        return;
      }
    }
    if (e.shiftKey || e.ctrlKey) {
      const exists = this.selection.some((s) => sameItem(s, item));
      this.setSelection(exists ? this.selection.filter((s) => !sameItem(s, item)) : [...this.selection, item]);
    } else if (this.mode === "body" && this.selection.length === 1 && sameItem(this.selection[0], item)) {
      // Second click on the selected solid: drill down to the edge (if close to one) or face under the cursor.
      // (Only on that body: another solid in the same place — e.g. a copy — must not get in the way.)
      // (in the middle of a narrow face, both its long edges near: the face)
      const sub = this.viewport.drillPick(e.clientX, e.clientY, item.body);
      if (sub && sub.body === item.body && sub.kind !== "body" && !this.wholeSolidOf(sub)) {
        this.setMode(sub.kind === "edge" ? "edge" : "face");
        this.setSelection([{ kind: sub.kind, body: sub.body, id: sub.id }]);
      }
    } else {
      // Face mode: a click near an edge of a selected face switches to Edge mode with that edge.
      const edge = this.mode === "face" ? this.selectedEdgeHit(e) : null;
      if (edge) this.setMode("edge");
      this.setSelection([edge ?? item]);
    }
  }

  /** The whole solid for a face that is a piece of a smoothly joined surface (see smoothSurfaceFaces), else null. */
  /** What a click picks in the current mode — in Edge mode, inside a picture (no edge near): the picture. */
  private pickInMode(e: PointerEvent | MouseEvent): VpPick | null {
    const pick = this.viewport.pick(e.clientX, e.clientY, this.mode);
    if (pick || this.mode !== "edge") return pick;
    const w = this.viewport.pick(e.clientX, e.clientY, "body");
    return w && this.doc.get(w.body)?.picture ? w : null;
  }

  private wholeSolidOf(item: { kind: string; body: number; id: number }): SelItem | null {
    const b = this.doc.get(item.body);
    if (b?.picture) return { kind: "body", body: item.body, id: 0 }; // (a picture: always whole, in any mode)
    if (item.kind !== "face" || b?.kind !== "solid" || !isBrep(b)) return null;
    // (kernel=native: from the body's full facts — not here yet: the face now, they're asked for)
    const smooth = mn.goesNative(b.shape) ? mp.smoothFacesNow(b.shape) : smoothSurfaceFaces(b.shape);
    return smooth?.has(item.id) ? { kind: "body", body: item.body, id: 0 } : null;
  }

  /** The last click in Solid mode: when, on which solid (a double-click's second click may have drilled down to its face / edge since). */
  private bodyClick = { at: -Infinity, body: -1 };
  /** The last click on an edge (to tell a double click). */
  private lastEdgeClick: { body: number; id: number; at: number } | null = null;

  /** Edge `item` and the edges running on from it smoothly (see edgeChain, meshEdgeChain); [] if its body has neither a B-rep nor mesh faces. */
  private edgeChainOf(item: SelItem): SelItem[] {
    const b = this.doc.get(item.body);
    if (b?.kind === "mesh" && meshHasFaces(b.shape)) return meshEdgeChain(b.shape, item.id).map((id) => ({ kind: "edge" as const, body: item.body, id }));
    if (!b || !isBrep(b)) return [];
    try {
      return edgeChain(b.shape, item.id).map((id) => ({ kind: "edge" as const, body: item.body, id }));
    } catch {
      return [];
    }
  }

  /** All the edges of the hole's rim that edge `item` is on (any shape of hole), or null if it isn't a hole's rim. */
  private holeRimOf(item: SelItem): SelItem[] | null {
    const b = this.doc.get(item.body);
    if (!b || b.kind !== "solid" || !isBrep(b)) return null;
    // (kernel=native: asked for in the doc kernel — not known yet: the edge alone now, its rim added when it's known)
    if (isNShape(b.shape) && !this.loopFacts.get(b.shape)?.has(item.id)) {
      this.rimLater(b.shape, item);
      return null;
    }
    const hole = this.holeOfEdge(b.shape, item.id);
    return hole ? hole.rim.map((id) => ({ kind: "edge" as const, body: item.body, id })) : null;
  }

  /**
   * kernel=native: round rims / holes of native bodies' edges (kernel.ts roundRim / holeAt, asked for in the doc kernel
   * — mainNativeHoles), by shape and edge id; selectedRims / selectedHoles / holeRimOf read them.
   */
  private loopFacts = new WeakMap<object, Map<number, { rim: RoundRim | null; hole: HoleLoop | null }>>();
  private async askLoops(shape: Shape, edgeIds: number[]): Promise<void> {
    const m = this.loopFacts.get(shape) ?? new Map<number, { rim: RoundRim | null; hole: HoleLoop | null }>();
    this.loopFacts.set(shape, m);
    await Promise.all(edgeIds.filter((id) => !m.has(id)).map(async (id) => {
      const [rim, hole] = await Promise.all([mh.rimAsync(shape, id), mh.holeAsync(shape, id)]);
      // (Resize hole's handle: its first wall's axis, asked for now too)
      if (hole) await nx.faceAxisAsync(shape, hole.walls[0] ?? hole.faces[0]);
      m.set(id, { rim, hole });
    }));
  }
  /** kernel.ts roundRim (a native body's as asked for: see loopFacts). */
  private rimOfEdge(shape: Shape, id: number): RoundRim | null {
    const f = isNShape(shape) ? this.loopFacts.get(shape)?.get(id) : undefined;
    return f ? f.rim : roundRim(shape, id);
  }
  /** kernel.ts holeAt (a native body's as asked for: see loopFacts). */
  private holeOfEdge(shape: Shape, id: number): HoleLoop | null {
    const f = isNShape(shape) ? this.loopFacts.get(shape)?.get(id) : undefined;
    return f ? f.hole : holeAt(shape, id);
  }
  /** The edge's hole asked for, then its whole rim selected if the edge still is (as a click on it does: holeRimOf). */
  private rimLater(shape: Shape, item: SelItem): void {
    const version = this.doc.version;
    void this.askLoops(shape, [item.id]).then(() => {
      if (this.doc.version !== version || this.mode !== "edge" || !this.selection.some((s) => sameItem(s, item))) return;
      const rim = this.holeRimOf(item);
      if (!rim || rim.length < 2) return;
      this.setSelection([...this.selection.filter((s) => !rim.some((r) => sameItem(r, s))), ...rim]);
      this.hint(`Hole rim (${rim.length} edges) · S resize · Del fill · F fillet the rim · click an edge of it again: just that edge · Shift+click another hole: add it`);
    }, (e) => console.warn("hole rim:", e));
  }
  /**
   * The selection only edges, some on native bodies whose rims / holes aren't known: asked for now (true), then
   * `again` (if the selection and the model are still the same).
   */
  private needLoops(again: () => void): boolean {
    if (!this.selection.length || this.selection.some((x) => x.kind !== "edge")) return false;
    const todo = new Map<Shape, number[]>();
    for (const x of this.selection) {
      const b = this.doc.get(x.body);
      if (!b || b.kind !== "solid" || !isBrep(b) || !isNShape(b.shape) || this.loopFacts.get(b.shape)?.has(x.id)) continue;
      todo.set(b.shape, [...(todo.get(b.shape) ?? []), x.id]);
    }
    if (!todo.size) return false;
    const sel = this.selection, version = this.doc.version;
    void Promise.all([...todo].map(([sh, ids]) => this.askLoops(sh, ids))).then(() => this.selection === sel && this.doc.version === version && again(), (e) => this.fail(e));
    return true;
  }

  /** Smart object select: right-click on a solid switches to Solid mode and selects it (Shift/Ctrl toggles). */
  private rightClick(e: PointerEvent): void {
    const pick = this.viewport.pick(e.clientX, e.clientY, "body");
    if (!pick) {
      // Empty space (no guide either) clears the selection, like a left click.
      if (e.shiftKey || e.ctrlKey || this.viewport.guideAt(e.clientX, e.clientY) >= 0) return;
      if (this.selDim >= 0) {
        this.selDim = -1;
        this.showDimensions();
      }
      if (this.selGuide >= 0) {
        this.selGuide = -1;
        this.showGuides();
      }
      this.clearGuideGroup();
      this.setSelection([]);
      return;
    }
    const item: SelItem = { kind: "body", body: pick.body, id: 0 };
    this.setMode("body");
    if (e.shiftKey || e.ctrlKey) {
      const exists = this.selection.some((s) => sameItem(s, item));
      this.setSelection(exists ? this.selection.filter((s) => !sameItem(s, item)) : [...this.selection, item]);
    } else {
      this.setSelection([item]);
    }
  }

  /** In Face mode: the edge near the cursor (generous tolerance) if it bounds one of the selected faces. */
  /** The face along the edge under the cursor that faces the camera most (for clicks just off a solid's outline). */
  private outlineFaceAt(e: PointerEvent): SelItem | null {
    const hit = this.viewport.pick(e.clientX, e.clientY, "edge");
    const body = hit && this.doc.get(hit.body);
    if (!hit || !body || !isBrep(body)) return null;
    const eye = this.viewport.camera.position;
    let best: SelItem | null = null, bestDot = -Infinity;
    // (kernel=native: the edge's faces from the facts — mainNativePaths edgeFacesNow)
    const nat = mp.edgeFacesNow(body.shape, hit.id);
    if (nat) {
      for (const f of nat) {
        const to = new THREE.Vector3(eye.x - f.center[0], eye.y - f.center[1], eye.z - f.center[2]).normalize();
        const d = f.normal[0] * to.x + f.normal[1] * to.y + f.normal[2] * to.z;
        if (d > bestDot) [best, bestDot] = [{ kind: "face", body: hit.body, id: f.id }, d];
      }
      return best;
    }
    for (const f of body.shape.faces) {
      if (!faceEdgeIds(body.shape, f.hashCode).has(hit.id)) continue;
      const c = f.center, n = f.normalAt(c);
      const to = new THREE.Vector3(eye.x - c.x, eye.y - c.y, eye.z - c.z).normalize();
      const d = n.x * to.x + n.y * to.y + n.z * to.z;
      if (d > bestDot) [best, bestDot] = [{ kind: "face", body: hit.body, id: f.hashCode }, d];
    }
    return best;
  }

  private selectedEdgeHit(e: PointerEvent): SelItem | null {
    if (this.mode !== "face" || !this.selection.length) return null;
    if (this.selEdgeCache?.sel !== this.selection) {
      const edges = new Map<number, Set<number>>();
      for (const s of this.selection) {
        const body = this.doc.get(s.body);
        if (s.kind !== "face" || !body || !isBrep(body)) continue;
        const set = edges.get(s.body) ?? new Set<number>();
        for (const id of mp.faceEdgeIdsNow(body.shape, s.id) ?? faceEdgeIds(body.shape, s.id)) set.add(id);
        edges.set(s.body, set);
      }
      this.selEdgeCache = { sel: this.selection, edges };
    }
    const edges = this.selEdgeCache.edges;
    const hit = this.viewport.pickEdgeAmong(e.clientX, e.clientY, FACE_EDGE_PICK_PX, (b, id) => !!edges.get(b)?.has(id));
    return hit ? { kind: "edge", body: hit.body, id: hit.id } : null;
  }

  private refreshSelection(): void {
    this.viewport.setHighlight(this.located !== null ? [{ kind: "body", body: this.located, id: 0 }] : this.selection, this.hover);
    this.viewport.setMeshTags(this.selectedBodyIds().filter((id) => this.doc.get(id)?.kind === "mesh"));
    this.updateDots();
    this.renderProps(); // (first: it sets the Bodies panel's height — the outliner scrolls a row to its middle)
    this.renderOutliner();
    this.renderToolbarState();
    if (!this.tool && !this.op) this.hint(this.xf ? "Drag the gizmo handles · Esc to finish" : this.modeHint());
    $("status-mode").textContent = { body: "Solid", face: "Face", edge: "Edge" }[this.mode] + " mode";
  }

  // ================================================================ viewport input

  private bindViewportEvents(): void {
    window.addEventListener("pointermove", (e) => (this.pointer = { x: e.clientX, y: e.clientY }), true);
    const c = this.viewport.canvas;
    // While a value dialog (Tab) is open the model waits for it: left clicks in the viewport don't
    // reach the tool, the gizmo or picking, and only put the focus back in the dialog. Orbit, pan
    // and zoom still work.
    c.parentElement!.addEventListener("pointerdown", (e) => {
      const dlg = this.valueDialog();
      if (!dlg || e.target !== c || e.button !== 0 || e.shiftKey || e.altKey) return;
      e.preventDefault(); // no mousedown: the dialog keeps the focus
      e.stopPropagation();
      if (!dlg.contains(document.activeElement)) dlg.querySelector<HTMLInputElement>("input")?.focus();
    }, { capture: true });
    c.addEventListener("pointermove", (e) => {
      if (this.valueDialog()) return;
      if (this.tool) {
        this.tool.move(e);
        return;
      }
      this.updateCoords(e);
      if (this.boxFrom && e.buttons & 1) return this.dragBox(e);
      if (this.op) {
        const op = this.op;
        if (op.spec.hover && !this.opHoverQueued) {
          this.opHoverQueued = true;
          requestAnimationFrame(() => {
            this.opHoverQueued = false;
            if (this.op === op) op.spec.hover!(this.lastPointer ?? e);
          });
        }
        this.lastPointer = e;
        return;
      }
      // (a view drag — orbit / pan / zoom: no hover picking, the CPU's for the view)
      if (e.buttons && !this.boxFrom) return;
      // Coalesce hover picking to one per frame.
      if (!this.hoverQueued) requestAnimationFrame(() => this.processHover());
      this.hoverQueued = e;
    });
    c.addEventListener("pointerdown", (e) => {
      if (e.button === 0 && !e.altKey) this.chord = null; // (a click in the viewport: drawing with the first key's tool)
      if (e.button === 2) {
        this.tool?.rightDown?.(e);
        const toolTakes = !!this.tool?.rightClick;
        this.rightDownAt = (this.tool && !toolTakes) || this.op || this.viewport.gizmoHot ? null : { x: e.clientX, y: e.clientY };
        return;
      }
      if (e.button !== 0 || e.altKey) return; // Alt + drag orbits the view
      if (this.tool) {
        this.tool.down(e);
        return;
      }
      if (this.op?.spec.pick && !this.viewport.gizmoHot) {
        this.downAt = { x: e.clientX, y: e.clientY }; // a click picks (see pointerup)
        return;
      }
      if (this.op?.spec.drag && !e.shiftKey) {
        this.applyOp(); // click in the viewport confirms the dragged value
        return;
      }
      if (this.viewport.gizmoHot || this.op) return;
      this.downAt = { x: e.clientX, y: e.clientY };
      // (a drag from here: a selection box — in Solid mode, Edge mode for paths, Face mode for faces; not a view-moving drag such as Shift + drag)
      const g = dragGesture(e);
      this.boxFrom = (this.mode === "body" || this.mode === "edge" || this.mode === "face") && !(g && navAction(this.viewport.nav, g)) ? { x: e.clientX, y: e.clientY, add: e.ctrlKey || e.metaKey, el: null } : null;
    });
    // (let go anywhere — off the view too: the box selects)
    window.addEventListener("pointerup", (e) => {
      if (e.button === 0 && this.boxFrom) this.endBox(e);
    });
    c.addEventListener("pointerup", (e) => {
      if (e.button === 2) {
        const d = this.rightDownAt;
        this.rightDownAt = null;
        if (this.tool?.rightUp?.(e)) return; // (a drag the tool used: Sketch's cut line)
        if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) {
          if (this.tool?.rightClick) this.tool.rightClick(e);
          else this.rightClick(e);
        }
        return;
      }
      if (e.button === 0 && (this.valueDialog() || e.altKey)) return;
      if (e.button === 0 && this.tool?.up) {
        this.tool.up(e);
        return;
      }
      if (e.button !== 0 || !this.downAt) return;
      const moved = Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y);
      this.downAt = null;
      if (moved < 5) {
        if (this.op?.spec.pick) {
          // (a pick changes what the preview is of, not the panel's values: the next preview is worked out again — Random's
          // second face click redrew nothing)
          this.op.key = "";
          this.op.spec.pick(e);
        } else this.click(e);
      }
    });
    // Face mode, double-click on a side face (its first click selected it): the whole side wall — a keychain plate's strips
    // (sideWallFaceIds; a box's side, between two pairs of faces, stays one face)
    // Solid mode, double-click on a solid in a group: the whole group (its unlocked members; Shift: added to the selection).
    // (its second click drilled down to a face / edge of the selected solid: back to Solid mode — a slow second click still
    // drills down; a solid in no group: the drill-down stays)
    c.addEventListener("dblclick", (e) => {
      if (e.button !== 0 || e.altKey || e.ctrlKey || this.tool || this.op || this.xf || this.viewport.gizmoHot) return;
      // (the solid its first click hit — the second may have switched the mode; picking right after that finds nothing)
      if (e.timeStamp - this.bodyClick.at > 800) return;
      const b = this.doc.get(this.bodyClick.body);
      if (!b?.group || b.locked) return;
      e.stopImmediatePropagation(); // (not Face mode's side wall)
      this.bodyClick = { at: -Infinity, body: -1 };
      const g = b.group, items: SelItem[] = this.doc.bodies.filter((x) => x.group === g && !x.locked).map((x) => ({ kind: "body", body: x.id, id: 0 }));
      this.setMode("body");
      this.setSelection(e.shiftKey ? [...this.selection.filter((s) => !items.some((it) => sameItem(s, it))), ...items] : items);
      this.hint(`${g} selected (${items.length} objects) · G move · R rotate · S scale · Esc deselects`);
    });
    c.addEventListener("dblclick", (e) => {
      if (e.button !== 0 || e.altKey || e.shiftKey || e.ctrlKey || this.tool || this.op || this.xf || this.viewport.gizmoHot || this.mode !== "face") return;
      const [one] = this.selection;
      if (this.selection.length !== 1 || one.kind !== "face") return;
      const b = this.doc.get(one.body);
      const take = (wall: number[] | null) => {
        if (!wall) return;
        this.setSelection(wall.map((id) => ({ kind: "face", body: one.body, id })));
        this.hint(`Side wall selected (${wall.length} faces) · F rounds its rims · Esc deselects`);
      };
      if (!b || !isBrep(b)) return;
      // (kernel=native: asked of the doc kernel — the sideWallFaces row — selected when it comes, if still that face)
      if (mn.goesNative(b.shape)) {
        const sel = this.selection;
        return void nf.sideWallAsync(b.shape as Shape, one.id).then((w) => this.selection === sel && take(w), (err) => console.warn("side wall:", err));
      }
      take(sideWallFaceIds(b.shape, one.id));
    });
    c.addEventListener("pointerleave", () => {
      if (this.hover) {
        this.hover = null;
        this.viewport.setHighlight(this.selection, null);
      }
    });
    c.addEventListener("wheel", () => requestAnimationFrame(() => this.positionHud()), { passive: true });
    // Tools may consume the wheel (e.g. Shift+wheel = polygon sides) before the camera zooms.
    // Sketching: face objects / paths dragged from the Bodies panel onto the view come into the sketch
    c.parentElement!.addEventListener("dragover", (e) => {
      if (!(this.tool instanceof SketchTool) || !this.olDragIds?.length) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = "move"; // (as the Bodies panel's drag allows)
    });
    c.parentElement!.addEventListener("drop", (e) => {
      if (!(this.tool instanceof SketchTool) || !this.olDragIds?.length) return;
      e.preventDefault();
      const ids = this.olDragIds;
      this.olDragIds = null;
      this.dropIntoSketch(ids);
    });
    c.parentElement!.addEventListener("wheel", (e) => {
      if (e.target === c && this.tool && !this.valueDialog() && this.tool.wheel?.(e)) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, { capture: true, passive: false });
    c.addEventListener("pointermove", () => this.positionHud());
  }

  private processHover(): void {
    const e = this.hoverQueued;
    this.hoverQueued = null;
    if (!e || this.tool || this.op || this.viewport.gizmoHot) {
      if (this.hoverGuide >= 0) { this.hoverGuide = -1; this.showGuides(); }
      return;
    }
    const onDot = this.xf ? -1 : this.dotAt(e);
    if (onDot !== this.hoverDot) {
      this.hoverDot = onDot;
      this.updateDots();
      if (onDot < 0) this.viewport.canvas.style.cursor = this.selCursor();
    }
    if (onDot >= 0) {
      if (this.hover) { this.hover = null; this.viewport.setHighlight(this.selection, null); }
      this.viewport.canvas.style.cursor = "pointer";
      if (onDot !== this.selDot) this.hint(this.dots[onDot].tip ? "Tip: click it, then F rounds it" : "Centre point: click it, then G pulls the face to a point (a cone / pyramid)");
      return;
    }
    const g = this.viewport.guideAt(e.clientX, e.clientY);
    if (g !== this.hoverGuide) {
      if (g < 0) this.viewport.canvas.style.cursor = this.selCursor();
      this.hoverGuide = g;
      this.showGuides();
    }
    if (g >= 0) {
      // A guide under the cursor wins over bodies.
      if (this.hover) { this.hover = null; this.viewport.setHighlight(this.selection, null); }
      this.viewport.canvas.style.cursor = "pointer";
      return;
    }
    // Moving solids (G): a round / slanted edge under the cursor shows a mark — a click turns the gizmo to it.
    if (this.xf?.mode === "translate" && this.xf.ids.length && !this.xf.edges && this.xf.guide === undefined) {
      const round = this.slideEdgeAt(e);
      this.viewport.showSnapMarker(round ? { point: new THREE.Vector3(...round.point), kind: "edge" } : null);
    }
    const pick = this.pickInMode(e);
    // Face mode: preview the edge a click would switch to.
    const at: SelItem | null = this.selectedEdgeHit(e) ?? (pick ? { kind: pick.kind, body: pick.body, id: pick.id } : null);
    // (a line of a path, in Edge mode: the whole path lights up — a click picks it all)
    const onPath = at?.kind === "edge" && this.doc.get(at.body)?.kind === "path";
    const item = onPath ? { kind: "body" as const, body: at!.body, id: 0 } : (at && this.wholeSolidOf(at)) ?? at;
    if (!sameItem(item, this.hover) && !(item === null && this.hover === null)) {
      this.hover = item;
      this.viewport.setHighlight(this.selection, this.hover);
      this.viewport.canvas.style.cursor = item && this.mode !== "edge" ? "pointer" : this.selCursor();
    }
  }

  private updateCoords(e: PointerEvent): void {
    const ray = this.viewport.ray(e.clientX, e.clientY);
    const p = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), new THREE.Vector3());
    $("status-coords").textContent = p ? `X ${fmt(p.x)}  Y ${fmt(p.y)}` : "";
  }

  // ================================================================ keyboard

  private bindKeys(): void {
    window.addEventListener("keydown", (e) => {
      if (keysPanelOpen()) return; // ("/" panel: its own keys)
      if (this.busyNow) {
        if (e.key === "Escape") this.busyStop?.(); // (a background kernel job stops; a main-thread one can't)
        return e.preventDefault(); // (a slow step is about to run: see runBusy)
      }
      const target = e.target as HTMLElement;
      const typing = target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA";
      const k = eventKey(e);
      // A chord's second key also counts in the op panel its first key opened (S → Scale's field has focus).
      const chordLive = this.chord && (performance.now() - this.chord.at < CHORD_MS || (!!this.chord.tool && this.chord.tool === this.tool));
      const chordCmd = chordLive && k && (!typing || !!target.closest("#op-panel")) ? this.chord!.keys[k] : undefined;
      if (k) this.chord = null;
      if (chordCmd) {
        e.preventDefault();
        // The first key's tool / op / gizmo goes (and its complaint, e.g. Scale with nothing selected).
        this.endInteractions();
        for (const t of $("toasts").querySelectorAll(".toast.error")) if (!this.chordToasts.has(t)) t.remove();
        this.run(chordCmd);
        return;
      }
      // An op panel's follow-on keys (Scale: G / S / R) — in its fields too: applied, then that one
      if (this.op?.spec.then && !this.tool && k) {
        const next = keyTable(this.keys, isPro()).single.get(k);
        if (next && this.op.spec.then.includes(next)) {
          e.preventDefault();
          void this.applyThen(next);
          return;
        }
      }
      // In a field, keys type — but Ctrl / Alt shortcuts still work (Save, Open… as the menu's did), except the field's own
      // Ctrl+A / C / V / X / Z / Y.
      if (typing && !((e.ctrlKey || e.altKey || e.metaKey) && k && !FIELD_KEYS.has(k))) return;
      if (!$("help").hidden) {
        if (e.key === "Escape" || (k && this.keys["help.shortcuts"]?.includes(k))) this.toggleHelp();
        return;
      }
      if (this.tool && this.tool.key(e)) {
        e.preventDefault();
        return;
      }
      if (e.key === "Enter" && this.op && !this.tool) {
        e.preventDefault();
        this.applyOp(); // focus may have left the panel (e.g. the op was opened by a viewport click)
        return;
      }
      if (e.key === "Enter" && this.xf && !this.tool) {
        e.preventDefault();
        // (a move still being made: done once it's in)
        if (this.xfPending) {
          this.xfDoneAfter = true;
          return;
        }
        const done = this.xf.mode === "translate" ? "Move done" : "Rotate done";
        this.stopTransform(); // done moving / rotating
        this.toast(done);
        return;
      }
      if (e.key === "Tab" && this.op && !this.tool) {
        e.preventDefault();
        this.focusOpPanel(); // (Push/Pull's waits for Tab)
        return;
      }
      if (e.key === "Tab" && this.xf && !this.tool) {
        e.preventDefault();
        this.transformDialog();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (this.tool) this.endTool();
        else if (this.op) this.cancelOp();
        else if (this.xf) this.stopTransform();
        else {
          if (this.selDim >= 0) {
            this.selDim = -1;
            this.showDimensions();
          }
          this.selDot = -1;
          this.setSelection([]);
        }
        return;
      }
      // The keymap (keymap.ts) — Ctrl ones too: the menu only shows them.
      if (!k) return;
      const table = keyTable(this.keys, isPro());
      const cmd = table.single.get(k), chord = table.chords.get(k);
      if (cmd || chord) {
        e.preventDefault();
        this.chordToasts = new Set($("toasts").children);
        if (cmd) this.run(cmd);
        // (not while sketching, where the first key was turned down: its second key would end the sketch)
        const blocked = this.tool instanceof SketchTool && !(cmd && SKETCH_COMMANDS.has(cmd));
        if (chord && !blocked) {
          this.chord = { keys: chord, at: performance.now(), tool: cmd ? this.tool : null };
          // (B / A — the first key started a tool: what its second key gives, by the cursor; not in Pro)
          if (this.chord.tool && !isPro()) this.showChordMenu(chord);
        }
      }
    });
    // A mouse side button (4 / 5) with a shortcut: runs its command.
    window.addEventListener("mousedown", (e) => {
      const k = mouseKey(e), cmd = k && !this.busyNow && !keysPanelOpen() ? keyTable(this.keys, isPro()).single.get(k) : undefined;
      if (!cmd) return;
      e.preventDefault();
      this.run(cmd);
    });
  }

  // ================================================================ view menu

  private pointer = { x: innerWidth / 2, y: innerHeight / 2 };

  /**
   * B / A: a pop-up by the cursor listing what the second key gives (Box B · Cylinder C · Sphere S · Cone O), from
   * the keymap. The first key's tool is already on: a click in the viewport closes it and draws; any key closes it
   * (its second key switches, as ever); an item clicked switches too.
   */
  private showChordMenu(chord: Record<string, string>): void {
    document.getElementById("chord-menu")?.remove();
    const keysOf = new Map<string, string[]>();
    for (const [k, cmd] of Object.entries(chord)) (keysOf.get(cmd) ?? keysOf.set(cmd, []).get(cmd)!).push(k);
    const items = COMMANDS.filter((c) => keysOf.has(c.cmd));
    if (!items.length) return;
    const menu = document.createElement("div");
    menu.id = "chord-menu";
    menu.className = "popup-menu";
    menu.innerHTML = `<h5>${escapeHtml(items[0].group)}</h5>` +
      items.map((c) => `<button data-cmd="${c.cmd}"><span>${escapeHtml(c.label)}</span><kbd>${keysOf.get(c.cmd)!.map(escapeHtml).join(" / ")}</kbd></button>`).join("");
    document.body.appendChild(menu);
    // (beside the cursor, not under it: a click there draws)
    const r = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(4, Math.min(this.pointer.x + 18, innerWidth - r.width - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(this.pointer.y + 18, innerHeight - r.height - 4))}px`;
    const close = () => {
      menu.remove();
      window.removeEventListener("keydown", close, true);
      window.removeEventListener("pointerdown", onDown, true);
    };
    const onDown = (e: PointerEvent) => {
      const b = (e.target as HTMLElement).closest?.("#chord-menu button") as HTMLElement | null;
      close();
      if (!b) return;
      e.preventDefault();
      e.stopPropagation();
      this.chord = null;
      this.endInteractions(); // (the first key's tool goes, as with its second key)
      this.run(b.dataset.cmd!);
    };
    window.addEventListener("keydown", close, true);
    window.addEventListener("pointerdown", onDown, true);
  }

  /** A left drag in Solid / Edge mode from empty space or an object (no tool / panel): the selection box being dragged. */
  private boxFrom: { x: number; y: number; add: boolean; el: HTMLElement | null } | null = null;

  /**
   * Box selection: left to right — a window (blue, solid): what's wholly inside; right to left — a crossing (green,
   * dashed): what it touches. Shown once the drag is 5 px long (shorter: a click). Solid mode: solids and paths; Edge
   * mode: edges (behind others too) — a path's, all its lines (as a click on one of them); Face mode: faces (those facing
   * away too).
   */
  private dragBox(e: PointerEvent): void {
    const b = this.boxFrom!;
    if (!b.el && Math.hypot(e.clientX - b.x, e.clientY - b.y) < 5) return;
    if (!b.el) {
      b.el = document.createElement("div");
      b.el.id = "box-select";
      $("viewport").appendChild(b.el);
      this.viewport.setHighlight(this.selection, null);
    }
    const r = $("viewport").getBoundingClientRect();
    const crossing = e.clientX < b.x;
    b.el.classList.toggle("crossing", crossing);
    Object.assign(b.el.style, {
      left: `${Math.min(b.x, e.clientX) - r.left}px`, top: `${Math.min(b.y, e.clientY) - r.top}px`,
      width: `${Math.abs(e.clientX - b.x)}px`, height: `${Math.abs(e.clientY - b.y)}px`,
    });
    const what = this.mode === "edge" ? "edges " : this.mode === "face" ? "faces " : "";
    this.hint(crossing ? `Box select (right to left): ${what}what it touches · Ctrl: add to the selection` : `Box select (left to right): ${what}what's wholly inside · Ctrl: add to the selection`);
  }

  private endBox(e: PointerEvent): void {
    const b = this.boxFrom!;
    this.boxFrom = null;
    if (!b.el) return; // (a click: see click)
    b.el.remove();
    this.downAt = null;
    const r = this.viewport.canvas.getBoundingClientRect();
    const rect = [Math.min(b.x, e.clientX) - r.left, Math.min(b.y, e.clientY) - r.top, Math.max(b.x, e.clientX) - r.left, Math.max(b.y, e.clientY) - r.top] as const;
    if (this.mode === "face") {
      const items = this.viewport.facesInRect(...rect, e.clientX < b.x);
      this.setSelection(b.add ? [...this.selection, ...items.filter((it) => !this.selection.some((s) => sameItem(s, it)))] : items);
      this.hint(this.modeHint());
      return;
    }
    const ids = this.viewport.bodiesInRect(...rect, e.clientX < b.x);
    let items: SelItem[];
    if (this.mode === "edge") {
      // (paths whole, each with all its lines; solids' and flat faces' edges one by one)
      const paths = ids.map((id) => this.doc.get(id)).filter((x): x is PathBody => x?.kind === "path");
      items = [...paths.flatMap((p) => p.shape.edges.map((x): SelItem => ({ kind: "edge", body: p.id, id: x.hashCode }))), ...this.viewport.edgesInRect(...rect, e.clientX < b.x)];
      this.setSelection(b.add ? [...this.selection.filter((s) => !paths.some((p) => p.id === s.body) && !items.some((it) => sameItem(s, it))), ...items] : items);
    } else {
      items = ids.map((id) => ({ kind: "body", body: id, id: 0 }));
      this.setSelection(b.add ? [...this.selection, ...items.filter((it) => !this.selection.some((s) => s.body === it.body && s.kind === "body"))] : items);
    }
    this.hint(this.modeHint());
  }

  /** Pop-up at the cursor to pick a standard view (click, or press its number key). */
  private showViewMenu(): void {
    document.getElementById("view-menu")?.remove();
    const items: [string, string, string][] = [
      ["Top", "7", "view.top"],
      ["Front", "1", "view.front"],
      ["Right", "3", "view.right"],
      ["Iso", "5", "view.iso"],
      ["Opposite side", "V", "view.flip"],
    ];
    const menu = document.createElement("div");
    menu.id = "view-menu";
    menu.innerHTML = `<h5>View</h5>` + items.map(([label, k, cmd]) => `<button data-cmd="${cmd}"><span>${label}</span><kbd>${k}</kbd></button>`).join("");
    document.body.appendChild(menu);
    const r = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(this.pointer.x, innerWidth - r.width - 4)}px`;
    menu.style.top = `${Math.min(this.pointer.y, innerHeight - r.height - 4)}px`;
    const close = () => {
      menu.remove();
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
    };
    const pick = (cmd: string) => {
      close();
      this.run(cmd);
    };
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const it = items.find(([, k]) => e.key.toUpperCase() === k || e.code === `Numpad${k}`);
      if (it) pick(it[2]);
      else if (e.key !== "Shift") close();
    };
    const onDown = (e: PointerEvent) => {
      const b = (e.target as HTMLElement).closest?.("#view-menu button") as HTMLElement | null;
      if (b) {
        e.preventDefault();
        e.stopPropagation();
        pick(b.dataset.cmd!);
      } else if (!menu.contains(e.target as Node)) close();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
  }

  // ================================================================ tools

  private startTool(tool: Tool): void {
    this.endInteractions();
    this.hover = null;
    this.viewport.setHighlight(this.selection, null);
    this.tool = tool;
    this.viewport.canvas.style.cursor = tool instanceof GuideTool ? TAPE_CURSOR : tool instanceof MeasureTool ? MEASURE_CURSOR : tool instanceof DivideFaceTool ? KNIFE_CURSOR : "crosshair";
    this.renderToolbarState();
    if (tool instanceof SketchTool) this.renderOutliner(); // (Kept not listed meanwhile)
  }

  private endTool(): void {
    if (!this.tool) return;
    this.tool.dispose();
    this.tool = null;
    this.viewport.canvas.style.cursor = this.selCursor();
    this.refreshSelection();
  }

  /**
   * Floating panel of a click-to-pick tool (Booleans, Cut): what to click, and a button to finish.
   * `set` fills its text; `remove` takes it away (call it from the tool's dispose).
   */
  private toolPanel(title: string, button: { label: string; primary?: boolean }, onButton: () => void): { body: HTMLElement; set: (html: string) => void; remove: () => void } {
    const panel = document.createElement("div");
    panel.id = "tool-panel";
    panel.innerHTML = `<h4>${escapeHtml(title)}</h4><div class="tp-body"></div><div class="op-buttons"><button class="btn${button.primary ? " primary" : ""}" data-act="done">${escapeHtml(button.label)}</button></div>`;
    panel.querySelector("button")!.addEventListener("click", () => onButton());
    this.viewport.canvas.parentElement!.appendChild(panel);
    const body = panel.querySelector<HTMLElement>(".tp-body")!;
    // (its number fields: the mouse wheel over one steps it, as an op panel's)
    const set = (html: string) => {
      body.innerHTML = html;
      body.querySelectorAll<HTMLInputElement>('input[type="number"]').forEach((i) => wheelScrub(i));
    };
    return { body, set, remove: () => panel.remove() };
  }

  // ================================================================ parametric operations (panel + live preview)

  startOp(spec: OpSpec): void {
    this.endInteractions();
    const panel = this.opPanel;
    // (a note that is only help text: hidden whole in the Pro layout)
    const helpOnly = spec.note && /^<span class="op-help">(?:(?!<span)[^])*<\/span>$/.test(spec.note);
    panel.innerHTML = `<h4>${spec.title}</h4>${spec.note ? `<div class="op-note${helpOnly ? " op-help" : ""}">${spec.note}</div>` : ""}`;
    const inputs = spec.fields.map((f): OpInput => {
      const label = document.createElement("label");
      label.textContent = f.label;
      if (f.type === "select") {
        const select = document.createElement("select");
        (f.options ?? []).forEach((o, i) => select.add(new Option(o, String(i))));
        select.value = String(f.value);
        select.dataset.key = f.key;
        label.appendChild(select);
        panel.appendChild(label);
        return select;
      }
      const input = document.createElement("input");
      if (f.type === "checkbox") {
        input.type = "checkbox";
        input.checked = f.value !== 0;
        label.classList.add("check");
      } else if (f.mm !== undefined) {
        // (text: also takes "+10mm", "60mm"... — shown as the % once left)
        input.type = "text";
        input.inputMode = "decimal";
        input.dataset.mm = String(f.mm);
        input.dataset.step = String(f.step ?? 1);
        input.title = "%, or a size: +10mm / -10mm (that much bigger / smaller), 60mm (that size), +10% / -10% — inches too: 2in or 2\"";
        input.value = String(f.value);
        input.addEventListener("change", () => {
          const v = this.opNum(input);
          if (Number.isFinite(v) && input.value !== fmt(v)) input.value = fmt(v);
        });
      } else {
        input.type = "number";
        input.step = String(f.step ?? 1);
        if (f.min !== undefined) input.min = String(f.min);
        if (f.max !== undefined) input.max = String(f.max);
        // (a field that can't go below 0 — a thickness, a wall: no minus sign typed; the other way is a checkbox)
        if (f.min !== undefined && f.min >= 0) input.addEventListener("keydown", (e) => e.key === "-" && e.preventDefault());
        // (NaN: empty, "—" shown until it gets a value — e.g. Mirror's plane before a side or guide is picked)
        input.value = Number.isNaN(f.value) ? "" : String(f.value);
        if (Number.isNaN(f.value)) input.placeholder = "—";
        // (state the op keeps with its values, e.g. Scale's fixed point — not shown)
        if (f.type === "hidden") {
          input.type = "hidden";
          label.hidden = true;
        }
      }
      input.dataset.key = f.key;
      label.appendChild(input);
      panel.appendChild(label);
      return input;
    });
    const err = document.createElement("div");
    err.className = "op-error";
    panel.appendChild(err);
    const buttons = document.createElement("div");
    buttons.className = "op-buttons";
    buttons.innerHTML = `<button class="btn" data-a="cancel">Cancel</button><button class="btn primary" data-a="apply">${spec.applyLabel ?? "Apply ⏎"}</button>`;
    panel.appendChild(buttons);
    panel.hidden = !!spec.panelOnTab;

    this.op = { spec, inputs, timer: 0, result: null, key: "" };
    buttons.addEventListener("click", (e) => {
      const a = (e.target as HTMLElement).dataset.a;
      if (a === "apply") this.applyOp();
      if (a === "cancel") this.cancelOp();
    });
    // Fields another one overrides: greyed out while it does
    const offs = spec.fields.map((f, i) => [f, inputs[i]] as const).filter(([f]) => f.off);
    const greyOut = () => {
      if (!offs.length || this.op?.inputs !== inputs) return;
      const { values } = this.opValues();
      for (const [f, input] of offs) {
        input.disabled = f.off!(values);
        input.closest("label")?.classList.toggle("off", input.disabled);
      }
    };
    for (const input of inputs) {
      input.addEventListener(input.type === "checkbox" || input instanceof HTMLSelectElement ? "change" : "input", () => {
        greyOut();
        this.scheduleOpPreview();
      });
      input.addEventListener("keydown", (ev) => {
        const e = ev as KeyboardEvent;
        if (e.key === "Enter") {
          e.preventDefault();
          this.applyOp();
        } else if (e.key === "Escape") {
          e.preventDefault();
          this.cancelOp();
        }
      });
      if (input instanceof HTMLInputElement && (input.type === "number" || input.dataset.mm)) wheelScrub(input, (i) => this.opNum(i));
    }
    greyOut();
    this.hover = null;
    if (spec.pick) this.viewport.canvas.style.cursor = "crosshair";
    const drags = dragsOf(spec);
    this.hint(spec.hint ?? (drags.length
      ? `${spec.title}: drag the ${drags.length > 1 ? "handles" : "blue handle"} to set the ${drags[0].unit ? "scale" : "distance"} (${this.viewport.snapTip("grid / points")})${drags.some((d) => d.dblclick) ? " · double-click it: push through to the face behind" : ""}${spec.panelOnTab ? " · Tab: exact values" : ""} · click or Enter apply · Esc cancel`
      : `${spec.title}: adjust values (mouse wheel over a field to scrub) · Enter apply · Esc cancel`));
    this.renderToolbarState();
    if (spec.slow) this.previewAfterPaint();
    else this.previewOp();
    this.positionHandle();
    if (!panel.hidden) this.focusOpPanel();
  }

  /** The op panel shown (if it waited for Tab), its first number field focused and selected. */
  private focusOpPanel(): void {
    if (!this.op) return;
    this.opPanel.hidden = false;
    const inputs = this.op.inputs;
    const first = inputs.find((i) => !i.disabled && (i.type === "number" || i.dataset.mm)) ?? inputs[0];
    first?.focus();
    if (first instanceof HTMLInputElement && (first.type === "number" || first.dataset.mm)) first.select();
  }

  /** Map mouse movement along the drag axis to the op's value (relative to where the drag started). */
  private opDrag(e: PointerEvent): void {
    const op = this.op!;
    const drag = dragsOf(op.spec)[op.active ?? 0];
    if (!drag) return;
    const input = op.inputs.find((i) => i.dataset.key === drag.key);
    if (!input) return;
    // Shift: its checkbox follows (e.g. Scale about the centre), the preview with it.
    const box = drag.shift && (op.inputs.find((i) => i.dataset.key === drag.shift!.key) as HTMLInputElement | undefined);
    if (box && box.checked !== e.shiftKey) {
      // (pressed / let go mid-drag: the fixed point worked out again so the box stays where it is — from the values
      // before the box flips — and the drag goes on from the value now; measured from the old origin and unit it
      // jumped, to below 0 %)
      if (op.anchor) this.applyDragSets(drag, e.shiftKey);
      box.checked = e.shiftKey;
      op.anchor = undefined;
      this.scheduleOpPreview();
      this.positionHandle();
    }
    const O = new THREE.Vector3(...this.dragOrigin(drag)), D = new THREE.Vector3(...this.dragDir(drag)).normalize();
    let v: number, unit = 1, sp: ReturnType<App["viewport"]["snapPoint"]> = null;
    if (drag.gizmo) {
      const g = this.gizmoDragValue(e, drag, input);
      if (g === null) return;
      v = g;
    } else {
      // Screen-space mapping: mouse movement projected onto the axis' on-screen direction,
      // so the result doesn't depend on where the pointer is (e.g. started from a toolbar icon).
      const s0 = this.viewport.toScreen(O), s1 = this.viewport.toScreen(O.clone().addScaledVector(D, 10));
      const ax = s1.x - s0.x, ay = s1.y - s0.y;
      const pxPer10 = Math.hypot(ax, ay);
      if (pxPer10 < 5) return; // looking straight down the axis
      // Where along the axis the cursor is: the axis' point nearest the line through the cursor into the scene — the
      // pixels' rate at the handle alone ran ahead of the cursor under perspective (Offset dragged far out away from the
      // camera: too big); null looking almost down the axis (then that rate)
      const along = (cx: number, cy: number): number | null => {
        const ray = this.viewport.ray(cx, cy), w = O.clone().sub(ray.origin);
        const b = D.dot(ray.direction), den = 1 - b * b;
        if (den < 0.05) return null;
        const sAxis = (b * ray.direction.dot(w) - D.dot(w)) / den, tRay = (ray.direction.dot(w) - b * D.dot(w)) / den;
        return tRay > 0 ? sAxis : null;
      };
      if (!op.anchor) {
        const alsoNow = (drag.also ?? []).map((k) => op.inputs.find((i) => i.dataset.key === k)).map((i) => (i ? this.opNum(i) || 0 : 0));
        op.anchor = { x: e.clientX, y: e.clientY, v: this.opNum(input) || 0, s: along(e.clientX, e.clientY), also: alsoNow };
        return;
      }
      unit = this.dragUnit(drag);
      const sNow = op.anchor.s === null || op.anchor.s === undefined ? null : along(e.clientX, e.clientY);
      const t = sNow !== null ? sNow - op.anchor.s! : (((e.clientX - op.anchor.x) * ax + (e.clientY - op.anchor.y) * ay) / pxPer10) * (10 / pxPer10);
      v = op.anchor.v + t / unit;
      // Snapping (see Viewport.snapping): level with the object point under the cursor (corner, midpoint, centre, edge, guide), else grid.
      // The world X / Y / Z lines cross the whole view, so a drag would keep catching them: only with Ctrl.
      sp = this.viewport.snapping(e) ? this.viewport.snapPoint(e.clientX, e.clientY, undefined, { axes: e.ctrlKey }) : null;
      this.viewport.showSnapMarker(sp);
      if (sp) v = sp.point.clone().sub(O).dot(D) / unit;
      else {
        const step = this.snapStep(e);
        if (step > 0) v = Math.round(v / step) * step;
      }
    }
    if (drag.min !== undefined) v = Math.max(drag.min, v);
    op.exact = sp ? { key: drag.key, shown: fmt(v), value: v } : undefined;
    // (the `also` fields by the same ratio, from their values when grabbed — Scale's edge grip after X alone was 34%: Y,
    // still 100%, jumped to 34% when it was set the same)
    const also = (drag.also ?? []).map((k, n) => {
      const i = op.inputs.find((x) => x.dataset.key === k), was = op.anchor!.also?.[n];
      return i ? { i, value: fmt(was !== undefined && op.anchor!.v > 1e-9 ? (was * v) / op.anchor!.v : v) } : null;
    }).filter((x): x is { i: OpInput; value: string } => !!x);
    if (fmt(v) === input.value && also.every((a) => a.i.value === a.value)) return;
    input.value = fmt(v);
    for (const a of also) a.i.value = a.value;
    const units = drag.units ?? (drag.unit ? "%" : "mm");
    this.hud(sp ? `${fmt(v)} ${units} · ${sp.kind}` : `${fmt(v)} ${units}`, drag.at ? new THREE.Vector3(...drag.at(this.opValues().values)) : O.clone().addScaledVector(D, v * unit));
    // (worked out in the background kernel, with an instant preview — Push/Pull on a free-form solid: that one while
    // dragging too, however quick the background is — its answers would come a frame or more behind the arrow)
    if ((op.previewMs ?? 0) > (op.spec.slowPreviewMs?.() ?? SLOW_PREVIEW_MS) || (!!op.spec.fastDrag && this.asyncOn(op.spec))) {
      // Heavy geometry: recomputing every frame would keep the CPU pegged. Show the instant
      // approximate preview if the op has one, and the real one once the drag pauses.
      if (op.spec.fastDrag?.(this.opValues().values)) op.key = ""; // the real preview must redraw
      clearTimeout(op.dragTimer);
      op.dragTimer = window.setTimeout(() => this.op === op && this.previewOp(), 150);
    } else if (!op.dragQueued) {
      op.dragQueued = true;
      requestAnimationFrame(() => {
        if (this.op !== op) return;
        op.dragQueued = false;
        this.previewOp();
      });
    }
  }

  /**
   * A gizmo handle's value (OpDrag.gizmo) for the cursor now: the value when grabbed times how much further / nearer the
   * head is from the middle along its arm (a ring: the cursor from the middle) — on screen, as the move gizmo's; null
   * on grabbing (or looking down its arm). Shift: fine — a tenth as fast from where it was pressed (as the rotate gizmo);
   * let go, on from there. Ctrl: 5 % steps (fine: 1 %).
   */
  private gizmoDragValue(e: PointerEvent, drag: OpDrag, input: OpInput): number | null {
    const op = this.op!;
    if (!op.anchor?.g) {
      const C = new THREE.Vector3(...(drag.at ? drag.at(this.opValues().values) : this.dragOrigin(drag)));
      const c = this.viewport.toScreen(C), pl = this.gizmoPlane(C, drag);
      const u = pl ? (({ x, y }) => ({ x: x / (Math.hypot(x, y) || 1), y: y / (Math.hypot(x, y) || 1) }))({ x: pl[0].x + pl[1].x, y: pl[0].y + pl[1].y }) : drag.plane ? null : this.gizmoArm(C, drag);
      if (!u && drag.look !== "ring") return null;
      const also = (drag.also ?? []).map((k) => op.inputs.find((i) => i.dataset.key === k)).map((i) => (i ? this.opNum(i) || 0 : 0));
      op.anchor = { x: e.clientX, y: e.clientY, v: this.opNum(input) || 0, also, g: { cx: c.x, cy: c.y, ux: u?.x ?? 0, uy: u?.y ?? 0 } };
      return null;
    }
    const { x, y, v: v0, g } = op.anchor, gx = x - g.cx, gy = y - g.cy, mx = e.clientX - g.cx, my = e.clientY - g.cy;
    let ratio: number;
    if (drag.look === "ring") {
      const d0 = Math.hypot(gx, gy);
      ratio = d0 > 4 ? Math.hypot(mx, my) / d0 : 1 + (mx - gx - (my - gy)) / GIZMO_PX;
    } else {
      const d0 = gx * g.ux + gy * g.uy, d = mx * g.ux + my * g.uy;
      ratio = Math.abs(d0) > 4 ? d / d0 : 1 + (d - d0) / GIZMO_PX;
    }
    const raw = Math.max(1, v0 * ratio), fine = (op.anchor.fine ??= { on: false, base: raw, raw, last: raw });
    if (e.shiftKey && !fine.on) Object.assign(fine, { on: true, base: fine.last, raw });
    else if (!e.shiftKey && fine.on) {
      // (Shift let go: on from the value now — the grab's value made the one the cursor gives here, no jump)
      fine.on = false;
      if (ratio > 1e-9) op.anchor.v = fine.last / ratio;
    }
    let v = fine.on ? Math.max(1, fine.base + (raw - fine.raw) * 0.1) : Math.max(1, op.anchor.v * ratio);
    if (e.ctrlKey) v = fine.on ? Math.max(1, Math.round(v)) : Math.max(5, Math.round(v / 5) * 5);
    fine.last = v;
    return v;
  }

  /**
   * A plane gizmo handle's two axes on screen at C (px for GIZMO_PX of either, shortened as they turn away — a square
   * lying in their plane, as the move gizmo's) — null seeing the plane edge on.
   */
  private gizmoPlane(C: THREE.Vector3, drag: OpDrag): [{ x: number; y: number }, { x: number; y: number }] | null {
    if (!drag.plane) return null;
    const cam = this.viewport.camera, eps = Math.max(1e-6, cam.position.distanceTo(C) * 0.01);
    const side = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion), c = this.viewport.toScreen(C);
    const b = this.viewport.toScreen(C.clone().addScaledVector(side, eps)), lb = Math.hypot(b.x - c.x, b.y - c.y);
    if (lb < 1e-9) return null;
    const [p, q] = drag.plane.map((a) => {
      const s = this.viewport.toScreen(C.clone().addScaledVector(new THREE.Vector3(...a), eps));
      return { x: ((s.x - c.x) / lb) * GIZMO_PX, y: ((s.y - c.y) / lb) * GIZMO_PX };
    });
    return Math.abs(p.x * q.y - p.y * q.x) < 0.04 * GIZMO_PX * GIZMO_PX ? null : [p, q];
  }

  /** A gizmo arm's way on screen (unit, px) at C along the drag's dir — null looking (nearly) down it. */
  private gizmoArm(C: THREE.Vector3, drag: OpDrag): { x: number; y: number } | null {
    const cam = this.viewport.camera, eps = Math.max(1e-6, cam.position.distanceTo(C) * 0.01);
    const D = new THREE.Vector3(...this.dragDir(drag)).normalize(), side = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    const c = this.viewport.toScreen(C), a = this.viewport.toScreen(C.clone().addScaledVector(D, eps)), b = this.viewport.toScreen(C.clone().addScaledVector(side, eps));
    const la = Math.hypot(a.x - c.x, a.y - c.y), lb = Math.hypot(b.x - c.x, b.y - c.y);
    return la < 0.15 * lb || la < 1e-9 ? null : { x: (a.x - c.x) / la, y: (a.y - c.y) / la };
  }

  opValues(): { values: Record<string, number>; key: string } {
    const values: Record<string, number> = {};
    const exact = this.op!.exact;
    for (const i of this.op!.inputs) {
      const k = i.dataset.key!;
      values[k] = i instanceof HTMLInputElement && i.type === "checkbox" ? (i.checked ? 1 : 0) : exact?.key === k && i.value === exact.shown ? exact.value : this.opNum(i);
    }
    return { values, key: JSON.stringify(values) };
  }

  private scheduleOpPreview(): void {
    this.positionHandle();
    if (!this.op) return;
    clearTimeout(this.op.timer);
    this.op.timer = window.setTimeout(() => (this.op?.spec.slow ? this.previewAfterPaint() : this.previewOp()), 120);
  }

  /** A slow preview: "Working…" in the panel first, painted, then the preview (the app is busy while it's worked out). */
  private previewAfterPaint(): void {
    const op = this.op;
    if (!op || op.key === this.opValues().key) return;
    const err = this.opPanel.querySelector(".op-error");
    if (err) {
      err.textContent = "Working out the preview…";
      err.classList.add("waiting");
    }
    requestAnimationFrame(() => setTimeout(() => this.op === op && this.previewOp(), 0));
  }

  /**
   * Op panels worked out in the native doc kernel (kernel=native: their computeAsync, no background kernel needed) and
   * outcomes Applied there (their commitAsync) — mainNativeEdit.ts. The same queue as the background kernel's: one
   * preview at a time, the newest values next.
   */
  private nativeSpecs = new WeakSet<OpSpec>();
  /** Flat faces (by body shape, face id) whose exact Offset is slow: their preview the quick outline (opOffset). */
  private slowOffsets = new WeakMap<Shape, Set<number>>();
  /** Native ops whose Apply doesn't use the preview (Push/Pull: the exact solid made then): Apply for these values. */
  private nativeApply = new WeakMap<OpSpec, (values: Record<string, number>) => Promise<{ select: number[]; solidMode?: boolean } | null>>();
  private nativeCommits = new WeakSet<OpOutcome>();
  private asyncOn(spec: OpSpec): boolean {
    // (kernel=native: always — native ops (here, macros.ts…) need no background kernel; the others' jobs wait for it)
    return !!spec.computeAsync && (this.bgKernel.ready || this.nativeSpecs.has(spec) || nativeBodies());
  }
  private commitAsyncOn(r: OpOutcome): boolean {
    return !!r.commitAsync && (this.bgKernel.ready || this.nativeCommits.has(r) || nativeBodies());
  }
  /** `spec` worked out natively (see nativeSpecs). */
  private nativeSpec(spec: OpSpec): OpSpec {
    this.nativeSpecs.add(spec);
    return spec;
  }
  /**
   * A commit's result as a commitAsync's: its `then` (run once the panel has closed) as `next` — a promise's result
   * with a `then` would be taken for a promise itself.
   */
  private thenAfter(r: { select: number[]; solidMode?: boolean; then?: () => void }): { select: number[]; solidMode?: boolean } {
    const { then, ...rest } = r;
    return Object.assign(rest, { next: then });
  }
  /** `o` Applied natively: its commitAsync (commit, never used then, says so). */
  private nativeOutcome(o: Omit<OpOutcome, "commit"> & { commitAsync: NonNullable<OpOutcome["commitAsync"]> }): OpOutcome {
    const out: OpOutcome = { ...o, commit: () => { throw new Error("native kernel: Apply waits for it"); } };
    this.nativeCommits.add(out);
    return out;
  }

  previewOp(): OpOutcome | null {
    const op = this.op;
    if (!op) return null;
    const { values, key } = this.opValues();
    if (key === op.key && op.result) return op.result;
    const err = this.opPanel.querySelector(".op-error")!, t0 = performance.now();
    try {
      if (Object.values(values).some((v) => !Number.isFinite(v))) throw new Error("enter a number");
      // Worked out in the background kernel: the app stays live; the newest values go next when this one's done
      // (the kernel loading again after a stopped job: wait for it — not seconds of work on the main thread)
      if (op.spec.computeAsync && !this.nativeSpecs.has(op.spec) && this.bgKernel.restarting) {
        err.textContent = "Working… (Esc stops it)";
        err.classList.add("waiting");
        if (!op.waitingKernel) {
          op.waitingKernel = true;
          void this.bgKernel.whenReady().then(() => {
            op.waitingKernel = false;
            if (this.op === op) this.previewOp();
          });
        }
        return null;
      }
      if (this.asyncOn(op.spec)) {
        if (op.job) {
          if (op.job.key !== key) {
            op.wanted = true;
            // (a slow job for old values, alone in the kernel: stopped — the new values next, not after it)
            if (!this.nativeSpecs.has(op.spec) && performance.now() - op.job.started > STOP_STALE_JOB_MS && this.bgKernel.jobs === 1) this.bgKernel.cancel();
          }
          return null;
        }
        this.startOpJob(op, values, key, err);
        return null;
      }
      const result = logged(`${op.spec.label} preview`, values, this.opLogOn(), () => op.spec.compute(values));
      this.showOpResult(op, result, key, err);
      op.previewMs = performance.now() - t0;
      return result;
    } catch (e) {
      this.showOpError(op, e, err);
      op.previewMs = performance.now() - t0;
      return null;
    }
  }

  /** Start the op's background job for these values; its result is shown when it comes (if the panel is still open). */
  private startOpJob(op: NonNullable<App["op"]>, values: Record<string, number>, key: string, err: Element): void {
    err.textContent = "Working… (Esc stops it)";
    err.classList.remove("warn");
    err.classList.add("waiting");
    const t0 = performance.now();
    const done: Promise<void> = logged(`${op.spec.label} preview (background kernel)`, values, this.opLogOn(), () => op.spec.computeAsync!(values))
      .then(
        (result) => {
          if (this.op !== op) return;
          // (native, with an instant drag preview: a result for values gone by isn't drawn over it — the newest next)
          if (op.spec.fastDrag && this.nativeSpecs.has(op.spec) && this.opValues().key !== key) return;
          this.showOpResult(op, result, key, err);
          op.previewMs = performance.now() - t0;
        },
        (e) => {
          if (e instanceof JobCancelled || this.op !== op) return;
          op.failedKey = key;
          this.showOpError(op, e, err);
          op.previewMs = performance.now() - t0; // (a slow failure is slow too: dragging then waits for a pause)
        },
      )
      .finally(() => {
        if (op.job?.done === done) op.job = undefined;
        if (this.op === op && op.wanted) {
          op.wanted = false;
          this.previewOp();
        }
      });
    op.job = { key, done, started: t0 };
  }

  /** A preview worked out: shown (ghost / transform), with its note if it's not quite as asked (`warn`). */
  private showOpResult(op: NonNullable<App["op"]>, result: OpOutcome, key: string, err: Element): void {
    op.result = result;
    op.key = key;
    err.textContent = "";
    err.classList.remove("waiting");
    err.classList.toggle("warn", !!result.warn);
    if (result.warn) {
      err.textContent = result.warn.text;
      const act = result.warn.action;
      const put = (set: Record<string, number>) => {
        for (const [k, v] of Object.entries(set)) {
          const i = this.opPanel.querySelector<HTMLInputElement>(`[data-key="${k}"]`);
          if (!i) continue;
          i.value = fmt(v);
          i.dispatchEvent(new Event("input", { bubbles: true }));
        }
      };
      // (after this preview has been taken in — and only if the panel still holds the values it was worked out for: a value
      // typed meanwhile, e.g. while the background kernel worked on the last size used, isn't overruled)
      if (act?.auto) setTimeout(() => this.op === op && this.opValues().key === key && put(act.set));
      else if (act) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "op-warn-act";
        b.textContent = act.label;
        b.addEventListener("click", () => put(act.set));
        err.append(" ", b);
      }
    }
    if (result.drawn) {
      // (on screen already)
    } else if (result.xform) this.viewport.showGhostTransformed(result.xform.ids, result.xform.matrix);
    else if (result.placed) this.viewport.showGhostPlaced(result.placed, result.hide);
    else this.viewport.showGhost(result.ghost, result.hide, result.hideSelection);
    if (result.dims || this.opDimsShown) this.showDimensions();
    this.opDimsShown = !!result.dims;
  }

  /** A panel's measurements are on screen (see OpOutcome.dims): taken off with its preview. */
  private opDimsShown = false;

  private showOpError(op: NonNullable<App["op"]>, e: unknown, err: Element): void {
    op.result = null;
    op.key = "";
    err.textContent = errorMessage(e);
    err.classList.remove("warn");
    err.classList.toggle("waiting", e instanceof OpWaiting);
    // A panel waiting for Tab stays hidden: the error by the cursor (dragging) or in the status bar
    if (this.opPanel.hidden && !(e instanceof OpWaiting)) {
      const msg = errorMessage(e);
      if (this.hudAnchor) {
        if (!this.hudEl.textContent?.endsWith(msg)) this.hud(`${this.hudEl.textContent} — ${msg}`, this.hudAnchor);
      } else this.hint(`${op.spec.title}: ${msg} · Tab: exact values · Esc cancel`);
    }
    this.viewport.clearGhost();
    if (this.opDimsShown) this.showDimensions();
    this.opDimsShown = false;
  }

  private applyOp(): void {
    void this.applyOpWhenReady();
  }

  /** A follow-on key (OpSpec.then): the panel applied — or, nothing changed in it, closed — then `cmd` on the result. */
  /** The bodies the last applied op selected (or would have, outside Solid mode). */
  private opApplied: number[] = [];

  private async applyThen(cmd: string): Promise<void> {
    const op = this.op;
    if (!op) return;
    const { values } = this.opValues();
    if (op.spec.fields.every((f) => values[f.key] === f.value)) this.cancelOp();
    else {
      this.opApplied = [];
      await this.applyOpWhenReady();
      if (this.op === op) return; // (not applied: its error is in the panel)
      // (Face mode: the selection went on Apply — the solids it made / changed moved, rotated…)
      if (!this.selection.length && this.opApplied.length) {
        this.setMode("body");
        this.setSelection(this.opApplied.map((id) => ({ kind: "body", body: id, id: 0 })));
      }
    }
    this.run(cmd);
  }

  /** Apply: a background op first waits for the preview of the values now in the panel. */
  private async applyOpWhenReady(): Promise<void> {
    const op = this.op;
    if (!op) return;
    clearTimeout(op.timer);
    const t0 = performance.now(), marks: [string, number][] = [];
    const mark = (what: string) => marks.push([what, performance.now()]);
    // (kernel=native Push/Pull: Apply makes the exact result at once — not after the preview of the values now, which it
    // doesn't use; see nativeApply)
    const direct = this.nativeApply.get(op.spec);
    const skip = !!direct && !(op.key === this.opValues().key && op.result);
    while (!skip && this.asyncOn(op.spec) && this.op === op) {
      const { key } = this.opValues();
      if (op.key === key && op.result) break;
      if (op.failedKey === key && !op.job) return; // (its error is in the panel)
      if (!op.job) {
        this.previewOp();
        if (!op.job) break; // (an error, shown in the panel)
      }
      await op.job.done;
    }
    if (this.op !== op) return;
    mark("waiting for its preview");
    const result = skip ? this.nativeOutcome({ ghost: new Map(), commitAsync: () => direct!(this.opValues().values) }) : this.previewOp();
    if (!result) return;
    mark("preview again");
    op.spec.remember?.(this.opValues().values);
    this.docChangeMs = 0;
    let done: { select: number[]; solidMode?: boolean; then?: () => void } | null;
    try {
      // (a transform preview builds the exact result only now — in the background kernel if it can: Stop / Esc ends it)
      const values = this.opValues().values, on = this.opLogOn();
      done = this.commitAsyncOn(result)
        ? await this.whileBusy(`${op.spec.label}…`, () => logged(`${op.spec.label} apply (background kernel)`, values, on, () => result.commitAsync!()))
        : logged(`${op.spec.label} apply`, values, on, () => result.commit());
    } catch (e) {
      if (e instanceof JobCancelled) return void (this.op === op && this.toast("Stopped — nothing changed"));
      const err = this.opPanel.querySelector(".op-error");
      if (err && this.op === op) err.textContent = errorMessage(e);
      this.toast(errorMessage(e), "error");
      return;
    }
    if (!done) return void this.toast(`${op.spec.label}: the model changed meanwhile — nothing changed`, "error");
    if (this.op === op) this.closeOpPanel();
    const shown = this.docChangeMs;
    mark(`result (${this.commitAsyncOn(result) ? (this.nativeCommits.has(result) ? "native kernel" : "background kernel") : "here"})`);
    const { select, solidMode } = done;
    const then = done.then ?? (done as { next?: () => void }).next;
    this.opApplied = select;
    if (solidMode) this.setMode("body");
    this.setSelection(this.mode === "body" ? select.map((id) => ({ kind: "body", body: id, id: 0 })) : []);
    mark("selection");
    if (this.timing) {
      // (after the next frame is drawn: what the view took to draw the new meshes)
      requestAnimationFrame(() => setTimeout(() => {
        mark("drawn");
        let at = t0;
        const steps = marks.map(([what, t]) => {
          const ms = t - at;
          at = t;
          return what.startsWith("result") ? `${what} ${Math.round(ms - shown)} ms + model shown ${Math.round(shown)} ms` : `${what} ${Math.round(ms)} ms`;
        });
        this.toast(`${op.spec.label}: ${Math.round(at - t0)} ms — ${steps.join(" · ")}`);
      }, 0));
    }
    if (then) return then();
    this.toast(`${op.spec.label} applied`);
  }

  private cancelOp(): void {
    if (!this.op) return;
    clearTimeout(this.op.timer);
    this.closeOpPanel();
    this.refreshSelection();
  }

  private closeOpPanel(): void {
    clearTimeout(this.op?.dragTimer);
    this.viewport.setTurnGizmos([]); // (Scrape's)
    if (this.op?.job) this.bgKernel.cancel(); // (stops what it's working on at once)
    const closed = this.op?.spec.closed;
    this.op = null;
    closed?.();
    this.hud(null);
    this.viewport.showSnapMarker(null);
    this.positionHandle();
    this.opPanel.hidden = true;
    this.opPanel.innerHTML = "";
    this.viewport.clearGhost();
    if (this.opDimsShown) this.showDimensions();
    this.opDimsShown = false;
    if (this.dimMove && !this.dimMove.xf) this.setDimMove(null);
    this.hoverGuide = -1; // (Array copy lights up the guide under the cursor)
    this.showGuides(); // (Revolve / Sweep show their guide selected)
    this.viewport.canvas.style.cursor = this.selCursor();
    this.renderToolbarState();
  }

  /**
   * A replaceOutcome Applied natively (kernel=native): the preview's shapes kept — their BREP texts fetched — unless a
   * body changed meanwhile.
   */
  private nativeReplace(o: OpOutcome, label: string): OpOutcome {
    const before = new Map([...o.ghost.keys()].map((id) => [id, this.doc.get(id)]));
    return this.nativeOutcome({
      ...o,
      commitAsync: async () => {
        const shapes = new Map(await Promise.all([...o.ghost].map(async ([id, g]) => [id, isMesh(g) ? g : await nx.withText(g)] as const)));
        if ([...before].some(([id, b]) => this.doc.get(id) !== b)) return null;
        this.doc.replaceShapes(shapes as Map<number, Geom>, label);
        return { select: [...shapes.keys()] };
      },
    });
  }

  /**
   * kernel=native: an outcome drawing `preview` (body id → a preview stand-in), whose Apply makes the exact shapes
   * (`exact`) and puts them in place — if those bodies are still as they were.
   */
  private nativeExact(preview: Map<number, Shape>, exact: () => Promise<Map<number, Shape>>, label: string): OpOutcome {
    const before = new Map([...preview.keys()].map((id) => [id, this.doc.get(id)]));
    return this.nativeOutcome({
      ghost: preview,
      hideSelection: true,
      commitAsync: async () => {
        const shapes = await exact();
        if ([...before].some(([id, b]) => this.doc.get(id) !== b)) return null;
        this.doc.replaceShapes(shapes, label);
        return { select: [...shapes.keys()] };
      },
    });
  }

  /** Outcome that replaces body shapes in place (fillet, shell, join push/pull...). */
  private replaceOutcome(shapes: Map<number, Geom>, label: string): OpOutcome {
    return {
      ghost: shapes as Map<number, Shape | TriMesh>, // (a path drawn as a path, a mesh as a mesh)
      commit: () => {
        this.doc.replaceShapes(shapes, label);
        return { select: [...shapes.keys()] };
      },
    };
  }

  /** The body's shape as a solid, or a friendly error for flat faces and meshes. */
  private solidOf(id: number, action: string): Solid {
    const b = this.doc.get(id)!;
    if (b.kind === "face") throw new Error(`${action} needs a solid — "${b.name}" is a flat face (Push/Pull it first)`);
    if (!isBrep(b)) throw new Error(notEditable(action, b));
    return b.shape as Solid;
  }

  /** The B-rep of a body picked by face or edge (a mesh never is: it is always picked whole). */
  private brep(id: number): Shape {
    const b = this.doc.get(id)!;
    if (!isBrep(b)) throw new Error(notEditable("Edit", b));
    return b.shape;
  }

  /** The body if it is a solid or flat face; for a mesh or a path, says what it can do and returns null. */
  private shapeBody(id: number, action: string): ShapeBody | null {
    const b = this.doc.get(id);
    if (!b || isBrep(b)) return b ?? null;
    this.toast(notEditable(action, b), "error");
    return null;
  }

  /** Bodies in the selection that are flat faces (for guarding solid-only commands). */
  private faceBodiesIn(ids: number[]): Body[] {
    return ids.map((id) => this.doc.get(id)!).filter((b) => b && b.kind === "face");
  }

  private opPushPull(): void {
    if (this.selGuide >= 0 && !this.selection.length) return this.toast("Guide line: Shift+P divides the faces it runs across");
    if (this.pushedLettersSelected()) return void this.pushTextAgain();
    // Target: one selected face, or one selected flat-face body (it has a single face).
    let target: { bodyId: number; faceId: number } | null = null;
    const faces = this.selection.filter((s) => s.kind === "face");
    if (faces.length === 1 && this.selection.length === 1) target = { bodyId: faces[0].body, faceId: faces[0].id };
    else if (this.selection.length === 1 && this.selection[0].kind === "body") {
      const b = this.doc.get(this.selection[0].body);
      if (b?.kind === "face") target = { bodyId: b.id, faceId: b.shape.faces[0].hashCode };
    }
    if (!target && this.selection.length > 1) return this.opPushPullMany();
    if (!target) {
      this.toast("Push/Pull: select one or more faces (Face mode, key 2) or flat face objects", "error");
      return;
    }
    const { bodyId, faceId } = target;
    const pic = this.doc.get(bodyId);
    if (pic?.picture) return this.toast(`Push/Pull: "${pic.name}" is a picture — pictures stay flat: move, rotate or scale them (Push/Pull works on faces and flat face objects)`, "error");
    const body = this.shapeBody(bodyId, "Push/Pull");
    if (!body) return;
    // (kernel=native: the face's axis asked for first — the handle; the faces it moves (the instant preview) and the depth
    // behind it (double-click) asked for just after, while the panel opens — read as it goes)
    const native = mn.goesNative(body.shape);
    if (native && nx.cachedFaceAxis(body.shape, faceId) === undefined) {
      const s = body.shape, per = new Map([[bodyId, [faceId]]]);
      void Promise.all([nx.faceAxisAsync(s, faceId), ...(body.kind === "face" ? [] : [this.pushPullDimsAsync(per)])])
        .then(() => this.doc.get(bodyId) === body && !this.op && this.opPushPull(), (e) => this.fail(e));
      if (body.kind !== "face") void nx.movesAsync(s, [faceId]).then(() => nx.throughDepthAsync(s, faceId));
      return;
    }
    const axis = native ? nx.cachedFaceAxis(body.shape, faceId)! : faceAxis(body.shape, faceId);
    const drag: OpDrag | undefined = axis ? { origin: axis.center, dir: axis.normal, key: "d" } : undefined;

    if (body.kind === "face") {
      // Flat face → extrude into a brand-new solid that replaces the face.
      const espec: OpSpec = {
        title: "Push / Pull → new solid",
        panelOnTab: true,
        label: "Extrude face",
        fields: [
          { key: "d", label: "Distance (mm)", value: 0.2, step: 1 },
          // (the far end's size: under 100% narrows — a circle → a cone with a flat top; over 100% widens)
          { key: "scale", label: "Scale profile (%)", value: 100, step: 5, min: 1 },
        ],
        compute: ({ d, scale }) => {
          const plain = Math.abs(scale - 100) < 1e-9;
          // (the instant preview: its prism drawn from its display mesh — the exact solid, a scanned / offset outline's
          // slow to draw, only on Apply; a scaled profile is always the exact solid)
          const instant = plain && !!axis && this.dragPushPull(new Map(), d, new Map([[bodyId, axis.normal]]));
          const solid = instant ? null : extrudeFaceScaled(body.shape, faceId, d, scale / 100);
          return {
            ghost: solid ? new Map([[bodyId, solid]]) : new Map(),
            drawn: instant,
            commit: () => {
              const nb = extrudedFrom(this.doc.makeBody(solid ?? extrudeFaceScaled(body.shape, faceId, d, scale / 100), "Solid"), body);
              this.doc.commit(this.doc.bodies.map((b) => (b.id === bodyId ? nb : b)), "Extrude face");
              return { select: [nb.id], solidMode: true };
            },
          };
        },
        // (kernel=native: the same in the doc kernel — the exact solid kept on Apply)
        computeAsync: !native ? undefined : async ({ d, scale }) => {
          const plain = Math.abs(scale - 100) < 1e-9;
          const instant = plain && !!axis && this.dragPushPull(new Map(), d, new Map([[bodyId, axis.normal]]));
          const solid = instant ? null : await nx.extruded(body.shape, faceId, d, scale / 100, false);
          return this.nativeOutcome({
            ghost: solid ? new Map([[bodyId, solid]]) : new Map(),
            drawn: instant,
            commitAsync: async () => {
              const made = solid ? await nx.withText(solid) : await nx.extruded(body.shape, faceId, d, scale / 100, true);
              if (this.doc.get(bodyId) !== body) return null;
              const nb = extrudedFrom(this.doc.makeBody(made, "Solid"), body);
              this.doc.commit(this.doc.bodies.map((b) => (b.id === bodyId ? nb : b)), "Extrude face");
              return { select: [nb.id], solidMode: true };
            },
          });
        },
        remember: () => {},
        fastDrag: ({ d, scale }) => Math.abs(scale - 100) < 1e-9 && !!axis && this.dragPushPull(new Map(), d, new Map([[bodyId, axis.normal]])),
        drag,
        then: PUSHPULL_THEN, // G / Shift+G / R / Shift+R / S: applied, then that (as Scale)
      };
      this.startOp(native ? this.nativeSpec(espec) : espec);
      return;
    }

    // Face of a solid → modify that solid, or (checkbox) create a separate new solid.
    /** kernel=native Apply: the exact solid (a new solid: the preview's, if there is one) put in the model. */
    const applyNative = async ({ d, newBody }: Record<string, number>, preview?: Shape) => {
      if (newBody) {
        const kept = preview ? await nx.withText(preview) : await nx.extruded(body.shape, faceId, d, 1, true);
        if (this.doc.get(bodyId) !== body) return null;
        const nb = inGroupOf(this.doc.makeBody(kept, "Solid"), body);
        this.doc.commit([...this.doc.bodies, nb], "Extrude face");
        return { select: [nb.id], solidMode: true };
      }
      this.pushPullDims(new Map([[bodyId, [faceId]]]), d);
      const made = await nx.pushPulled(this.solidOf(bodyId, "Push/Pull"), [faceId], d, false);
      if (this.doc.get(bodyId) !== body) return null;
      this.doc.replaceShapes(new Map([[bodyId, made]]), "Push/Pull");
      return { select: [bodyId] };
    };
    let exactMs = 0; // (the last exact preview's time: slow → typed values get the instant one too)
    let opened = false;
    // A free-form solid (B-spline faces: a lofted or curved shape): its exact result can take very long — 0.2 mm on a
    // shell's top with a rounded rim: 103 s, the rim's move failing (OpenCascade on nearly coinciding faces) — so it's
    // worked out in the background kernel, the instant preview drawn meanwhile; Apply then uses it as it is
    const freeForm = body.shape.faces.some((f) => !["PLANE", "CYLINDRE", "CONE", "SPHERE", "TORUS"].includes(f.geomType));
    const spec: OpSpec = {
      title: "Push / Pull",
      panelOnTab: true,
      then: PUSHPULL_THEN, // G / Shift+G / R / Shift+R / S: applied, then that (as Scale)
      label: "Push/Pull",
      fields: [
        { key: "d", label: "Distance (mm)", value: 0.2, step: 1 },
        { key: "newBody", label: "New solid", value: 0, type: "checkbox" }, // (unticked each time: not remembered)
      ],
      // (kernel=native: worked out in the doc kernel — the instant preview drawn meanwhile, the exact solid on Apply)
      computeAsync: native ? async ({ d, newBody }) => {
        if (newBody) {
          this.setDimMove(null);
          const solid = await nx.extruded(body.shape, faceId, d, 1, false);
          return this.nativeOutcome({ ghost: new Map([[-1, solid]]), commitAsync: () => applyNative({ d, newBody }, solid) });
        }
        const per = new Map([[bodyId, [faceId]]]);
        this.pushPullDims(per, d);
        this.dragPushPull(per, d); // (the instant preview while it's worked out)
        const ghost = await nx.pushPulled(this.solidOf(bodyId, "Push/Pull"), [faceId], d, true);
        return this.nativeOutcome({ ghost: new Map([[bodyId, ghost]]), commitAsync: () => applyNative({ d, newBody }) });
      } : freeForm ? async (values) => {
        const { d, newBody } = values;
        if (newBody) return spec.compute(values);
        this.pushPullDims(new Map([[bodyId, [faceId]]]), d);
        this.dragPushPull(new Map([[bodyId, [faceId]]]), d); // (the instant preview while it's worked out)
        const made = await this.pushPullInBackground(new Map([[bodyId, [faceId]]]), d);
        if (!made) throw new Error("Push/Pull: the model changed meanwhile");
        return {
          ghost: new Map([[bodyId, made.get(bodyId)!]]),
          commit: () => {
            this.doc.replaceShapes(made, "Push/Pull");
            return { select: [bodyId] };
          },
        };
      } : undefined,
      compute: ({ d, newBody }) => {
        if (newBody) this.setDimMove(null);
        else this.pushPullDims(new Map([[bodyId, [faceId]]]), d);
        if (newBody) {
          const solid = extrudeFace(body.shape, faceId, d);
          return {
            ghost: new Map([[-1, solid]]),
            commit: () => {
              const nb = inGroupOf(this.doc.makeBody(solid, "Solid"), body);
              this.doc.commit([...this.doc.bodies, nb], "Extrude face");
              return { select: [nb.id], solidMode: true };
            },
          };
        }
        // Fast preview; the exact result is computed on Apply (see asPreview).
        const solid = this.solidOf(bodyId, "Push/Pull");
        const commit = () => this.replaceOutcome(new Map([[bodyId, pushPull(solid, faceId, d)]]), "Push/Pull").commit();
        // (a heavy one in the background kernel when it can: Apply on a free-form solid takes ~1.7 s — a small one stays instant)
        const heavy = () => exactMs > SLOW_PUSHPULL_MS || solid.faces.length >= BG_PUSHPULL_FACES;
        const inBackground = async () => {
          const made = await this.pushPullInBackground(new Map([[bodyId, [faceId]]]), d);
          if (!made) return null;
          this.doc.replaceShapes(made, "Push/Pull");
          return { select: [bodyId] };
        };
        const commitAsync = heavy() ? inBackground : undefined;
        if (exactMs > SLOW_PUSHPULL_MS && this.dragPushPull(new Map([[bodyId, [faceId]]]), d)) return { ghost: new Map(), drawn: true, commit, commitAsync };
        // Opening: the gizmo and the instant preview first (a free-form solid's exact one can take ~0.5 s), the exact one once painted
        if (!opened && (opened = true) && this.dragPushPull(new Map([[bodyId, [faceId]]]), d)) {
          requestAnimationFrame(() => setTimeout(() => {
            if (this.op?.spec !== spec || exactMs || this.op.job) return;
            this.op.key = "";
            this.previewOp();
          }, 0));
          return { ghost: new Map(), drawn: true, commit, commitAsync };
        }
        const t0 = performance.now();
        const ghost = new Map([[bodyId, asPreview(() => pushPull(solid, faceId, d))]]);
        exactMs = performance.now() - t0;
        return { ghost, commit, commitAsync: heavy() ? inBackground : undefined };
      },
      fastDrag: ({ d, newBody }) => {
        if (!newBody) this.pushPullDims(new Map([[bodyId, [faceId]]]), d);
        return !newBody && this.dragPushPull(new Map([[bodyId, [faceId]]]), d);
      },
      // Double-click the arrow: pushed in to the face straight behind — the part between them taken off
      drag: drag && {
        ...drag,
        title: "Drag to push / pull · double-click: push through to the face behind (takes that part off)",
        dblclick: () => {
          const k = native ? (nx.cachedThroughDepth(body.shape, faceId) ?? null) : throughDepth(body.shape, faceId);
          return k === null ? "Push through: no flat face straight behind this one (divide the face behind too — a guide line, Shift+P)" : -k;
        },
      },
    };
    if (native) this.nativeApply.set(spec, (v) => applyNative(v));
    this.startOp(native ? this.nativeSpec(spec) : spec);
  }

  /**
   * Shift+B with a flat face drawn on a solid's flat face (a window on a house's wall): Out — pushed out of it and
   * joined to it; In — pushed into it and cut out of it. The face object is used up.
   */
  private opBump(found?: number): void {
    // (the face object picked whole or by its face: a second click on it picks the face)
    const flat = this.selection.length === 1 && this.selection[0].kind !== "edge" ? this.doc.get(this.selection[0].body) : undefined;
    if (flat?.kind !== "face") return this.toast("Bump: select one flat face drawn on a solid's flat face (e.g. a window on a wall)", "error");
    const solids = this.doc.bodies.filter((b): b is ShapeBody => b.kind === "solid" && !this.hidden.has(b.id) && !b.locked);
    // (kernel=native: the solid it lies on found in the doc kernel first — mainNativeHoles hostOf)
    const native = mn.goesNative(flat.shape) && solids.some((b) => mn.goesNative(b.shape));
    if (native && found === undefined) {
      const version = this.doc.version;
      return void mh.hostOf(flat.shape, solids.map((b) => b.shape as Shape)).then((i) => this.doc.version === version && this.opBump(i === null ? -1 : solids[i].id), (e) => this.fail(e));
    }
    const host = found !== undefined ? solids.find((b) => b.id === found) : solids.find((b) => liesOnSolid(flat.shape, b.shape));
    if (!host) return this.toast(`Bump: "${flat.name}" isn't on a solid's flat face — draw it on one`, "error");
    const faceId = flat.shape.faces[0].hashCode;
    const nativeBump = async ({ d, dir }: Record<string, number>): Promise<OpOutcome> => {
      if (!(d > 0)) throw new Error("Bump: the length must be more than 0");
      const result = await mh.bumped(flat.shape as Shape, this.solidOf(host.id, "Bump"), d, !!dir, false);
      return this.nativeOutcome({
        ghost: new Map([[host.id, result]]),
        hide: [flat.id],
        commitAsync: async () => {
          const before = this.doc.get(host.id), kept = await nx.withText(result);
          if (this.doc.get(host.id) !== before || !this.doc.get(flat.id)) return null;
          this.doc.commit(this.doc.bodies.filter((b) => b.id !== flat.id).map((b) => (b.id === host.id ? withShape(b, kept) : b)), "Bump");
          return { select: [host.id], solidMode: true };
        },
      });
    };
    this.startOp((native ? (sp: OpSpec) => this.nativeSpec(sp) : (sp: OpSpec) => sp)({
      computeAsync: native ? nativeBump : undefined,
      title: "Bump",
      label: "Bump",
      note: `<span class="op-help">Out: pushed out and joined to "${escapeHtml(host.name)}" · In: pushed in and cut out of it</span>`,
      fields: [
        { key: "d", label: "Length (mm)", value: this.defaults.bumpLength, step: 1, min: 0 },
        { key: "dir", label: "Bump", value: this.defaults.bumpIn ? 1 : 0, type: "select", options: ["Out", "In"] },
      ],
      compute: ({ d, dir }) => {
        if (!(d > 0)) throw new Error("Bump: the length must be more than 0");
        const piece = extrudeFace(flat.shape, faceId, dir ? -d : d);
        const result = booleanOp(dir ? "subtract" : "union", this.solidOf(host.id, "Bump"), [piece]);
        return {
          ghost: new Map([[host.id, result]]),
          hide: [flat.id],
          commit: () => {
            this.doc.commit(this.doc.bodies.filter((b) => b.id !== flat.id).map((b) => (b.id === host.id ? withShape(b, result) : b)), "Bump");
            return { select: [host.id], solidMode: true };
          },
        };
      },
      remember: ({ d, dir }) => {
        this.defaults.bumpLength = d;
        this.defaults.bumpIn = !!dir;
      },
      hint: "Bump: Enter apply · click another face drawn on a solid: apply this one and bump that one the same way · Esc cancel",
      // Another face object clicked: this one applied, then the same on that one (a row of windows)
      pick: (e) => {
        const p = this.viewport.pick(e.clientX, e.clientY, "body");
        const next = p && this.doc.get(p.body);
        if (next?.kind !== "face" || next.id === flat.id) return;
        void this.applyOpWhenReady().then(() => {
          if (this.op || this.doc.get(flat.id) || !this.doc.get(next.id)) return; // (not applied: an error shown)
          this.setSelection([{ kind: "body", body: next.id, id: 0 }]);
          this.opBump();
        });
      },
      hover: (e) => {
        const p = this.viewport.pick(e.clientX, e.clientY, "body");
        const b = p && this.doc.get(p.body);
        this.viewport.canvas.style.cursor = b?.kind === "face" && b.id !== flat.id ? "pointer" : "";
      },
    }));
  }

  /**
   * Punch (Shift+P): the selected face objects drawn on solids' flat faces (a screw hole's circle on a plate) each cut
   * straight in until it comes out the other side of that wall (see punchHoles) — no dialog; one undo step, the face
   * objects used up. A solid cut in two: one body per piece, the largest keeping its id. A guide line selected instead:
   * the faces it runs across divided along it (divideByGuide).
   */
  private opPunch(found?: Map<number, number>): void {
    if (this.selGuide >= 0 && !this.selection.length) return this.divideByGuide(); // (a guide line selected: divide along it)
    const picked = [...new Set(this.selection.map((s) => s.body))].map((id) => this.doc.get(id));
    if (!picked.length || picked.some((b) => b?.kind !== "face" || !isBrep(b)))
      return this.toast("Punch: select flat faces drawn on a solid's flat face (e.g. a circle for a screw hole)", "error");
    const solids = this.doc.bodies.filter((b): b is ShapeBody => b.kind === "solid" && !this.hidden.has(b.id) && !b.locked);
    // (kernel=native: the solid each lies on found in the doc kernel first — mainNativeHoles hostOf; punched there too)
    const native = (picked as ShapeBody[]).every((b) => mn.goesNative(b.shape)) && solids.some((b) => mn.goesNative(b.shape));
    if (native && !found) {
      const version = this.doc.version;
      return void Promise.all((picked as ShapeBody[]).map(async (f) => [f.id, await mh.hostOf(f.shape as Shape, solids.map((b) => b.shape as Shape))] as const)).then((all) => {
        if (this.doc.version === version) this.opPunch(new Map(all.map(([f, i]) => [f, i === null ? -1 : solids[i].id])));
      }, (e) => this.fail(e));
    }
    const byHost = new Map<number, ShapeBody[]>();
    for (const flat of picked as ShapeBody[]) {
      const host = found ? solids.find((b) => b.id === found.get(flat.id)) : solids.find((b) => liesOnSolid(flat.shape, b.shape));
      if (!host) return this.toast(`Punch: "${flat.name}" isn't on a solid's flat face — draw it on one`, "error");
      byHost.set(host.id, [...(byHost.get(host.id) ?? []), flat]);
    }
    const hosts = [...byHost.keys()].map((id) => this.doc.get(id) as ShapeBody);
    const heavy = this.heavy(hosts);
    this.runBusy(heavy, "Punching…", async () => {
      try {
        const made = new Map<number, Solid[]>();
        for (const host of hosts) {
          const flats = byHost.get(host.id)!;
          const solid = this.solidOf(host.id, "Punch");
          if (native && mn.goesNative(solid)) {
            const r = await mh.punched(solid, flats.map((f) => f.shape as Shape));
            if ("broken" in r) throw new Error(`OpenCascade couldn't punch "${host.name}" exactly (the result came out broken) — nothing changed`);
            made.set(host.id, r.parts as Solid[]);
            continue;
          }
          const result = mended(heavy && this.bgKernel.ready
            ? solidFrom(await this.bgKernel.run({ op: "punch", target: serializeShape(solid), flats: flats.map((f) => serializeShape(f.shape)) }))
            : punchHoles(solid, flats.map((f) => f.shape)));
          if (!isValidShape(result)) throw new Error(`OpenCascade couldn't punch "${host.name}" exactly (the result came out broken) — nothing changed`);
          made.set(host.id, solidPieces(result).map((p) => ({ p, v: solidVolume(p) })).sort((a, b) => b.v - a.v).map(({ p }) => p));
        }
        if (picked.some((b) => !this.doc.get(b!.id)) || hosts.some((h) => this.doc.get(h.id) !== h)) return; // (changed meanwhile)
        const used = new Set(picked.map((b) => b!.id));
        const extra: number[] = [];
        this.doc.commit(this.doc.bodies.filter((b) => !used.has(b.id)).flatMap((b) => {
          const parts = made.get(b.id);
          if (!parts) return [b];
          const more = parts.slice(1).map((p) => inGroupOf(this.doc.makeBody(p, b.name), b));
          extra.push(...more.map((m) => m.id));
          return [withShape(b, parts[0]), ...more];
        }), "Punch");
        this.setMode("body");
        this.setSelection([...hosts.map((h) => h.id), ...extra].map((id): SelItem => ({ kind: "body", body: id, id: 0 })));
        this.toast(`Punched ${used.size} hole${used.size > 1 ? "s" : ""}${extra.length ? ` — cut into ${extra.length + hosts.length} pieces` : ""}`);
      } catch (e) {
        if (!(e instanceof JobCancelled)) this.toast(errorMessage(e), "error");
      }
    });
  }

  /**
   * Close (Shift+H): the selected face objects (a cylinder's side copied off it, an open box, several meeting edge to
   * edge) sewn and each flat opening filled — one solid in place of the first, the others used up. One undo step.
   */
  private closeOpenings(): void {
    const bodies = [...new Set(this.selection.map((s) => s.body))].map((id) => this.doc.get(id)!).filter(Boolean);
    if (!bodies.length || bodies.some((b) => b.kind !== "face" || !isBrep(b)))
      return this.toast("Close: select face objects that leave openings (e.g. a cylinder's side copied off it with Shift+D) — a solid is closed already", "error");
    // (kernel=native: in the doc kernel — loops::close_shapes; the WASM kernel not loaded for it, nor its solid a
    // replicad one: saving it, undoing round it read through WASM)
    if (bodies.every((b) => mn.goesNative(b.shape))) {
      const version = this.doc.version;
      void nx.closed(bodies.map((b) => b.shape as Shape)).then((solid) => {
        if (this.doc.version !== version) return;
        this.closeDone(bodies, solid as Solid);
      }, (e) => this.toast(errorMessage(e), "error"));
      return;
    }
    let solid: Solid;
    try {
      solid = closeShapes(bodies.map((b) => b.shape as Shape));
    } catch (e) {
      return this.toast(errorMessage(e), "error");
    }
    this.closeDone(bodies, solid);
  }

  /** Close's solid in place of the face objects it closed. */
  private closeDone(bodies: Body[], solid: Solid): void {
    const first = bodies[0], used = new Set(bodies.map((b) => b.id));
    const nb = extrudedFrom(this.doc.makeBody(solid, "Solid"), first);
    this.doc.commit(this.doc.bodies.flatMap((b) => (b.id === first.id ? [nb] : used.has(b.id) ? [] : [b])), "Close");
    this.setMode("body");
    this.setSelection([{ kind: "body", body: nb.id, id: 0 }]);
    this.toast(`Closed: "${nb.name}", a solid`);
  }

  /**
   * Fit to paths: the selected circles (face objects) each sized and moved in its own plane to touch the two selected
   * paths — e.g. an upper arm's cross-sections between its left and right outline, then Loft. Belts (J in the sketch)
   * too: each end keeping its size, the belt only longer or shorter (an even-thickness strap). Instant; one undo step.
   * A circle whose plane misses a path is left as it is (named). Array copies aren't linked here: each gets its own size.
   * The fitted circles stay linked to the two paths (see followFits).
   */
  private fitToPaths(): void {
    const bodies = [...new Set(this.selection.map((s) => s.body))].map((id) => this.doc.get(id)).filter((b): b is Body => !!b);
    const paths = bodies.filter((b) => b.kind === "path");
    const refuse = () => this.toast("Fit to paths: select the circles (or belts) and two paths (Shift+click to add) — each is sized to touch both paths", "error");
    // (not two paths and something else: refused before anything reads the shapes — a native face's edges read below
    // loaded the WASM kernel for it: "try again in a moment" instead of this)
    if (paths.length !== 2 || bodies.length < 3) return refuse();
    // (kernel=native: the circles' kinds and their fitted faces from the doc kernel — mainNativePaths fitted)
    if (nativeBodies() && bodies.some((b) => mn.goesNative(b.shape))) {
      const others = bodies.filter((b) => b.kind !== "path"), version = this.doc.version;
      if (!others.length || others.some((b) => b.kind !== "face" || !isBrep(b) || mn.faceCount(b.shape as Shape) !== 1)) return refuse();
      void mp.fitted(others.map((b) => b.shape as Shape), [paths[0].shape as Wire, paths[1].shape as Wire]).then(({ kinds, made }) => {
        if (this.doc.version !== version) return;
        if (kinds.some((k) => !k)) return refuse();
        this.fitDone(others, paths, made as unknown as Geom[], kinds.every((k) => k === "belt"));
      }, (e) => this.toast(errorMessage(e), "error"));
      return;
    }
    // (circles, or belts — two circles' arcs and their outside tangents: J in the sketch — each end keeping its size)
    const isCircle = (b: Body) => b.kind === "face" && isBrep(b) && (b.shape as Shape).faces.length === 1 && (((b.shape as Shape).faces[0].edges.length === 1 && (b.shape as Shape).faces[0].edges[0].geomType === "CIRCLE") || isBeltFace((b.shape as Shape).faces[0]));
    const circles = bodies.filter(isCircle);
    if (!circles.length || circles.length + 2 !== bodies.length) return refuse();
    let made: ReturnType<typeof fitCirclesToPaths>;
    try {
      made = fitCirclesToPaths(circles.map((b) => (b.shape as Shape).faces[0]), [paths[0].shape as Wire, paths[1].shape as Wire]);
    } catch (e) {
      return this.toast(errorMessage(e), "error");
    }
    this.fitDone(circles, paths, made as unknown as (Geom | null)[], circles.every((b) => isBeltFace((b.shape as Shape).faces[0])));
  }

  /** fitToPaths' step: `circles` fitted between `paths` as `made` (null: left as it was) — `belts`: all belts. */
  private fitDone(circles: Body[], paths: Body[], made: (Geom | null)[], belts: boolean): void {
    const shapes = new Map<number, Geom>(), missed: string[] = [];
    circles.forEach((b, i) => (made[i] ? shapes.set(b.id, made[i]!) : missed.push(b.name)));
    if (!shapes.size) return this.toast("Fit to paths: no circle's plane crosses both paths (or a belt is too short for its ends there) — the paths must run through their planes", "error");
    // (each fitted circle linked to the paths: change one — edit it in the sketch, move it — and they're sized again)
    const fit = { paths: [paths[0].id, paths[1].id] as const };
    this.doc.commit(this.doc.bodies.map((b) => (shapes.has(b.id) ? { ...withShape(b, shapes.get(b.id)!), fit } : b)), "Fit to paths");
    const n = shapes.size, left = missed.length ? ` — ${missed.length} left as they were (their plane misses a path): ${missed.slice(0, 4).join(", ")}${missed.length > 4 ? "…" : ""}` : "";
    const what = belts ? "belt" : "circle";
    this.toast(`Fit to paths: ${n} ${what}${n > 1 ? "s" : ""} sized to touch both paths${left}`, missed.length ? "error" : undefined);
  }

  /**
   * Fit to paths circles following their paths (Doc.followFits): one of a circle's two paths changed shape → the circle
   * sized again to touch both (where its plane now misses one: left as it is, still linked). The link is dropped when
   * the circle itself is changed by hand (not with both its paths), is a new copy of one (Duplicate / Paste) or a path is gone.
   */
  private followFits(prev: readonly Body[], next: readonly Body[], label: string): readonly Body[] | null {
    const f = this.fitsToFollow(prev, next, label);
    if (!f) return null;
    // (kernel=native: the circles sized again in the doc kernel — followFitsAsync; here only the links dropped)
    if (nativeBodies()) return f.changed ? f.out : null;
    let changed = f.changed;
    const again = new Map(f.refit.map(({ b, ps }) => {
      let made: ReturnType<typeof fitCirclesToPaths>[number] = null;
      try {
        made = fitCirclesToPaths([(b.shape as Shape).faces[0]], [ps[0].shape as Wire, ps[1].shape as Wire])[0];
      } catch {
        made = null;
      }
      if (made) changed = true;
      return [b, made ? withShape(b, made as unknown as Geom) : b];
    }));
    return changed ? f.out.map((b) => again.get(b) ?? b) : null;
  }

  /**
   * followFits' sizing again in the doc kernel (kernel=native, Doc.followFitsAsync): the circles' new bodies by the body
   * they replace — fitted after `after`'s (the step before's answer still out: its circles first). Null: none to size.
   */
  private followFitsAsync(prev: readonly Body[], next: readonly Body[], label: string, after?: Promise<ReadonlyMap<Body, Body>>): Promise<ReadonlyMap<Body, Body>> | null {
    if (!nativeBodies()) return null;
    const refit = this.fitsToFollow(prev, next, label)?.refit;
    if (!refit?.length) return null;
    return (after ?? Promise.resolve(new Map<Body, Body>())).then((done) => Promise.all(refit.map(async ({ b, ps }) => {
      const c = done.get(b) ?? b;
      const made = (await mp.fitted([c.shape as Shape], [ps[0].shape as Wire, ps[1].shape as Wire]).catch(() => null))?.made[0];
      return [c, made ? withShape(c, made as unknown as Geom) : c] as const;
    }))).then((pairs) => new Map(pairs.filter(([c, d]) => c !== d)));
  }

  /**
   * Fit to paths circles following their paths (Doc.followFits): one of a circle's two paths changed shape → the circle
   * sized again to touch both (where its plane now misses one: left as it is, still linked). The link is dropped when
   * the circle itself is changed by hand (not with both its paths), is a new copy of one (Duplicate / Paste) or a path is gone.
   * Here: `next` with the links dropped (`changed`: any) and the circles to size again (`refit`, with their two paths).
   */
  private fitsToFollow(prev: readonly Body[], next: readonly Body[], label: string): { out: readonly Body[]; changed: boolean; refit: { b: Body; ps: [Body, Body] }[] } | null {
    if (label === "Fit to paths" || !next.some((b) => b.fit)) return null;
    const before = new Map(prev.map((b) => [b.id, b])), now = new Map(next.map((b) => [b.id, b]));
    let changed = false;
    const refit: { b: Body; ps: [Body, Body] }[] = [];
    const out = next.map((b) => {
      if (!b.fit) return b;
      const was = before.get(b.id), ps = b.fit.paths.map((id) => now.get(id));
      const unlink = () => {
        changed = true;
        const { fit: _, ...rest } = b;
        return rest as Body;
      };
      if (!was || ps.some((p) => p?.kind !== "path")) return unlink();
      const pathsChanged = ps.filter((p) => before.get(p!.id)?.shape !== p!.shape).length;
      // (moved / turned / scaled together with both its paths: still linked, as it was made)
      if (was.shape !== b.shape) return pathsChanged === 2 ? b : unlink();
      if (pathsChanged) refit.push({ b, ps: [ps[0]!, ps[1]!] });
      return b;
    });
    return { out, changed, refit };
  }

  /** Only whole letters of pushed Text tool texts selected (Solid mode — e.g. a text group, after its first P). */
  private pushedLettersSelected(): boolean {
    return this.selection.length > 0 && this.selection.every((s) => {
      const b = s.kind === "body" ? this.doc.get(s.body) : undefined;
      return !!b?.text && b.kind === "solid";
    });
  }

  /**
   * P on pushed letters (a text group pushed once, selected again): their far ends — the faces the first push
   * made, found where the letters are now (moved, turned, scaled...) — pushed / pulled together, so the text gets
   * thicker or thinner; it stays a text (the pencil edits it), selected for another P.
   */
  private async pushTextAgain(): Promise<void> {
    const picked = [...new Set(this.selection.map((s) => s.body))].map((id) => this.doc.get(id)!);
    const version = this.doc.version;
    // Each text on its own (all its letters, in order, to find where it is now): its letters made again, as thick as
    // asked — not the faces moved, which would leave letters the pencil can't edit any more
    const texts = new Map<string, Body[]>();
    for (const b of picked) {
      const k = `${b.group ?? ""}\n${JSON.stringify(b.text)}`;
      if (!texts.has(k)) texts.set(k, this.doc.bodies.filter((x) => x.group === b.group && JSON.stringify(x.text) === JSON.stringify(b.text)));
    }
    const jobs: { letters: Body[]; src: TextRecord; place: TextPlacement & { push: number } }[] = [];
    const tops = new Map<number, number[]>(); // (for the instant preview and the dimensions: each letter's far end)
    for (const letters of texts.values()) {
      const src = letters[0].text!;
      const why = (await this.useTextFont(src.font)) ? "" : `its font isn't on this computer (${src.font.split(/[\\/]/).pop()})`;
      if (this.doc.version !== version) return; // (changed meanwhile)
      const place = why ? null : await this.textPlacementOf(src, letters.map((b) => b.shape as Shape));
      if (this.doc.version !== version) return; // (changed meanwhile)
      if (!place?.push) return this.toast(`Push/Pull: can't find how "${letters[0].group ?? letters[0].name}" was pushed — ${why || "its letters were changed since (cut, filleted...)"}; pick their top faces in Face mode (2)`, "error");
      const D = new THREE.Vector3(...place.frame.z).multiplyScalar(Math.sign(place.push));
      for (const b of letters) {
        let best: { id: number; at: number } | null = null;
        // (kernel=native: the letter's faces' facts — its full ShapeInfo — not its replicad faces)
        const v = picked.includes(b) && mn.goesNative(b.shape) ? nativeView(b.shape) : null;
        const inf = v ? (v.full ? v.info : await kinfo(v)) : null;
        const fs = inf ? inf.faces.map((f, i) => ({ type: f.type, n: f.normal ?? ([0, 0, 0] as V3), c: f.center ?? ([0, 0, 0] as V3), id: mn.idAt(b.shape as Shape, "face", i) }))
          : picked.includes(b) ? (b.shape as Shape).faces.map((f) => ({ type: f.geomType, n: f.normalAt().toTuple() as V3, c: f.center.toTuple() as V3, id: f.hashCode })) : [];
        for (const f of fs) {
          if (f.type !== "PLANE" || new THREE.Vector3(...f.n).normalize().dot(D) < 0.999) continue;
          const at = new THREE.Vector3(...f.c).dot(D);
          if (!best || at > best.at) best = { id: f.id, at };
        }
        if (best && picked.includes(b)) tops.set(b.id, [best.id]);
      }
      jobs.push({ letters, src, place: { ...place, push: place.push } });
    }
    if (this.selection.some((s) => !picked.includes(this.doc.get(s.body)!))) return; // (the selection changed meanwhile)
    const first = [...tops][0], firstBody = first && this.doc.get(first[0]);
    const axis = firstBody && isBrep(firstBody)
      ? (mn.goesNative(firstBody.shape) ? ((await nx.faceAxisAsync(firstBody.shape, first[1][0])), nx.cachedFaceAxis(firstBody.shape, first[1][0]) ?? null) : faceAxis(firstBody.shape, first[1][0]))
      : null;
    if (this.doc.version !== version) return;
    const thick = Math.min(...jobs.map((j) => Math.abs(j.place.push)));
    /** The picked letters made again `d` mm thicker (along the way they were pushed). */
    const remade = (d: number) => {
      const out = new Map<number, Shape>();
      for (const { letters, src, place } of jobs) {
        const k = place.scale, rec: TextRecord = { ...src, height: src.height * k, letterSpacing: src.letterSpacing * k, frame: place.frame };
        const shapes = textLetters(rec, place.push + Math.sign(place.push) * d, false);
        letters.forEach((b, i) => picked.includes(b) && out.set(b.id, shapes[i]));
      }
      return out;
    };
    /** The same in the doc kernel (kernel=native: mainNativeEdit textLettersNative); null: not natively. */
    const remadeNative = async (d: number): Promise<Map<number, Shape> | null> => {
      const out = new Map<number, Shape>();
      for (const { letters, src, place } of jobs) {
        const k = place.scale, rec: TextRecord = { ...src, height: src.height * k, letterSpacing: src.letterSpacing * k, frame: place.frame };
        const shapes = await nx.textLettersNative(rec, place.push + Math.sign(place.push) * d, false);
        if (!shapes) return null;
        letters.forEach((b, i) => picked.includes(b) && out.set(b.id, shapes[i]));
      }
      return out;
    };
    const native = nativeBodies() && picked.some((b) => mn.goesNative(b.shape));
    // (kernel=native: the letters' far ends' moves asked for now — the instant preview from the first frame on)
    if (native) {
      await Promise.all([...tops].map(([id, faces]) => {
        const s = this.doc.get(id)?.shape;
        return s && mn.goesNative(s) ? nx.movesAsync(s, faces).catch(() => null) : null;
      }));
      if (this.doc.version !== version) return;
    }
    const n = picked.length;
    const spec: OpSpec = {
      title: `Push / Pull (${n} letter${n > 1 ? "s" : ""})`,
      panelOnTab: true,
      label: "Push/Pull",
      fields: [{ key: "d", label: "Distance (mm)", value: 0.2, step: 1 }],
      // (kernel=native: the instant preview — else the doc kernel's letters, not kernel.ts's —, the letters made there on Apply)
      computeAsync: native ? async ({ d }) => {
        if (-d >= thick - 1e-6) throw new Error(`Push/Pull: the text is ${+thick.toFixed(3)} mm thick — it can't be pushed in that far`);
        this.pushPullDims(tops, d);
        const instant = this.dragPushPull(tops, d);
        const ghost = instant ? new Map<number, Shape>() : ((await remadeNative(d)) ?? new Map<number, Shape>());
        return this.nativeOutcome({
          ghost,
          drawn: instant,
          commitAsync: async () => {
            const version = this.doc.version;
            const shapes = (await remadeNative(d)) ?? (await this.nativeShapeMap(remade(d)));
            if (this.doc.version !== version) return null;
            this.doc.commit(this.doc.bodies.map((b) => (shapes.has(b.id) ? withShape(b, shapes.get(b.id)!) : b)), "Push/Pull");
            return { select: [...shapes.keys()] };
          },
        });
      } : undefined,
      compute: ({ d }) => {
        if (-d >= thick - 1e-6) throw new Error(`Push/Pull: the text is ${+thick.toFixed(3)} mm thick — it can't be pushed in that far`);
        this.pushPullDims(tops, d);
        const instant = this.dragPushPull(tops, d);
        const ghost = instant ? new Map<number, Shape>() : remade(d);
        const put = (shapes: Map<number, Shape>) => {
          this.doc.commit(this.doc.bodies.map((b) => (shapes.has(b.id) ? withShape(b, shapes.get(b.id)!) : b)), "Push/Pull");
          return { select: [...shapes.keys()] };
        };
        return {
          ghost,
          drawn: instant,
          commit: () => put(instant ? remade(d) : ghost),
        };
      },
      remember: () => {},
      fastDrag: ({ d }) => {
        this.pushPullDims(tops, d);
        return this.dragPushPull(tops, d);
      },
      drag: axis ? { origin: axis.center, dir: axis.normal, key: "d" } : undefined,
    };
    this.startOp(native ? this.nativeSpec(spec) : spec);
  }

  /** Several faces (on one or more solids) and/or flat face objects, one distance. */
  private opPushPullMany(): void {
    const perSolid = new Map<number, number[]>();
    const flats: ShapeBody[] = [];
    for (const s of this.selection) {
      const b = this.doc.get(s.body);
      if (!b) continue;
      if (b.picture) return this.toast(`Push/Pull: "${b.name}" is a picture — pictures stay flat: move, rotate or scale them (Push/Pull works on faces and flat face objects)`, "error");
      if (b.kind === "face") {
        if (!flats.includes(b)) flats.push(b);
      } else if (s.kind === "face") {
        perSolid.set(b.id, [...(perSolid.get(b.id) ?? []), s.id]);
      } else {
        return this.toast("Push/Pull: select faces only (Face mode, key 2) — not whole solids or edges", "error");
      }
    }
    const n = [...perSolid.values()].reduce((a, f) => a + f.length, 0) + flats.length;
    if (!n) return this.toast("Push/Pull: select one or more faces", "error");
    const first = this.selection[0];
    const fb = this.shapeBody(first.body, "Push/Pull");
    if (!fb) return;
    // (kernel=native: the faces' axes and the faces they move asked for first — the panel reads them as it goes)
    const native = [fb.id, ...perSolid.keys(), ...flats.map((b) => b.id)].every((id) => mn.goesNative(this.doc.get(id)?.shape));
    const axisOf = (b: ShapeBody, faceId: number) => (native ? nx.cachedFaceAxis(b.shape, faceId) : faceAxis(b.shape, faceId));
    const firstFace = fb.kind === "face" ? fb.shape.faces[0].hashCode : first.id;
    if (native && [[fb, firstFace] as const, ...flats.map((b) => [b, b.shape.faces[0].hashCode] as const)].some(([b, f]) => axisOf(b, f) === undefined)) {
      const version = this.doc.version;
      void Promise.all([
        nx.faceAxisAsync(fb.shape, firstFace),
        ...flats.map((b) => nx.faceAxisAsync(b.shape, b.shape.faces[0].hashCode)),
        ...[...perSolid].map(([id, faces]) => nx.movesAsync(this.solidOf(id, "Push/Pull"), faces)),
        this.pushPullDimsAsync(perSolid),
      ]).then(() => this.doc.version === version && !this.op && this.opPushPullMany(), (e) => this.fail(e));
      return;
    }
    const axis = axisOf(fb, firstFace);
    const drag = axis ? { origin: axis.center, dir: axis.normal, key: "d" } : undefined;
    // Which way each flat face object goes (its normal, as extrudeFace): for the instant drag preview
    const flatDirs = new Map<number, V3>();
    for (const b of flats) {
      const a = axisOf(b, b.shape.faces[0].hashCode);
      if (a) flatDirs.set(b.id, a.normal);
    }
    let exactMs = 0; // (as in opPushPull)
    /** kernel=native: the pushed solids (`keep`: exact, else asPreview's) and the face objects' prisms, from the doc kernel. */
    const nativeMade = async (d: number, keep: boolean) => {
      const solids = new Map(await Promise.all([...perSolid].map(async ([id, faces]) => [id, await nx.pushPulled(this.solidOf(id, "Push/Pull"), faces, d, !keep)] as const)));
      const prisms = new Map(await Promise.all(flats.map(async (b) => [b.id, await nx.extruded(b.shape, b.shape.faces[0].hashCode, d, 1, keep)] as const)));
      return { solids, prisms };
    };
    const before = new Map([...perSolid.keys(), ...flats.map((b) => b.id)].map((id) => [id, this.doc.get(id)]));
    /** kernel=native Apply: the exact solids and prisms put in the model (one undo step). */
    const applyNative = async (d: number) => {
      this.pushPullDims(perSolid, d);
      const { solids, prisms } = await nativeMade(d, true);
      if ([...before].some(([id, b]) => this.doc.get(id) !== b)) return null;
      const made = new Map(flats.map((b) => [b.id, extrudedFrom(this.doc.makeBody(prisms.get(b.id)!, "Solid"), b)]));
      this.doc.commit(this.doc.bodies.map((b) => made.get(b.id) ?? (solids.has(b.id) ? withShape(b, solids.get(b.id)!) : b)), "Push/Pull");
      return { select: [...solids.keys(), ...[...made.values()].map((b) => b.id)], solidMode: made.size > 0 && !solids.size };
    };
    this.startOp((native ? (x: OpSpec) => (this.nativeApply.set(x, (v) => applyNative(v.d)), this.nativeSpec(x)) : (x: OpSpec) => x)({
      // (kernel=native: the instant preview drawn (face objects only: just that), the solids' asPreview ones from the
      // doc kernel; Apply makes the exact ones there)
      computeAsync: !native ? undefined : async ({ d }) => {
        this.pushPullDims(perSolid, d);
        const instant = flatDirs.size === flats.length && this.dragPushPull(perSolid, d, flatDirs);
        const flatsOnly = !perSolid.size && instant;
        const got = flatsOnly ? null : await nativeMade(d, false);
        return this.nativeOutcome({
          ghost: got ? new Map<number, Shape>([...got.solids, ...got.prisms]) : new Map(),
          drawn: flatsOnly,
          commitAsync: () => applyNative(d),
        });
      },
      title: `Push / Pull (${n} faces)`,
      then: PUSHPULL_THEN, // G / Shift+G / R / Shift+R / S: applied, then that (as Scale)
      panelOnTab: true,
      label: "Push/Pull",
      fields: [{ key: "d", label: "Distance (mm)", value: 0.2, step: 1 }],
      compute: ({ d }) => {
        this.pushPullDims(perSolid, d);
        // Fast preview; the exact solids are computed on Apply (see asPreview).
        const pushed = () => new Map<number, Shape>([...perSolid].map(([id, faces]) => [id, pushPullMany(this.solidOf(id, "Push/Pull"), faces, d)]));
        // (only face objects: always the instant preview — their prisms drawn from their display meshes; the exact solids,
        // quick to make but a scanned / offset outline's slow to draw — ~1.4 s a "Kritsanee" ring —, only on Apply)
        const flatsOnly = !perSolid.size && flatDirs.size === flats.length;
        const instant = (flatsOnly || exactMs > SLOW_PUSHPULL_MS) && flatDirs.size === flats.length && this.dragPushPull(perSolid, d, flatDirs);
        const t0 = performance.now();
        const preview = instant ? new Map<number, Shape>() : asPreview(pushed);
        if (!instant) exactMs = performance.now() - t0;
        const extrude = () => new Map<number, Shape>(flats.map((b) => [b.id, extrudeFace(b.shape, b.shape.faces[0].hashCode, d)]));
        /** The pushed solids and the face objects' prisms put in the model (one undo step). */
        const put = (solids: Map<number, Shape>) => {
          const extruded = extrude();
          const made = new Map(flats.map((b) => [b.id, extrudedFrom(this.doc.makeBody(extruded.get(b.id)!, "Solid"), b)]));
          this.doc.commit(
            this.doc.bodies.map((b) => made.get(b.id) ?? (solids.has(b.id) ? withShape(b, solids.get(b.id)!) : b)),
            "Push/Pull",
          );
          return { select: [...solids.keys(), ...[...made.values()].map((b) => b.id)], solidMode: made.size > 0 && !solids.size };
        };
        return {
          ghost: instant ? new Map() : new Map([...preview, ...extrude()]),
          drawn: instant,
          commit: () => put(pushed()),
          // (heavy solids' exact results in the background kernel when it can — the face objects' prisms are quick)
          commitAsync: !(exactMs > SLOW_PUSHPULL_MS || [...perSolid.keys()].some((id) => this.solidOf(id, "Push/Pull").faces.length >= BG_PUSHPULL_FACES)) ? undefined : async () => {
            const solids = perSolid.size ? await this.pushPullInBackground(perSolid, d) : new Map<number, Solid>();
            return solids && flats.every((b) => this.doc.get(b.id) === b) ? put(solids) : null;
          },
        };
      },
      remember: () => {},
      fastDrag: ({ d }) => {
        this.pushPullDims(perSolid, d);
        return flatDirs.size === flats.length && this.dragPushPull(perSolid, d, flatDirs);
      },
      drag,
    }));
  }

  /**
   * Push/Pull's exact results (each solid's faces `d` mm along their normals) made in the background kernel — the
   * solids sent as BREP text, the faces by place; null if one of them changed meanwhile.
   */
  private async pushPullInBackground(perBody: Map<number, number[]>, d: number): Promise<Map<number, Solid> | null> {
    const before = [...perBody.keys()].map((id) => [id, this.doc.get(id)] as const);
    const made = await Promise.all([...perBody].map(async ([id, faces]) => {
      const solid = this.solidOf(id, "Push/Pull");
      const { places, prints } = this.placesFor(solid.faces, faces);
      if (places.length !== faces.length) throw new Error("Push/Pull: the face isn't there any more");
      return [id, solidFrom(await this.bgKernel.run({ op: "pushpull", brep: this.brepFor(solid).brep, faces: places, prints, d }))] as const;
    }));
    return before.some(([id, b]) => this.doc.get(id) !== b) ? null : new Map(made);
  }

  /** Faces moved by a push/pull, per body (cached per op: the document doesn't change while it is open). */
  private ppMoves = new Map<string, ReturnType<typeof pushPullMoves>>();

  /**
   * Instant push/pull drag preview: shift the faces (and the fillets they carry) in the display meshes; flat face
   * objects (`flats`: id → normal) drawn as the prisms they'd make. Faces with anything but straight walls round them
   * (see pushPullMoves): their prisms drawn on the solids as they are instead.
   */
  private dragPushPull(perBody: Map<number, number[]>, d: number, flats: Map<number, V3> = new Map()): boolean {
    const moves = new Map<number, Map<number, V3>>(), prisms = new Map<number, Map<number, V3>>();
    let prism = false;
    try {
      for (const [id, faces] of perBody) {
        const k = `${this.doc.version}:${id}:${faces.join()}`;
        let m = this.ppMoves.get(k);
        if (!m) {
          if (this.ppMoves.size > 20) this.ppMoves.clear();
          const solid = this.solidOf(id, "Push/Pull");
          if (mn.goesNative(solid)) {
            // (kernel=native: asked for when the panel opened — else now, for the next frame; an Error: a curved wall)
            const got = nx.cachedMoves(solid, faces);
            if (!got) {
              void nx.movesAsync(solid, faces);
              return false;
            }
            if (got instanceof Error) throw got;
            m = got;
          } else m = pushPullMoves(solid, faces);
          this.ppMoves.set(k, m);
        }
        prism ||= m.prism;
        const by = (f: number, n: V3) => [f, [n[0] * d, n[1] * d, n[2] * d] as V3] as const;
        moves.set(id, new Map([...m.moves].map(([f, n]) => by(f, n))));
        // (a prism for each picked face only: the fillets a flat face carries move with it only when Apply can)
        prisms.set(id, new Map(faces.map((f) => by(f, m.moves.get(f)!))));
      }
    } catch {
      return false;
    }
    const extrude = new Map([...flats].map(([id, n]) => [id, [n[0] * d, n[1] * d, n[2] * d] as V3]));
    if (prism) this.viewport.showGhostPrisms(prisms, d < 0, extrude);
    else this.viewport.showGhostDeformed(moves, extrude);
    return true;
  }

  private opEdges(kind: "fillet" | "chamfer", borders?: Map<number, Set<number>>): void {
    const isFillet = kind === "fillet";
    const title = isFillet ? "Fillet" : "Chamfer";
    // Meshes' edges: their own way (Manifold — see meshRound); with solids' edges too (a box dragged over a mesh car body
    // and its solid bumpers), both in one go, one size: the meshes' rounded beside the solids' exact ones
    const meshPer = this.meshEdgePicks();
    if (meshPer.size && this.selection.every((s) => this.doc.get(s.body)?.kind === "mesh")) return this.meshRound(kind);
    if (meshPer.size && !manifoldReady()) return this.toast(`${title}: the mesh tools are still loading — try again in a moment`, "error");
    // (a mesh that can't be done — none of its edges at this size, gaps in it — skipped with a note: the solids' edges
    // still go ahead; it had stopped the whole preview)
    let meshNotes: string[] = [];
    const meshResults = (r: number): [number, Geom][] => {
      meshNotes = [];
      return [...meshPer].flatMap(([id, edges]): [number, Geom][] => {
        const b = this.doc.get(id);
        if (b?.kind !== "mesh") return [];
        try {
          const res = roundMeshEdges(kind, b.shape, edges ?? meshEdges(b.shape).keys(), r, `"${b.name}"`);
          return [[id, new TriMesh(res.positions, res.faceIds ?? null)]];
        } catch (e) {
          meshNotes.push(errorMessage(e));
          return [];
        }
      });
    };
    const withMeshNotes = (o: OpOutcome): OpOutcome => {
      if (!meshNotes.length) return o;
      const note = `Mesh left as it was — ${meshNotes.join(" · ")}`;
      return { ...o, warn: o.warn ? { ...o.warn, text: `${o.warn.text} ${note}` } : { text: note } };
    };
    const perBody = new Map<number, Set<number> | null>();
    const perBodyFaces = new Map<number, Set<number>>();
    for (const s of this.selection) {
      if (meshPer.has(s.body)) continue; // (the meshes': meshResults)
      if (s.kind === "body") perBody.set(s.body, null);
      else if (s.kind === "edge") {
        const set = perBody.get(s.body);
        if (set === null) continue;
        perBody.set(s.body, (set ?? new Set<number>()).add(s.id));
      } else if (s.kind === "face") perBodyFaces.set(s.body, (perBodyFaces.get(s.body) ?? new Set<number>()).add(s.id));
    }
    // Faces selected: the edges round them (a side wall double-clicked: its top and bottom rims) — kernel=native: asked
    // for in the doc kernel first (the facesBorderEdges row), then here again
    const nativeFaces = [...perBodyFaces].filter(([id]) => perBody.get(id) !== null && mn.goesNative(this.doc.get(id)?.shape));
    if (nativeFaces.length && !borders) {
      const version = this.doc.version, sel = this.selection;
      void Promise.all(nativeFaces.map(async ([id, faceIds]) => {
        const g = this.doc.get(id)!.shape as Shape;
        const ps = await kn.facesBorderEdges(await mn.refFor(g), nx.places(g, "face", faceIds));
        return [id, new Set(ps.map((p) => mn.idAt(g, "edge", p)))] as const;
      })).then((l) => this.doc.version === version && this.selection === sel && this.opEdges(kind, new Map(l)), (e) => this.fail(e));
      return;
    }
    for (const [id, faceIds] of perBodyFaces) {
      const b = this.doc.get(id), set = perBody.get(id);
      if (set === null || !b || !isBrep(b)) continue;
      const border = borders?.get(id) ?? facesBorderEdgeIds(b.shape, faceIds);
      if (border.size) perBody.set(id, new Set([...(set ?? []), ...border]));
    }
    if (!perBody.size) {
      this.toast(`${title}: select edges (Edge mode, key 3), faces or whole solids`, "error");
      return;
    }
    const flat = this.faceBodiesIn([...perBody.keys()]);
    if (flat.length) {
      this.toast(`${title} works on solids — "${flat[0].name}" is a flat face. Push/Pull it first.`, "error");
      return;
    }
    // (kernel=native: worked out in the doc kernel — the edges along Z / at one height and the handle asked for first)
    const native = [...perBody.keys()].every((id) => mn.goesNative(this.doc.get(id)?.shape));
    if (native) {
      const [id0, picked0] = [...perBody][0], s0 = this.solidOf(id0, title);
      const whole = [...perBody].filter(([, v]) => v === null).map(([id]) => this.solidOf(id, title));
      const missing = nx.cachedFilletAxis(s0, picked0) === undefined || (picked0 === null && (["vertical", "horizontal"] as const).some((w) => {
        const e = nx.cachedEdgesAlong(s0, w);
        return !e || (e.size > 0 && nx.cachedFilletAxis(s0, e) === undefined);
      })) || whole.some((s) => nx.cachedEdgesAlong(s, "vertical") === undefined || nx.cachedEdgesAlong(s, "horizontal") === undefined);
      if (missing) {
        const version = this.doc.version, sel = this.selection;
        void Promise.all([
          nx.filletAxisAsync(s0, picked0),
          ...whole.flatMap((s) => (["vertical", "horizontal"] as const).map(async (w) => {
            const e = await nx.edgesAlongAsync(s, w);
            if (s === s0 && !(e instanceof Error) && e.size) await nx.filletAxisAsync(s, e);
          })),
        ]).then(() => this.doc.version === version && this.selection === sel && !this.op && this.opEdges(kind), (e) => this.fail(e));
        return;
      }
    }
    // (right after Shell asked for rounds on this solid: its smallest R — once, the remembered one left as it was)
    const hint = isFillet && this.shellRoundR && perBody.has(this.shellRoundR.body) ? this.shellRoundR.r : null;
    this.shellRoundR = null;
    const startR = hint ?? (isFillet ? this.defaults.fillet : this.defaults.chamfer);
    const fields: OpField[] = [{ key: "r", label: isFillet ? "Radius (mm)" : "Distance (mm)", value: startR, step: 0.1, min: 0 }];
    // The last size used (remembered) too big for these edges: the first preview switches to the largest that does
    // them all, and says so — once (a size typed or dragged afterwards is left as it is, with the usual note).
    let firstLook = true, switched: string | null = null;
    // Whole solids selected: which of their edges (e.g. just the vertical corners of a box).
    const WHICH = ["all", "vertical", "horizontal"] as const;
    const wholeSolids = [...perBody.values()].some((v) => v === null);
    if (wholeSolids) fields.push({ key: "which", label: "Edges", type: "select", options: ["All", "Vertical", "Horizontal"], value: this.defaults.edgesWhich });
    const edgesOf = (id: number, picked: Set<number> | null, which: number | undefined) => {
      const shape = this.solidOf(id, title);
      const w = WHICH[which ?? 0] ?? "all";
      return { shape, w, edges: picked ?? (w === "all" ? null : (native ? nx.cachedEdgesAlong(shape, w) : undefined) ?? edgesAlong(shape, w)) };
    };
    // Drag handle on the first selected edge (or the top edge of the first solid), across its face.
    const dragFor = (which: number | undefined): OpDrag | undefined => {
      const [id, picked] = [...perBody][0];
      let axis: { origin: V3; dir: V3 } | null = null;
      try {
        const { shape, edges } = edgesOf(id, picked, which);
        axis = native ? (nx.cachedFilletAxis(shape, edges) ?? null) : filletDragAxis(shape, edges);
      } catch {
        // not a solid (e.g. a mesh): compute reports it
      }
      return axis ? { origin: axis.origin, dir: axis.dir, key: "r", min: 0.1, title: `Drag to change the ${isFillet ? "radius" : "distance"}` } : undefined;
    };
    /** The body's solid and the edges asked for (null: all), or why not. */
    const checked = (id: number, picked: Set<number> | null, which: number | undefined) => {
      const { shape, w, edges } = edgesOf(id, picked, which);
      if (edges && !edges.size) throw new Error(`"${this.doc.get(id)!.name}" has no ${w} edges`);
      return { shape, edges };
    };
    /** The bodies' new shapes as the preview; edges it can't do at this size left sharp — the panel says so, with the largest size that does them all. */
    const outcome = (got: Map<number, Pick<RoundResult, "shape" | "asked" | "largest" | "crease"> & { skipped: number }>, r: number): OpOutcome => withMeshNotes(solidOutcome(got, r));
    const solidOutcome = (got: Map<number, Pick<RoundResult, "shape" | "asked" | "largest" | "crease"> & { skipped: number }>, r: number): OpOutcome => {
      let skipped = 0, asked = 0, largest: number | null = null, crease: number | null = Infinity;
      for (const g of got.values()) {
        skipped += g.skipped;
        asked += g.asked;
        if (g.skipped && g.largest !== null) largest = Math.min(largest ?? Infinity, g.largest);
        crease = crease === null || g.crease === null || g.crease === undefined ? null : Math.min(crease, g.crease);
      }
      const done = this.replaceOutcome(new Map<number, Geom>([...[...got].map(([id, g]): [number, Geom] => [id, g.shape]), ...meshResults(r)]), title);
      const first = firstLook;
      firstLook = false;
      const unit = isFillet ? "R " : "";
      if (!skipped) {
        const note = switched;
        switched = null;
        if (note) return { ...done, warn: { text: note } };
        // (a shallow crease: the round is a thin strip, hard to see — the size that makes it about 1 mm wide offered)
        const thin = crease !== null && crease !== Infinity ? shallowRound(crease, r) : null;
        return thin ? { ...done, warn: { text: `These faces meet at only about ${Math.round(crease!)}° here: ${unit}${fmt(r)} makes a strip only ${fmt(thin.width)} mm wide — hard to see. About ${unit}${fmt(thin.wide)} makes it 1 mm wide.`, action: { label: `Use ${unit}${fmt(thin.wide)}`, set: { r: thin.wide } } } } : done;
      }
      if (first && r === startR && largest !== null && largest > 0) {
        const to = largest >= 0.1 ? Math.floor(largest * 10) / 10 : largest; // (a round number, under the largest)
        switched = `${unit}${fmt(r)} (last used) is too big for these edges — set to ${unit}${fmt(to)}, about the largest that does them all.`;
        return { ...done, warn: { text: switched, action: { label: "", set: { r: to }, auto: true } } };
      }
      switched = null; // (switched and still short: the usual note)
      const what = isFillet ? "rounded" : "chamfered";
      return {
        ...done,
        warn: {
          text: `${skipped} of ${asked} edge${asked > 1 ? "s" : ""} can't be ${what} at ${unit}${fmt(r)} — left sharp (Apply keeps the rest).${largest !== null ? ` All of them work up to about ${unit}${fmt(largest)}.` : ""}`,
          ...(largest !== null ? { action: { label: `Use ${unit}${fmt(largest)}`, set: { r: largest } } } : {}),
        },
      };
    };
    /** The same switch when none of the edges can be done at the last size used (roundSome throws, with the largest that works). */
    const tooBig = (e: unknown, r: number): OpOutcome | null => {
      const first = firstLook;
      firstLook = false;
      const m = /the largest that works is about ([\d.]+) mm/.exec(e instanceof Error ? e.message : String(e));
      if (!first || r !== startR || !m || !(+m[1] > 0)) return null;
      const to = +m[1], unit = isFillet ? "R " : "";
      switched = `${unit}${fmt(r)} (last used) is too big for ${perBody.size > 1 || [...perBody.values()].some((v) => !v || v.size > 1) ? "these edges" : "this edge"} — set to ${unit}${fmt(to)}, about the largest that works.`;
      const same = this.replaceOutcome(new Map([...perBody.keys()].map((id) => [id, this.solidOf(id, title)])), title); // (unchanged till the switch is in)
      return { ...same, warn: { text: switched, action: { label: "", set: { r: to }, auto: true } } };
    };
    /** Each body's BREP text, made once per op (sent to the background kernel with every new size). */
    const breps = new WeakMap<object, string>();
    const spec: OpSpec = {
      title,
      label: title,
      fields,
      compute: ({ r, which }) => {
        if (wholeSolids) spec.drag = dragFor(which); // "Edges" can move the handle to another edge
        if (r <= 0) throw new Error("value must be greater than 0");
        const got = new Map<number, Pick<RoundResult, "shape" | "asked" | "largest" | "crease"> & { skipped: number }>();
        try {
          for (const [id, picked] of perBody) {
            const { shape, edges } = checked(id, picked, which);
            const res = roundSome(kind, shape, edges, r);
            got.set(id, { ...res, skipped: res.skipped.length });
          }
        } catch (e) {
          const o = tooBig(e, r);
          if (o) return o;
          throw e;
        }
        return outcome(got, r);
      },
      // The same in the background kernel: the shape goes as BREP text, its edges by place in the edge list (kernel=native:
      // in the doc kernel, the preview's shapes kept on Apply)
      computeAsync: async ({ r, which }) => {
        if (wholeSolids) spec.drag = dragFor(which);
        if (r <= 0) throw new Error("value must be greater than 0");
        const got = new Map<number, Pick<RoundResult, "shape" | "asked" | "largest" | "crease"> & { skipped: number }>();
        if (native) {
          try {
            for (const [id, picked] of perBody) {
              const { shape, edges } = checked(id, picked, which);
              const res = await nx.roundedSome(kind, shape, edges, r, false);
              got.set(id, { ...res, shape: res.shape as Solid, skipped: res.skipped.length });
            }
          } catch (e) {
            const o = tooBig(e, r);
            if (o) return this.nativeReplace(o, title);
            throw e;
          }
          return this.nativeReplace(outcome(got, r), title);
        }
        try {
          for (const [id, picked] of perBody) {
            const { shape, edges } = checked(id, picked, which);
            let brep = breps.get(shape);
            if (brep === undefined) breps.set(shape, (brep = serializeShape(shape)));
            const sent = edges ? this.placesFor(shape.edges, edges) : null;
            const res = await this.bgKernel.run({ op: "round", kind, brep, edges: sent?.places ?? null, prints: sent?.prints, size: r });
            got.set(id, { shape: solidFrom(res), skipped: res.skipped.length, asked: res.asked, largest: res.largest, crease: res.crease ?? null }); // (meshed there too)
          }
        } catch (e) {
          if (e instanceof JobCancelled) throw e;
          const o = tooBig(e, r);
          if (o) return o;
          throw e;
        }
        return outcome(got, r);
      },
      remember: ({ r, which }) => {
        if (isFillet) this.defaults.fillet = r;
        else this.defaults.chamfer = r;
        if (which !== undefined) this.defaults.edgesWhich = which;
      },
      drag: dragFor(wholeSolids ? this.defaults.edgesWhich : undefined),
      // (many edges: OpenCascade takes its time — a 171-edge gear ~1.1 s)
      slow: [...perBody].reduce((n, [id, picked]) => n + (picked?.size ?? (this.doc.get(id)?.shape as Shape | undefined)?.edges?.length ?? 0), 0) >= SLOW_EDGES
        || [...meshPer.keys()].reduce((n, id) => { const b = this.doc.get(id); return n + (b?.kind === "mesh" ? b.shape.triangleCount : 0); }, 0) > 50_000,
    };
    this.startOp(native ? this.nativeSpec(spec) : spec);
  }

  /**
   * Fillet / Chamfer on meshes (see roundMeshEdges): the selected edges, the edges round selected faces, or (a whole mesh
   * selected) all its edges. One size for all; the preview is the real result.
   */
  /** The meshes' edges in the selection: picked ones, those round picked faces; null — a whole mesh: all its edges. */
  private meshEdgePicks(): Map<number, Set<number> | null> {
    const per = new Map<number, Set<number> | null>(); // (null: all its edges)
    const faces = new Map<number, Set<number>>();
    for (const s of this.selection) {
      if (this.doc.get(s.body)?.kind !== "mesh") continue;
      if (s.kind === "body") per.set(s.body, null);
      else if (s.kind === "edge" && per.get(s.body) !== null) per.set(s.body, (per.get(s.body) ?? new Set<number>()).add(s.id));
      else if (s.kind === "face") faces.set(s.body, (faces.get(s.body) ?? new Set<number>()).add(s.id));
    }
    for (const [id, fs] of faces) {
      const b = this.doc.get(id), set = per.get(id);
      if (set === null || b?.kind !== "mesh") continue;
      // (a face's edges: one side in the faces picked, the other not)
      const rim = [...meshEdges(b.shape).keys()].filter((e) => { const [x, y] = edgeFaces(e); return fs.has(x) !== fs.has(y); });
      per.set(id, new Set([...(set ?? []), ...rim]));
    }
    return per;
  }

  /**
   * Smooth faces (see smoothFaces): the selected faces of each mesh made one smooth surface, running into its faces
   * coloured by Colour faces that weren't selected (none: those meeting it gently); walls stay sharp. One undo step;
   * the smoothed faces' colours taken off (they're one face now).
   */
  private smoothSelectedFaces(): void {
    const per = new Map<number, number[]>();
    for (const s of this.selection) if (s.kind === "face" && this.doc.get(s.body)?.kind === "mesh") per.set(s.body, [...(per.get(s.body) ?? []), s.id]);
    if (!per.size) return this.toast("Smooth faces: select the faces to smooth on a mesh solid (Face mode, key 2) — colour the faces it should run into (Colour faces); Ctrl+M makes a solid a mesh", "error");
    this.endInteractions();
    const made = new Map<number, Body>();
    let patches = 0;
    try {
      for (const [id, faces] of per) {
        const b = this.doc.get(id) as Body & { kind: "mesh" };
        if (!meshHasFaces(b.shape)) return this.toast(`Smooth faces: "${b.name}" is too big a mesh to find its faces in`, "error");
        const blend = Object.keys(b.faceColors ?? {}).map(Number).filter((f) => !faces.includes(f));
        const res = smoothFaces(b.shape, faces, `"${b.name}"`, blend.length ? blend : undefined);
        patches += res.patches;
        const colors: Record<string, string> = { ...b.faceColors };
        for (const f of faces) delete colors[f];
        const { faceColors: _f, ...rest } = withShape(b, new TriMesh(res.positions, res.faceIds));
        made.set(id, (Object.keys(colors).length ? { ...rest, faceColors: colors } : rest) as Body);
      }
    } catch (e) {
      return this.toast(`Smooth faces: ${errorMessage(e)}`, "error");
    }
    this.doc.commit(this.doc.bodies.map((b) => made.get(b.id) ?? b), "Smooth faces");
    this.setSelection([]);
    this.toast(`Smooth faces: ${patches} patch${patches > 1 ? "es" : ""} smoothed${made.size > 1 ? ` on ${made.size} meshes` : ""}`);
  }

  /**
   * Grow to solid (see growToSolid): the selected faces of each mesh pushed out — straight up if that works — until they
   * meet the solid, the gap filled (union). One undo step; the grown faces' colours taken off (they're gone).
   */
  private growSelectedFaces(): void {
    const per = new Map<number, number[]>();
    for (const s of this.selection) if (s.kind === "face" && this.doc.get(s.body)?.kind === "mesh") per.set(s.body, [...(per.get(s.body) ?? []), s.id]);
    if (!per.size) return this.toast("Grow to solid: select the floor of the gap on a mesh solid (Face mode, key 2) — Ctrl+M makes a solid a mesh", "error");
    if (!manifoldReady()) return this.toast("Grow to solid: the mesh tools are still loading — try again in a moment", "error");
    this.endInteractions();
    const made = new Map<number, Body>();
    let gap = 0;
    try {
      for (const [id, faces] of per) {
        const b = this.doc.get(id) as Body & { kind: "mesh" };
        if (!meshHasFaces(b.shape)) return this.toast(`Grow to solid: "${b.name}" is too big a mesh to find its faces in`, "error");
        const res = growToSolid(b.shape, faces, `"${b.name}"`);
        gap = Math.max(gap, res.gap);
        const colors: Record<string, string> = { ...b.faceColors };
        for (const f of faces) delete colors[f];
        const { faceColors: _f, ...rest } = withShape(b, new TriMesh(res.positions, res.faceIds));
        made.set(id, (Object.keys(colors).length ? { ...rest, faceColors: colors } : rest) as Body);
      }
    } catch (e) {
      return this.toast(errorMessage(e), "error");
    }
    this.doc.commit(this.doc.bodies.map((b) => made.get(b.id) ?? b), "Grow to solid");
    this.setSelection([]);
    this.toast(`Grow to solid: the gap filled (up to ${fmt(gap)} mm)`);
  }

  /**
   * Smooth tip (see smoothTip): the point where the selected faces of a mesh meet (or the faces either side of the
   * selected edges) rounded within Size of it; the preview is the real result.
   */
  private smoothTipOp(): void {
    const faces = new Set<number>();
    let bodyId = -1;
    for (const s of this.selection) {
      if (this.doc.get(s.body)?.kind !== "mesh" || (s.kind !== "face" && s.kind !== "edge")) continue;
      if (bodyId >= 0 && s.body !== bodyId) return this.toast("Smooth tip: one tip at a time — pick faces or edges of one mesh", "error");
      bodyId = s.body;
      if (s.kind === "face") faces.add(s.id);
      else for (const f of edgeFaces(s.id)) faces.add(f);
    }
    const b = this.doc.get(bodyId);
    if (b?.kind !== "mesh") return this.toast("Smooth tip: select the faces (Face mode, 2) or edges (Edge mode, 3) of a mesh solid that meet at the point to round — Ctrl+M makes a solid a mesh", "error");
    if (faces.size < 2) return this.toast("Smooth tip: select at least two faces (or the edges) that meet at the point", "error");
    const tip = meshTipOf(b.shape, faces);
    if (!tip) return this.toast(`Smooth tip: the ${faces.size} faces don't meet at one point — select just the faces round the tip`, "error");
    this.startOp({
      title: "Smooth tip",
      label: "Smooth tip",
      fields: [{ key: "size", label: "Size (mm)", value: this.defaults.tip, step: 0.1, min: 0 }],
      compute: ({ size }) => {
        if (size <= 0) throw new Error("size must be greater than 0");
        const res = smoothTip(b.shape, tip, size, `"${b.name}"`);
        return this.replaceOutcome(new Map([[bodyId, new TriMesh(res.positions, res.faceIds)]]), "Smooth tip");
      },
      remember: ({ size }) => void (this.defaults.tip = size),
    });
  }

  private meshRound(kind: "fillet" | "chamfer"): void {
    const isFillet = kind === "fillet", title = isFillet ? "Fillet" : "Chamfer";
    if (!manifoldReady()) return this.toast(`${title}: the mesh tools are still loading — try again in a moment`, "error");
    const per = this.meshEdgePicks();
    for (const id of per.keys()) {
      const b = this.doc.get(id);
      if (b?.kind === "mesh" && !meshHasFaces(b.shape)) return this.toast(`${title}: "${b.name}" is too big a mesh to find its edges in`, "error");
    }
    const spec: OpSpec = {
      title,
      label: title,
      fields: [{ key: "r", label: isFillet ? "Radius (mm)" : "Distance (mm)", value: isFillet ? this.defaults.fillet : this.defaults.chamfer, step: 0.1, min: 0 }],
      compute: ({ r }) => {
        if (r <= 0) throw new Error("value must be greater than 0");
        const out = new Map<number, TriMesh>();
        for (const [id, edges] of per) {
          const b = this.doc.get(id);
          if (b?.kind !== "mesh") continue;
          const res = roundMeshEdges(kind, b.shape, edges ?? meshEdges(b.shape).keys(), r, `"${b.name}"`);
          out.set(id, new TriMesh(res.positions, res.faceIds ?? null));
        }
        return this.replaceOutcome(out, title);
      },
      remember: ({ r }) => {
        if (isFillet) this.defaults.fillet = r;
        else this.defaults.chamfer = r;
      },
      // (a big mesh — a curved solid converted at Fine: ~1.5 s a try at 340k triangles)
      slow: [...per.keys()].reduce((n, id) => { const b = this.doc.get(id); return n + (b?.kind === "mesh" ? b.shape.triangleCount : 0); }, 0) > 50_000,
    };
    this.startOp(spec);
  }

  /**
   * Sand: a brush — a circle on the mesh under the cursor (meshes only); drag over a mesh and it's sanded under the
   * circle, dab by dab (see SandStroke): notches and jagged bits smoothed away, the mesh stays closed. One stroke (press to
   * let go) is one undo step, drawn quickly meanwhile. Size and Strength in its panel ([ / ] the size); Esc or Done ends it.
   */
  private opSand(): void {
    if (!this.doc.bodies.some((b) => b.kind === "mesh" && !this.hidden.has(b.id)))
      return this.toast("Sand works on meshes — select a solid and Ctrl+M (Convert to mesh solid) first", "error");
    // (the brush doesn't use the selection: cleared — a selected mesh flickered between its selected colour and the
    // stroke's quick drawing at every stroke)
    this.setSelection([]);
    const st = { r: this.defaults.sandSize, s: this.defaults.sand };
    let stroke: { id: number; base: TriMesh; work: SandStroke; r: number; last: V3 | null } | null = null;
    let pending: PointerEvent | null = null, queued = false, lastAt: { point: V3; normal: V3 } | null = null;
    const panel = this.toolPanel("Sand", { label: "Done", primary: true }, () => this.endTool());
    panel.set(
      `<label class="tp-field">Size (radius, mm)<input type="number" data-k="r" step="0.5" min="0.2" value="${st.r}" title="Mouse wheel: ±0.5 (Shift: ±5) · [ / ] in the view"></label>` +
        `<label class="tp-field">Strength (1–10)<input type="number" data-k="s" step="1" min="1" max="10" value="${st.s}" title="Mouse wheel: ±1"></label>` +
        (isPro() ? "" : `<div class="tp-tip">Drag over a mesh: it's sanded under the circle — notches and jagged bits smoothed away.</div><div class="tp-tip">[ / ] smaller / bigger · each stroke one Undo · Esc done</div>`),
    );
    const showBrush = () => this.viewport.showBrush(lastAt ? { ...lastAt, r: st.r } : null);
    panel.body.addEventListener("input", (ev) => {
      const i = ev.target as HTMLInputElement, v = Number(i.value);
      if (!(v > 0)) return;
      if (i.dataset.k === "r") st.r = this.defaults.sandSize = Math.max(0.2, v);
      else st.s = this.defaults.sand = Math.min(10, Math.max(1, Math.round(v)));
      showBrush();
    });
    const setSize = (r: number) => {
      st.r = this.defaults.sandSize = Math.max(0.2, +r.toFixed(2));
      const inp = panel.body.querySelector<HTMLInputElement>('input[data-k="r"]');
      if (inp) inp.value = String(st.r);
      showBrush();
    };
    const hoverAt = (e: PointerEvent) => {
      const at = this.viewport.meshUnder(e.clientX, e.clientY);
      lastAt = at && { point: at.point, normal: at.normal };
      showBrush();
      this.viewport.canvas.style.cursor = at ? "none" : "crosshair"; // (over a mesh: the circle is the cursor)
      return at;
    };
    const dab = (at: { body: number; point: V3 }) => {
      if (!stroke || stroke.id !== at.body) return;
      // (a dab every quarter of the radius moved)
      if (stroke.last && Math.hypot(...(stroke.last.map((x, k) => x - at.point[k]) as V3)) < 0.25 * st.r) return;
      stroke.last = at.point;
      // (only the triangles under the brush: blanked in the body's drawing, the sanded ones drawn beside it)
      this.viewport.strokeRemove(stroke.work.dab(at.point, stroke.r, 2 + st.s));
      this.viewport.strokePatch(stroke.work.patchP);
    };
    const finish = () => {
      const s = stroke;
      stroke = null;
      if (!s) return;
      const b = this.doc.get(s.id);
      if (b && b.shape === s.base && s.work.dabs.length) {
        // (the new drawing made from the one on screen — removed triangles out, the stroke's in, edges near it again:
        // not the whole mesh worked out again)
        const res = s.work.result(), mesh = new TriMesh(res.positions, res.faceIds), src = this.viewport.strokeSource();
        if (src) presetTessellation(mesh, strokeTessellation(src, s.work, res));
        this.doc.replaceShapes(new Map([[s.id, mesh]]), "Sand");
      }
      this.viewport.strokeEnd();
    };
    this.startTool({
      name: "Sand",
      move: (e) => {
        pending = e;
        if (queued) return;
        queued = true;
        // (one pick and dab a frame: a dab on a big mesh takes a few tens of ms)
        requestAnimationFrame(() => {
          queued = false;
          if (this.tool?.name !== "Sand" || !pending) return;
          const ev = pending, at = hoverAt(ev);
          if (stroke && ev.buttons & 1 && at) dab(at);
        });
      },
      down: (e) => {
        const at = hoverAt(e), b = at && this.doc.get(at.body);
        if (!at || b?.kind !== "mesh") return;
        if (b.locked) return this.toast(`"${b.name}" is locked — unlock it to sand it`, "error");
        stroke = { id: b.id, base: b.shape, work: new SandStroke(b.shape, st.r, facesOf(b.shape).reduce((x, f) => Math.max(x, f), 0) + 1), r: st.r, last: null };
        this.viewport.strokeBegin(b.id);
        dab(at);
      },
      up: () => finish(),
      key: (e) => {
        if (e.key === "[" || e.key === "]") {
          setSize(e.key === "[" ? st.r / 1.25 : st.r * 1.25);
          return true;
        }
        return false;
      },
      dispose: () => {
        finish();
        panel.remove();
        this.viewport.showBrush(null);
      },
    });
  }

  private opShell(): void {
    const faces = this.selection.filter((s) => s.kind === "face");
    const bodies = new Set(faces.map((f) => f.body));
    // (a whole mesh selected, no faces: a sealed hollow inside it)
    const whole = this.selection.length === 1 && this.selection[0].kind === "body" ? this.doc.get(this.selection[0].body) : undefined;
    if (!faces.length && whole?.kind === "mesh") return this.meshShell(whole.id, new Set());
    if (!faces.length || bodies.size !== 1) {
      this.toast("Shell: select the face(s) to open on one solid (Face mode, key 2) — or a whole mesh: a sealed hollow inside", "error");
      return;
    }
    const bodyId = faces[0].body;
    if (this.doc.get(bodyId)?.kind === "face") {
      this.toast("Shell works on solids — Push/Pull the flat face first", "error");
      return;
    }
    if (this.doc.get(bodyId)?.kind === "mesh") return this.meshShell(bodyId, new Set(faces.map((f) => f.id)));
    this.shellOp(bodyId, new Set(faces.map((f) => f.id)), "Shell");
  }

  /**
   * Shell2 ("/" panel, user 2026-12-17): Shell for any solid — one flat face opened, the cavity made from the solid's
   * mesh in fine steps and cut from it (rustocc shell2): the outside stays exact. For what Shell can't hollow (a gear's
   * hundreds of sharp edges, lofts). The doc kernel only (kernel=native).
   */
  private opShell2(): void {
    const faces = this.selection.filter((s) => s.kind === "face");
    if (faces.length !== 1) return this.toast("Shell2: select one flat face to open, on a solid (Face mode, key 2)", "error");
    const b = this.doc.get(faces[0].body);
    if (b?.kind !== "solid") return this.toast("Shell2 works on solids", "error");
    if (!mn.goesNative(b.shape)) return this.toast("Shell2 needs the native kernel", "error");
    this.shellOp(b.id, new Set([faces[0].id]), "Shell2");
  }

  /**
   * Tube2 ("/" panel, user 2026-12-18): Shell2 open at both ends — one flat end face selected, the flat face at the far
   * end (facing the other way: tubeOtherEnd) opened with it; the cavity made from the solid's mesh in fine steps (rustocc
   * shell2::mesh_tube). The doc kernel only (kernel=native).
   */
  private opTube2(): void {
    const faces = this.selection.filter((s) => s.kind === "face");
    if (faces.length !== 1) return this.toast("Tube2: select one flat end face of a solid (Face mode, key 2) — it and the face at the other end are opened", "error");
    const b = this.doc.get(faces[0].body);
    if (b?.kind !== "solid") return this.toast("Tube2 works on solids", "error");
    if (!mn.goesNative(b.shape)) return this.toast("Tube2 needs the native kernel", "error");
    const version = this.doc.version, sel = this.selection;
    void nx.tubeOtherEndAsync(b.shape, faces[0].id).then((other) => {
      if (this.doc.version !== version || this.selection !== sel || this.op) return;
      if (other === null) return this.toast("Tube2: no flat face at the other end, facing the other way — select a flat end face (a loft's or an extrusion's end)", "error");
      this.shellOp(b.id, new Set([faces[0].id, other]), "Tube2");
    }, (e) => this.fail(e));
  }

  /**
   * Thread ("/" panel, user 2026-12-19): a screw thread on a round face (rustocc kernel thread) — a stud's outside cut
   * into (or raised on: a bottle's neck), a bore's wall cut — its ISO size, pitch, depth, the free end it starts at and
   * its length worked out (threadPlan); the panel then waits for an optional second face, another part's (a stud and
   * a bore, either order: a matched pair — the stud's size kept unless Size from: bore, the other cut / filled to fit,
   * the clearance between). The preview is the thread's helix line; Apply cuts it (seconds). The doc kernel only.
   */
  private opThread(): void {
    const faces = this.selection.filter((s) => s.kind === "face");
    if (!faces.length) return this.toast("Thread: select a round face (Face mode, key 2) — a stud's side, a bore, a bottle's neck; Shift+click another part's round face for a matched pair", "error");
    const first = { bodyId: faces[0].body, faceId: faces[0].id };
    const two = faces.find((f) => f.body !== faces[0].body);
    this.openThread(first, two ? { bodyId: two.body, faceId: two.id } : null, null, {});
  }

  /** Thread's plans asked for: by body shape, then face and profile ("id:bottle:near"). */
  private threadPlans = new WeakMap<Shape, Map<string, nx.ThreadPlan | Error>>();

  /** The Thread panel for `first` (and a second part's face `mate`); clicks in the viewport pick / change the faces. */
  private openThread(first: { bodyId: number; faceId: number }, mate: { bodyId: number; faceId: number } | null, near: V3 | null, carry: Record<string, number>): void {
    const b = this.doc.get(first.bodyId), mb = mate ? this.doc.get(mate.bodyId) : undefined;
    if (b?.kind !== "solid" || (mate && mb?.kind !== "solid")) return this.toast("Thread works on solids", "error");
    if (!mn.goesNative(b.shape) || (mb && !mn.goesNative(mb.shape))) return this.toast("Thread needs the native kernel", "error");
    const bShape = b.shape as Shape, mbShape = mb ? (mb.shape as Shape) : null;
    const bName = b.name, mbName = mb?.name ?? "";
    const bottle = (carry.profile ?? this.defaults.threadProfile) === 1;
    // (the plans asked for first — the panel opened again when they're in)
    const key = (faceId: number, p: V3 | null) => `${faceId}:${bottle ? 1 : 0}:${p ? p.map((x) => x.toFixed(3)).join() : ""}`;
    const cached = (shape: Shape, faceId: number, p: V3 | null) => this.threadPlans.get(shape)?.get(key(faceId, p));
    const want: [Shape, number, V3 | null][] = [[bShape, first.faceId, near]];
    if (mate && mbShape) want.push([mbShape, mate.faceId, null]);
    const missing = want.filter(([s, f, p]) => cached(s, f, p) === undefined);
    if (missing.length) {
      const op = this.op, sel = this.selection;
      void Promise.all(missing.map(([s, f, p]) => nx.threadPlanOf(s, f, bottle, p).then((x) => x, (e) => (e instanceof Error ? e : new Error(String(e)))).then((x) => {
        const m = this.threadPlans.get(s) ?? this.threadPlans.set(s, new Map()).get(s)!;
        m.set(key(f, p), x);
      }))).then(() => {
        if (this.op !== op || (!op && this.selection !== sel)) return;
        this.openThread(first, mate, near, carry);
      }, (e) => this.fail(e));
      return;
    }
    const plan = cached(bShape, first.faceId, near)!;
    const mplan = mate && mbShape ? cached(mbShape, mate.faceId, null)! : null;
    if (plan instanceof Error) return this.toast(plan.message, "error");
    if (mplan instanceof Error) {
      this.toast(mplan.message, "error");
      return this.openThread(first, null, near, carry);
    }
    if (mplan && mplan.outside === plan.outside) {
      this.toast(`Thread: two ${plan.outside ? "outside faces" : "bores"} — a pair is a stud's outside and a bore`, "error");
      return this.openThread(first, null, near, carry);
    }
    const pair = !!mplan;
    const stud = plan.outside ? plan : mplan;
    const both = plan.free[0] && plan.free[1];
    const fmt2 = (x: number) => String(Math.round(x * 100) / 100);
    // (the pitch always the face's standard one (ISO, from its size — user 2026-12-19); the last Apply's length again on
    // a round face that size; the other settings always)
    const dia = (stud ?? plan).diameter, d = this.defaults;
    const same = d.threadLength > 0 && Math.abs(dia - d.threadDia) < 0.01;
    const fields: OpField[] = [
      { key: "pitch", label: "Pitch (mm)", value: carry.pitch ?? (stud ?? plan).pitch, step: 0.5, min: 0.1 },
      { key: "length", label: "Length (mm)", value: Math.min(carry.length ?? (same ? d.threadLength : plan.length), plan.maxLength), step: 1, min: 0.5, max: plan.maxLength },
    ];
    if (pair) fields.push({ key: "clearance", label: "Clearance (mm)", value: carry.clearance ?? this.defaults.threadClearance, step: 0.05, min: 0 });
    if (stud) fields.push({ key: "raised", label: "Outside thread", type: "select", options: ["Cut into the surface", "Raised on it"], value: carry.raised ?? this.defaults.threadRaised });
    fields.push({ key: "profile", label: "Profile", type: "select", options: ["60° (ISO)", "Bottle (shallow)"], value: bottle ? 1 : 0 });
    fields.push({ key: "left", label: "Left-hand", type: "checkbox", value: carry.left ?? d.threadLeft });
    if (both) fields.push({ key: "other", label: "Start from the other end", type: "checkbox", value: carry.other ?? 0 });
    if (pair) fields.push({ key: "sizeFrom", label: "Size from", type: "select", options: ["Stud", "Bore"], value: carry.sizeFrom ?? d.threadSizeFrom });
    const optsOf = (v: Record<string, number>, len: number, fromHi: boolean | undefined): nx.ThreadOpts => ({
      pitch: v.pitch, length: len, clearance: pair ? v.clearance : 0, raised: !!v.raised, bottle: v.profile === 1, left: !!v.left, ...(fromHi === undefined ? {} : { fromHi }),
    });
    const fromHiOf = (v: Record<string, number>) => (both && v.other ? !plan.fromHi : undefined);
    // (the size in words: ISO when the pitch is one of its standard ones)
    const sizeLabel = (p: nx.ThreadPlan, pitch: number) => {
      const m = /^M(\d+(?:\.\d+)?)/.exec(p.label);
      if (!m || !p.pitches.some((x) => Math.abs(x - pitch) < 1e-6)) return `Ø${fmt2(p.diameter)} × ${fmt2(pitch)}, non-standard`;
      const n = Number(m[1]);
      return n <= 64 && Math.abs(p.pitches[0] - pitch) < 1e-6 ? `M${m[1]}` : `M${m[1]} × ${fmt2(pitch)}`;
    };
    const what = (p: nx.ThreadPlan, name: string) => `${p.outside ? "outside" : "bore"} Ø${fmt2(p.diameter)} of ${name}`;
    const note = (v: Record<string, number>) => {
      const depth = v.profile === 1 ? 0.4 * v.pitch : 0.6134 * v.pitch;
      const lines = [`${sizeLabel(stud ?? plan, v.pitch)} · depth ${fmt2(depth)} · ${fmt2(v.length / v.pitch)} turns`, `Face: ${what(plan, bName)}`];
      if (mplan) {
        lines.push(`Mate: ${what(mplan, mbName)}`);
        const s = plan.outside ? plan : mplan, bo = plan.outside ? mplan : plan;
        const surface = v.raised ? s.radius + depth : s.radius;
        const minor = surface - depth;
        if (v.sizeFrom) lines.push(`the stud Ø${fmt2(2 * s.radius)} → ${v.raised ? "root" : "crest"} Ø${fmt2(2 * (v.raised ? bo.radius - v.clearance : bo.radius - v.clearance + depth))}`);
        else if (Math.abs(bo.radius - (minor + v.clearance)) > 1e-3) lines.push(`the bore Ø${fmt2(bo.diameter)} → ${bo.radius > minor + v.clearance ? "filled" : "opened"} to Ø${fmt2(2 * (minor + v.clearance))}`);
      } else lines.push("Mate: click another part's round face for a matched pair (optional)");
      if (!plan.free[0] || !plan.free[1]) lines.push(plan.outside ? "stops at the shoulder (an undercut)" : "stops at the bottom (a relief)");
      return lines.join("<br>");
    };
    // What a click at the cursor picks: a round face of a solid — or something that can't be used.
    type Target = { bodyId: number; faceId: number; point: V3 } | "bad" | null;
    const targetAt = (e: PointerEvent): Target => {
      const hit = this.viewport.pick(e.clientX, e.clientY, "face");
      const hb = hit && this.doc.get(hit.body);
      if (!hit || !hb) return null;
      if (hit.kind !== "face" || hb.kind !== "solid") return "bad";
      const f = mn.nativeFace(hb.shape, hit.id) ?? findFace(hb.shape, hit.id);
      if (!f || f.geomType === "PLANE") return "bad";
      const pt = hit.point as unknown as { x: number; y: number; z: number };
      return { bodyId: hb.id, faceId: hit.id, point: [pt.x, pt.y, pt.z] };
    };
    const take = (t: Target) => {
      if (!t) return;
      if (t === "bad") return this.toast("Thread: click a round face — a stud's side, a bore, a bottle's neck", "error");
      const values = this.opValues().values;
      spec.remember!(values);
      // (the first part's face again: it, the end nearest the click; another part's: the mate)
      if (t.bodyId === first.bodyId) this.openThread({ bodyId: t.bodyId, faceId: t.faceId }, mate, t.point, values);
      else this.openThread(first, { bodyId: t.bodyId, faceId: t.faceId }, near, values);
    };
    const picked: SelItem[] = [{ kind: "face", body: first.bodyId, id: first.faceId }];
    if (mate) picked.push({ kind: "face", body: mate.bodyId, id: mate.faceId });
    const spec: OpSpec = this.nativeSpec({
      title: pair ? "Thread pair" : "Thread",
      label: "Thread",
      fields,
      note: note({ ...Object.fromEntries(fields.map((f) => [f.key, f.value])) }),
      hint: `Thread: ${pair ? "click another round face to change the mate" : "click another part's round face for a pair"} · Enter apply · Esc cancel`,
      compute: () => {
        throw new OpWaiting("Thread: the native kernel works it out");
      },
      computeAsync: async (v) => {
        const fromHi = fromHiOf(v);
        const len = Math.min(v.length, plan.maxLength);
        const helices = [await nx.threadPreviewed(bShape, first.faceId, optsOf(v, len, fromHi), near)];
        if (mate && mbShape && mplan) helices.push(await nx.threadPreviewed(mbShape, mate.faceId, optsOf(v, mplan.maxLength, undefined), null));
        const noteEl = this.opPanel.querySelector(".op-note");
        if (noteEl) noteEl.innerHTML = note(v);
        const before = new Map([[b.id, b], ...(mb ? [[mb.id, mb] as const] : [])]);
        return this.nativeOutcome({
          ghost: new Map(helices.map((h, i) => [-1 - i, h] as [number, Shape])),
          commitAsync: async () => {
            const o = optsOf(v, len, fromHi);
            const made = new Map<number, Shape>();
            if (mate && mb && mbShape) {
              const [x, y] = await nx.threadedPair(bShape, first.faceId, mbShape, mate.faceId, o, near, !!v.sizeFrom);
              made.set(b.id, x).set(mb.id, y);
            } else made.set(b.id, await nx.threaded(bShape, first.faceId, o, near));
            if ([...before].some(([id, x]) => this.doc.get(id) !== x)) return null;
            this.doc.replaceShapes(made as Map<number, Geom>, pair ? "Thread pair" : "Thread");
            return { select: [...made.keys()], solidMode: true };
          },
        });
      },
      remember: (v) => {
        if (v.clearance !== undefined) d.threadClearance = v.clearance;
        if (v.profile !== undefined) d.threadProfile = v.profile;
        if (v.raised !== undefined) d.threadRaised = v.raised;
        if (v.left !== undefined) d.threadLeft = v.left;
        if (v.sizeFrom !== undefined) d.threadSizeFrom = v.sizeFrom;
        if (v.length > 0) Object.assign(d, { threadLength: v.length, threadDia: dia });
      },
      pick: (e) => take(targetAt(e)),
      hover: (e) => {
        const t = targetAt(e);
        this.viewport.setHighlight(picked, t && t !== "bad" ? { kind: "face", body: t.bodyId, id: t.faceId } : null);
        this.viewport.canvas.style.cursor = t === "bad" ? "not-allowed" : t ? "pointer" : "crosshair";
      },
    });
    this.startOp(spec);
    this.viewport.setHighlight(picked, null);
  }

  /**
   * Shell on a mesh, the slicer's way (see shellLayers): the selected faces opened (none: a sealed hollow), walls
   * Thickness thick (always inward), the inside clean in layers; the preview is the real result.
   */
  private meshShell(bodyId: number, ids: Set<number>, name: "Shell" | "Tube" = "Shell"): void {
    if (!manifoldReady()) return this.toast(`${name}: the mesh tools are still loading — try again in a moment`, "error");
    const b0 = this.doc.get(bodyId);
    if (b0?.kind !== "mesh" || !meshHasFaces(b0.shape)) return this.toast(`${name}: "${b0?.name}" is too big a mesh to find its faces in`, "error");
    // The preview Shell's quick draft (Viewport.showGhostShell — instant); the layered shell, slow on a big mesh (the
    // bottle: tens of seconds), made only on Apply, behind the busy dialog
    this.startOp({
      title: name,
      label: name,
      note: ids.size ? "Preview: a quick draft — the clean layered inside is made on Apply" : "Sealed: a closed hollow inside — made on Apply (no preview)",
      fields: [{ key: "t", label: "Thickness (mm)", value: this.defaults.shell, step: 0.5, min: 0 }],
      compute: ({ t }) => {
        if (t <= 0) throw new Error("thickness must be greater than 0");
        const commit = () => {
          const b = this.doc.get(bodyId);
          if (b?.kind !== "mesh") throw new Error("the mesh is gone");
          // (layers half the wall high, at least 0.2 mm)
          const res = shellLayers(b.shape, ids, t, `"${b.name}"`, Math.max(0.2, t / 2));
          this.doc.replaceShapes(new Map([[bodyId, new TriMesh(res.positions, res.faceIds ?? null)]]), ids.size ? name : "Shell (sealed)");
          if (!ids.size) this.toast("Shell: sealed — a closed hollow inside (no way in: slicers print it as is)");
          return { select: [bodyId] };
        };
        // (rustmesh first — one flat face opened: the same inside, seconds not minutes; else ours, the busy dialog painted
        // before the work holds the app)
        const commitAsync = async () => {
          const b = this.doc.get(bodyId);
          if (b?.kind !== "mesh") throw new Error("the mesh is gone");
          const fast = await rustShell(b.shape, ids, t, Math.max(0.2, t / 2));
          if (fast) {
            if (this.doc.get(bodyId) !== b) return null; // (changed meanwhile)
            this.doc.replaceShapes(new Map([[bodyId, new TriMesh(fast.positions, fast.faceIds)]]), name);
            return { select: [bodyId] };
          }
          await new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0)));
          return commit();
        };
        const drawn = ids.size > 0 && this.viewport.showGhostShell(bodyId, ids, t);
        return drawn ? { ghost: new Map(), drawn: true, commit, commitAsync } : { ghost: new Map(), commit, commitAsync };
      },
      remember: ({ t }) => (this.defaults.shell = t),
    });
  }

  /**
   * Tube: like Shell, but open at both ends — select one flat end face (Face mode); the flat face at the other end
   * (facing the other way, nothing beyond it: a loft's or an extrusion's caps) is opened with it. No key (menu, toolbar).
   */
  private opTube(): void {
    const faces = this.selection.filter((s) => s.kind === "face");
    const b = faces.length === 1 ? this.doc.get(faces[0].body) : undefined;
    if (b?.kind === "mesh") {
      // (a mesh: the flat face facing back at the far end, both opened — the layered mesh Shell)
      const other = meshTubeOtherEnd(b.shape, faces[0].id);
      if (other === null) return this.toast("Tube: no flat face at the other end, facing the other way — select a flat end face", "error");
      return this.meshShell(b.id, new Set([faces[0].id, other]), "Tube");
    }
    if (!b || b.kind === "face" || b.kind === "path" || !isBrep(b)) return this.toast("Tube: select one flat end face of a solid (Face mode, key 2) — it and the face at the other end are opened", "error");
    // (kernel=native: the other end found in the doc kernel)
    if (mn.goesNative(b.shape)) {
      const version = this.doc.version, sel = this.selection;
      void nx.tubeOtherEndAsync(b.shape, faces[0].id).then((other) => {
        if (this.doc.version !== version || this.selection !== sel || this.op) return;
        if (other === null) return this.toast("Tube: no flat face at the other end, facing the other way — select a flat end face (a loft's or an extrusion's end)", "error");
        this.shellOp(b.id, new Set([faces[0].id, other]), "Tube");
      }, (e) => this.fail(e));
      return;
    }
    const other = tubeOtherEnd(b.shape as Solid, faces[0].id);
    if (other === null) return this.toast("Tube: no flat face at the other end, facing the other way — select a flat end face (a loft's or an extrusion's end)", "error");
    this.shellOp(b.id, new Set([faces[0].id, other]), "Tube");
  }

  /** Shell / Tube: the panel (Thickness), the draft preview, the exact one on Apply (see opShell) — `ids` the faces opened. */
  private shellOp(bodyId: number, ids: Set<number>, name: "Shell" | "Tube" | "Shell2" | "Tube2"): void {
    // The preview a quick draft (Viewport.showGhostShell); the exact shell, slow on curved solids (seconds), made only on
    // Apply — in the background kernel, behind the busy dialog (Stop / Esc: nothing changes); kernel=native: in the doc kernel
    const native = mn.goesNative(this.doc.get(bodyId)?.shape);
    // (Shell2's cavity, with the shape it came with: kept on the solid — not snapped to, its edges soft)
    let inside: { shape: Shape; faces: number[]; edges: number[] } | null = null;
    const nativeShell = async (t: number) => {
      // (the busy dialog says which way the doc kernel is trying — a hard solid takes half a minute, user 2026-12-17)
      const quiet = window.yddd.onKernelDocProgress?.((p) => {
        if (p.op === "shell" && p.way) this.busySay(`${name} — trying ${p.way} (${p.done} of ${p.total})…`);
        if (p.op === "shell2" && p.way) this.busySay(`${name} — ${p.way} (${p.done} of ${p.total})…`);
      });
      try {
        if (name === "Shell2" || name === "Tube2") {
          const [face, other] = [...ids], before = this.doc.get(bodyId), solid = this.solidOf(bodyId, name);
          const made = name === "Tube2" ? await nx.tubed2(solid, face, other, t) : await nx.shelled2(solid, face, t);
          inside = { shape: made.shape, ...made.inside };
          return this.doc.get(bodyId) === before ? made.shape : null;
        }
        const before = this.doc.get(bodyId), res = await nx.shelled(this.solidOf(bodyId, name), ids, t);
        if (this.timing) console.info(`[timing] Shell tries: ${res.steps.join(" · ")}`);
        return this.doc.get(bodyId) === before ? res.shape : null;
      } finally {
        quiet?.();
      }
    };
    // The exact shell failed (a ruled loft joined to a cone: OpenCascade's shell gave up every way): the draft as a
    // mesh in the solid's place — moved, rotated, scaled and exported like an imported STL, not edited (only with
    // YDDD_MESH_FALLBACK=1 for now: off until the solid ops are trusted)
    const asMesh = (e: unknown, t: number, sharp?: { id: number; convex: boolean }[], limits?: Map<number, number | null | undefined>) => {
      this.sharpForShell(e, bodyId, ids, t, sharp, limits);
      const mesh = e instanceof JobCancelled || !this.meshFallback ? null : this.viewport.shellMesh(bodyId, ids, t);
      const b = this.doc.get(bodyId);
      if (!mesh || !b) throw e;
      const m = { ...this.doc.makeBody(mesh, "Mesh", "mesh"), name: b.name, ...(b.group ? { group: b.group } : {}), ...(b.look ? { look: b.look } : {}) };
      this.doc.commit(this.doc.bodies.map((x) => (x.id === bodyId ? m : x)), `${name} (mesh)`);
      this.toast(`${name}: no exact shell for this solid — made as a mesh (move, rotate, scale, export; not editable)`);
      return { select: [m.id] };
    };
    const spec: OpSpec = {
      computeAsync: !native ? undefined : async ({ t }) => {
        if (t <= 0) throw new Error("thickness must be greater than 0");
        const put = (s: Shape) => {
          if (inside?.shape === s) {
            const { faces, edges } = inside;
            this.doc.commit(this.doc.bodies.map((b) => (b.id === bodyId ? { ...withShape(b, s), inside: { faces, edges } } : b)), name);
          } else this.doc.replaceShapes(new Map([[bodyId, s]]), name);
          return { select: [bodyId] };
        };
        // (not on screen: the exact one as the preview)
        if (!this.viewport.showGhostShell(bodyId, ids, t)) {
          const exact = await nativeShell(t);
          if (!exact) throw new Error(`${name}: the model changed meanwhile`);
          return this.nativeReplace(this.replaceOutcome(new Map([[bodyId, exact]]), name), name);
        }
        return this.nativeOutcome({
          ghost: new Map(),
          drawn: true,
          commitAsync: async () => {
            const before = this.doc.get(bodyId);
            let made: Shape | null;
            try {
              made = await nativeShell(t);
            } catch (e) {
              // (as the background kernel's: sharp edges between the walls selected — F rounds them; the draft as a
              // mesh with YDDD_MESH_FALLBACK=1)
              if (this.doc.get(bodyId) !== before) throw e;
              // (the sharp edges from the doc kernel — not kernel.ts's on a replicad copy)
              const sharp = /round its sharp edges/.test(errorMessage(e)) ? await nf.shellSharpEdgesAsync(this.doc.get(bodyId)!.shape as Shape, ids).catch(() => undefined) : undefined;
              // (how far each of them can be rounded: the advice only asks for what they take — up to 10 s, behind the
              // busy dialog)
              const want = sharp?.some((x) => x.convex) ? Math.floor(t) + 1 : 1;
              if (sharp?.length) this.busySay(`${name} — no way worked; checking which of ${sharp.length} sharp edges can be rounded…`);
              const limits = sharp?.length && this.doc.get(bodyId) === before ? await nf.roundLimitsAsync(before!.shape as Shape, sharp.map((x) => x.id), want).catch(() => undefined) : undefined;
              if (this.doc.get(bodyId) !== before) throw e;
              return asMesh(e, t, sharp, limits);
            }
            return made ? put(made) : null;
          },
        });
      },
      title: name,
      label: name,
      note: "Preview: a quick draft — the exact shell is made on Apply",
      fields: [{ key: "t", label: "Thickness (mm)", value: this.defaults.shell, step: 0.5, min: 0 }],
      compute: ({ t }) => {
        if (t <= 0) throw new Error("thickness must be greater than 0");
        const exact = () => shellSolid(this.solidOf(bodyId, name), ids, t);
        // (not on screen: the exact one as the preview)
        if (!this.viewport.showGhostShell(bodyId, ids, t)) return this.replaceOutcome(new Map([[bodyId, exact()]]), name);
        const put = (s: Solid) => {
          this.doc.replaceShapes(new Map([[bodyId, s]]), name);
          return { select: [bodyId] };
        };
        return {
          ghost: new Map(),
          drawn: true,
          commit: () => {
            try {
              return put(exact());
            } catch (e) {
              return asMesh(e, t);
            }
          },
          commitAsync: async () => {
            const before = this.doc.get(bodyId), shape = this.solidOf(bodyId, name);
            const { places, prints } = this.placesFor(shape.faces, ids);
            let res;
            try {
              res = await this.bgKernel.run({ op: "shell", brep: serializeShape(shape), faces: places, prints, thickness: t });
            } catch (e) {
              return this.doc.get(bodyId) === before ? asMesh(e, t) : null;
            }
            if (this.timing && res.op === "shell") console.info(`[timing] Shell tries: ${res.steps.join(" · ")}`);
            return this.doc.get(bodyId) === before ? put(solidFrom(res)) : null;
          },
        };
      },
      remember: ({ t }) => (this.defaults.shell = t),
    };
    this.startOp(native ? this.nativeSpec(spec) : spec);
  }


  /**
   * Shell / Tube refused for sharp edges between the walls (see shellSolid): those edges selected (Edge mode — F rounds
   * them) and the smallest round said — a ridge (a rim) more than the thickness, a valley any. Throws the message.
   */
  /** The R Shell asked for (see sharpForShell): the next fillet on that solid starts with it. */
  private shellRoundR: { body: number; r: number } | null = null;

  private sharpForShell(e: unknown, bodyId: number, ids: Set<number>, t: number, given?: { id: number; convex: boolean }[], limits?: Map<number, number | null | undefined>): void {
    if (!/round its sharp edges/.test(errorMessage(e)) || !this.doc.get(bodyId)) return;
    // (`given`: the doc kernel's — kernel=native)
    // (the open face's rim too where it's sharp: Shell may fail on it alone — ~/test28.yddd)
    const edges = given ?? [...shellSharpEdges(this.solidOf(bodyId, "Shell"), ids), ...openRimSharpEdges(this.solidOf(bodyId, "Shell"), ids)];
    if (!edges.length) return;
    const ridges = edges.filter((x) => x.convex).length, valleys = edges.length - ridges;
    this.cancelOp();
    this.setMode("edge");
    const select = (xs: { id: number }[]) => this.setSelection(xs.map((x) => ({ kind: "edge", body: bodyId, id: x.id })));
    const many = (n: number, one: string, more: string) => `${n} ${n > 1 ? more : one}`;
    this.shellRoundR = null;
    // `limits` (kernel=native: rustocc round_limits, each edge alone): what the edges can take — "Press F (R5)" on edges
    // OpenCascade can't round (a loft's, user 2026-12-16) left them sharp and Shell asked again, round and round
    const lim = (x: { id: number }) => limits?.get(x.id);
    const want = ridges ? Math.floor(t) + 1 : 1; // (the size the doc kernel tried them at: see shellOp)
    const none = limits ? edges.filter((x) => lim(x) === null) : [];
    if (none.length) {
      select(none);
      // (some not tried: the 10 s ran out — or not needed, one such edge being the answer)
      const more = edges.some((x) => lim(x) === undefined) ? "at least " : "";
      const which = none.length === edges.length ? (edges.length > 1 ? "but none of them rounds" : "but it doesn't round") : `but ${more}${none.length} of them (selected) ${none.length > 1 || more ? "don't" : "doesn't"} round`;
      // (tried at want, ¼ and 1⁄16 of it — a size between may still round, but a ridge needs one over the wall)
      const ridge = none.some((x) => x.convex) ? ` — and a ridge (outer corner) needs R more than the ${fmt(t)} mm wall` : "";
      throw new Error(`Shell: ${many(edges.length, "sharp edge", "sharp edges")} between the walls must be rounded first — ${which} from R${fmt(want)} down to R${fmt(Math.max(want / 16, 0.05))} (OpenCascade fails there: often where a loft meets another solid, or at a thin wedge)${ridge}. Shell can't work as it is: change the model there.`);
    }
    const largest = (xs: { id: number; convex: boolean }[]) => Math.min(...xs.map(lim).filter((v): v is number => typeof v === "number"));
    const rid = edges.filter((x) => x.convex), val = edges.filter((x) => !x.convex);
    const ridMax = largest(rid), valMax = largest(val); // (Infinity: none / not known)
    if (ridges && ridMax <= t) {
      // (a ridge needs a round bigger than the wall: these can't have one — a thinner wall can)
      const short = rid.filter((x) => (lim(x) ?? Infinity) <= t);
      select(edges);
      this.shellRoundR = { body: bodyId, r: Math.min(ridMax, valMax) };
      const thinner = Math.max(0.1, Math.floor(ridMax * 8) / 10);
      throw new Error(`Shell: round the ${many(edges.length, "sharp edge", "sharp edges")} selected first — but ${short.length > 1 ? `${short.length} ridges (outer corners) take` : "a ridge (outer corner) takes"} at most R${fmt(ridMax)} here, and a ridge needs R more than the wall (${fmt(t)} mm). Shell works with a wall under ${fmt(ridMax)} mm: press F (set to R${fmt(Math.min(ridMax, valMax))}), then Shell with Thickness ${fmt(thinner)}.`);
    }
    if (ridges && valMax <= t) {
      // (the valleys take less than the ridges need: each kind its own size — the ridges first, selected)
      const rr = Math.min(want, ridMax);
      select(rid);
      this.shellRoundR = { body: bodyId, r: rr };
      throw new Error(`Shell: round the ${many(edges.length, "sharp edge", "sharp edges")} between the walls first, each kind its own size — the ${many(ridges, "ridge", "ridges")} (outer corners, selected): R${fmt(rr)}, more than the ${fmt(t)} mm wall; the ${many(valleys, "valley", "valleys")} (inner corners): at most R${fmt(valMax)}, they take no more. Press F for the ridges, then select the valleys, then Shell again.`);
    }
    select(edges);
    const r = Math.min(want, ridMax, valMax);
    this.shellRoundR = { body: bodyId, r };
    const parts = [ridges ? `${ridges} ridge${ridges > 1 ? "s" : ""} (outer corners): R more than ${fmt(t)} mm, the wall thickness` : "", valleys ? `${valleys} valle${valleys > 1 ? "ys" : "y"} (inner corners): any R${valMax < Infinity && valMax < want ? ` up to ${fmt(valMax)}` : ""}` : ""].filter(Boolean);
    throw new Error(`Shell: round the ${edges.length} sharp edge${edges.length > 1 ? "s" : ""} selected first — ${parts.join("; ")}. Press F (set to R${fmt(r)}), then Shell again`);
  }

  /**
   * Curve face: the selected flat face objects (a scanned logo) put onto a face clicked on a solid — round a cup's side
   * (wrapped: curveFacesOnto) or flat on a flat face — and pushed out of it by Length. Apply: the face objects become
   * those solids, in a group of their own ("Curved N"), not joined to the cup (Union them by hand). One undo step.
   */
  private opCurveFace(): void {
    // (the face objects selected — a solid selected with them, e.g. the cup in a box selection, is left out)
    const logo = [...new Set(this.selection.map((s) => s.body))].map((id) => this.doc.get(id)).filter((b): b is Body => b?.kind === "face" && isBrep(b));
    if (!logo.length) {
      this.toast("Curve face: select the flat face(s) to put on — e.g. a scanned logo's faces (Sketch → Scan), not pushed yet", "error");
      return;
    }
    const logoIds = new Set(logo.map((b) => b.id));
    const faces = () => logo.flatMap((b) => (b.shape as Shape).faces);
    // (what's put on stays lit while the tool waits for a click — the face clicked lights up besides it)
    const lit = this.selection.filter((s) => logoIds.has(s.body));
    let target: { bodyId: number; faceId: number; at: V3 } | null = null;
    const todo = "Click the face to put it on — a cup's or a glass's side (it wraps round it) or a flat face";
    const targetAt = (e: PointerEvent): { bodyId: number; faceId: number; at: V3 } | "bad" | null => {
      const hit = this.viewport.pick(e.clientX, e.clientY, "face");
      const b = hit && this.doc.get(hit.body);
      if (!hit || !b) return null;
      const t = hit.kind === "face" && b.kind === "solid" && isBrep(b) && !logoIds.has(b.id) ? findFace(b.shape, hit.id)?.geomType : undefined;
      return t && t !== "EXTRUSION_SURFACE" ? { bodyId: b.id, faceId: hit.id, at: hit.point.toArray() as V3 } : "bad";
    };
    const note = (text: string) => {
      const el = this.opPanel.querySelector(".op-note");
      if (el) el.textContent = text;
    };
    // (kernel=native: worked out in the doc kernel — the curveFacesOnto row — no replicad copies of the face objects
    // and the solid; Apply keeps the preview's solids)
    const native = nativeBodies() && logo.every((b) => mn.goesNative(b.shape));
    /** The curved solids `pieces` put in as bodies, where the face objects were (one undo step). */
    const put = (pieces: Shape[], host: Body): { select: number[]; solidMode: boolean; then: () => void } => {
      // One solid per face, in a group of their own (one alone: no group), where the face objects were
      const group = pieces.length > 1 ? this.newGroupName("Curved") : undefined;
      const made = pieces.map((p) => ({ ...this.doc.makeBody(p, "Curved"), ...(group ? { group } : {}) }));
      const at = this.doc.bodies.findIndex((b) => logoIds.has(b.id));
      const rest = this.doc.bodies.filter((b) => !logoIds.has(b.id));
      this.doc.commit([...rest.slice(0, at), ...made, ...rest.slice(at)], "Curve face");
      if (group) this.olCollapsed.delete(group);
      const said = `Curve face: ${made.length} curved solid${made.length > 1 ? `s in "${group}"` : ""} on "${host.name}" — not joined (Union them with it if wanted)`;
      return { select: made.map((b) => b.id), solidMode: true, then: () => this.toast(said) };
    };
    const spec: OpSpec = {
      title: "Curve face",
      label: "Curve face",
      note: "On: —",
      hint: `Curve face: ${todo.toLowerCase()} · click again to move it · Enter apply · Esc cancel`,
      fields: [
        { key: "length", label: "Length (mm)", value: this.defaults.curveFaceLength, step: 0.5, min: 0 },
        // (sunk a little into the face: a Union with it then overlaps cleanly — lying exactly on a cup's side it could fail;
        // 0: exactly on it, e.g. for a print in two colours)
        { key: "sink", label: "Into the surface (mm)", value: this.defaults.curveFaceSink, step: 0.1, min: 0 },
        { key: "rotate", label: "Rotate face (°)", value: this.defaults.curveFaceRotate, step: 15 },
      ],
      compute: ({ length, sink, rotate }) => {
        if (!target) throw new OpWaiting(todo);
        const t = target, host = this.doc.get(t.bodyId);
        if (!host || !isBrep(host)) throw new OpWaiting(todo);
        const pieces = curveFacesOnto(faces(), host.shape as Shape, t.faceId, t.at, length, sink, rotate);
        return {
          ghost: new Map(pieces.map((p, i) => [-(i + 1), p as Shape])),
          hide: [...logoIds],
          commit: () => put(pieces as Shape[], host),
        };
      },
      ...(native
        ? {
            computeAsync: async ({ length, sink, rotate }: Record<string, number>): Promise<OpOutcome> => {
              if (!target) throw new OpWaiting(todo);
              const t = target, host = this.doc.get(t.bodyId);
              if (!host || !isBrep(host)) throw new OpWaiting(todo);
              const pieces = await nx.curvedOnto(logo.map((b) => b.shape as Shape), host.shape as Shape, t.faceId, t.at, length, sink, rotate, false);
              const before = this.doc.bodies;
              return this.nativeOutcome({
                ghost: new Map(pieces.map((p, i) => [-(i + 1), p])),
                hide: [...logoIds],
                commitAsync: async () => {
                  const kept = await Promise.all(pieces.map((p) => nx.withText(p)));
                  // (the model changed meanwhile: nothing put in)
                  if (this.doc.bodies !== before) return null;
                  return this.thenAfter(put(kept, host));
                },
              });
            },
          }
        : {}),
      remember: ({ length, sink, rotate }) => {
        this.defaults.curveFaceLength = length;
        this.defaults.curveFaceSink = sink;
        this.defaults.curveFaceRotate = rotate;
      },
      pick: (e) => {
        const t = targetAt(e);
        if (!t) return;
        if (t === "bad") return this.toast("Curve face: click a solid's flat face or a round side (a cup, a glass, a bottle)", "error");
        target = t;
        const host = this.doc.get(t.bodyId)!, kind = findFace(host.shape as Shape, t.faceId)?.geomType !== "PLANE" ? "round" : "flat on";
        note(`On: "${host.name}" — ${kind === "round" ? "wrapped round its side" : "flat on its face"} · click again to move it`);
        if (this.op) this.op.key = "";
        this.previewOp();
      },
      hover: (e) => {
        const t = targetAt(e);
        this.viewport.setHighlight(lit, t && t !== "bad" ? { kind: "face", body: t.bodyId, id: t.faceId } : null);
        this.viewport.canvas.style.cursor = t === "bad" ? "not-allowed" : t ? "pointer" : "crosshair";
      },
    };
    this.startOp(native ? this.nativeSpec(spec) : spec);
    this.viewport.setHighlight(lit, null);
  }

  /**
   * Project: the selected flat face objects (a window sketched on a side view) pushed straight onto a solid clicked —
   * as seen from the side each face faces, exactly its outline there — as panels even thick on the surface (curved
   * too): raised (new solids, or joined) or cut in. Both sides: every side the outline passes (a car's two sides at
   * once). One undo step; the face objects used up.
   */
  private opProject(): void {
    const outl = [...new Set(this.selection.map((s) => s.body))].map((id) => this.doc.get(id)).filter((b): b is Body => b?.kind === "face" && isBrep(b));
    if (!outl.length) {
      this.toast("Project: select the flat face(s) to put on — a sketch drawn on a view (Sketch, K), not pushed yet", "error");
      return;
    }
    const outIds = new Set(outl.map((b) => b.id));
    const lit = this.selection.filter((s) => outIds.has(s.body));
    // (a solid selected with them: the one to project onto, no click needed)
    const sel = [...new Set(this.selection.map((s) => s.body))].map((id) => this.doc.get(id)).filter((b) => b?.kind === "solid" && isBrep(b));
    let targetId: number | null = sel.length === 1 ? sel[0]!.id : null;
    const todo = "Click the solid to project onto";
    const note = (text: string) => {
      const el = this.opPanel.querySelector(".op-note");
      if (el) el.textContent = text;
    };
    const targetAt = (e: PointerEvent): number | "bad" | null => {
      const hit = this.viewport.pick(e.clientX, e.clientY, "face");
      const b = hit && this.doc.get(hit.body);
      if (!hit || !b) return null;
      return b.kind === "solid" && isBrep(b) && !outIds.has(b.id) ? b.id : "bad";
    };
    // Each outline straight along the way it looks (into the solid from its side) — drawn facing away: the other way
    // (kernel=native: worked out in the doc kernel — the projectFaces row; joined / cut there too)
    const native = nativeBodies() && outl.every((b) => mn.goesNative(b.shape));
    /** Project's pieces put in (one undo step): joined to / cut out of the host (`joined`: that solid), else as new bodies. */
    const put = (pieces: Shape[], host: Body, cut: number, joined: Shape | null) => {
      const rest = this.doc.bodies.filter((b) => !outIds.has(b.id));
      if (joined) {
        this.doc.commit(rest.map((b) => (b.id === host.id ? withShape(b, joined) : b)), cut ? "Project (cut)" : "Project");
        return { select: [host.id], solidMode: true, then: () => this.toast(`Project: ${cut ? "cut into" : "joined to"} "${host.name}"`) };
      }
      const group = pieces.length > 1 ? this.newGroupName("Projected") : undefined;
      const made = pieces.map((p) => ({ ...this.doc.makeBody(p, "Projected"), ...(group ? { group } : {}) }));
      this.doc.commit([...rest, ...made], "Project");
      if (group) this.olCollapsed.delete(group);
      const said = `Project: ${made.length} panel${made.length > 1 ? `s in "${group}"` : ""} on "${host.name}" — not joined (colour them: glass, a badge)`;
      return { select: made.map((b) => b.id), solidMode: true, then: () => this.toast(said) };
    };
    const project = (target: Solid, f: Parameters<typeof embossProject>[1], height: number, cut: boolean, both: boolean): Solid[] => {
      const n = f.normalAt().toTuple() as V3;
      try {
        return embossProject(target, f, [-n[0], -n[1], -n[2]], height, cut, !both);
      } catch (e) {
        if (!/doesn't land/.test(String(e))) throw e;
        return embossProject(target, f, n, height, cut, !both);
      }
    };
    const spec: OpSpec = {
      title: "Project",
      label: "Project",
      note: targetId !== null ? `On: "${this.doc.get(targetId)!.name}" · click another solid to change` : "On: —",
      hint: `Project: ${todo.toLowerCase()} · Enter apply · Esc cancel`,
      fields: [
        { key: "height", label: "Height (mm)", value: this.defaults.projectHeight, step: 0.1, min: 0 },
        { key: "cut", label: "Cut in (a recess)", type: "checkbox", value: this.defaults.projectCut ? 1 : 0 },
        { key: "both", label: "Both sides (all the way through)", type: "checkbox", value: this.defaults.projectBoth ? 1 : 0 },
        { key: "join", label: "Join to the solid", type: "checkbox", value: this.defaults.projectJoin ? 1 : 0, off: (v) => !!v.cut },
      ],
      compute: ({ height, cut, both, join }) => {
        if (targetId === null) throw new OpWaiting(todo);
        const host = this.doc.get(targetId);
        if (!host || host.kind !== "solid" || !isBrep(host)) throw new OpWaiting(todo);
        if (!(height > 0)) throw new Error("the height must be more than 0");
        const pieces = outl.flatMap((b) => (b.shape as Shape).faces.flatMap((f) => project(host.shape as Solid, f, height, !!cut, !!both)));
        const hostId = host.id;
        return {
          ghost: new Map(pieces.map((p, i) => [-(i + 1), p as Shape])),
          hide: [...outIds],
          commit: () => {
            if (!(cut || join)) return put(pieces as Shape[], host, cut, null);
            const res = booleanOp(cut ? "subtract" : "union", this.solidOf(hostId, "Project"), pieces);
            if (!isValidShape(res)) throw new Error(`the result isn't a valid solid — try ${cut ? "a shallower cut" : "a lower height"}, or leave it unjoined`);
            return put(pieces as Shape[], host, cut, res);
          },
        };
      },
      ...(native
        ? {
            computeAsync: async ({ height, cut, both, join }: Record<string, number>): Promise<OpOutcome> => {
              if (targetId === null) throw new OpWaiting(todo);
              const host = this.doc.get(targetId);
              if (!host || host.kind !== "solid" || !isBrep(host)) throw new OpWaiting(todo);
              if (!(height > 0)) throw new Error("the height must be more than 0");
              const pieces = await nf.projected(outl.map((b) => b.shape as Shape), host.shape as Shape, height, !!cut, !!both, false), before = this.doc.bodies;
              return this.nativeOutcome({
                ghost: new Map(pieces.map((p, i) => [-(i + 1), p])),
                hide: [...outIds],
                commitAsync: async () => {
                  const joined = cut || join ? await nf.projectJoined(host.shape as Shape, pieces, !!cut) : null;
                  const kept = joined ? pieces : await Promise.all(pieces.map((p) => nx.withText(p)));
                  return this.doc.bodies === before ? this.thenAfter(put(kept, host, cut, joined)) : null;
                },
              });
            },
          }
        : {}),
      remember: ({ height, cut, both, join }) => Object.assign(this.defaults, { projectHeight: height, projectCut: !!cut, projectBoth: !!both, projectJoin: !!join }),
      pick: (e) => {
        const t = targetAt(e);
        if (!t) return;
        if (t === "bad") return this.toast("Project: click a solid to put the outline on", "error");
        targetId = t;
        note(`On: "${this.doc.get(t)!.name}" · click another solid to change`);
        if (this.op) this.op.key = "";
        this.previewOp();
      },
      hover: (e) => {
        const t = targetAt(e);
        this.viewport.setHighlight(lit, t && t !== "bad" ? { kind: "body", body: t, id: 0 } : null);
        this.viewport.canvas.style.cursor = t === "bad" ? "not-allowed" : t ? "pointer" : "crosshair";
      },
    };
    this.startOp(native ? this.nativeSpec(spec) : spec);
    this.viewport.setHighlight(lit, null);
  }

  /** The right side of the solids there (for a new ready-made object beside them), -Infinity if none. */
  rightOfBodies(): number {
    let right = -Infinity;
    for (const b of this.doc.bodies) {
      const box = this.viewport.drawnBox(b.id);
      if (box) right = Math.max(right, box.max.x);
    }
    return right;
  }

  /** The one selected face, or the face of the one selected flat face object; null for any other selection. */
  oneFaceTarget(): { bodyId: number; faceId: number } | null {
    if (this.selection.length !== 1) return null;
    const s = this.selection[0];
    if (s.kind === "face") return { bodyId: s.body, faceId: s.id };
    const b = s.kind === "body" ? this.doc.get(s.body) : undefined;
    return b?.kind === "face" ? { bodyId: b.id, faceId: b.shape.faces[0].hashCode } : null;
  }

  /** Offset: a new flat face on the selected face's plane, its outline grown (or shrunk) by a distance. */
  private opOffset(): void {
    if (this.selection.length && this.selection.every((s) => s.kind === "edge")) return this.opOffsetEdges();
    const many = this.selectedFlatFaces();
    if (many.length > 1) return this.opOffsetMany(many);
    const target = this.oneFaceTarget();
    if (!target) {
      this.toast("Offset: select a flat face (Face mode, key 2) or flat face objects (several: their outlines joined)", "error");
      return;
    }
    const { bodyId, faceId } = target;
    const body = this.shapeBody(bodyId, "Offset");
    if (!body) return;
    const native = mn.goesNative(body.shape);
    if ((native ? (mn.nativeFace(body.shape, faceId) ?? findFace(body.shape, faceId)) : findFace(body.shape, faceId))?.geomType !== "PLANE") {
      this.toast("Offset works on flat faces only", "error");
      return;
    }
    // (kernel=native: the handle's axis asked for first; the faces made in the doc kernel, kept on Apply)
    if (native && nx.cachedOffsetAxis(body.shape, faceId) === undefined) {
      const sel = this.selection;
      void nx.offsetAxisAsync(body.shape, faceId).then(() => this.selection === sel && this.doc.get(bodyId) === body && !this.op && this.opOffset(), (e) => this.fail(e));
      return;
    }
    const axis = native ? nx.cachedOffsetAxis(body.shape, faceId)! : offsetDragAxis(body.shape, faceId);
    // (kernel=native: the exact face as the preview — but where that takes long (~/test54.yddd's Face 13, a hole of a
    // 632-pole curve: 1–3 s each, the CPU busy all the drag) the quick outline, as Offset of several faces, the exact
    // one made on Apply; the face remembered as slow for the next Offset of it — followed as dragged, ~90 ms each)
    const slowOn = (this.slowOffsets.get(body.shape) ?? this.slowOffsets.set(body.shape, new Set()).get(body.shape))!;
    this.startOp((native ? (x: OpSpec) => this.nativeSpec(x) : (x: OpSpec) => x)({
      computeAsync: !native ? undefined : async ({ d, round, ring }) => {
        const exact = () => nx.offsetFaced(body.shape, faceId, d, !!round, !!ring, false);
        const quick = slowOn.has(faceId), t0 = performance.now();
        const shown = quick ? await nx.offsetFacesOf([{ shape: body.shape, faceId }], d, { round: !!round, fill: false, ring: !!ring, join: false }, true) : await exact();
        if (!quick && performance.now() - t0 > 150) slowOn.add(faceId);
        return this.nativeOutcome({
          ghost: new Map(shown.map((f, i) => [-1 - i, f] as [number, Shape])),
          commitAsync: async () => {
            const faces = quick ? await exact() : shown;
            const kept = await Promise.all(faces.map((f) => nx.withText(f)));
            const made = kept.map((f) => this.doc.makeBody(f, ring ? "Ring" : "Face", "face"));
            this.doc.commit([...this.doc.bodies, ...made], ring ? "Offset ring" : "Offset face");
            return { select: made.map((b) => b.id), solidMode: true };
          },
        });
      },
      slowPreviewMs: () => (slowOn.has(faceId) ? QUICK_OUTLINE_MS : SLOW_PREVIEW_MS),
      title: "Offset face",
      label: "Offset",
      fields: [
        { key: "d", label: "Distance (mm)", value: this.defaults.offset, step: 1 },
        { key: "round", label: "Round corners", value: this.defaults.offsetRound ? 1 : 0, type: "checkbox" },
        { key: "ring", label: "Make ring", value: this.defaults.offsetRing ? 1 : 0, type: "checkbox" },
      ],
      compute: ({ d, round, ring }) => {
        // Ring: only the band between the face's outline and the offset outline.
        const faces = ring ? offsetRing(body.shape, faceId, d, !!round) : [offsetFace(body.shape, faceId, d, !!round)];
        return {
          ghost: new Map(faces.map((f, i) => [-1 - i, f] as [number, Shape])),
          commit: () => {
            const made = faces.map((f) => this.doc.makeBody(f, ring ? "Ring" : "Face", "face"));
            this.doc.commit([...this.doc.bodies, ...made], ring ? "Offset ring" : "Offset face");
            return { select: made.map((b) => b.id), solidMode: true };
          },
        };
      },
      remember: ({ d, round, ring }) => {
        this.defaults.offset = d;
        this.defaults.offsetRound = !!round;
        this.defaults.offsetRing = !!ring;
      },
      drag: axis ? { origin: axis.origin, dir: axis.dir, key: "d" } : undefined,
    }));
  }

  /** The selected faces: faces picked in Face mode, and every face of the face objects picked whole. */
  private selectedFlatFaces(): { bodyId: number; faceId: number }[] {
    const out: { bodyId: number; faceId: number }[] = [];
    for (const s of this.selection) {
      if (s.kind === "face") out.push({ bodyId: s.body, faceId: s.id });
      else if (s.kind === "body") {
        const b = this.doc.get(s.body);
        if (b?.kind === "face") for (const f of b.shape.faces) out.push({ bodyId: b.id, faceId: f.hashCode });
      }
    }
    return out;
  }

  /**
   * Offset of several flat faces on one plane (a text's letters, a logo): each grown by the distance, the outlines joined
   * where they meet — Fill holes keeps only the outer outlines (a name keychain's plate); Make ring the band round them.
   * New face objects; the faces themselves stay.
   */
  private opOffsetMany(items: { bodyId: number; faceId: number }[]): void {
    // (kernel=native: the faces offset in the doc kernel, by body shape and id — no replicad faces made)
    const native = items.every(({ bodyId }) => mn.goesNative(this.doc.get(bodyId)?.shape));
    const faces: NonNullable<ReturnType<typeof findFace>>[] = [];
    const nativeItems: { shape: Shape; faceId: number }[] = [];
    for (const { bodyId, faceId } of items) {
      const b = this.shapeBody(bodyId, "Offset");
      if (!b) return;
      if (native) {
        const f = mn.nativeFace(b.shape, faceId) ?? findFace(b.shape, faceId);
        if (!f) return;
        if (f.geomType !== "PLANE") return this.toast("Offset works on flat faces only", "error");
        nativeItems.push({ shape: b.shape, faceId });
        continue;
      }
      const f = findFace(b.shape, faceId);
      if (!f) return;
      if (f.geomType !== "PLANE") return this.toast("Offset works on flat faces only", "error");
      faces.push(f);
    }
    const first = this.doc.get(items[0].bodyId)!;
    if (native && isBrep(first) && nx.cachedOffsetAxis(first.shape, items[0].faceId) === undefined) {
      const sel = this.selection, version = this.doc.version;
      void nx.offsetAxisAsync(first.shape, items[0].faceId).then(() => this.selection === sel && this.doc.version === version && !this.op && this.opOffsetMany(items), (e) => this.fail(e));
      return;
    }
    const axis = !isBrep(first) ? null : native ? nx.cachedOffsetAxis(first.shape, items[0].faceId)! : offsetDragAxis(first.shape, items[0].faceId);
    const n = native ? nativeItems.length : faces.length;
    // The panel previews a quick outline (Clipper alone: offsetFacesQuick — milliseconds); Apply makes the exact one in the
    // background kernel behind the busy dialog (a script name: ~1–2 s) — as Macro → Nut and bolt; Stop: nothing added
    let breps: string[] | undefined;
    const make = (v: { d: number; round: number; fill: number; ring: number; join: number }) =>
      this.runBusy(true, `Offsetting ${n} faces…`, async () => {
        let out: Shape[];
        try {
          if (native) out = await nx.offsetFacesOf(nativeItems, v.d, { round: !!v.round, fill: !!v.fill, ring: !!v.ring, join: !!v.join }, false);
          else if (this.bgKernel.ready) {
            breps ??= faces.map((f) => serializeShape(f as unknown as Shape));
            const res = await this.bgKernel.run({ op: "offsetFaces", faces: breps, distance: v.d, round: !!v.round, fill: !!v.fill, ring: !!v.ring, join: !!v.join });
            out = res.faces.map((m) => solidFrom(m) as unknown as Shape);
          } else out = offsetFaces(faces, v.d, !!v.round, !!v.fill, !!v.ring, !!v.join);
        } catch (err) {
          return this.toast(err instanceof JobCancelled ? "Offset stopped — nothing added" : errorMessage(err), err instanceof JobCancelled ? undefined : "error");
        }
        const made = out.map((f) => this.doc.makeBody(f, v.ring ? "Ring" : "Outline", "face"));
        this.doc.commit([...this.doc.bodies, ...made], v.ring ? "Offset ring" : "Offset faces");
        this.setMode("body");
        this.setSelection(made.map((b) => ({ kind: "body", body: b.id, id: 0 })));
      });
    this.startOp((native ? (x: OpSpec) => this.nativeSpec(x) : (x: OpSpec) => x)({
      // (kernel=native: the quick outline from the doc kernel; Apply as below)
      computeAsync: !native ? undefined : async (v) => {
        const quick = await nx.offsetFacesOf(nativeItems, v.d, { round: !!v.round, fill: !!v.fill, ring: !!v.ring, join: !!v.join }, true);
        return { ghost: new Map(quick.map((f, i) => [-1 - i, f] as [number, Shape])), commit: () => ({ select: [], then: () => make(v as never) }) };
      },
      slowPreviewMs: () => (native ? QUICK_OUTLINE_MS : SLOW_PREVIEW_MS),
      title: `Offset ${n} faces`,
      label: "Offset",
      fields: [
        { key: "d", label: "Distance (mm)", value: this.defaults.offset, step: 1 },
        { key: "round", label: "Round corners", value: this.defaults.offsetRound ? 1 : 0, type: "checkbox" },
        { key: "fill", label: "Fill holes (outer outlines only)", value: this.defaults.offsetFill ? 1 : 0, type: "checkbox" },
        { key: "join", label: "One plate (bridge gaps between letters)", value: this.defaults.offsetJoin ? 1 : 0, type: "checkbox" },
        { key: "ring", label: "Make ring", value: this.defaults.offsetRing ? 1 : 0, type: "checkbox" },
      ],
      compute: (v) => {
        const quick = offsetFacesQuick(faces, v.d, !!v.round, !!v.fill, !!v.ring, !!v.join);
        return {
          ghost: new Map(quick.map((f, i) => [-1 - i, f as unknown as Shape] as [number, Shape])),
          commit: () => ({ select: [], then: () => make(v as never) }),
        };
      },
      remember: ({ d, round, fill, ring, join }) => {
        this.defaults.offset = d;
        this.defaults.offsetRound = !!round;
        this.defaults.offsetFill = !!fill;
        this.defaults.offsetJoin = !!join;
        this.defaults.offsetRing = !!ring;
      },
      drag: axis ? { origin: axis.origin, dir: axis.dir, key: "d" } : undefined,
    }));
  }

  /** Offset edges: new flat strip(s) centred on the selected straight edges (closed loops, circles too: a ring outside / inside each), in the plane of an adjacent flat face. */
  private opOffsetEdges(): void {
    const bodyId = this.selection[0].body;
    if (this.selection.some((s) => s.body !== bodyId)) {
      this.toast("Offset: select edges of one object", "error");
      return;
    }
    const body = this.shapeBody(bodyId, "Offset");
    if (!body) return;
    const edgeIds = this.selection.map((s) => s.id);
    // (kernel=native: the set-up below in one doc-kernel call, first — mainNativeEdit offsetEdgesSetup)
    const native: boolean = mn.goesNative(body.shape);
    const nset = native && this.nativeOE?.shape === body.shape && this.nativeOE.key === edgeIds.join() ? this.nativeOE.v : null;
    if (native && !nset) {
      const sel = this.selection;
      void nx.offsetEdgesSetup(body.shape, edgeIds).then((v) => {
        this.nativeOE = { shape: body.shape, key: edgeIds.join(), v };
        if (this.selection === sel && this.doc.get(bodyId) === body && !this.op) this.opOffsetEdges();
      }, (e) => this.fail(e));
      return;
    }
    // Most horizontal face first, so a top edge extends the top by default (like an eave).
    const tilt = (id: number) => Math.abs(faceAxis(body.shape, id)?.normal[2] ?? 0);
    const faceIds = nset ? nset.faces : edgeOffsetFaces(body.shape, edgeIds).sort((a, b) => tilt(b) - tilt(a));
    if (!faceIds.length) {
      this.toast("Offset: the selected edges must all lie on one flat face", "error");
      return;
    }
    try {
      if (nset?.check) throw new Error(nset.check);
      if (!nset) offsetEdges(body.shape, edgeIds, faceIds[0], 1); // reject loops / curves / branches before opening the panel
    } catch (e) {
      this.toast(errorMessage(e), "error");
      return;
    }
    const faceOf = (other: number) => faceIds[other && faceIds.length > 1 ? 1 : 0];
    // Closed loops (a circle, a whole outline): a ring outside (+) or inside (−) each, 3 mm out to start with
    const loops = nset ? nset.loops : edgesMakeLoops(body.shape, edgeIds, faceIds[0]);
    const fields: OpField[] = loops
      ? [{ key: "d", label: "Distance (mm): + outside, − inside", value: 3, step: 1 }]
      : [{ key: "d", label: "Each side (mm)", value: Math.abs(this.defaults.offset) || 5, step: 1, min: 0 }];
    if (faceIds.length > 1) fields.push({ key: "other", label: "Other face", value: 0, type: "checkbox" });
    const dragFor = (faceId: number) => {
      if (loopHandle && faceId === faceIds[0]) return { origin: loopHandle.origin, dir: loopHandle.dir, key: "d" };
      const axis = nset ? nset.axes.get(faceId) : offsetEdgesAxis(body.shape, edgeIds, faceId);
      return axis ? { origin: axis.origin, dir: axis.dir, key: "d" } : undefined;
    };
    const outcome = (faces: Shape[]): OpOutcome => ({
      ghost: new Map(faces.map((f, i) => [-1 - i, f] as [number, Shape])),
      commit: () => {
        const made = faces.map((f) => this.doc.makeBody(f, "Face", "face"));
        this.doc.commit([...this.doc.bodies, ...made], "Offset edges");
        return { select: made.map((b) => b.id), solidMode: true };
      },
    });
    // Closed loops: while dragging, a quick ring (the loops as polygons grown / shrunk flat) — the exact one follows
    // when the drag pauses (an inward offset of a curved loop takes a while)
    const quick = loops ? (nset ? nset.quick : loopOutlines(body.shape, edgeIds, faceIds[0])) : null;
    // Closed loops: the handle where the loops' outward direction shows longest on screen (most pixels a mm: the side
    // towards the camera) — at the first edge's middle it could sit at the back, its arrow pointing away: a few pixels
    // there grew the ring a lot at the front
    const loopHandle = (() => {
      if (!quick) return null;
      const P = (a: number, b: number) => new THREE.Vector3(quick.o[0] + a * quick.x[0] + b * quick.y[0], quick.o[1] + a * quick.x[1] + b * quick.y[1], quick.o[2] + a * quick.x[2] + b * quick.y[2]);
      let best: { origin: V3; dir: V3; px: number } | null = null;
      for (const loop of quick.loops) {
        const area = loop.reduce((t, [x0, y0], i) => { const [x1, y1] = loop[(i + 1) % loop.length]; return t + x0 * y1 - x1 * y0; }, 0);
        const step = Math.max(1, Math.floor(loop.length / 48));
        for (let i = 0; i < loop.length; i += step) {
          const [x0, y0] = loop[i], [x1, y1] = loop[(i + 1) % loop.length];
          const len = Math.hypot(x1 - x0, y1 - y0);
          if (len < 1e-9) continue;
          // (outward: right of the way round for a loop running anticlockwise)
          const sgn = area > 0 ? 1 : -1, nx = (sgn * (y1 - y0)) / len, ny = (-sgn * (x1 - x0)) / len;
          const at = P((x0 + x1) / 2, (y0 + y1) / 2), tip = P((x0 + x1) / 2 + nx * 10, (y0 + y1) / 2 + ny * 10);
          if (!this.viewport.inView(at)) continue;
          const a = this.viewport.toScreen(at), b = this.viewport.toScreen(tip), px = Math.hypot(b.x - a.x, b.y - a.y);
          if (!best || px > best.px) best = { origin: at.toArray() as V3, dir: tip.sub(at).normalize().toArray() as V3, px };
        }
      }
      return best;
    })();
    const spec: OpSpec = {
      title: "Offset edges",
      label: "Offset",
      fields,
      fastDrag: quick ? ({ d, other }) => !other && this.quickOffsetRing(quick, d) : undefined,
      compute: ({ d, other }) => {
        spec.drag = dragFor(faceOf(other)); // "Other face" flips the drag direction too
        return outcome(offsetEdges(body.shape, edgeIds, faceOf(other), d));
      },
      // In the background kernel: an inward offset of a curved loop (the big oval at −3 mm) held the app up each time the
      // drag paused — the solid as BREP text (once), the edges and the face by place in its lists
      computeAsync: async ({ d, other }) => {
        spec.drag = dragFor(faceOf(other));
        if (native) {
          const faces = await nx.offsetEdged(body.shape, edgeIds, faceOf(other), d, false);
          return this.nativeOutcome({
            ...outcome(faces),
            commitAsync: async () => {
              const kept = await Promise.all(faces.map((f) => nx.withText(f)));
              const made = kept.map((f) => this.doc.makeBody(f, "Face", "face"));
              this.doc.commit([...this.doc.bodies, ...made], "Offset edges");
              return { select: made.map((b) => b.id), solidMode: true };
            },
          });
        }
        const { brep } = this.brepFor(body.shape), e = this.placesFor(body.shape.edges, edgeIds), f = this.placesFor(body.shape.faces, [faceOf(other)]);
        const res = await this.bgKernel.run({ op: "offsetEdges", brep, edges: e.places, prints: e.prints, face: f.places[0], facePrint: f.prints[0], distance: d });
        return outcome(res.faces.map((m) => solidFrom(m) as unknown as Shape));
      },
      remember: ({ d }) => {
        if (!loops) this.defaults.offset = d;
      },
      drag: dragFor(faceIds[0]),
    };
    this.startOp(native ? this.nativeSpec(spec) : spec);
  }

  /** kernel=native: Offset edges' set-up for these edges of this shape (asked for before the panel opens). */
  private nativeOE: { shape: unknown; key: string; v: nx.OffsetEdgesSetup } | null = null;

  /** The see-through fill of Offset's quick ring while dragging. */
  private quickRingMat = new THREE.MeshBasicMaterial({ color: 0x6f9bd1, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });

  /**
   * Offset's quick ring while dragging: each loop (a polygon in its face's plane, see loopOutlines) grown — or shrunk
   * — by `d` with Clipper, the band between drawn in place of the preview. False if a loop vanishes at `d`.
   */
  private quickOffsetRing(q: { o: V3; x: V3; y: V3; loops: [number, number][][] }, d: number): boolean {
    if (!(Math.abs(d) > 1e-9)) return false;
    const S = 1000; // (Clipper works in integers: µm)
    const meshes: THREE.Mesh[] = [];
    for (const loop of q.loops) {
      let path = loop.map(([x, y]) => ({ X: Math.round(x * S), Y: Math.round(y * S) }));
      if (!ClipperLib.Clipper.Orientation(path)) path = path.reverse(); // (outward = growing what the loop holds)
      // (sharp corners, as the exact offset — Intersection joins; a curve's points are near enough in line)
      const co = new ClipperLib.ClipperOffset(1000, 0.01 * S), sol: { X: number; Y: number }[][] = [];
      co.AddPath(path, ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
      co.Execute(sol, d * S);
      if (!sol.length) return false;
      const off = sol.reduce((a: { X: number; Y: number }[], b: { X: number; Y: number }[]) => (Math.abs(ClipperLib.Clipper.Area(b)) > Math.abs(ClipperLib.Clipper.Area(a)) ? b : a));
      const v2 = (p: { X: number; Y: number }) => new THREE.Vector2(p.X / S, p.Y / S);
      const [outer, hole] = d > 0 ? [off.map(v2), path.map(v2)] : [path.map(v2), off.map(v2)];
      const shape = new THREE.Shape(outer);
      shape.holes.push(new THREE.Path(hole));
      const geo = new THREE.ShapeGeometry(shape, 1), pos = geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const a = pos.getX(i), b = pos.getY(i);
        pos.setXYZ(i, q.o[0] + a * q.x[0] + b * q.y[0], q.o[1] + a * q.x[1] + b * q.y[1], q.o[2] + a * q.x[2] + b * q.y[2]);
      }
      geo.computeBoundingSphere();
      meshes.push(new THREE.Mesh(geo, this.quickRingMat));
    }
    this.viewport.showGhostObjects(meshes);
    return true;
  }

  /**
   * Outcome for a solid made from a profile face (Revolve, Sweep): a flat face object turns into it
   * (like Push/Pull); made from a solid's face it joins that solid, or with `newBody` stays separate.
   */
  /** `joined`: `solid` is already joined to the body's solid (made in the background kernel). */
  /** profileOutcome for a native preview `made` (joined to the solid already, if it is): its BREP text fetched on Apply. */
  private nativeProfileOutcome(body: ShapeBody, made: Shape, newBody: boolean, label: string): OpOutcome {
    if (body.kind === "solid" && !newBody) return this.nativeReplace(this.replaceOutcome(new Map([[body.id, made]]), label), label);
    return this.nativeOutcome({
      ghost: new Map([[body.kind === "face" ? body.id : -1, made]]),
      commitAsync: async () => {
        const before = this.doc.get(body.id), kept = await nx.withText(made);
        if (this.doc.get(body.id) !== before) return null;
        const nb = this.doc.makeBody(kept, label);
        this.doc.commit(body.kind === "face" ? this.doc.bodies.map((b) => (b.id === body.id ? nb : b)) : [...this.doc.bodies, nb], label);
        return { select: [nb.id], solidMode: true };
      },
    });
  }

  private profileOutcome(body: ShapeBody, solid: Solid, newBody: boolean, label: string, joined = false): OpOutcome {
    if (body.kind === "solid" && !newBody) {
      return this.replaceOutcome(new Map([[body.id, joined ? solid : booleanOp("union", this.solidOf(body.id, label), [solid])]]), label);
    }
    return {
      ghost: new Map([[body.kind === "face" ? body.id : -1, solid]]),
      commit: () => {
        const nb = this.doc.makeBody(solid, label);
        this.doc.commit(body.kind === "face" ? this.doc.bodies.map((b) => (b.id === body.id ? nb : b)) : [...this.doc.bodies, nb], label);
        return { select: [nb.id], solidMode: true };
      },
    };
  }

  /** A body's shape as BREP text for the background kernel (made once per shape) and a face's place in its face list. */
  brepFor(shape: Shape | Wire, faceId?: number): { brep: string; face: number; print?: ShapePrint } {
    let brep = this.breps.get(shape);
    if (brep === undefined) this.breps.set(shape, (brep = brepText(shape as Shape)));
    if (faceId === undefined) return { brep, face: -1 };
    const { places, prints } = this.placesFor((shape as Shape).faces, [faceId]);
    if (!places.length) throw new Error("the face isn't there any more");
    return { brep, face: places[0], print: prints[0] };
  }

  /**
   * Faces / edges (by id) for the background kernel: their places in the list and their descriptions, which it checks
   * the places against (placeOf) — the ids differ there. Ones not in the list are left out.
   */
  private placesFor(list: Shape["faces"] | Shape["edges"], ids: Iterable<number>): { places: number[]; prints: ShapePrint[] } {
    const places: number[] = [], prints: ShapePrint[] = [];
    const faces = list.length > 0 && "normalAt" in list[0]; // (a face list, else edges)
    for (const id of ids) {
      const i = (list as { hashCode: number }[]).findIndex((x) => x.hashCode === id);
      if (i < 0) continue;
      places.push(i);
      prints.push(faces ? facePrint((list as Shape["faces"])[i]) : edgePrint((list as Shape["edges"])[i]));
    }
    return { places, prints };
  }
  private breps = new WeakMap<object, string>();
  /** Each sketch's plane (kernel=native: objects dragged into it checked against it — mainNativeSweep onPlaneOf). */
  private sketchFrames = new WeakMap<SketchTool, SketchFrame>();
  /** kernel=native: Loft's outlines' boxes / edge types (native bodies' faces: mainNativeSweep outlineFacts), by face object. */
  private outlineFacts = new WeakMap<object, { box: [V3, V3]; types: string[] }>();

  /** Revolve: turn a flat face about an axis (a guide line, one of its straight edges or a world axis) into a solid. */
  private opRevolve(): void {
    const t = this.oneFaceTarget();
    const tb = t && this.doc.get(t.bodyId);
    if (tb && isBrep(tb) && findFace(tb.shape, t!.faceId)?.geomType === "PLANE") this.openRevolve(t!);
    else this.waitForRevolveFace();
  }

  /** Revolve with no flat face selected: the panel opens and waits for a click on one (or a face object's row). */
  private waitForRevolveFace(): void {
    type Target = { bodyId: number; faceId: number } | "bad" | null;
    const targetAt = (e: PointerEvent): Target => {
      const hit = this.viewport.pick(e.clientX, e.clientY, "face");
      const b = hit && this.doc.get(hit.body);
      if (!hit || !b) return null;
      return hit.kind === "face" && isBrep(b) && findFace(b.shape, hit.id)?.geomType === "PLANE" ? { bodyId: b.id, faceId: hit.id } : "bad";
    };
    const targetOf = (id: number): Target => {
      const b = this.doc.get(id);
      return b?.kind === "face" && b.shape.faces[0]?.geomType === "PLANE" ? { bodyId: b.id, faceId: b.shape.faces[0].hashCode } : "bad";
    };
    const take = (t: Target) => {
      if (!t) return;
      if (t === "bad") return this.toast("Revolve: click a flat face — of a face object (Rectangle, Circle, a sketch...) or a solid", "error");
      const { angle } = this.opValues().values;
      if (Number.isFinite(angle)) this.defaults.revolveAngle = angle; // (the panel opens again with it)
      this.openRevolve(t);
    };
    const todo = "click a flat face to revolve";
    this.startOp({
      title: "Revolve",
      label: "Revolve",
      note: "Face: —",
      hint: `Revolve: ${todo} · Esc cancel`,
      fields: [{ key: "angle", label: "Angle (°)", value: this.defaults.revolveAngle, step: 15 }],
      compute: () => {
        throw new OpWaiting(todo[0].toUpperCase() + todo.slice(1));
      },
      pick: (e) => take(targetAt(e)),
      pickBody: (id) => take(targetOf(id)),
      hover: (e) => {
        const t = targetAt(e);
        this.viewport.setHighlight([], t && t !== "bad" ? { kind: "face", body: t.bodyId, id: t.faceId } : null);
        this.viewport.canvas.style.cursor = t === "bad" ? "not-allowed" : t ? "pointer" : "crosshair";
      },
    });
    this.viewport.setHighlight([], null);
  }

  private openRevolve({ bodyId, faceId }: { bodyId: number; faceId: number }): void {
    const body = this.shapeBody(bodyId, "Revolve");
    if (!body) return;
    const along = (a: V3, b: V3): Axis => ({ origin: a, dir: [b[0] - a[0], b[1] - a[1], b[2] - a[2]] });
    const worldAxes = [0, 1, 2].map((k) => ({ origin: [0, 0, 0] as V3, dir: [0, 1, 2].map((j) => (j === k ? 1 : 0)) as V3 }));
    // (kernel=native: the face's axis, straight edges and each axis' refusal asked for first — mainNativeSweep revolveSetup)
    let rf: ms.RevolveFacts | null = null;
    if (mn.goesNative(body.shape)) {
      const given = [...this.doc.guides.map((g) => along(g.a, g.b)), ...worldAxes];
      const got = ms.cachedRevolveSetup(body.shape, faceId, given);
      if (got === undefined) {
        const op = this.op;
        void ms.revolveSetupAsync(body.shape, faceId, given).then(() => this.doc.get(bodyId) === body && this.op === op && this.openRevolve({ bodyId, faceId }), (e) => this.fail(e));
        return;
      }
      if (got instanceof Error) return this.fail(got);
      rf = got;
    }
    // Axes to pick from: guide lines (nearest the face first), the face's straight edges, the world axes.
    const c = new THREE.Vector3(...(rf ? rf.center : faceAxis(body.shape, faceId)!.center));
    const away = (g: Guide) => c.clone().sub(new THREE.Vector3(...g.a)).cross(new THREE.Vector3(...g.b).sub(new THREE.Vector3(...g.a)).normalize()).length();
    const guides = this.doc.guides.map((g, i) => ({ i, d: away(g) })).sort((x, y) => x.d - y.d);
    const axes: { name: string; axis: Axis; guide?: number }[] = [
      ...guides.map(({ i, d }, k) => ({ name: `Guide line ${k + 1} (${fmt(d)} mm away)`, axis: along(this.doc.guides[i].a, this.doc.guides[i].b), guide: i })),
      ...(rf ? rf.lines.map((l) => [l.a, l.b] as [V3, V3]) : faceLineEdges(body.shape, faceId)).map(([a, b], k) => ({ name: `Face edge ${k + 1}`, axis: along(a, b) })),
      ...["X", "Y", "Z"].map((n, k) => ({ name: `${n} axis`, axis: worldAxes[k] })),
    ];
    // (native: the refusals in axes' order — the guides sorted, then the face's edges, then X / Y / Z)
    const firstOk = rf
      ? [...guides.map(({ i }) => rf!.refusals[i]), ...rf.lineRefusals, ...rf.refusals.slice(this.doc.guides.length)].findIndex((x) => !x)
      : axes.findIndex((a) => !revolveRefusal(body.shape, faceId, a.axis));
    const fields: OpField[] = [
      { key: "axis", label: "Axis", type: "select", options: axes.map((a) => a.name), value: Math.max(0, firstOk) },
      { key: "angle", label: "Angle (°)", value: this.defaults.revolveAngle, step: 15 },
    ];
    if (body.kind === "solid") fields.push({ key: "newBody", label: "New solid", value: this.defaults.joinNew ? 1 : 0, type: "checkbox" });
    // A click in the viewport picks the axis: a guide line, one of the face's straight edges or a world axis line.
    const lineEdges = rf ? rf.lines.map((l) => l.edge) : (findFace(body.shape, faceId)?.edges ?? []).filter((e) => e.geomType === "LINE").map((e) => e.hashCode);
    const firstEdge = guides.length, firstWorld = guides.length + lineEdges.length;
    const axisAt = (e: PointerEvent): { i: number; edge?: number; at?: THREE.Vector3 } | null => {
      const g = this.viewport.guideAt(e.clientX, e.clientY);
      if (g >= 0) return { i: guides.findIndex((x) => x.i === g) };
      const hit = this.viewport.pick(e.clientX, e.clientY, "edge", body.id);
      const k = hit ? lineEdges.indexOf(hit.id) : -1;
      if (k >= 0) return { i: firstEdge + k, edge: hit!.id };
      const w = this.viewport.axisUnder(e.clientX, e.clientY);
      if (w < 0) return null;
      // (the point on that axis line nearest the cursor ray, for its label)
      const ray = this.viewport.ray(e.clientX, e.clientY), dir = new THREE.Vector3().setComponent(w, 1);
      const b = ray.direction.dot(dir), d = ray.direction.dot(ray.origin), f = dir.dot(ray.origin);
      return { i: firstWorld + w, at: dir.multiplyScalar((f - b * d) / (1 - b * b)) };
    };
    // (the face shows picked: it may have been clicked in the panel, not selected)
    const picked: SelItem[] = [body.kind === "face" ? { kind: "body", body: body.id, id: 0 } : { kind: "face", body: body.id, id: faceId }];
    this.startOp({
      title: "Revolve",
      label: "Revolve",
      note: `Face: ${escapeHtml(body.kind === "face" ? body.name : `a face of ${body.name}`)}`,
      fields,
      hint: "Revolve: click a guide line, a straight edge of the face or the X / Y / Z axis line to turn about it · Enter apply · Esc cancel",
      pick: (e) => {
        const t = axisAt(e);
        const select = this.op?.inputs.find((i) => i.dataset.key === "axis");
        if (!t || !select || select.value === String(t.i)) return;
        select.value = String(t.i);
        this.previewOp();
      },
      hover: (e) => {
        const t = axisAt(e);
        this.viewport.setHighlight(picked, t?.edge !== undefined ? { kind: "edge", body: body.id, id: t.edge } : null);
        const shown = Number(this.op?.inputs.find((i) => i.dataset.key === "axis")?.value ?? -1);
        this.viewport.setGuides(this.doc.guides, axes[shown]?.guide ?? -1, t && t.i < firstEdge ? axes[t.i].guide! : -1);
        this.hud(t?.at ? axes[t.i].name : null, t?.at);
        this.viewport.canvas.style.cursor = t ? "pointer" : "crosshair";
      },
      compute: ({ axis, angle, newBody }) => {
        const a = axes[axis];
        this.viewport.setGuides(this.doc.guides, a?.guide ?? -1, -1); // the guide used as the axis shows selected
        if (!a) throw new Error("pick an axis");
        return this.profileOutcome(body, revolveFace(body.shape, faceId, a.axis, angle), !!newBody, "Revolve");
      },
      // (in the background kernel: a revolved scanned outline joined to a solid can take seconds)
      computeAsync: async ({ axis, angle, newBody }) => {
        const a = axes[axis];
        this.viewport.setGuides(this.doc.guides, a?.guide ?? -1, -1);
        if (!a) throw new Error("pick an axis");
        const join = body.kind === "solid" && !newBody;
        // (kernel=native: in the doc kernel — a native body, its BREP text fetched on Apply; mainNativeEdit revolved)
        if (mn.goesNative(body.shape)) {
          const made = await nx.revolved(body.shape as Shape, faceId, a.axis, angle, join ? this.solidOf(body.id, "Revolve") : null, false);
          return this.nativeProfileOutcome(body, made, !!newBody, "Revolve");
        }
        const res = await this.bgKernel.run({ op: "revolve", ...this.brepFor(body.shape, faceId), axis: a.axis, angle, join });
        return this.profileOutcome(body, solidFrom(res), !!newBody, "Revolve", join);
      },
      remember: ({ angle, newBody }) => {
        this.defaults.revolveAngle = angle;
        if (newBody !== undefined) this.defaults.joinNew = !!newBody;
      },
    });
    this.viewport.setHighlight(picked, null);
  }

  /**
   * Sweep: a flat face (the profile — a flat ring makes a tube) run along a path or guide line into a
   * solid. Whatever is selected is used; the panel then waits for clicks on what is still missing.
   */
  private opSweep(): void {
    let profile: { bodyId: number; faceId: number } | null = null;
    let spine: Spine | null = this.selGuide >= 0 ? { guide: this.selGuide } : null;
    for (const s of this.selection) {
      const b = this.doc.get(s.body);
      if (b?.kind === "path") spine = { path: b.id };
      else if (s.kind === "face") profile = { bodyId: s.body, faceId: s.id };
      else if (b?.kind === "face") profile = { bodyId: b.id, faceId: b.shape.faces[0].hashCode };
    }
    this.openSweep(profile, spine);
  }

  /** The Sweep panel for the profile / path picked so far; clicks in the viewport pick the others. */
  private openSweep(profile: { bodyId: number; faceId: number } | null, spine: Spine | null, startEnd?: number, carry: Record<string, number> = {}): void {
    const pb = profile && this.doc.get(profile.bodyId);
    const body = pb && isBrep(pb) ? pb : null;
    const guide = spine && "guide" in spine ? this.doc.guides[spine.guide] : undefined;
    const pathBody = spine && "path" in spine ? this.doc.get(spine.path) : undefined;
    const native = !!body && mn.goesNative(body.shape);
    const wire = guide ? (native ? ms.lineWireOf(guide.a, guide.b, lineWire) : lineWire(guide.a, guide.b)) : pathBody?.kind === "path" ? pathBody.shape : null;
    // (kernel=native: profileOnPath and the face's centre asked for first — mainNativeSweep sweepSetup)
    let sf: { onPath: boolean | null; center: V3 | null } | null = null;
    if (native && wire) {
      const got = ms.cachedSweepSetup(body!.shape, profile!.faceId, wire as Wire);
      if (got === undefined) {
        const op = this.op;
        void ms.sweepSetupAsync(body!.shape, profile!.faceId, wire as Wire).then(() => this.op === op && this.doc.get(body!.id) === body && this.openSweep(profile, spine, startEnd, carry), (e) => this.fail(e));
        return;
      }
      sf = got instanceof Error ? { onPath: null, center: null } : got;
    }
    // (a native path: its ends from the doc kernel first — mainNativePaths)
    const op0 = this.op;
    if (wire && mp.factsFirst([wire], () => this.op === op0 && this.openSweep(profile, spine, startEnd, carry), (e) => this.fail(e))) return;
    const fields: OpField[] = [{ key: "round", label: "Corners", type: "select", options: ["Sharp", "Round"], value: this.defaults.sweepRound }];
    // A profile away from the path always moves onto it (sweeping it where it is would give a solid off to
    // the side); one already at the path's end stays put unless "Centre" is ticked.
    let onPath = false;
    const straight = !!guide || (!!pathBody && !!this.straightPath(pathBody.id));
    // The path's two ends: Begin (where the sweep starts — the one nearest the profile unless picked) and End marks, to click.
    let ends: V3[] = [];
    let begin = 0;
    if (body && wire) {
      try {
        if (sf && sf.onPath === null) throw new Error("profileOnPath failed");
        onPath = sf ? !!sf.onPath : profileOnPath(body.shape, profile!.faceId, wire);
        ends = (mp.pathEndsNow(wire as Wire) ?? []).map((e) => e.point);
      } catch {
        // compute reports what is wrong
      }
      if (onPath) fields.push({ key: "toPath", label: "Centre profile on the path", value: carry.toPath ?? 0, type: "checkbox" });
      if (ends.length === 2) {
        const c = sf ? (sf.center ?? undefined) : (findFace(body.shape, profile!.faceId)?.center.toTuple() as V3 | undefined);
        const d = (p: V3) => (c ? Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) : 0);
        begin = startEnd ?? (d(ends[1]) < d(ends[0]) ? 1 : 0);
      }
      fields.push({ key: "turn", label: "Turn profile (°)", value: this.defaults.sweepTurn, step: 5 });
      // (the profile's size for this sweep only — e.g. smaller to fit a tight bend; the face itself stays)
      fields.push({ key: "size", label: "Profile size (%)", value: carry.size ?? 100, step: 5 });
      // (turned evenly on the way — a straight path only, e.g. a propeller blade; sized evenly on any path, e.g. a spout)
      fields.push({ key: "twist", label: "Twist (°)", value: carry.twist ?? 0, step: 5, off: () => !straight });
      fields.push({ key: "endSize", label: "End size (%)", value: carry.endSize ?? 100, step: 5 });
    }
    if (body?.kind === "solid") fields.push({ key: "newBody", label: "New solid", value: this.defaults.joinNew ? 1 : 0, type: "checkbox" });
    const todo = !body ? "click a flat face for the profile (a flat ring makes a tube)" : !wire ? "click a path or guide line to sweep along" : "";
    // What a click at the cursor picks: a guide line, a path, a flat face — or something that can't be used.
    type Target = { spine: Spine } | { profile: { bodyId: number; faceId: number } } | "bad" | null;
    const targetAt = (e: PointerEvent): Target => {
      const g = this.viewport.guideAt(e.clientX, e.clientY);
      if (g >= 0) return { spine: { guide: g } };
      const hit = this.viewport.pick(e.clientX, e.clientY, "face");
      const b = hit && this.doc.get(hit.body);
      if (!hit || !b) return null;
      if (b.kind === "path") return { spine: { path: b.id } };
      if (hit.kind === "face" && isBrep(b) && findFace(b.shape, hit.id)?.geomType === "PLANE") return { profile: { bodyId: b.id, faceId: hit.id } };
      return "bad";
    };
    // A row in the Bodies panel: a path, or a flat face object (a solid's face has to be clicked in the view).
    const targetOf = (id: number): Target => {
      const b = this.doc.get(id);
      if (b?.kind === "path") return { spine: { path: b.id } };
      if (b?.kind === "face" && b.shape.faces[0]?.geomType === "PLANE") return { profile: { bodyId: b.id, faceId: b.shape.faces[0].hashCode } };
      return "bad";
    };
    const take = (t: Target) => {
      if (!t) return;
      if (t === "bad") return this.toast("Sweep: the profile must be a flat face — or click a path or guide line to sweep along", "error");
      const values = this.opValues().values;
      spec.remember!(values); // (the panel opens again with them)
      // (the same path clicked again keeps its Begin; another profile too)
      const same = "spine" in t && JSON.stringify(t.spine) === JSON.stringify(spine);
      if ("spine" in t) this.openSweep(profile, t.spine, same && ends.length === 2 ? begin : undefined, values);
      else this.openSweep(t.profile, spine, ends.length === 2 ? begin : undefined, values);
    };
    const picked: SelItem[] = [];
    if (body) picked.push(body.kind === "face" ? { kind: "body", body: body.id, id: 0 } : { kind: "face", body: body.id, id: profile!.faceId });
    if (pathBody) picked.push({ kind: "body", body: pathBody.id, id: 0 });
    const pickedGuide = guide ? (spine as { guide: number }).guide : -1;
    const spec: OpSpec = {
      title: "Sweep",
      label: "Sweep",
      fields,
      note: `Profile: ${body ? (body.kind === "face" ? body.name : `a face of ${body.name}`) : "—"}<br>Path: ${guide ? "guide line" : pathBody ? pathBody.name : "—"}`,
      hint: `Sweep: ${todo ? `${todo} · ` : `${ends.length === 2 ? "click the End mark to begin there · " : ""}click another face / path / guide line to change it · Enter apply · `}Esc cancel`,
      compute: ({ round, toPath, turn, size, twist, endSize, newBody }) => {
        if (!body || !wire) throw new OpWaiting(todo);
        const from = ends.length === 2 ? ends[begin] : undefined;
        return this.profileOutcome(body, sweepFace(body.shape, profile!.faceId, wire, !onPath || !!toPath, !!round, turn, size / 100, straight ? twist || 0 : 0, (endSize ?? 100) / 100, from), !!newBody, "Sweep");
      },
      // (in the background kernel: a long path, a twist or a join to a solid can take seconds)
      computeAsync: async ({ round, toPath, turn, size, twist, endSize, newBody }) => {
        if (!body || !wire) throw new OpWaiting(todo);
        const from = ends.length === 2 ? ends[begin] : undefined, join = body.kind === "solid" && !newBody;
        // (kernel=native: in the doc kernel — a native body, its BREP text fetched on Apply)
        if (native) {
          const o = { toPath: !onPath || !!toPath, round: !!round, turn, scale: size / 100, twist: straight ? twist || 0 : 0, endScale: (endSize ?? 100) / 100, start: from ?? null };
          return this.nativeProfileOutcome(body, await ms.swept(body.shape as Shape, profile!.faceId, wire as Wire, o, join, false), !!newBody, "Sweep");
        }
        const res = await this.bgKernel.run({
          op: "sweep", ...this.brepFor(body.shape, profile!.faceId), path: this.brepFor(wire).brep, toPath: !onPath || !!toPath, round: !!round,
          turn, scale: size / 100, twist: straight ? twist || 0 : 0, endScale: (endSize ?? 100) / 100, start: from, join,
        });
        return this.profileOutcome(body, solidFrom(res), !!newBody, "Sweep", join);
      },
      choices: ends.length === 2 ? ends.map((at, i) => ({
        at, key: "", value: i, on: i === begin, label: i === begin ? "Begin" : "End", color: "#f4a259",
        title: i === begin ? "The sweep begins here" : "Begin the sweep here instead",
        pick: () => {
          if (i === begin) return;
          const values = this.opValues().values;
          spec.remember!(values);
          this.openSweep(profile, spine, i, values);
        },
      })) : undefined,
      remember: ({ round, turn, newBody }) => {
        this.defaults.sweepRound = round;
        if (turn !== undefined) this.defaults.sweepTurn = turn;
        if (newBody !== undefined) this.defaults.joinNew = !!newBody;
      },
      pick: (e) => take(targetAt(e)),
      pickBody: (id) => take(targetOf(id)),
      hover: (e) => {
        // Light up what a click would pick; "not allowed" over what it can't use.
        const t = targetAt(e);
        const item: SelItem | null = t && t !== "bad" && "profile" in t ? { kind: "face", body: t.profile.bodyId, id: t.profile.faceId }
          : t && t !== "bad" && "path" in t.spine ? { kind: "body", body: t.spine.path, id: 0 } : null;
        this.viewport.setHighlight(picked, item);
        this.viewport.setGuides(this.doc.guides, pickedGuide, t && t !== "bad" && "spine" in t && "guide" in t.spine ? t.spine.guide : -1);
        this.viewport.canvas.style.cursor = t === "bad" ? "not-allowed" : t ? "pointer" : "crosshair";
      },
    };
    this.startOp(spec);
    // Show what is picked: the profile face, the path, the guide.
    this.viewport.setHighlight(picked, null);
    this.viewport.setGuides(this.doc.guides, pickedGuide, -1);
  }

  /**
   * Loft: a solid through two or more closed outlines — paths, flat face objects or a solid's flat faces, selected
   * (Shift+click to add) — e.g. a circle to a slot above it; lined up first so it isn't twisted (see loftOutlines), in
   * order along the way from the first to the last; Smooth (3 or more): one surface through them all. Apply: a new solid "Loft N", the outlines left as they are; one undo step.
   */
  private opLoft(): void {
    type Outline = Wire | Shape["faces"][number];
    const picked: Outline[] = [];
    const nativeOf = new Map<Outline, ms.Outline>();
    const seen = new Set<number>();
    for (const s of this.selection) {
      const b = this.doc.get(s.body);
      if (!b) continue;
      if (b.kind === "path" || b.kind === "face") {
        if (seen.has(b.id)) continue;
        seen.add(b.id);
        const o = b.kind === "path" ? (b.shape as Wire) : (b.shape as Shape).faces[0];
        if (b.kind === "face" && mn.goesNative(b.shape)) nativeOf.set(o, { shape: b.shape, faceId: (o as Shape["faces"][number]).hashCode });
        picked.push(o);
      } else if (s.kind === "face" && isBrep(b)) {
        const f = findFace(b.shape, s.id);
        if (f?.geomType === "PLANE") {
          if (mn.goesNative(b.shape)) nativeOf.set(f, { shape: b.shape, faceId: s.id });
          picked.push(f);
        }
      }
    }
    // (kernel=native: the faces' boxes and edge types asked for first — mainNativeSweep outlineFacts; wires read here)
    const natives = picked.filter((o) => nativeOf.has(o) && !this.outlineFacts.has(o));
    if (natives.length && picked.length >= 2) {
      const sel = this.selection;
      void ms.outlineFacts(natives.map((o) => nativeOf.get(o)!)).then((fs) => {
        fs.forEach((f, i) => this.outlineFacts.set(natives[i], f));
        if (this.selection === sel) this.opLoft();
      }, (e) => this.fail(e));
      return;
    }
    // (native paths: whether each is closed — their ends — from the doc kernel first; their boxes / edge types are their facts')
    if (picked.length >= 2) {
      const sel = this.selection;
      if (mp.factsFirst(picked, () => this.selection === sel && this.opLoft(), (e) => this.fail(e))) return;
    }
    const box = (o: Outline): [V3, V3] => this.outlineFacts.get(o)?.box ?? (o.boundingBox.bounds as [V3, V3]);
    const types = (o: Outline): string[] => this.outlineFacts.get(o)?.types ?? o.edges.map((e) => e.geomType);
    if (picked.length < 2) return this.toast("Loft: select two or more closed outlines — paths or flat faces (Shift+click to add), e.g. a circle and a slot above it — or two or more open paths for a face", "error");
    // (open paths — curves, not outlines: a face through them, not a solid)
    const isOpen = (o: Outline) => isWire(o as Geom) && !(o as Wire).isClosed;
    const openCount = picked.filter(isOpen).length;
    if (openCount && openCount < picked.length) return this.toast("Loft: all open paths (they make a face) or all closed outlines (a solid) — not both", "error");
    // In order: as clicked, or sorted along the way from the first picked to the farthest — whichever runs the shorter
    // way through their middles (a bend picked in turn: as clicked; a stack in a box selection: sorted)
    const mid = (o: Outline) => { const [lo, hi] = box(o); return new THREE.Vector3(lo[0] + hi[0], lo[1] + hi[1], lo[2] + hi[2]).multiplyScalar(0.5); };
    const c0 = mid(picked[0]), far = picked.map(mid).reduce((a, c) => (c.distanceTo(c0) > a.distanceTo(c0) ? c : a), c0);
    const along = far.clone().sub(c0).normalize();
    const sorted = picked.map((o) => ({ o, k: mid(o).dot(along) })).sort((a, b) => a.k - b.k).map(({ o }) => o);
    const runLength = (os: Outline[]) => os.slice(1).reduce((n, o, i) => n + mid(o).distanceTo(mid(os[i])), 0);
    const outlines = runLength(picked) < runLength(sorted) - 1e-6 ? picked : sorted;
    // Smooth: offered with 3 or more outlines; ticked at first when they're all curves (circles, ovals — an arm's
    // sections), or all the same make-up with curves in it (cross-sections of one shape: Fit to paths belts — straight,
    // 14 of them drew 13 lines round the loft); not for different ones (a circle under a slot: a pipe adapter stays
    // straight between them) or a stack of all-straight outlines (squares)
    const makeup = (o: Outline) => [...types(o)].sort().join();
    const many = outlines.length >= 3, curvy = outlines.every((o) => types(o).every((t) => t !== "LINE")) ||
      (outlines.every((o) => makeup(o) === makeup(outlines[0])) && types(outlines[0]).some((t) => t !== "LINE"));
    if (openCount) return this.opLoftFace(outlines as Wire[]);
    const outcome = (solid: Solid): OpOutcome => ({
      ghost: new Map([[-1, solid]]),
      commit: () => {
        const nb = this.doc.makeBody(solid, "Loft");
        this.doc.commit([...this.doc.bodies, nb], "Loft");
        return { select: [nb.id], solidMode: true };
      },
    });
    this.startOp({
      title: "Loft",
      label: "Loft",
      note: `${outlines.length} outlines`,
      // (0: a solid; more: a pipe — that thick inward, the outside where the outlines are, open at both ends)
      // Smooth (3 or more outlines — with two it's the same): one surface through them all, no line or crease at each
      // outline (an upper arm through 12 circles: 11 straight bands, 10 rings drawn); off: straight between each two
      fields: [
        { key: "wall", label: "Wall thickness (mm, 0 = solid)", value: this.defaults.loftWall, step: 0.5, min: 0 },
        ...(many ? [{ key: "smooth", label: "Smooth (one surface through all the outlines)", value: curvy ? 1 : 0, type: "checkbox" as const }] : []),
        // (two outlines: the sides curved out (+) or in (−) between them instead of straight — 0 straight)
        ...(many ? [] : [{ key: "bulge", label: "Bulge (%, − pinches in)", value: 0, step: 5, min: -50, max: 50 }]),
      ],
      compute: ({ wall, smooth, bulge }) => outcome(loftPipe(outlines, wall, many && !!smooth, many ? 0 : bulge)),
      // (in the background kernel: a loft through detailed outlines can take a while)
      computeAsync: async ({ wall, smooth, bulge }) => {
        // (kernel=native: in the doc kernel — paths read into it, solids' faces by place; its BREP text fetched on Apply)
        if (nativeBodies() && outlines.every((o) => nativeOf.has(o) || isWire(o as Geom))) {
          const made = await ms.lofted(outlines.map((o) => nativeOf.get(o) ?? { shape: o as Wire, faceId: null }), wall, many && !!smooth, many ? 0 : bulge, false);
          return this.nativeOutcome({
            ghost: new Map([[-1, made]]),
            commitAsync: async () => {
              const nb = this.doc.makeBody(await nx.withText(made), "Loft");
              this.doc.commit([...this.doc.bodies, nb], "Loft");
              return { select: [nb.id], solidMode: true };
            },
          });
        }
        return outcome(solidFrom(await this.bgKernel.run({ op: "loft", outlines: outlines.map((o) => this.brepFor(o).brep), wall, smooth: many && !!smooth, bulge: many ? 0 : bulge })));
      },
      remember: ({ wall }) => (this.defaults.loftWall = wall),
    });
  }

  /**
   * Loft through open paths (see loftFace): a face object — the skin from one curve to the next (to Thicken, or cut
   * with). Three or more: Smooth (one surface through all) offered, ticked at first.
   */
  private opLoftFace(paths: Wire[]): void {
    const many = paths.length >= 3;
    this.startOp({
      title: "Loft",
      label: "Loft face",
      note: `${paths.length} paths — a face through them (Thicken makes it a solid)`,
      fields: many ? [{ key: "smooth", label: "Smooth (one surface through all the paths)", value: 1, type: "checkbox" as const }] : [],
      // (kernel=native: in the doc kernel, latest values win — its BREP text fetched on Apply)
      computeAsync: !nativeBodies() ? undefined : async ({ smooth }) => {
        const face = await ms.loftFaced(paths, many && !!smooth, false);
        return this.nativeOutcome({
          ghost: new Map([[-1, face]]),
          commitAsync: async () => {
            const nb = this.doc.makeBody(await nx.withText(face), "Loft face", "face");
            this.doc.commit([...this.doc.bodies, nb], "Loft face");
            return { select: [nb.id] };
          },
        });
      },
      compute: ({ smooth }) => {
        const face = loftFace(paths, many && !!smooth);
        return {
          ghost: new Map([[-1, face]]),
          commit: () => {
            const nb = this.doc.makeBody(face, "Loft face", "face");
            this.doc.commit([...this.doc.bodies, nb], "Loft face");
            return { select: [nb.id] };
          },
        };
      },
    });
  }

  /**
   * Scrape (no key yet — the corner tools, the / list): like a clay loop tool. The selected path is the blade; the panel
   * waits for a click on another path, the route (two paths selected: the first the blade, the second the route) — or on
   * the X / Y / Z axis line: the blade slid straight along that axis right through every solid (see axisRoute). The
   * blade is slid along the route without turning, from where it lies, and each solid it cuts right through is split
   * there — the largest piece kept, the rest taken away. Before Apply each path turns with its own rotate gizmo (about its
   * middle), the cut following — while a gizmo is dragged, a draft: the paths turned and the blade's surface shown, no
   * cut (a big solid's split can take seconds); the exact cut once let go, and always on Apply. Apply: one undo step — the
   * paths stay, turned as shown.
   */
  private opScrape(bladeId?: number, routeId: number | null = null, axis = -1): void {
    if (bladeId === undefined) {
      const paths = [...new Set(this.selection.map((x) => x.body))].filter((id) => this.doc.get(id)?.kind === "path");
      if (!paths.length) return this.toast("Scrape: select the blade first — a path (then click the path to slide it along)", "error");
      bladeId = paths[0];
      routeId = paths[1] ?? null;
    }
    const blade = this.doc.get(bladeId), route = routeId === null ? undefined : this.doc.get(routeId);
    if (!blade || blade.kind !== "path") return;
    const middle = (w: Wire): V3 => { const [lo, hi] = w.boundingBox.bounds; return [0, 1, 2].map((i) => (lo[i] + hi[i]) / 2) as V3; };
    const bladeAt = middle(blade.shape as Wire), routeAt = route ? middle(route.shape as Wire) : null;
    const onAxis = !route && axis >= 0, AXIS = ["X", "Y", "Z"];
    /**
     * The X / Y / Z axis as the route: a line along it from before every solid's box (as drawn) to past it, through the
     * blade's middle, and the move taking the blade back to the line's start — the blade is slid from where it lies, so
     * from there it sweeps right through them all.
     */
    const axisRoute = (solids: { id: number }[]): { from: V3; to: V3; back: V3 } => {
      let lo = Infinity, hi = -Infinity;
      for (const b of solids) {
        const bx = this.viewport.drawnBox(b.id);
        if (bx) [lo, hi] = [Math.min(lo, bx.min.getComponent(axis)), Math.max(hi, bx.max.getComponent(axis))];
      }
      if (!(hi > lo)) [lo, hi] = [bladeAt[axis] - 50, bladeAt[axis] + 50];
      const m = Math.max(5, 0.05 * (hi - lo));
      const at = (x: number) => bladeAt.map((c, i) => (i === axis ? x : c)) as V3;
      return { from: at(lo - m), to: at(hi + m), back: [0, 1, 2].map((i) => (i === axis ? lo - m - bladeAt[axis] : 0)) as V3 };
    };
    /** A path turned by its gizmo (hidden fields: axis x / y / z, degrees). */
    const turned = (w: Wire, at: V3, v: Record<string, number>, k: "b" | "r"): Wire =>
      v[k + "a"] ? rotateShape(w, v[k + "a"], at, [v[k + "x"], v[k + "y"], v[k + "z"]]) : w;
    const todo = "click the path to slide the blade along (the route)";
    const take = (id: number | undefined, k = -1) => {
      if (id === undefined && k >= 0) return this.opScrape(bladeId, null, k);
      const b = id === undefined ? undefined : this.doc.get(id);
      if (!b) return;
      if (b.kind !== "path") return this.toast("Scrape: the route must be a path", "error");
      if (b.id === bladeId) return this.toast("Scrape: that's the blade — click the other path, the route", "error");
      this.opScrape(bladeId, b.id);
    };
    const nothingCut = "Scrape: nothing was cut — Scrape only cuts solids that are already there, and the blade only touches or misses them. Put a solid where the blade slides (e.g. a block for a tail), then Scrape it — or move / turn the blade or route so it slides right through one";
    const turnFields = (k: string): OpField[] => ["x", "y", "z", "a"].map((c) => ({ key: k + c, label: "", value: c === "z" ? 1 : 0, type: "hidden" as const }));
    const spec: OpSpec = {
      title: "Scrape",
      label: "Scrape",
      note: `Blade: ${blade.name}<br>Route: ${route ? route.name : onAxis ? `the ${AXIS[axis]} axis — straight through` : "— click a path or the X / Y / Z axis line"}${route ? `<br><span class="op-help">Turn either with its gizmo — the cut follows</span>` : onAxis ? `<br><span class="op-help">Turn the blade with its gizmo — the cut follows</span>` : ""}`,
      hint: `Scrape: ${route || onAxis ? `drag a gizmo's ring to turn the blade${route ? " or the route" : ""} (Ctrl: free / 5° steps) · click another path or an axis line to change the route · Enter apply · ` : `${todo} · `}Esc cancel`,
      fields: [
        // (the other way round: the biggest piece taken away, the rest kept — scraping a small part off to keep it)
        { key: "big", label: "Remove the bigger part (keep the smaller)", value: 0, type: "checkbox" },
        ...turnFields("b"), ...turnFields("r"), { key: "draft", label: "", value: 0, type: "hidden" },
      ],
      // (kernel=native: in the doc kernel — the draft's surface, the cut (calls_main.rs scrapeCut); latest values win)
      computeAsync: !nativeBodies() ? undefined : async (v) => {
        if (!route && !onAxis) throw new OpWaiting(todo);
        // (the paths turned in the doc kernel too: native paths)
        const turnedN = async (w: Wire, at: V3, k: "b" | "r"): Promise<Wire> =>
          !v[k + "a"] ? w : mn.goesNative(w) ? ((await mn.transformed(w as unknown as Shape, [{ type: "rotate", angleDeg: v[k + "a"], center: at, axis: [v[k + "x"], v[k + "y"], v[k + "z"]] }])) as unknown as Wire) : turned(w, at, v, k);
        const solids = this.doc.bodies.filter((b): b is ShapeBody => b.kind === "solid" && isBrep(b) && !b.locked && !this.hidden.has(b.id));
        const bw = await turnedN(blade.shape as Wire, bladeAt, "b");
        // (an axis: a line along it, the blade moved back to its start — natively when it's a native path)
        let rw: Wire, sw = bw;
        if (route) rw = await turnedN(route.shape as Wire, routeAt!, "r");
        else {
          const r = axisRoute(solids);
          rw = mn.goesNative(bw) ? await mp.lineWireNative(r.from, r.to) : lineWire(r.from, r.to);
          sw = mn.goesNative(bw) ? ((await mn.transformed(bw as unknown as Shape, [{ type: "translate", vector: r.back }])) as unknown as Wire) : translateShape(bw, r.back);
        }
        if (v.draft) {
          const ghost = new Map<number, Shape>([[-1, await ms.scrapeSurfaced(sw, rw)]]);
          if (v.ba) ghost.set(blade.id, bw as unknown as Shape);
          if (v.ra && route) ghost.set(route.id, rw as unknown as Shape);
          return this.nativeOutcome({ ghost, commitAsync: async () => (await spec.computeAsync!({ ...v, draft: 0 })).commitAsync!() });
        }
        const got = await ms.scraped(sw, rw, solids.map((b) => b.shape as Shape), !!v.big, false);
        if (!got.cuts.length) throw new Error(nothingCut);
        const shapes = new Map<number, Geom>(got.cuts.map((c) => [solids[c.i].id, c.first]));
        if (v.ba) shapes.set(blade.id, bw);
        if (v.ra && route) shapes.set(route.id, rw);
        const more = got.cuts.flatMap((c) => c.more.map((p) => ({ id: solids[c.i].id, p })));
        const cutIds = got.cuts.map((c) => solids[c.i].id);
        let k = -2;
        return this.nativeOutcome({
          ghost: new Map<number, Shape>([...[...shapes].filter((e): e is [number, Shape] => !isMesh(e[1])), ...more.map(({ p }) => [k--, p] as [number, Shape])]),
          ...(got.carried ? { warn: { text: "The ends were carried on straight a little to cut right through" } } : {}),
          commitAsync: async () => {
            const before = this.doc.version;
            const kept = new Map<number, Geom>(await Promise.all([...shapes].map(async ([id, g]) => [id, isWire(g) ? g : await nx.withText(g as Shape)] as [number, Geom])));
            const keptMore = await Promise.all(more.map(async ({ id, p }) => ({ id, p: await nx.withText(p) })));
            if (this.doc.version !== before) return null;
            if (!keptMore.length) {
              this.doc.replaceShapes(kept, "Scrape");
              return { select: cutIds, solidMode: true };
            }
            const made = keptMore.map(({ id, p }) => inGroupOf(this.doc.makeBody(p, "Solid"), this.doc.get(id)!));
            this.doc.commit([...this.doc.bodies.map((b) => (kept.has(b.id) ? withShape(b, kept.get(b.id)!) : b)), ...made], "Scrape");
            return { select: [...cutIds, ...made.map((b) => b.id)], solidMode: true };
          },
        });
      },
      compute: (v) => {
        if (!route && !onAxis) throw new OpWaiting(todo);
        const solids = this.doc.bodies.filter((b): b is ShapeBody => b.kind === "solid" && isBrep(b) && !b.locked && !this.hidden.has(b.id));
        const bw = turned(blade.shape as Wire, bladeAt, v, "b");
        const ar = route ? null : axisRoute(solids);
        const rw = route ? turned(route.shape as Wire, routeAt!, v, "r") : lineWire(ar!.from, ar!.to), sw = ar ? translateShape(bw, ar.back) : bw;
        const surface = scrapeSurface(sw, rw);
        if (v.draft) {
          // (a gizmo being dragged: the turned paths and the blade's surface — the cut once it's let go; Apply: exact)
          const ghost = new Map<number, Shape>([[-1, surface]]);
          if (v.ba) ghost.set(blade.id, bw as unknown as Shape);
          if (v.ra && route) ghost.set(route.id, rw as unknown as Shape);
          return { ghost, commit: () => spec.compute({ ...v, draft: 0 }).commit() };
        }
        /** Each solid cut: the piece it becomes — the biggest, or (Remove the bigger part) the next — and any others kept, as new solids. */
        const extra = new Map<number, Solid[]>();
        const cutBy = (sf: Shape) => {
          const m = new Map<number, Geom>();
          extra.clear();
          for (const b of solids) {
            const pieces = scrapeSplit(b.shape as Solid, sf);
            if (pieces.length < 2) continue;
            const [first, ...more] = v.big ? pieces.slice(1) : pieces;
            m.set(b.id, first);
            if (v.big && more.length) extra.set(b.id, more);
          }
          return m;
        };
        let cut = cutBy(surface), carried = false;
        if (!cut.size && solids.length) {
          // Not right through: once more with the route's and the blade's ends carried on straight — 5 mm, or 5 % of the
          // biggest solid's size (~/test13: the route drawn to the box's back, the blade 0.55 mm short of it)
          const d = Math.max(5, 0.05 * Math.max(...solids.map((b) => { const [lo, hi] = b.shape.boundingBox.bounds; return Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]); })));
          cut = cutBy(scrapeSurface(extendStraight(sw, d), extendStraight(rw, d)));
          carried = cut.size > 0;
        }
        // (~/test26: the dome's own outline slid off its flat side — it only touched the dome, no solid there to cut)
        if (!cut.size) throw new Error(nothingCut);
        const shapes = new Map<number, Geom>(cut);
        if (v.ba) shapes.set(blade.id, bw);
        if (v.ra && route) shapes.set(route.id, rw);
        const more = [...extra].flatMap(([id, ps]) => ps.map((p) => ({ id, p })));
        let k = -2;
        return {
          ghost: new Map<number, Shape>([...[...shapes].filter((e): e is [number, Shape] => !isMesh(e[1])), ...more.map(({ p }) => [k--, p] as [number, Shape])]),
          ...(carried ? { warn: { text: "The ends were carried on straight a little to cut right through" } } : {}),
          commit: () => {
            if (!more.length) {
              this.doc.replaceShapes(shapes, "Scrape");
              return { select: [...cut.keys()], solidMode: true };
            }
            // (the smaller pieces, more than one: the next biggest the solid, the others new solids in its group)
            const made = more.map(({ id, p }) => inGroupOf(this.doc.makeBody(p, "Solid"), this.doc.get(id)!));
            this.doc.commit([...this.doc.bodies.map((b) => (shapes.has(b.id) ? withShape(b, shapes.get(b.id)!) : b)), ...made], "Scrape");
            return { select: [...cut.keys(), ...made.map((b) => b.id)], solidMode: true };
          },
        };
      },
      // (a path under the cursor, else the X / Y / Z axis line)
      pick: (e) => {
        const id = this.viewport.pick(e.clientX, e.clientY, "face")?.body;
        take(id, id === undefined ? this.viewport.axisUnder(e.clientX, e.clientY) : -1);
      },
      pickBody: (id) => take(id),
      hover: (e) => {
        const hit = this.viewport.pick(e.clientX, e.clientY, "face"), b = hit && this.doc.get(hit.body);
        const ok = b?.kind === "path" && b.id !== bladeId, k = b ? -1 : this.viewport.axisUnder(e.clientX, e.clientY);
        this.viewport.setHighlight(picked, ok ? { kind: "body", body: b!.id, id: 0 } : null);
        // (labelled at the point of that axis line nearest the cursor, as Revolve's)
        let at: THREE.Vector3 | undefined;
        if (k >= 0) {
          const ray = this.viewport.ray(e.clientX, e.clientY), dir = new THREE.Vector3().setComponent(k, 1);
          const bb = ray.direction.dot(dir), d = ray.direction.dot(ray.origin), f = dir.dot(ray.origin);
          at = dir.multiplyScalar((f - bb * d) / (1 - bb * bb));
        }
        this.hud(at ? `Route: the ${AXIS[k]} axis` : null, at);
        this.viewport.canvas.style.cursor = ok || k >= 0 ? "pointer" : b ? "not-allowed" : "crosshair";
      },
    };
    const picked: SelItem[] = [{ kind: "body", body: blade.id, id: 0 }, ...(route ? [{ kind: "body" as const, body: route.id, id: 0 }] : [])];
    this.startOp(spec);
    this.viewport.setHighlight(picked, null);
    if (!route && !onAxis) return;
    // A rotate gizmo on each path: its turn into the hidden fields, the preview following
    const op = this.op;
    const onTurn = (k: "b" | "r") => (axis: V3, deg: number) => {
      if (this.op !== op || !op) return;
      for (const [c, x] of [["x", axis[0]], ["y", axis[1]], ["z", axis[2]], ["a", deg]] as const) {
        const input = op.inputs.find((i) => i.dataset.key === k + c);
        if (input) input.value = String(+x.toFixed(9));
      }
      this.hud(`${k === "b" ? "Blade" : "Route"} turned ${fmt(deg)}°`, new THREE.Vector3(...(k === "b" ? bladeAt : routeAt!)));
      if (op.inputs.find((i) => i.dataset.key === "draft")?.value === "1") this.previewOp(); // (the draft: quick, at once)
      else this.scheduleOpPreview();
    };
    const onDrag = (dragging: boolean) => {
      const input = this.op === op && op ? op.inputs.find((i) => i.dataset.key === "draft") : undefined;
      if (!input) return;
      input.value = dragging ? "1" : "0";
      if (!dragging) this.previewOp(); // (let go: the exact cut at once)
    };
    this.viewport.setTurnGizmos([{ at: bladeAt, onTurn: onTurn("b"), onDrag }, ...(route ? [{ at: routeAt!, onTurn: onTurn("r"), onDrag }] : [])]);
  }

  /**
   * Thicken (from the / list — no button, no key): the selected faces — face objects, or a solid's faces (Face mode: a
   * loft's curved side) — each made a solid that thick, square to the surface: out (the way the face points), in, or
   * half each side; faces sharing edges one solid, their slabs meeting exactly (see thickenFaces). An armour plate: Fit to paths, Loft, Cut, its outer face thickened. The faces stay as they were.
   */
  private opThicken(): void {
    const faces: Shape["faces"][number][] = [];
    // (kernel=native: the same faces for the doc kernel — face bodies as they are, a solid's face by id)
    const picks: nf.FacePick[] = [];
    const seen = new Set<string>();
    for (const s of this.selection) {
      const b = this.doc.get(s.body);
      if (!b || !isBrep(b)) continue;
      if (b.kind === "face") {
        if (!seen.has(`${b.id}`)) faces.push(...(b.shape as Shape).faces), picks.push({ body: b.shape as Shape });
        seen.add(`${b.id}`);
      } else if (s.kind === "face" && !seen.has(`${b.id}:${s.id}`)) {
        seen.add(`${b.id}:${s.id}`);
        const f = findFace(b.shape as Shape, s.id);
        if (f) faces.push(f), picks.push({ shape: b.shape as Shape, faceId: s.id });
      }
    }
    const native = nativeBodies() && picks.every((p) => mn.goesNative("body" in p ? p.body : p.shape));
    /** Thicken's solids put in as bodies (one undo step), selected. */
    const put = (solids: Shape[]) => {
      const made = solids.map((x) => this.doc.makeBody(x, "Thicken"));
      this.doc.commit([...this.doc.bodies, ...made], "Thicken");
      return { select: made.map((b) => b.id), solidMode: true };
    };
    if (!faces.length) return this.toast("Thicken: select a face — a face object, or a solid's face in Face mode (2), e.g. a loft's curved side", "error");
    const SIDES = ["Out (the way the face points)", "In", "Both sides (half each)"];
    const spec: OpSpec = {
      title: "Thicken",
      label: "Thicken",
      note: `${faces.length} face${faces.length > 1 ? "s" : ""}`,
      fields: [
        { key: "t", label: "Thickness (mm)", value: this.defaults.thicken, step: 0.5, min: 0 },
        { key: "side", label: "Side", type: "select", options: SIDES, value: this.defaults.thickenSide },
      ],
      compute: ({ t, side }) => {
        const solids = thickenFaces(faces, t, side as 0 | 1 | 2);
        return { ghost: new Map(solids.map((x, i) => [-(i + 1), x])), commit: () => put(solids) };
      },
      ...(native
        ? {
            computeAsync: async ({ t, side }: Record<string, number>): Promise<OpOutcome> => {
              const solids = await nf.thickened(picks, t, side, false), before = this.doc.bodies;
              return this.nativeOutcome({
                ghost: new Map(solids.map((x, i) => [-(i + 1), x])),
                commitAsync: async () => {
                  const kept = await Promise.all(solids.map((x) => nx.withText(x)));
                  return this.doc.bodies === before ? put(kept) : null;
                },
              });
            },
          }
        : {}),
      remember: ({ t, side }) => Object.assign(this.defaults, { thicken: t, thickenSide: side }),
    };
    this.startOp(native ? this.nativeSpec(spec) : spec);
  }

  /**
   * Hull (from the / list — no button, no key): two spheres wrapped in one skin pulled tight round both — an ice-cream
   * cone, a pill. A heart: a big sphere and a tiny one at the tip (as round as that), Hull, Mirror, Union, Scale Y.
   * The spheres go (Keep: they stay).
   */
  private opHull(given?: ({ center: V3; r: number } | null)[]): void {
    const ids = this.selectedBodyIds();
    // (kernel=native: the spheres asked of the doc kernel first — then here again with them)
    const native = nativeBodies() && ids.length === 2 && ids.every((id) => mn.goesNative(this.doc.get(id)?.shape));
    if (native && !given) {
      const sel = this.selection;
      return void Promise.all(ids.map((id) => nf.sphereOfAsync(this.doc.get(id)!.shape as Shape))).then((sp) => this.selection === sel && this.opHull(sp), (e) => this.fail(e));
    }
    const spheres = given ?? ids.map((id) => sphereOf(this.doc.get(id)!.shape));
    if (ids.length !== 2 || spheres.some((s) => !s)) {
      return this.toast("Hull: select two spheres (a tiny one makes a point — an ice-cream cone; two the same: a pill)", "error");
    }
    const [a, b] = spheres as { center: V3; r: number }[];
    const put = (solid: Shape, keep: number) => {
      const made = this.doc.makeBody(solid, "Hull");
      this.doc.commit([...this.doc.bodies.filter((x) => keep || !ids.includes(x.id)), made], "Hull");
      return { select: [made.id], solidMode: true };
    };
    const spec: OpSpec = {
      title: "Hull",
      label: "Hull",
      note: `<span class="op-help">The two spheres wrapped in one skin, a cone touching both. A heart: a big sphere and a tiny one at the tip → Hull → Mirror → Union → Scale Y 60 %</span>`,
      fields: [{ key: "keep", label: "Keep the spheres", value: 0, type: "checkbox" }],
      compute: ({ keep }) => {
        const solid = hullSpheres(a, b);
        return { ghost: new Map([[-1, solid]]), commit: () => put(solid, keep) };
      },
      ...(native
        ? {
            computeAsync: async ({ keep }: Record<string, number>): Promise<OpOutcome> => {
              const solid = await nf.hulled(a, b, false), before = this.doc.bodies;
              return this.nativeOutcome({
                ghost: new Map([[-1, solid]]),
                commitAsync: async () => {
                  const kept = await nx.withText(solid);
                  return this.doc.bodies === before ? put(kept, keep) : null;
                },
              });
            },
          }
        : {}),
    };
    this.startOp(native ? this.nativeSpec(spec) : spec);
  }

  /** Scale the selected objects about the bottom centre of their bounding box (they stay on the ground). */
  private opScale(boxes?: Map<number, [V3, V3]>): void {
    if (this.needLoops(() => this.opScale(boxes))) return; // (kernel=native: rims / holes of the selected edges first)
    const rims = this.selectedRims();
    if (rims) return this.opResizeRounds(rims);
    const holes = this.selectedHoles();
    if (holes) return this.opResizeHoles(holes);
    const ids = this.selectedBodyIds();
    if (!ids.length) {
      this.toast("Scale: select one or more objects first", "error");
      return;
    }
    // (native bodies: their boxes from the doc kernel first — a native path's ends too: its end grips)
    const native = ids.some((id) => mn.goesNative(this.doc.get(id)?.shape));
    if (native && ids.length === 1 && mp.factsFirst([this.doc.get(ids[0])!.shape], () => this.opScale(boxes), (e) => this.fail(e))) return;
    if (native && !boxes) {
      const version = this.doc.version;
      void Promise.all(ids.map(async (id) => {
        const g = this.doc.get(id)!.shape;
        return [id, mn.goesNative(g) ? await mn.boundsAsync(g) : (g.boundingBox.bounds as [V3, V3])] as const;
      })).then((bs) => this.doc.version === version && this.opScale(new Map(bs)), (e) => this.fail(e));
      return;
    }
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const id of ids) {
      const [a, b] = boxes?.get(id) ?? this.doc.get(id)!.shape.boundingBox.bounds;
      for (let i = 0; i < 3; i++) {
        lo[i] = Math.min(lo[i], a[i]);
        hi[i] = Math.max(hi[i], b[i]);
      }
    }
    const size = [0, 1, 2].map((i) => hi[i] - lo[i]);
    // (the ones with curved faces: scaled not evenly, they're stretched — slow; see commitAsync below)
    const curved = ids.filter((id) => { const b = this.doc.get(id)!; return isBrep(b) && !mn.polyhedral(b.shape as Shape); });
    // Text (its letters, flat or pushed) keeps its shape: only the ring, scaling evenly
    const text = ids.every((id) => !!this.doc.get(id)!.text);
    // One open path: an orange grip on each end — dragged, that end lengthened (Shift: both ends alike), after the scale
    const one = ids.length === 1 ? this.doc.get(ids[0])! : null;
    const lone = one && one.kind === "path" ? (mp.extendEndsNow(one.shape as Wire) ?? null) : null;
    /** How far each end is lengthened (Shift-dragged: both as the end grabbed, ek). */
    const ext = (v: Record<string, number>): [number, number] => (v.eboth ? [v[v.ek ? "e1" : "e0"], v[v.ek ? "e1" : "e0"]] : [v.e0 || 0, v.e1 || 0]);
    // Typed values and the gizmo: about the bottom centre (the base stays put); "From the centre": about the middle. Fixed point per axis: px / py / pz, -1 low side · 0 middle · 1 high side.
    const centre: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const side = (i: number, g: number) => (g < 0 ? lo[i] : g > 0 ? hi[i] : centre[i]);
    // A grip grabbed after scaling (another grip, or typed): the box stays where it is — its opposite side the new fixed
    // point, plus a shift (tx / ty / tz) so that side is where it's shown now (it jumped: the scale so far redone about it)
    const pk = ["px", "py", "pz"] as const, tk = ["tx", "ty", "tz"] as const;
    const factors = (v: Record<string, number>): V3 => [v.s * (v.x ?? 100) / 1e4, v.s * (v.y ?? 100) / 1e4, v.s * (v.z ?? 100) / 1e4];
    // (the Scale field given as more / less mm — "+5mm", "-2mm": about the middle, which stays put; a plain
    // size or % keeps the bottom centre put, as before)
    const sizeByMm = () => /^[+-]\d*\.?\d+(mm|in|")$/.test((this.op?.inputs.find((i) => i.dataset.key === "s")?.value ?? "").trim().toLowerCase().replace(/\s+/g, ""));
    const pivotOf = (v: Record<string, number>): V3 => (v.center || sizeByMm() ? centre : [0, 1, 2].map((i) => side(i, v[pk[i]])) as V3);
    const shiftOf = (v: Record<string, number>): V3 => [0, 1, 2].map((i) => v[tk[i]] ?? 0) as V3;
    /** Where box point `p` goes for these values. */
    const moved = (v: Record<string, number>, p: V3): V3 => {
      const f = factors(v), o = pivotOf(v), t = shiftOf(v);
      return [0, 1, 2].map((i) => o[i] + t[i] + f[i] * (p[i] - o[i])) as V3;
    };
    const flat = [0, 1, 2].map((i) => size[i] < 1e-9);
    const live = [0, 1, 2].filter((i) => !flat[i]);
    const drags: OpDrag[] = [];
    const axisColor = ["#e5484d", "#30a46c", "#3e8bff"];
    const keyOf = ["x", "y", "z"];
    // The gizmo, as the move one: an arm along each axis with a small square head — dragged out / in, that axis scaled
    // by how much further / nearer the head is — and a bigger ring at the middle scaling evenly in 3D. At the box's
    // middle — scaled about it (its middle stays put, as the move gizmo's: "From the centre" ticked on grabbing); typed
    // values keep the base put unless that's ticked. Shift: fine, as the rotate gizmo.
    const mid = (v: Record<string, number>) => moved(v, centre);
    // (grabbed: about the middle — where the gizmo is, as the move gizmo's; the shift keeps the box where it's shown now,
    // scaled so far about its base: else it jumped. A sphere scaled from its base grew up out of the wheel it sat in)
    const aboutMiddle = (v: Record<string, number>): Record<string, number> => {
      const now = moved(v, centre);
      return { center: 1, tx: +(now[0] - centre[0]).toFixed(9), ty: +(now[1] - centre[1]).toFixed(9), tz: +(now[2] - centre[2]).toFixed(9) };
    };
    if (!text)
      for (const i of live) {
        const dir: V3 = [0, 0, 0];
        dir[i] = 1;
        drags.push({ origin: centre, dir, key: keyOf[i], look: "square", gizmo: true, color: axisColor[i], at: mid, sets: aboutMiddle, units: "%", title: `Drag to scale along ${keyOf[i].toUpperCase()} — out: longer, in: shorter (Shift: fine)` });
      }
    // (two axes at once: a small square between their arms, coloured as the move gizmo's — XY blue, YZ red, XZ green)
    if (!text)
      for (const [i, j, n] of [[0, 1, 2], [1, 2, 0], [0, 2, 1]]) {
        if (flat[i] || flat[j]) continue;
        const dir: V3 = [0, 0, 0];
        dir[i] = dir[j] = Math.SQRT1_2;
        const ab = `${keyOf[i]} + ${keyOf[j]}`.toUpperCase();
        const ai: V3 = [0, 0, 0], aj: V3 = [0, 0, 0];
        ai[i] = 1;
        aj[j] = 1;
        drags.push({ origin: centre, dir, plane: [ai, aj], key: keyOf[i], also: [keyOf[j]], look: "plane", gizmo: true, color: axisColor[n], at: mid, sets: aboutMiddle, units: "%", title: `Drag to scale along ${ab} together (Shift: fine)` });
      }
    drags.push({ origin: centre, dir: [1, 0, 0], key: "s", look: "ring", gizmo: true, color: "#ffd84a", at: mid, sets: aboutMiddle, units: "%", title: "Drag to scale evenly in 3D — out: bigger, in: smaller (Shift: fine)" });
    lone?.forEach((end, k) => drags.push({
      origin: end.point, dir: end.out, key: k ? "e1" : "e0", look: "grip", color: "#ff9f40",
      sets: () => ({ ek: k }),
      // (on the scaled path's end, out by its length — the way it heads, scaled)
      at: (v) => {
        const f = factors(v), d = end.out.map((x, i) => x * f[i]), l = Math.hypot(...d) || 1, p = moved(v, end.point), e = ext(v)[k];
        return p.map((x, i) => x + (d[i] / l) * e) as V3;
      },
      title: "Drag to lengthen this end of the path (Shift: both ends alike)",
      shift: { key: "eboth", origin: end.point, dir: end.out, unit: 1 },
    }));
    const outline = (v: Record<string, number>): [V3, V3][] => {
      const segs: [V3, V3][] = [];
      for (const i of [0, 1, 2]) {
        const j = (i + 1) % 3, k = (i + 2) % 3;
        for (const a of [lo[j], hi[j]]) for (const b of [lo[k], hi[k]]) {
          const p: V3 = [0, 0, 0], q: V3 = [0, 0, 0];
          p[i] = lo[i]; q[i] = hi[i]; p[j] = q[j] = a; p[k] = q[k] = b;
          segs.push([moved(v, p), moved(v, q)]);
        }
      }
      return segs;
    };
    this.startOp({
      title: "Scale",
      label: "Scale",
      ...(text ? { note: `<span class="op-help">Text scales evenly — the letters keep their shape</span>` } : {}),
      fields: [
        // (a typed size: "+10mm" / "60mm"... — X / Y / Z along that axis, Scale on the longest side)
        { key: "s", label: "Scale (% or ±mm)", value: 100, step: 5, min: 0, mm: Math.max(...size) },
        ...(text ? [] : [
          { key: "x", label: "X (% or ±mm)", value: 100, step: 5, min: 0, mm: size[0] },
          { key: "y", label: "Y (% or ±mm)", value: 100, step: 5, min: 0, mm: size[1] },
          { key: "z", label: "Z (% or ±mm)", value: 100, step: 5, min: 0, mm: size[2] },
        ]),
        { key: "center", label: "From the centre", value: 0, type: "checkbox" },
        ...(lone ? [
          { key: "e0", label: "Extend start (mm)", value: 0, step: 1 },
          { key: "e1", label: "Extend end (mm)", value: 0, step: 1 },
          { key: "eboth", label: "Both ends alike (Shift while dragging an end)", value: 0, type: "checkbox" as const },
          { key: "ek", label: "", value: 1, type: "hidden" as const },
        ] : []),
        { key: "px", label: "", value: 0, type: "hidden" },
        { key: "py", label: "", value: 0, type: "hidden" },
        { key: "pz", label: "", value: -1, type: "hidden" },
        ...tk.map((key) => ({ key, label: "", value: 0, type: "hidden" as const })),
      ],
      compute: (v) => {
        const pivot = pivotOf(v), f = factors(v), shift = shiftOf(v), shifted = shift.some((k) => Math.abs(k) > 1e-9);
        const scaled = (s: Geom): Geom => {
          const r = scaleShape(s, f, pivot);
          return shifted ? translateShape(r, shift) : r;
        };
        const uneven = Math.abs(f[0] - f[1]) > 1e-9 || Math.abs(f[1] - f[2]) > 1e-9;
        if (f.some((k) => !(k > 1e-6))) throw new Error("Scale must be greater than 0");
        // Preview: the current meshes stretched on the GPU (instant); the exact solids are built on Apply.
        const matrix = new THREE.Matrix4()
          .makeTranslation(pivot[0] + shift[0], pivot[1] + shift[1], pivot[2] + shift[2])
          .multiply(new THREE.Matrix4().makeScale(...f))
          .multiply(new THREE.Matrix4().makeTranslation(-pivot[0], -pivot[1], -pivot[2]));
        this.setDimMove(new Map(ids.map((id) => [id, { matrix }])));
        const [e0, e1] = ext(v);
        if (lone && (e0 || e1)) {
          if (native) throw new Error("native kernel: computeAsync");
          // A path end lengthened: the real path previewed (quick), after the scale
          const id = ids[0], made = extendPath(scaled(this.doc.get(id)!.shape) as Wire, e0, e1);
          return { ghost: new Map([[id, made as unknown as Shape]]), commit: () => this.replaceOutcome(new Map([[id, made]]), f.every((k) => Math.abs(k - 1) < 1e-9) && !shifted ? "Extend path" : "Scale").commit() };
        }
        return {
          ghost: new Map(),
          xform: { ids, matrix },
          commit: () => this.replaceOutcome(new Map(ids.map((id) => [id, scaled(this.doc.get(id)!.shape)])), "Scale").commit(),
          // Not evenly with curved faces (stretched one by one — 21 solids on Z alone froze the window): in the background
          // kernel behind the busy dialog (Stop / Esc: nothing changes); paths, meshes and flat-sided ones right here
          // (native bodies: scaled in the doc kernel — mainNativeOps; the rest here)
          commitAsync: native ? async () => {
            const before = ids.map((id) => this.doc.get(id));
            const made = new Map<number, Geom>();
            await Promise.all(ids.map(async (id) => {
              const g = this.doc.get(id)!.shape;
              if (!mn.goesNative(g)) return void made.set(id, scaled(g));
              const r = await mn.scaled(g, f, pivot);
              made.set(id, shifted ? await mn.transformed(r, [{ type: "translate", vector: shift }]) : r);
            }));
            if (ids.some((id, k) => this.doc.get(id) !== before[k])) return null;
            this.doc.replaceShapes(new Map(ids.map((id) => [id, made.get(id)!])), "Scale");
            return { select: ids };
          } : !uneven || !curved.length ? undefined : async () => {
            const before = ids.map((id) => this.doc.get(id));
            const shapes = curved.map((id) => this.doc.get(id)!.shape as Shape);
            const done = await this.bgKernel.run({ op: "scale", breps: shapes.map((s) => this.brepFor(s).brep), f, pivot, shift });
            if (done.op !== "scale" || ids.some((id, k) => this.doc.get(id) !== before[k])) return null;
            const made = new Map<number, Geom>(curved.map((id, k) => [id, solidFrom(done.shapes[k])]));
            for (const id of ids) if (!made.has(id)) made.set(id, scaled(this.doc.get(id)!.shape));
            this.doc.replaceShapes(new Map(ids.map((id) => [id, made.get(id)!])), "Scale");
            return { select: ids };
          },
        };
      },
      // (kernel=native, one path with its end grips: an end lengthened in the doc kernel — the scaled path's, extendPath;
      // the rest as compute's)
      computeAsync: native && lone ? async (v) => {
        const [e0, e1] = ext(v);
        if (!(e0 || e1)) return this.op!.spec.compute(v);
        const pivot = pivotOf(v), f = factors(v), shift = shiftOf(v), shifted = shift.some((k) => Math.abs(k) > 1e-9);
        if (f.some((k) => !(k > 1e-6))) throw new Error("Scale must be greater than 0");
        const id = ids[0], g = this.doc.get(id)!.shape as Shape, same = f.every((k) => Math.abs(k - 1) < 1e-9);
        let w = same ? g : await mn.scaled(g, f, pivot);
        if (shifted) w = await mn.transformed(w, [{ type: "translate", vector: shift }]);
        const made = await mp.extended(w as unknown as Wire, e0, e1);
        return this.nativeOutcome({
          ghost: new Map([[id, made as unknown as Shape]]),
          commitAsync: async () => {
            if (this.doc.get(id)?.shape !== g) return null;
            this.doc.replaceShapes(new Map([[id, made]]), same && !shifted ? "Extend path" : "Scale");
            return { select: [id] };
          },
        });
      } : undefined,
      drag: drags.length ? drags : undefined,
      outline,
      then: ["xf.move", "xf.moveFrom", "xf.scale", "xf.rotate"],
      hint: "Scale: drag the gizmo (a square on an arm: along that axis · a square between two arms: those two · the yellow ring: evenly in 3D; about its middle — typed values keep the base put unless From the centre · Shift: fine · Ctrl: 5 % steps) or type % or ±mm · Enter apply · G / Shift+G / S / R: apply, then move / move from point / scale / rotate · Esc cancel",
    });
  }

  /**
   * The selection is only rims of round holes / pins (Edge mode: circle edges of a solid's round
   * walls): one per hole (its top and bottom rims, or both halves of a split one, count once). Else null.
   */
  private selectedRims(): { body: number; rim: RoundRim }[] | null {
    if (!this.selection.length || this.selection.some((x) => x.kind !== "edge")) return null;
    const out: { body: number; rim: RoundRim }[] = [];
    for (const x of this.selection) {
      const b = this.doc.get(x.body);
      if (!b || b.kind !== "solid" || !isBrep(b)) return null;
      const rim = this.rimOfEdge(b.shape, x.id);
      if (!rim) return null;
      if (!out.some((o) => o.body === x.body && o.rim.key === rim.key)) out.push({ body: x.body, rim });
    }
    return out;
  }

  /**
   * The selection is only edges of holes' rims, any shape (Edge mode: an edge of an inner outline
   * of a face): one per hole, per solid. Else null.
   */
  private selectedHoles(): Map<number, HoleLoop[]> | null {
    if (!this.selection.length || this.selection.some((x) => x.kind !== "edge")) return null;
    const out = new Map<number, HoleLoop[]>();
    for (const x of this.selection) {
      const b = this.doc.get(x.body);
      if (!b || b.kind !== "solid" || !isBrep(b)) return null;
      const hole = this.holeOfEdge(b.shape, x.id);
      if (!hole) return null;
      const list = out.get(x.body) ?? [];
      if (!list.some((h) => h.key === hole.key)) out.set(x.body, [...list, hole]);
    }
    return out;
  }

  /**
   * Scale (S) with edges of holes' rims selected (not all round): each hole the same amount wider
   * all round — typed, or dragged on the ring at the first one's wall. One undo step.
   */
  private opResizeHoles(perBody: Map<number, HoleLoop[]>): void {
    const n = [...perBody.values()].reduce((a, hs) => a + hs.length, 0);
    const what = `${n} hole${n === 1 ? "" : "s"}`;
    const [firstBody, [firstHole]] = [...perBody][0];
    const native = [...perBody.keys()].every((id) => mn.goesNative(this.doc.get(id)?.shape));
    const fb = this.doc.get(firstBody)!.shape as Shape, fw = firstHole.walls[0] ?? firstHole.faces[0];
    const axis = native ? (nx.cachedFaceAxis(fb, fw) ?? null) : faceAxis(fb, fw);
    // (a wall's normal points into the hole: out of it is the other way)
    const drag = axis ? { origin: axis.center, dir: axis.normal.map((k) => -k) as V3, key: "c", unit: 0.5, look: "ring" as const, units: "mm", title: "Drag to make the hole bigger / smaller" } : undefined;
    (native ? (sp: OpSpec) => this.startOp(this.nativeSpec(sp)) : (sp: OpSpec) => this.startOp(sp))({
      title: `Resize hole (${what})`,
      label: "Resize hole",
      note: `<div>${what}<span class="op-help"> · every wall moves out (or in) by half the change</span></div>`,
      fields: [{ key: "c", label: "Bigger by (mm, − smaller)", value: 0, step: 0.1 }],
      // (kernel=native: worked out in the doc kernel — mainNativeHoles; the preview asPreview's, the exact one on Apply)
      computeAsync: !native ? undefined : async ({ c }) => {
        const made = (preview: boolean) => Promise.all([...perBody].map(async ([id, hs]) => [id, await mh.resizedHoles(this.solidOf(id, "Resize hole"), hs, c, preview)] as const)).then((l) => new Map<number, Shape>(l));
        return this.nativeExact(await made(true), () => made(false), "Resize hole");
      },
      compute: ({ c }) => {
        const resized = () => new Map<number, Geom>([...perBody].map(([id, hs]) => [id, resizeHoles(this.solidOf(id, "Resize hole"), hs, c)]));
        const preview = asPreview(resized);
        return { hideSelection: true, ghost: new Map([...preview].filter((e): e is [number, Shape] => !isMesh(e[1]))), commit: () => this.replaceOutcome(resized(), "Resize hole").commit() };
      },
      remember: () => {},
      drag,
      hint: "Resize hole: type how much wider (+0.2: 0.2 mm wider across, each wall 0.1 out) or drag the ring · Enter or Done apply · Esc cancel",
    });
  }

  /** Delete with edges of holes' rims selected: the holes filled (one undo step); the solids are selected. */
  private deleteHoles(perBody: Map<number, HoleLoop[]>): void {
    const n = [...perBody.values()].reduce((a, hs) => a + hs.length, 0);
    const label = `Fill ${n} hole${n === 1 ? "" : "s"}`;
    // (kernel=native: in the doc kernel — mainNativeHoles filledHoles)
    if ([...perBody.keys()].every((id) => mn.goesNative(this.doc.get(id)?.shape))) {
      const version = this.doc.version;
      return void Promise.all([...perBody].map(async ([id, hs]) => [id, await mh.filledHoles(this.solidOf(id, "Delete"), hs)] as const)).then((l) => {
        if (this.doc.version !== version) return;
        this.doc.replaceShapes(new Map(l), label);
        this.setMode("body");
        this.setSelection(l.map(([id]) => ({ kind: "body", body: id, id: 0 })));
        this.toast(`${label} — Ctrl+Z brings ${n === 1 ? "it" : "them"} back`);
      }, (e) => this.toast(errorMessage(e), "error"));
    }
    let shapes: Map<number, Shape>;
    try {
      shapes = new Map([...perBody].map(([id, hs]) => [id, fillHoles(this.solidOf(id, "Delete"), hs)]));
    } catch (e) {
      return this.toast(errorMessage(e), "error");
    }
    this.doc.replaceShapes(shapes, label);
    this.setMode("body");
    this.setSelection([...shapes.keys()].map((id) => ({ kind: "body", body: id, id: 0 })));
    this.toast(`${label} — Ctrl+Z brings ${n === 1 ? "it" : "them"} back`);
  }

  /**
   * Scale (S) with rims of round holes / pins selected: their diameter — typed, or dragged on the
   * ring at the first one's rim. The same size: type the new diameter; different sizes: how much
   * bigger (each grows the same). A hole grows into the solid, a pin out of it; one undo step.
   */
  private opResizeRounds(rims: { body: number; rim: RoundRim }[]): void {
    const holes = rims.filter((r) => r.rim.kind === "hole").length, pins = rims.length - holes;
    const many = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
    const what = [holes ? many(holes, "hole") : "", pins ? many(pins, "pin") : ""].filter(Boolean).join(" + ");
    const sizes = [...new Set(rims.map((r) => fmt(r.rim.diameter)))];
    const same = rims.every((r) => Math.abs(r.rim.diameter - rims[0].rim.diameter) < 1e-6);
    const d0 = rims[0].rim.diameter, first = rims[0].rim;
    const out = new THREE.Vector3(...first.rim).sub(new THREE.Vector3(...first.center)).normalize().toArray() as V3;
    const perBody = new Map<number, RoundRim[]>();
    for (const { body, rim } of rims) perBody.set(body, [...(perBody.get(body) ?? []), rim]);
    const label = holes ? (pins ? "Resize holes / pins" : "Resize hole") : "Resize pin";
    const native = [...perBody.keys()].every((id) => mn.goesNative(this.doc.get(id)?.shape));
    const startOp = (sp: OpSpec) => this.startOp(native ? this.nativeSpec(sp) : sp);
    startOp({
      title: `${label} (${what})`,
      label,
      note: `<div>${escapeHtml(what)} · Ø ${sizes.join(" / ")} mm</div>`,
      fields: same
        ? [{ key: "d", label: "Diameter (mm)", value: +d0.toFixed(4), step: 0.1, min: 0.001 }]
        : [{ key: "c", label: "Bigger by (mm, − smaller)", value: 0, step: 0.1 }],
      // The ring on the rim: drag it out / in (1 mm out = 2 mm wider).
      drag: same
        ? { origin: first.center, dir: out, key: "d", unit: 0.5, min: 0.001, look: "ring", line: true, units: "mm", title: "Drag to change the diameter" }
        : { origin: first.rim, dir: out, key: "c", unit: 0.5, look: "ring", units: "mm", title: "Drag to make them bigger / smaller" },
      // (kernel=native: worked out in the doc kernel — mainNativeHoles; the preview asPreview's, the exact one on Apply)
      computeAsync: !native ? undefined : async ({ d, c }) => {
        const change = same ? d - d0 : c;
        const made = (preview: boolean) => Promise.all([...perBody].map(async ([id, rs]) => [id, await mh.resizedRounds(this.solidOf(id, label), rs, change, preview)] as const)).then((l) => new Map<number, Shape>(l));
        return this.nativeExact(await made(true), () => made(false), label);
      },
      compute: ({ d, c }) => {
        const change = same ? d - d0 : c;
        const resized = () => new Map<number, Geom>([...perBody].map(([id, rs]) => [id, resizeRounds(this.solidOf(id, label), rs, change)]));
        // Fast preview; the exact result is computed on Apply (see asPreview).
        const preview = asPreview(resized);
        return { hideSelection: true, ghost: new Map([...preview].filter((e): e is [number, Shape] => !isMesh(e[1]))), commit: () => this.replaceOutcome(resized(), label).commit() };
      },
      remember: () => {},
      hint: `${label}: type the ${same ? "new diameter" : "change (+0.2: each 0.2 mm wider)"} or drag the ring on the rim · Enter or Done apply · Esc cancel`,
    });
    // Once the panel is up: a first small resize, so a hole push/pull can't do (one at a slant
    // through a curved face) is already filled for the redrill and the drag previews live.
    if (holes && !native) {
      const op = this.op;
      window.setTimeout(() => {
        if (this.op !== op) return;
        for (const [id, rs] of perBody) {
          try {
            asPreview(() => resizeRounds(this.solidOf(id, label), rs.filter((r) => r.kind === "hole"), 0.01));
          } catch {
            // (the dialog shows it when the user changes the size)
          }
        }
      }, 50);
    }
  }

  /**
   * Cut: what to cut is selected first (solids / flat faces — none: said, no panel; Shift+click in the view or the
   * Bodies panel adds more), then the panel waits for a line (a selected guide, or click a guide / an axis line / a
   * straight path); once it has both it cuts by the plane through the line.
   */
  /**
   * Cut by face: each solid split along the face (a face object — flat or curved: a Loft face, a scraped surface; it
   * must reach right through), as Scrape's split. The largest piece stays the solid, the others new solids (in its
   * group), selected — Del removes them, G moves them. The face stays. One undo step.
   */
  private cutByFace(ids: number[], faceId: number): void {
    const face = this.doc.get(faceId) as ShapeBody;
    this.endInteractions();
    const kept = new Map<number, Solid>(), made: Body[] = [];
    try {
      for (const id of ids) {
        const b = this.doc.get(id) as ShapeBody;
        const pieces = scrapeSplit(b.shape as Solid, face.shape);
        if (pieces.length < 2) throw new Error(`Cut: "${face.name}" doesn't cut right through "${b.name}" — its edge ends inside the solid (or it misses it): make the face bigger (S, or longer paths for a Loft face), or move it`);
        const [big, ...rest] = pieces;
        kept.set(id, big);
        made.push(...rest.map((p) => inGroupOf(this.doc.makeBody(p, "Solid"), b)));
      }
    } catch (e) {
      return this.toast(errorMessage(e).replace(/^Scrape:/, "Cut:"), "error");
    }
    this.doc.commit([...this.doc.bodies.map((b) => (kept.has(b.id) ? withShape(b, kept.get(b.id)!) : b)), ...made], `Cut by ${face.name}`);
    this.setMode("body");
    this.setSelection(made.map((b) => ({ kind: "body", body: b.id, id: 0 })));
    this.toast(`Cut along "${face.name}": ${ids.length + made.length} pieces — the cut-off ${made.length > 1 ? "pieces are" : "piece is"} selected (Del removes, G moves); the face stays`);
  }

  private startCut(): void {
    // A face object selected with the solids (curved too — a Loft face, a scraped surface): cut them along it, at once
    {
      const sel = this.selectedBodyIds().map((id) => this.doc.get(id)!).filter(Boolean);
      const faces = sel.filter((b) => b.kind === "face" && !b.picture), solids = sel.filter((b) => b.kind === "solid" || b.kind === "mesh");
      if (faces.length && solids.length) {
        if (faces.length > 1) return this.toast("Cut: one face at a time — select the solid(s) and the one face to cut along", "error");
        const mesh = solids.find((b) => b.kind === "mesh");
        if (mesh) return this.toast(`Cut: "${mesh.name}" is a mesh — a mesh is cut along a guide or axis (a face can't cut it yet)`, "error");
        return this.cutByFace(solids.map((b) => b.id), faces[0].id);
      }
    }
    let ids = this.selectedBodyIds().filter((id) => { const b = this.doc.get(id); return !!b && (isBrep(b) || b.kind === "mesh"); });
    // (a straight path selected with them: the line)
    const selPath = this.selectedBodyIds().find((id) => this.straightPath(id));
    // Only curved paths selected (Nut and bolt's coil): nothing to cut — said, no panel
    const curved = this.selectedBodyIds().map((id) => this.doc.get(id)).filter((b) => b?.kind === "path" && !this.straightPath(b.id));
    if (!ids.length && selPath === undefined && curved.length) {
      return this.toast(`Cut: a path can't be cut — sweep a profile along "${curved[0]!.name}" first (e.g. a spring), then cut the solid`, "error");
    }
    // Nothing to cut selected: said, no panel — select the solid(s) / face(s) first, then C
    if (!ids.length) return this.toast("Cut: select the solid(s) or face(s) to cut first, then Cut (C) — and click a guide line, an axis line or a straight path to cut along", "error");
    let line: CutLine | null = this.selGuide >= 0 ? this.selGuide : selPath !== undefined ? { path: selPath } : null;
    const bodyAt = (e: PointerEvent): number | null => this.viewport.pick(e.clientX, e.clientY, "body")?.body ?? null;
    // A guide line under the cursor, else a world axis line (X / Y / Z), else a straight path.
    const lineAt = (e: PointerEvent): CutLine | null => {
      const g = this.viewport.guideAt(e.clientX, e.clientY);
      if (g >= 0) return g;
      const k = this.viewport.axisUnder(e.clientX, e.clientY);
      if (k >= 0) return { axis: k };
      const b = bodyAt(e);
      return b !== null && this.straightPath(b) ? { path: b } : null;
    };
    const lineName = (l: CutLine) => (typeof l === "number" ? `guide line ${l + 1}` : "axis" in l ? `${"XYZ"[l.axis]} axis` : (this.doc.get(l.path)?.name ?? "path"));
    // ← / →: the cut plane turned about the line (each line its own turn, in degrees) — the one it picks isn't always the one wanted
    const turns = new Map<string, number>();
    const turnOf = (l: CutLine | null) => (l === null ? 0 : (turns.get(JSON.stringify(l)) ?? 0));
    const turnText = (l: CutLine | null) => (turnOf(l) ? ` — plane turned ${turnOf(l)}°` : "");
    let lastHover: [CutLine | null, number[]] = [null, []];
    const panel = this.toolPanel("Cut", { label: "Cancel" }, () => this.endTool());
    const showPanel = () => {
      const names = ids.map((id) => this.doc.get(id)?.name ?? "").join(", ");
      // (Pro layout: just what's picked so far — a dash for what's still to click)
      const pro = isPro();
      panel.set(
        `<div>Cutting: ${ids.length ? `<b>${escapeHtml(names)}</b>` : pro ? "—" : "<i>click a solid or flat face (or a row in the Bodies panel)</i>"}</div>` +
          `<div>Along: ${line !== null ? `<b>${lineName(line)}</b>${turnText(line)}` : pro ? "—" : "<i>click a guide line (pink dashed), an axis line (red X / green Y / blue Z) or a straight path</i>"}</div>` +
          (pro ? "" : `<div class="tp-tip">${line !== null ? "Click a solid to cut it — Shift+click picks more first, Enter cuts." : "Hover a line to see its cut plane, click it to cut."}</div>` +
            `<div class="tp-tip">Not the plane you want? Mouse over the line, ← / → turn it 90° (Shift: 15°).</div>` +
            `<div class="tp-tip">Cancel or Esc exits.</div>`),
      );
      this.viewport.setHighlight(ids.map((id) => ({ kind: "body", body: id, id: 0 }) as SelItem), null);
    };
    let hovered = "";
    /** Show the cut plane of `l` across `on` (the hovered line over the picked solids, or the picked line over the hovered solid). */
    const hover = (l: CutLine | null, on: number[]) => {
      lastHover = [l, on];
      const key = JSON.stringify([l, on, turnOf(l)]);
      if (key === hovered) return;
      hovered = key;
      this.hoverGuide = typeof l === "number" ? l : -1;
      this.showGuides();
      this.viewport.canvas.style.cursor = l !== null || on.length ? "pointer" : "crosshair";
      let plane: ReturnType<App["cutPlane"]> | null = null;
      try {
        // (kernel=native: a guide's plane over native bodies worked out in the doc kernel — shown when it's known)
        plane = l !== null && on.length ? this.cutPlane(l, on, turnOf(l), () => hovered === key && ((hovered = ""), hover(l, on))) : null;
      } catch {
        plane = null;
      }
      this.showCutPlane(plane, on);
    };
    const cut = () => {
      if (!ids.length || line === null) return;
      const [what, along, turn] = [ids, line, turnOf(line)];
      this.endTool();
      this.opCut(what, along, turn);
    };
    const setLine = (l: CutLine) => {
      line = l;
      hovered = "";
      if (ids.length) return cut();
      showPanel();
      this.hint(`Cut along ${typeof l === "object" && "path" in l ? `"${lineName(l)}"` : `the ${lineName(l)}`}: click the solid(s) or flat face(s) to cut · Esc cancel`);
    };
    /** Add solids / flat faces to the pick (a click on a picked one takes it out); with a line chosen, cut unless `more`. */
    const add = (picked: number[], more: boolean) => {
      if (picked.length === 1 && this.straightPath(picked[0])) return setLine({ path: picked[0] }); // (a path's row in the Bodies panel)
      const bad = picked.map((id) => this.doc.get(id)).find((b) => b && !isBrep(b) && b.kind !== "mesh");
      if (bad?.kind === "path") return this.toast(`Cut: "${bad.name}" isn't one straight line — only a straight path can be the cut line (a path can't be cut)`, "error");
      if (bad) return this.toast(`Cut: "${bad.name}" can't be cut — pick a solid or a flat face`, "error");
      if (picked.length === 1 && ids.includes(picked[0])) ids = ids.filter((id) => id !== picked[0]);
      else ids = [...new Set([...ids, ...picked])];
      hovered = "";
      if (line !== null && !more && ids.length) return cut();
      showPanel();
    };
    this.startTool({
      name: "Cut",
      move: (e) => {
        const l = lineAt(e);
        if (l !== null) return hover(l, ids);
        const b = bodyAt(e);
        hover(line, b !== null ? [...new Set([...ids, b])] : ids);
      },
      down: (e) => {
        const l = lineAt(e);
        if (l !== null) return setLine(l);
        const b = bodyAt(e);
        if (b !== null) return add([b], e.shiftKey);
        this.hint(line === null ? "Cut: click a guide line (pink dashed) or an axis line (red X / green Y / blue Z)" : "Cut: click a solid or flat face to cut");
      },
      key: (e) => {
        if (e.key === "Enter" && ids.length && line !== null) {
          cut();
          return true;
        }
        // ← / →: the plane of the line under the mouse (else the one picked) turned about it, 90° (Shift: 15°)
        if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.ctrlKey && !e.altKey && !e.metaKey) {
          const l = lastHover[0] ?? line;
          if (l === null) return false;
          const step = (e.shiftKey ? 15 : 90) * (e.key === "ArrowRight" ? 1 : -1);
          const t = (((turnOf(l) + step) % 360) + 540) % 360 - 180; // (−180 … 180)
          turns.set(JSON.stringify(l), t === -180 ? 180 : t);
          hover(lastHover[0], lastHover[1].length ? lastHover[1] : ids);
          showPanel();
          this.hint(`Cut: the ${lineName(l)}'s plane turned ${turnOf(l)}° — ← / → 90° more (Shift: 15°)`);
          return true;
        }
        return false;
      },
      dispose: () => {
        if (this.outlinerPick === pickRows) this.outlinerPick = null;
        hover(null, []);
        this.viewport.setOverlay([]);
        panel.remove();
      },
    });
    const pickRows = (rows: number[]) => add(rows, rows.length > 1);
    this.outlinerPick = pickRows;
    showPanel();
    this.hint("Cut: click a guide line, an axis line or a straight path to cut along (click another solid to add it) — a guide's plane runs straight across the face it was drawn on (off a flat face, e.g. on a sphere: along the line as seen when it was drawn); an axis' plane is the world plane through it that faces you most · Esc cancel");
  }

  /**
   * Split face: the panel waits for the faces (selected first, or clicked: flat or curved faces of
   * solids) and a guide line (selected, or clicked), either order; once it has both, each face is
   * split where the guide's plane crosses it.
   */
  private startSplitFace(): void {
    if (!this.doc.guides.length) {
      this.toast("Split face: draw a guide line first (Guide line, next to Measure — two points or parallel to an edge)", "error");
      return;
    }
    let faces: SelItem[] = this.selection.filter((s) => s.kind === "face" && this.doc.get(s.body)?.kind === "solid");
    let guide = this.selGuide;
    const faceAt = (e: PointerEvent): SelItem | null => {
      const p = this.viewport.pick(e.clientX, e.clientY, "face");
      return p && p.kind === "face" && this.doc.get(p.body)?.kind === "solid" ? { kind: "face", body: p.body, id: p.id } : null;
    };
    const bodiesOf = (items: SelItem[]) => [...new Set(items.map((s) => s.body))];
    const panel = this.toolPanel("Split face", { label: "Cancel" }, () => this.endTool());
    let hoverFace: SelItem | null = null;
    const showPanel = () => {
      // (Pro layout: just what's picked so far — a dash for what's still to click)
      const pro = isPro();
      const names = bodiesOf(faces).map((id) => this.doc.get(id)?.name ?? "").join(", ");
      const n = faces.length;
      panel.set(
        `<div>Faces: ${n ? `<b>${n} on ${escapeHtml(names)}</b>` : pro ? "—" : "<i>click a face of a solid</i>"}</div>` +
          `<div>Along: ${guide >= 0 ? `<b>guide line ${guide + 1}</b>` : pro ? "—" : "<i>click a guide line (pink dashed)</i>"}</div>` +
          (pro ? "" : `<div class="tp-tip">${guide >= 0 ? "Click a face to split it — Shift+click picks more first, Enter splits." : "Hover a guide line to see its plane, click it to split."} The solid stays one piece.</div>` +
            `<div class="tp-tip">Cancel or Esc exits.</div>`),
      );
      this.viewport.setHighlight(faces, hoverFace);
    };
    let hovered = "";
    /** Show the plane of guide `g` across the solids `on`. */
    const hover = (g: number, on: number[]) => {
      const key = JSON.stringify([g, on]);
      if (key === hovered) return;
      hovered = key;
      this.hoverGuide = g;
      this.showGuides();
      let plane: ReturnType<App["cutPlane"]> | null = null;
      try {
        plane = g >= 0 && on.length ? this.cutPlane(g, on, 0, () => hovered === key && ((hovered = ""), hover(g, on))) : null;
      } catch {
        plane = null;
      }
      this.showCutPlane(plane, on);
    };
    const split = () => {
      if (!faces.length || guide < 0) return;
      const perBody = new Map<number, number[]>();
      for (const s of faces) perBody.set(s.body, [...(perBody.get(s.body) ?? []), s.id]);
      const g = guide;
      this.endTool();
      this.opSplitFace(perBody, g);
    };
    this.startTool({
      name: "Split face",
      move: (e) => {
        const g = this.viewport.guideAt(e.clientX, e.clientY);
        const f = g >= 0 ? null : faceAt(e);
        if (!sameItem(f, hoverFace) && (f || hoverFace)) {
          hoverFace = f;
          this.viewport.setHighlight(faces, hoverFace);
        }
        this.viewport.canvas.style.cursor = g >= 0 || f ? "pointer" : "crosshair";
        hover(g >= 0 ? g : guide, bodiesOf(f ? [...faces, f] : faces));
      },
      down: (e) => {
        const g = this.viewport.guideAt(e.clientX, e.clientY);
        if (g >= 0) {
          guide = g;
          hovered = "";
          if (faces.length) return split();
          showPanel();
          return this.hint(`Split face along guide line ${g + 1}: click the face(s) to split · Esc cancel`);
        }
        const f = faceAt(e);
        if (!f) return this.hint(guide < 0 ? "Split face: click a guide line (pink dashed) or a face of a solid" : "Split face: click a face of a solid to split");
        // (a click on a picked face takes it out)
        faces = faces.some((s) => sameItem(s, f)) ? faces.filter((s) => !sameItem(s, f)) : [...faces, f];
        hovered = "";
        if (guide >= 0 && !e.shiftKey && faces.length) return split();
        showPanel();
      },
      key: (e) => {
        if (e.key === "Enter" && faces.length && guide >= 0) {
          split();
          return true;
        }
        return false;
      },
      dispose: () => {
        hover(-1, []);
        this.viewport.setOverlay([]);
        panel.remove();
      },
    });
    showPanel();
    this.hint("Split face: pick the face(s) and a guide line, in either order — each face is split where the guide's plane crosses it, the solid stays one piece · Esc cancel");
  }

  /** Split the faces where the guide's plane crosses them (one undo step); the pieces are selected. */
  private opSplitFace(perBody: Map<number, number[]>, guideIndex: number): void {
    if ([...perBody.keys()].some((id) => mn.goesNative(this.doc.get(id)?.shape))) return void this.splitFaceNative(perBody, guideIndex);
    const shapes = new Map<number, Shape>();
    const pieces: SelItem[] = [];
    try {
      const { point, normal } = this.cutPlane(guideIndex, [...perBody.keys()]);
      for (const [id, faces] of perBody) {
        const r = splitFacesByPlane(this.solidOf(id, "Split face"), faces, point, normal);
        shapes.set(id, r.shape);
        for (const f of r.faces) pieces.push({ kind: "face", body: id, id: f });
      }
    } catch (e) {
      this.toast(errorMessage(e), "error");
      return;
    }
    this.doc.commit(this.doc.bodies.map((b) => (shapes.has(b.id) ? withShape(b, shapes.get(b.id)!) : b)), "Split face");
    this.setMode("face");
    this.setSelection(pieces);
    this.toast(`Split into ${pieces.length} faces — they are selected (Push/Pull moves just one part)`);
  }

  /** opSplitFace in the doc kernel (kernel=native: the guide's plane, then mainNativeSweep splitFaces), one undo step. */
  private async splitFaceNative(perBody: Map<number, number[]>, guideIndex: number): Promise<void> {
    const shapes = new Map<number, Shape>();
    const pieces: SelItem[] = [];
    const version = this.doc.version;
    try {
      const { point, normal } = await this.cutPlaneAsync(guideIndex, [...perBody.keys()]);
      await this.whileBusy("Splitting…", async () => {
        for (const [id, faces] of perBody) {
          const r = await ms.splitFaces(this.solidOf(id, "Split face") as Shape, faces, point, normal);
          shapes.set(id, r.shape);
          for (const f of r.faces) pieces.push({ kind: "face", body: id, id: f });
        }
      });
    } catch (e) {
      this.toast(errorMessage(e), "error");
      return;
    }
    if (this.doc.version !== version) return;
    this.doc.commit(this.doc.bodies.map((b) => (shapes.has(b.id) ? withShape(b, shapes.get(b.id)!) : b)), "Split face");
    this.setMode("face");
    this.setSelection(pieces);
    this.toast(`Split into ${pieces.length} faces — they are selected (Push/Pull moves just one part)`);
  }

  /** Current viewing direction (camera forward). */
  private viewDir(): V3 {
    return this.viewport.camera.getWorldDirection(new THREE.Vector3()).toArray() as V3;
  }

  /** A path that is one straight line: its ends (Cut can cut along it), else null. */
  private straightPath(id: number): { a: V3; b: V3 } | null {
    const b = this.doc.get(id);
    if (b?.kind !== "path") return null;
    const es = b.shape.edges;
    if (es.length !== 1 || es[0].geomType !== "LINE") return null;
    return { a: es[0].startPoint.toTuple() as V3, b: es[0].endPoint.toTuple() as V3 };
  }

  /**
   * The cut plane of a guide: straight across the face of the solids being cut that it lies on
   * (unless its stored direction already is), else its stored direction, else (older files) the view;
   * off a face, guides along X / Y / Z snap to the nearest world plane.
   */
  /** The cut plane through `line`, turned `turn`° about it (← / → in the Cut tool: the plane it picked wasn't the one wanted). */
  private cutPlane(line: CutLine, ids: number[], turn = 0, again?: () => void): { point: V3; normal: V3; along: V3 } {
    const p = this.cutPlaneAsPicked(line, ids, again);
    if (!turn) return p;
    const n = new THREE.Vector3(...p.normal).applyAxisAngle(new THREE.Vector3(...p.along).normalize(), (turn * Math.PI) / 180);
    // (float noise dropped: a quarter turn of a level plane exactly upright)
    return { ...p, normal: n.toArray().map((k) => (Math.abs(k) < 1e-12 ? 0 : k)) as V3 };
  }

  /** cutPlane, the guide's plane worked out in the doc kernel first if it lies along native bodies (kernel=native). */
  private async cutPlaneAsync(line: CutLine, ids: number[], turn = 0): Promise<{ point: V3; normal: V3; along: V3 }> {
    if (typeof line === "number") {
      const { a, b, n } = this.doc.guides[line];
      const shapes = this.shapesAlong(a, b, ids), view = this.viewDir(), key = this.guideNormalKey(shapes, a, b, view, n);
      if (key && !this.guideNormals.has(key)) this.guideNormals.set(key, await mh.guideNormal(shapes, a, b, view, n));
    }
    return this.cutPlane(line, ids, turn);
  }

  /** kernel=native: guides' cut plane normals worked out in the doc kernel (mainNativeHoles guideNormal), by guideNormalKey. */
  private guideNormals = new Map<string, V3>();
  /** The key of a guide's plane over native bodies' shapes (null: not all native — kernel.ts guidePlaneNormal here). */
  private guideNormalKey(shapes: Shape[], a: V3, b: V3, view: V3, n: V3 | undefined): string | null {
    if (!shapes.length || !shapes.every((s) => isNShape(s))) return null;
    if (this.guideNormals.size > 500) this.guideNormals.clear();
    return JSON.stringify([a, b, n ?? null, view, shapes.map((s) => mn.refId(s))]);
  }
  /**
   * kernel.ts guidePlaneNormal; native bodies' (see guideNormals): known, or — `again` given — asked for (OpWaiting
   * thrown meanwhile, `again` called once it's known), else worked out here.
   */
  private guideNormalNow(shapes: Shape[], a: V3, b: V3, view: V3, n: V3 | undefined, again?: () => void): V3 {
    const key = this.guideNormalKey(shapes, a, b, view, n);
    const known = key ? this.guideNormals.get(key) : undefined;
    if (known) return known;
    if (!key || !again) return guidePlaneNormal(shapes, a, b, view, n);
    void mh.guideNormal(shapes, a, b, view, n).then((v) => (this.guideNormals.set(key, v), again()), (e) => console.warn("cut plane:", e));
    throw new OpWaiting("Working out the cut plane…");
  }

  private cutPlaneAsPicked(line: CutLine, ids: number[], again?: () => void): { point: V3; normal: V3; along: V3 } {
    if (typeof line === "object" && "path" in line) {
      // A straight path (e.g. a sketch line): the upright plane through it; standing upright itself, the one facing you.
      const { a, b } = this.straightPath(line.path) ?? (() => { throw new Error("Cut: the path is gone"); })();
      const u: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const up = Math.abs(u[2]) < 0.999 * Math.hypot(...u) ? ([u[1], -u[0], 0] as V3) : undefined;
      return { point: a, normal: guidePlaneNormal([], a, b, this.viewDir(), up), along: u };
    }
    if (typeof line !== "number") {
      // A world axis: not drawn on a face, so the world plane through it seen most square-on.
      const u: V3 = [0, 0, 0];
      u[line.axis] = 1;
      return { point: [0, 0, 0], normal: guidePlaneNormal([], [0, 0, 0], u, this.viewDir()), along: u };
    }
    const { a, b, n } = this.doc.guides[line];
    return { point: a, normal: this.guideNormalNow(this.shapesAlong(a, b, ids), a, b, this.viewDir(), n, again), along: [b[0] - a[0], b[1] - a[1], b[2] - a[2]] };
  }

  /**
   * Of the solids `ids`, those the line a–b passes through (their drawn boxes): it can't lie on a face of the others,
   * and looking through all their faces is slow (17 sweeps: ~0.7 s each hover; a thread's twisted faces: ~2 s a solid).
   */
  private shapesAlong(a: V3, b: V3, ids: number[]): Shape[] {
    const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), len = A.distanceTo(B);
    const ray = new THREE.Ray(A, B.clone().sub(A).normalize()), hit = new THREE.Vector3();
    const near = (id: number) => {
      const box = this.viewport.drawnBox(id);
      if (!box) return true;
      box.expandByScalar(0.02 * box.getSize(new THREE.Vector3()).length() + 1e-3);
      // (starting inside it — e.g. a face's corner-to-corner diagonal — intersectBox gives the way out)
      return box.containsPoint(A) || (!!ray.intersectBox(box, hit) && hit.distanceTo(A) <= len + 1e-6);
    };
    return ids.filter(near).map((id) => this.doc.get(id)!.shape).filter(notMesh);
  }

  /**
   * Cut: the copies among `ids` of an array / circular copy (all of it being cut, still as made)
   * that the plane crosses just as it does their source — it maps onto itself (same side up) when
   * moved like the copy: copy id → its source and how to put the source's pieces in its place;
   * `recs`: the records all of whose copies are cut like that (both halves are still such a copy).
   */
  private cutLikeSource(ids: number[], point: V3, normal: V3): { like: Map<number, { from: number; place: (s: Geom) => Geom; steps: mn.Step[] }>; recs: ArrayRecord[] } {
    const out = new Map<number, { from: number; place: (s: Geom) => Geom; steps: mn.Step[] }>(), recs: ArrayRecord[] = [];
    const set = new Set(ids);
    const n = new THREE.Vector3(...normal).normalize(), p = new THREE.Vector3(...point);
    const u = new THREE.Vector3(1, 0, 0).cross(n);
    if (u.lengthSq() < 1e-6) u.set(0, 1, 0).cross(n);
    u.normalize();
    const v = n.clone().cross(u), L = 100;
    const probes = [p, p.clone().addScaledVector(u, L), p.clone().addScaledVector(v, L)].map((q) => q.toArray() as V3);
    const up = p.clone().addScaledVector(n, L).toArray() as V3;
    const off = (q: V3) => new THREE.Vector3(...q).sub(p).dot(n);
    for (const rec of this.doc.arrays) {
      const members = [...rec.sources, ...rec.copies];
      if (!members.every((id) => set.has(id)) || members.some((id) => this.doc.get(id)?.kind !== "solid")) continue;
      if (this.arrayToChange(members) !== rec) continue;
      const { place, point: at, steps } = this.arrayPlacement(rec, rec.circular ? this.circularShift(rec) ?? [0, 0, 0] : [0, 0, 0]);
      const slots = copySlots(rec);
      rec.copies.forEach((id, i) => {
        const [k, j] = slots[i];
        const tol = 1e-7 * (1 + p.length() + L);
        if (!probes.every((q) => Math.abs(off(at(q, k))) < tol) || off(at(up, k)) < L / 2) return;
        out.set(id, { from: rec.sources[j], place: (s) => place(s, k), steps: steps(k) });
      });
      if (rec.copies.every((id) => out.has(id))) recs.push(rec);
    }
    return { like: out, recs };
  }

  /** Translucent square of the cut plane across the solids being cut (null hides it). */
  private showCutPlane(plane: { point: V3; normal: V3; along?: V3 } | null, ids: number[]): void {
    if (!plane) return this.viewport.setOverlay([]);
    const box = new THREE.Box3();
    for (const id of ids) {
      // (its drawn box: the exact one is slow on curved solids, and this runs on every hover)
      const drawn = this.viewport.drawnBox(id);
      if (drawn) box.union(drawn);
      else {
        const [lo, hi] = this.doc.get(id)!.shape.boundingBox.bounds;
        box.expandByPoint(new THREE.Vector3(...lo)).expandByPoint(new THREE.Vector3(...hi));
      }
    }
    const N = new THREE.Vector3(...plane.normal).normalize(), P = new THREE.Vector3(...plane.point);
    const c = box.getCenter(new THREE.Vector3());
    c.addScaledVector(N, -c.clone().sub(P).dot(N)); // box centre dropped onto the plane
    const size = Math.max(box.getSize(new THREE.Vector3()).length() * 1.15, 1);
    // Square edges along the guide (or axis) and across it.
    const u = plane.along ? new THREE.Vector3(...plane.along).normalize() : new THREE.Vector3(1, 0, 0);
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(u, N.clone().cross(u), N));
    const geo = new THREE.PlaneGeometry(size, size);
    const sheet = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xff6fb5, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthTest: false, depthWrite: false }));
    const rim = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: 0xff6fb5, depthTest: false, transparent: true }));
    for (const o of [sheet, rim]) {
      o.quaternion.copy(q);
      o.position.copy(c);
    }
    this.viewport.setOverlay([sheet, rim]);
  }

  /**
   * Cut the solids by the plane through a guide line; each one becomes two objects (one undo step).
   * Flat faces (a drawn rectangle, circle...) are cut into separate faces the same way.
   */
  private opCut(ids: number[], line: CutLine, turn = 0): void {
    const bodies = ids.map((id) => this.doc.get(id)!);
    const many = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
    // Solids cut in the background kernel (the window stays live, Stop ends it) behind the busy dialog — it shows only if
    // it takes a moment; many or heavy solids (a circular copy's 17 sweeps: ~3 s) counted in it. Without the background
    // kernel: heavy ones behind the dialog, the rest right here.
    const solids = bodies.filter((b) => b.kind !== "face");
    // (kernel=native: cut in the doc kernel — behind the dialog as with the background kernel; Stop stops the doc kernel)
    this.runBusy(solids.length > 0 && (this.bgKernel.ready || nativeBodies() || this.heavy(solids)), `Cutting ${many(ids.length, "object")}…`, (say) => this.cutBodies(ids, line, say, turn));
  }

  private async cutBodies(ids: number[], line: CutLine, say: ((text: string) => Promise<void>) | null, turn = 0): Promise<void> {
    const kept = new Map<number, Shape | TriMesh>();
    const cutOff: Body[] = [];
    const facePieces: number[] = [];
    const uppers = new Map<number, Body>(); // solid id → its upper piece
    const upperExtra: Body[] = [], lowerExtra = new Map<number, Body[]>(); // more pieces on a side (not joined to the first)
    let arrays = this.doc.arrays, newGroup: string | null = null;
    try {
      const { point, normal } = await this.cutPlaneAsync(line, ids, turn);
      // Copies the plane cuts just like their source (a ring round Z cut level, a row cut along it):
      // its pieces turned / moved into place — one cut, and the display reuses their triangles.
      const { like, recs } = this.cutLikeSource(ids, point, normal);
      const halves = new Map<number, { above: Solid | null; below: Solid | null }>();
      // (kernel=native: each solid cut in the doc kernel, its sides' pieces from there too — mainNativeEdit cutBody)
      const nparts = new Map<number, { above: Shape[] | null; below: Shape[] | null }>();
      const order = [...ids.filter((id) => !like.has(id)), ...ids.filter((id) => like.has(id))];
      // (copies cut like a source cut natively: its pieces' copies put in place in the doc kernel, by source — below)
      const npend = new Map<number, { id: number; steps: mn.Step[] }[]>();
      for (const [i, id] of order.entries()) {
        const body = this.doc.get(id)!;
        if (body.kind === "face" || body.kind === "mesh") continue; // (cut below)
        const same = like.get(id);
        if (!same || !halves.has(same.from)) {
          if (say && i) await say(`Cutting ${i + 1} of ${ids.length}…`);
          const solid = this.solidOf(id, "Cut");
          if (mn.goesNative(solid)) {
            const got = await nx.cutBody(solid, point, normal, !like.has(id) && !recs.some((r) => r.sources.includes(id)));
            nparts.set(id, got);
            halves.set(id, { above: (got.above?.[0] ?? null) as Solid | null, below: (got.below?.[0] ?? null) as Solid | null });
            continue;
          }
          if (say && this.bgKernel.ready) {
            const r = await this.bgKernel.run({ op: "cut", brep: serializeShape(this.solidOf(id, "Cut")), point, normal });
            halves.set(id, { above: r.above && solidFrom(r.above), below: r.below && solidFrom(r.below) });
          } else halves.set(id, splitByPlane(this.solidOf(id, "Cut"), point, normal));
          continue;
        }
        if (nparts.has(same.from)) {
          (npend.get(same.from) ?? npend.set(same.from, []).get(same.from)!).push({ id, steps: same.steps });
          continue;
        }
        const src = halves.get(same.from)!;
        halves.set(id, { above: src.above && (same.place(src.above) as Solid), below: src.below && (same.place(src.below) as Solid) });
      }
      for (const [from, list] of npend) {
        const src = halves.get(from)!, chains = list.map((x) => x.steps);
        const [ups, downs] = await Promise.all([src.above ? ma.copiesOf(src.above, chains) : null, src.below ? ma.copiesOf(src.below, chains) : null]);
        list.forEach((x, i) => halves.set(x.id, { above: (ups?.[i] ?? null) as Solid | null, below: (downs?.[i] ?? null) as Solid | null }));
      }
      for (const id of ids) {
        const body = this.doc.get(id)!;
        if (body.kind === "face") {
          const [first, ...rest] = mn.goesNative(body.shape as Geom | undefined)
            ? await nf.faceCutByPlane(body.shape as Shape, point, normal)
            : cutFaceByPlane(body.shape as Parameters<typeof cutFaceByPlane>[0], point, normal);
          kept.set(id, first);
          const made = rest.map((f) => inGroupOf(this.doc.makeBody(f, "Face", "face"), body));
          cutOff.push(...made);
          facePieces.push(id, ...made.map((b) => b.id));
          continue;
        }
        if (body.kind === "mesh") {
          // (Manifold: each side's pieces closed with a flat cap, largest first)
          const { above, below } = cutMesh(body.shape, point, normal, `"${body.name}"`);
          if (!above.length || !below.length) throw new Error(`Cut: the cut plane does not pass through "${body.name}"`);
          const mesh = (r: RawMesh) => new TriMesh(r.positions, r.faceIds ?? null);
          const [low, ...lowRest] = below.map(mesh), [top, ...topRest] = above.map(mesh);
          kept.set(id, low);
          lowerExtra.set(id, lowRest.map((p) => inGroupOf(this.doc.makeBody(p, "Mesh", "mesh"), body)));
          uppers.set(id, inGroupOf(this.doc.makeBody(top, "Mesh", "mesh"), body));
          upperExtra.push(...topRest.map((p) => inGroupOf(this.doc.makeBody(p, "Mesh", "mesh"), body)));
          continue;
        }
        const { above, below } = halves.get(id)!;
        if (!above || !below) throw new Error(`Cut: the ${typeof line === "number" ? "guide's" : "axis" in line ? "axis'" : "path's"} cut plane does not pass through "${body.name}"`);
        // A side in separate pieces (a U cut across its arms): one object per piece, largest first
        // (an array / circular copy cut like its source stays as it is, so it stays one).
        const loose = !like.has(id) && !recs.some((r) => r.sources.includes(id));
        const parts = (s: Solid) => {
          const ps = loose ? solidPieces(s) : [];
          return ps.length > 1 ? ps.map((p) => ({ p, v: solidVolume(p) })).sort((a, b) => b.v - a.v).map(({ p }) => p) : [s];
        };
        const np = nparts.get(id);
        const [low, ...lowRest] = np ? (np.below as Solid[]) : parts(below), [top, ...topRest] = np ? (np.above as Solid[]) : parts(above);
        kept.set(id, low);
        lowerExtra.set(id, lowRest.map((p) => inGroupOf(this.doc.makeBody(p, "Solid"), body)));
        uppers.set(id, inGroupOf(this.doc.makeBody(top, "Solid"), body));
        upperExtra.push(...topRest.map((p) => inGroupOf(this.doc.makeBody(p, "Solid"), body)));
      }
      // Many upper pieces (e.g. a circular copy's 17): a group of their own, so they're moved, hidden
      // or deleted together; an array / circular copy cut the same all round stays one, in both halves.
      if (uppers.size > CUT_GROUP_OVER) {
        const groups = new Set(ids.filter((id) => uppers.has(id)).map((id) => this.doc.get(id)!.group));
        const from = groups.size === 1 ? [...groups][0] : undefined;
        newGroup = from ? this.uniqueGroupName(`${from} cut`) : this.newGroupName("Cut");
        for (const [id, b] of uppers) uppers.set(id, { ...b, group: newGroup });
        arrays = this.doc.arrays.flatMap((rec) => {
          if (!recs.includes(rec)) return [rec];
          const top = (id: number) => uppers.get(id)!.id;
          const made = new Map([...uppers.values()].map((b) => [b.id, b.shape as Shape]));
          const halves: [ArrayRecord, (id: number) => Shape][] = [
            [rec, (id) => kept.get(id) as Shape],
            [{ ...rec, group: newGroup!, sources: rec.sources.map(top), copies: rec.copies.map(top) }, (id) => made.get(id)!],
          ];
          return halves.map(([r, shapeOf]) => this.recutRecord(r, rec, shapeOf));
        });
      }
      cutOff.push(...uppers.values(), ...upperExtra.map((b) => (newGroup ? { ...b, group: newGroup } : b)));
    } catch (e) {
      if (e instanceof JobCancelled) return this.toast("Stopped — nothing changed");
      this.toast(errorMessage(e), "error");
      return;
    }
    if (say) await say(`Drawing ${ids.length + cutOff.length} pieces…`);
    this.doc.commit([...this.doc.bodies.flatMap((bd) => (kept.has(bd.id) ? [withShape(bd, kept.get(bd.id)!), ...(lowerExtra.get(bd.id) ?? [])] : [bd])), ...cutOff], "Cut", this.doc.guides, this.doc.dimensions, arrays);
    const upperSolids = cutOff.filter((b) => b.kind !== "face");
    if (!upperSolids.length) {
      // Only faces: select all the pieces (each can be moved / pushed on its own).
      this.setSelection(facePieces.map((id) => ({ kind: "body", body: id, id: 0 })));
      this.toast(`Cut into ${facePieces.length} separate faces — they are selected`);
      return;
    }
    // Select the upper pieces, so Del removes them straight away.
    const pieces = ids.length + cutOff.length + [...lowerExtra.values()].reduce((n, l) => n + l.length, 0);
    this.setSelection(upperSolids.map((bd) => ({ kind: "body", body: bd.id, id: 0 })));
    this.toast(newGroup
      ? `Cut into ${pieces} objects — the ${upperSolids.length} upper pieces are a new group, ${newGroup}, selected (Del removes it)`
      : `Cut into ${pieces} objects — the upper ${upperSolids.length === 1 ? "part is" : `${upperSolids.length} pieces are`} selected (Del removes ${upperSolids.length === 1 ? "it" : "them"})`);
  }

  /**
   * An array / circular copy record for one half of a cut (`r`: its group and ids; `was`: the record
   * before; `shapeOf`: a member's new shape): a circular one notes its sources' boxes as they are now
   * and where the group had moved to, so it can still be changed.
   */
  private recutRecord(r: ArrayRecord, was: ArrayRecord, shapeOf: (id: number) => Shape): ArrayRecord {
    const c = was.circular;
    if (!c) return r;
    const shift = this.circularShift(was) ?? [0, 0, 0], centre = this.circularCentre(was);
    const plus = (p: V3): V3 => [p[0] + shift[0], p[1] + shift[1], p[2] + shift[2]];
    return {
      ...r,
      circular: { ...c, axis: { origin: plus(c.axis.origin), dir: c.axis.dir }, centre: plus(centre), boxes: r.sources.map((id) => ma.boxNow(shapeOf(id))) },
    };
  }

  // ================================================================ booleans

  /** `target`: the solid that's kept (the others joined to / taken from it) — the right-clicked one; else the first selected. */
  private boolean(op: BooleanOp, target?: number, hollow = false): void {
    this.endInteractions();
    const sel = this.selectedBodyIds(), ids = target !== undefined && sel.includes(target) ? [target, ...sel.filter((id) => id !== target)] : sel;
    const label = hollow ? "Join hollow" : { union: "Union", subtract: "Subtract", intersect: "Intersect" }[op];
    if (ids.length === 1) return this.pickBooleanTool(op, ids[0], label, hollow);
    if (ids.length < 2) {
      this.toast("Boolean: select a solid first (then press the key and click the other solid).", "error");
      return;
    }
    const flat = this.faceBodiesIn(ids);
    if (flat.length && flat.length < ids.length) {
      this.toast(`Booleans: all solids or all flat faces — "${flat[0].name}" is a flat face (Push/Pull it first to combine it with a solid)`, "error");
      return;
    }
    const [targetId, ...toolIds] = ids;
    // Always in the background behind the busy dialog: how long one takes can't be told from the solids
    // (a swept spout joined to a sphere, 11 faces: ~9 s); the dialog fades in late, so a quick one doesn't show it.
    this.runBusy(true, `${label} of ${ids.length} ${flat.length ? "faces" : "solids"}…`, async () => {
      let made: number[] | null;
      try {
        made = await this.applyBoolean(op, targetId, toolIds, label, false, true, hollow);
      } catch (err) {
        if (err instanceof JobCancelled) return this.toast(`${label} stopped — nothing changed`);
        return this.fail(err);
      }
      if (!made) return;
      this.setMode("body");
      this.setSelection(made.map((id) => ({ kind: "body", body: id, id: 0 })));
    });
  }

  /** A slow step is about to run behind the busy dialog (keys and clicks wait: see runBusy). */
  private busyNow = false;
  /** The busy dialog's Stop (Esc): set while a step that can be stopped runs. */
  private busyStop: (() => void) | null = null;

  /** Resolves once no busy step is running (tests: a boolean's result is in after it). */
  async whenIdle(): Promise<void> {
    while (this.busyNow) await new Promise((r) => setTimeout(r, 20));
  }

  /**
   * Run `work` — `heavy`: behind a busy dialog painted first, so the app is seen working rather than
   * hung (it fades in after a moment, so a quicker one doesn't flash; its spinner turns on the
   * compositor even while the kernel holds the page). Light: right away. The kernel can't be stopped
   * part-way, so no Cancel — Ctrl+Z undoes it afterwards. `say` (heavy only, else null): new text
   * for the dialog (e.g. "Cutting 3 of 17…"), painted before the returned promise resolves — work
   * done in steps awaits it between them.
   */
  runBusy(heavy: boolean, text: string, work: (say: ((text: string) => Promise<void>) | null) => void | Promise<void>, onStop?: () => void): void {
    if (!heavy) return void work(null);
    if (this.busyNow) return;
    // (the background kernel's jobs can be stopped: Stop ends whatever it's doing — nothing changes; `onStop`: an extra
    // kernel working beside it ended too)
    let stopped = false;
    // (native bodies: a doc-kernel step under way stopped too — it restarts, its shapes restored as they're used)
    const busy = this.showBusy(text, this.bgKernel.ready || nativeBodies() ? () => ((stopped = true), this.bgKernel.cancel(), mn.nativeBusy() && docCancel(), onStop?.()) : null);
    const painted = () => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0)));
    const say = (t: string) => {
      busy.say(t);
      return painted();
    };
    // (after the next paint: the dialog is on screen before the kernel takes over)
    void painted().then(async () => {
      try {
        if (stopped) return this.toast("Stopped — nothing changed");
        await work(say);
      } finally {
        busy.close();
      }
    });
  }

  /** `work` (a background kernel job) behind the busy dialog, painted first; its Stop / Esc ends the job (it rejects with JobCancelled). */
  private async whileBusy<T>(text: string, work: () => Promise<T>): Promise<T> {
    const busy = this.showBusy(text, () => (this.bgKernel.cancel(), mn.nativeBusy() && docCancel()));
    try {
      await new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0)));
      return await work();
    } finally {
      busy.close();
    }
  }

  /** The busy dialog's text, if it's up (a long call's progress). */
  private busySay(text: string): void {
    const el = document.querySelector("#busy .busy-text");
    if (el) el.textContent = text;
  }

  /**
   * The busy dialog (spinner, fading in after a moment) until `close`; with `stop`, its Stop button and Esc call it —
   * else it says it can't be stopped part-way. Keys and clicks wait meanwhile (busyNow).
   */
  private showBusy(text: string, stop: (() => void) | null): { say: (text: string) => void; close: () => void } {
    this.busyNow = true;
    const el = document.createElement("div");
    el.id = "busy";
    el.innerHTML = `<div class="busy-box"><div class="spinner"></div><div class="busy-text">${escapeHtml(text)}</div>` +
      (stop ? `<div class="busy-tip">Stop ends it — nothing changes</div><button type="button" class="btn busy-stop">Stop</button>` : `<div class="busy-tip">It can't be stopped part-way — Ctrl+Z undoes it afterwards</div>`) +
      `</div>`;
    this.busyStop = stop;
    el.querySelector(".busy-stop")?.addEventListener("click", () => this.busyStop?.());
    document.body.appendChild(el);
    return {
      say: (t) => (el.querySelector(".busy-text")!.textContent = t),
      close: () => {
        el.remove();
        this.busyNow = false;
        this.busyStop = null;
      },
    };
  }

  /** Solids likely to take a while to combine or draw (the busy dialog): 6 or more at once, or 400+ faces. */
  private heavy(bodies: Body[]): boolean {
    if (bodies.length >= 6) return true;
    let faces = 0;
    for (const b of bodies) faces += isBrep(b) ? mn.faceCount(b.shape) : 400; // (a mesh: heavy)
    return faces >= 400;
  }

  /**
   * Combine `toolIds` into `targetId` (keeps its id; a union is named after the solids joined — "spout+body", many:
   * "spout + 5 more" —, an intersection "Solid N", a subtraction keeps the target's name); one undo step.
   * A result in separate pieces (e.g. a bar cut through) becomes one body per piece: the largest
   * keeps the target's id. Returns the resulting body ids, or null (with a message, nothing changed)
   * if a union would leave solids that don't touch in one body. Throws on failure.
   */
  /** `keep`: the tool solids stay (Subtract with "Keep the clicked solid"). */
  private async applyBoolean(op: BooleanOp, targetId: number, toolIds: number[], label: string, keep = false, background = false, hollow = false): Promise<number[] | null> {
    const target = this.doc.get(targetId)!;
    const tools = toolIds.map((id) => this.doc.get(id)!);
    if (target.kind === "face" || tools.some((b) => b.kind === "face")) return await this.applyFaceBoolean(op, target, tools, label, keep);
    if (target.kind === "mesh" || tools.some((b) => b.kind === "mesh")) return await this.applyMeshBoolean(op, target, tools, label, keep);
    if (mn.goesNative(target.shape)) return await this.applyBooleanNative(op, targetId, toolIds, label, keep, hollow);
    if (hollow) throw new Error("Join hollow requires the native kernel");
    // A heavy one (`background`) in the background kernel: the app stays live, the busy dialog's Stop ends it
    // (mended: the background kernel's result, valid there, can come back here failing the check — see mended)
    const result = mended(background && this.bgKernel.ready
      ? solidFrom(await this.bgKernel.run({ op: "boolean", kind: op, target: serializeShape(this.solidOf(targetId, label)), tools: toolIds.map((id) => serializeShape(this.solidOf(id, label))) }))
      : booleanOp(op, this.solidOf(targetId, label), toolIds.map((id) => this.solidOf(id, label))));
    if (!this.doc.get(targetId) || toolIds.some((id) => !this.doc.get(id))) return null; // (gone meanwhile)
    if (result.faces.length === 0) throw new Error("result is empty (the solids do not overlap?)");
    // (broken even at 10× size — see booleanOp: not kept, e.g. a union that silently lost the second solid)
    if (!isValidShape(result)) throw new Error(`OpenCascade couldn't ${label.toLowerCase()} these solids exactly (the result came out broken) — nothing changed`);
    const pieces = solidPieces(result);
    if (op === "union" && pieces.length > 1) {
      // One body must be one solid: solids that don't touch stay separate objects.
      const main = pieces.find((p) => shapesTouch(p, this.solidOf(targetId, label))) ?? pieces[0];
      const apart = tools.filter((b) => !shapesTouch(main, this.solidOf(b.id, label)));
      const names = (apart.length ? apart : tools).map((b) => `"${b.name}"`);
      const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
      this.toast(`"${target.name}" and ${list} don't touch — nothing to join`, "error");
      return null;
    }
    const removed = new Set(keep ? [] : toolIds);
    const joined = [target, ...tools].map((b) => b.name).join("+");
    const name = op === "union" ? (joined.length <= 60 ? joined : `${target.name} + ${tools.length} more`)
      : op === "intersect" && !/^Solid \d+$/.test(target.name) ? this.doc.nextName("Solid") : target.name;
    // One body per piece, largest first (it keeps the target's id and name).
    const parts = pieces.length > 1 ? pieces.map((p) => ({ p, v: solidVolume(p) })).sort((a, b) => b.v - a.v).map(({ p }) => p) : [result];
    const extra = parts.slice(1).map((p) => inGroupOf(this.doc.makeBody(p, name), target));
    const next = this.doc.bodies
      .filter((b) => !removed.has(b.id))
      .flatMap((b) => (b.id === targetId ? [{ ...withShape(b, parts[0]), name }, ...extra] : [b]));
    this.doc.commit(next, label);
    this.toast(extra.length ? `${label}: "${name}" split into ${parts.length} solids` : `${label}: ${name}`);
    return [targetId, ...extra.map((b) => b.id)];
  }

  /** applyBoolean in the native doc kernel (kernel=native; mainNativeOps booleanBody — the same steps and messages). */
  private async applyBooleanNative(op: BooleanOp, targetId: number, toolIds: number[], label: string, keep: boolean, hollow = false): Promise<number[] | null> {
    const target = this.doc.get(targetId)!;
    const tools = toolIds.map((id) => this.doc.get(id)!);
    const r = await mn.booleanBody(hollow ? "unionHollow" : op, this.solidOf(targetId, label), toolIds.map((id) => this.solidOf(id, label)));
    if (!this.doc.get(targetId) || toolIds.some((id) => !this.doc.get(id))) return null; // (gone meanwhile)
    if ("empty" in r) throw new Error("result is empty (the solids do not overlap?)");
    if ("broken" in r) throw new Error(`OpenCascade couldn't ${label.toLowerCase()} these solids exactly (the result came out broken) — nothing changed`);
    if ("apart" in r) {
      const apart = r.apart.map((i) => tools[i]);
      const names = (apart.length ? apart : tools).map((b) => `"${b.name}"`);
      const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
      this.toast(`"${target.name}" and ${list} don't touch — nothing to join`, "error");
      return null;
    }
    const parts = r.parts;
    const removed = new Set(keep ? [] : toolIds);
    const joined = [target, ...tools].map((b) => b.name).join("+");
    const name = op === "union" ? (joined.length <= 60 ? joined : `${target.name} + ${tools.length} more`)
      : op === "intersect" && !/^Solid \d+$/.test(target.name) ? this.doc.nextName("Solid") : target.name;
    const extra = parts.slice(1).map((p) => inGroupOf(this.doc.makeBody(p, name), target));
    const next = this.doc.bodies
      .filter((b) => !removed.has(b.id))
      .flatMap((b) => (b.id === targetId ? [{ ...withShape(b, parts[0]), name }, ...extra] : [b]));
    this.doc.commit(next, label);
    this.toast(extra.length ? `${label}: "${name}" split into ${parts.length} solids` : `${label}: ${name}`);
    return [targetId, ...extra.map((b) => b.id)];
  }

  /**
   * Union / Subtract / Intersect with a mesh among them (Manifold — see meshBoolean): solids meshed first (their faces
   * kept), the result a mesh in the target's place — the target's faces keep their numbers. The tools are used up
   * (unless `keep`); pieces apart: one object each, largest first.
   */
  private async applyMeshBoolean(op: BooleanOp, target: Body, tools: Body[], label: string, keep: boolean): Promise<number[] | null> {
    if (!manifoldReady()) throw new Error(`${label}: the mesh tools are still loading — try again in a moment`);
    const asMesh = async (b: Body): Promise<TriMesh> => {
      if (b.kind === "mesh") return b.shape;
      if (b.kind !== "solid") throw new Error(notEditable(label, b));
      return meshOfSolidAsync(b.shape as Solid);
    };
    // (rustmesh's exact booleans first — see rustmesh.ts; else Manifold)
    const a = await asMesh(target), bs = await Promise.all(tools.map(asMesh));
    const fast = await rustBoolean(op, a, bs);
    const res = fast ? (fast.faceIds.length ? fast : null) : meshBoolean(op, a, bs, [target, ...tools].map((b) => `"${b.name}"`));
    if (!res) throw new Error(op === "intersect" ? "result is empty (they don't overlap)" : "result is empty");
    const parts = meshPieces(res, `"${target.name}"`).map((r) => new TriMesh(r.positions, r.faceIds ?? null));
    if (op === "union" && parts.length > 1) {
      // (as for solids: one body is one piece — apart ones aren't joined)
      this.toast(`"${target.name}" and ${tools.length === 1 ? `"${tools[0].name}"` : "the others"} don't touch — nothing to join`, "error");
      return null;
    }
    const joined = [target, ...tools].map((b) => b.name).join("+");
    const name = op === "union" ? (joined.length <= 60 ? joined : `${target.name} + ${tools.length} more`) : target.name;
    // (a new body: a solid target can't become a mesh in place — see withShape)
    const first: Body = { ...this.doc.makeBody(parts[0], "Mesh", "mesh"), name, ...(target.group ? { group: target.group } : {}), ...(target.look ? { look: target.look } : {}) };
    const extra = parts.slice(1).map((m) => inGroupOf(this.doc.makeBody(m, name, "mesh"), target));
    const removed = new Set(keep ? [] : tools.map((b) => b.id));
    this.doc.commit(this.doc.bodies.filter((b) => !removed.has(b.id)).flatMap((b) => (b.id === target.id ? [first, ...extra] : [b])), label);
    this.toast(extra.length ? `${label}: "${name}" split into ${parts.length} meshes` : `${label}: ${name} (a mesh)`);
    return [first.id, ...extra.map((b) => b.id)];
  }

  /**
   * Union / Subtract / Intersect of flat face objects on one plane (2D, quick: right here, not in the background):
   * the target keeps its id (the largest piece if it comes apart), the tools are used up (unless `keep`); one undo step.
   */
  private async applyFaceBoolean(op: BooleanOp, target: Body, tools: Body[], label: string, keep: boolean): Promise<number[] | null> {
    const mixed = [target, ...tools].find((b) => b.kind !== "face");
    if (mixed) throw new Error(`Booleans: all solids or all flat faces — "${mixed.name}" isn't a flat face`);
    // (kernel=native, all flat native face objects: in the doc kernel — not their faces read again in WASM)
    const all = [target, ...tools];
    if (nativeBodies() && all.every((b) => mn.goesNative(b.shape) && nx.nativeAllFlat(b.shape as Shape) === true)) {
      const parts = await nx.faceBooleanNative(op, target.shape as Shape, tools.map((b) => b.shape as Shape));
      if (all.some((b) => this.doc.get(b.id) !== b)) return null; // (changed meanwhile)
      if (!parts.length) throw new Error(op === "intersect" ? "Intersect: the faces don't overlap — nothing left" : "Subtract: nothing left of the face");
      return this.faceBooleanDone(op, target, tools, label, keep, parts);
    }
    if (op === "union" && [target, ...tools].some((b) => (b.shape as Shape).faces.some((f) => f.geomType !== "PLANE"))) return this.sewFaceObjects(target, tools, label, keep);
    const faces = flatFaceBoolean(op, this.brep(target.id), tools.map((b) => this.brep(b.id)));
    // One body per face, largest first (it keeps the target's id and name)
    const parts = faces.map((f) => ({ f, a: faceInfo(f, f.hashCode)?.area ?? 0 })).sort((a, b) => b.a - a.a).map(({ f }) => f);
    return this.faceBooleanDone(op, target, tools, label, keep, parts as unknown as Shape[]);
  }

  /** applyFaceBoolean's result (`parts`: its faces, largest first) into the document: one undo step. */
  private faceBooleanDone(op: BooleanOp, target: Body, tools: Body[], label: string, keep: boolean, parts: Shape[]): number[] | null {
    if (op === "union" && parts.length > 1) {
      this.toast(`"${target.name}" and ${tools.length === 1 ? `"${tools[0].name}"` : "the others"} don't touch — nothing to join`, "error");
      return null;
    }
    const joined = [target, ...tools].map((b) => b.name).join("+");
    const name = op === "union" ? (joined.length <= 60 ? joined : `${target.name} + ${tools.length} more`) : target.name;
    const extra = parts.slice(1).map((f) => inGroupOf(this.doc.makeBody(f, name, "face"), target));
    const removed = new Set(keep ? [] : tools.map((b) => b.id));
    this.doc.commit(
      this.doc.bodies.filter((b) => !removed.has(b.id)).flatMap((b) => (b.id === target.id ? [{ ...withShape(b, parts[0]), name }, ...extra] : [b])),
      label,
    );
    this.toast(extra.length ? `${label}: "${name}" split into ${parts.length} faces` : `${label}: ${name}`);
    return [target.id, ...extra.map((b) => b.id)];
  }

  /**
   * Union of face objects with curved ones among them: sewn into one surface (sewFaces — a sphere and a cone stay two
   * faces of it, their edge shared), the target's id and the joined name; the tools used up (unless `keep`). Shift+H
   * then closes it into a solid.
   */
  private sewFaceObjects(target: Body, tools: Body[], label: string, keep: boolean): number[] {
    const shell = sewFaces([target, ...tools].map((b) => this.brep(b.id)));
    const joined = [target, ...tools].map((b) => b.name).join("+");
    const name = joined.length <= 60 ? joined : `${target.name} + ${tools.length} more`;
    const removed = new Set(keep ? [] : tools.map((b) => b.id));
    this.doc.commit(this.doc.bodies.filter((b) => !removed.has(b.id)).map((b) => (b.id === target.id ? { ...withShape(b, shell), name } : b)), label);
    this.toast(`${label}: "${name}" — sewn into one surface (${shell.faces.length} faces, their edges shared) · Shift+H closes it into a solid`);
    return [target.id];
  }

  /** A + key + B (+ C ...): each click on another solid applies the operation to A right away. */
  private pickBooleanTool(op: BooleanOp, targetId: number, label: string, hollow = false): void {
    const target = this.doc.get(targetId);
    if (!target) return;
    const verb = op === "subtract" ? "subtract from" : op === "union" ? "join with" : "intersect with";
    let count = 0;
    const msg = () =>
      `${label}: click a solid to ${verb} "${target.name}" (or a group / object in the Bodies panel)` + (count ? ` (${count} done) · keep clicking for more` : "") +
      " · Esc / Enter / empty click to finish";
    const pickAt = (e: PointerEvent) => {
      const p = this.viewport.pick(e.clientX, e.clientY, "body");
      return p && p.body !== targetId ? p.body : null;
    };
    /** Subtract: the solids clicked so far (used up, unless "Keep the clicked solid" brought them back). */
    const used: Body[] = [];
    /** Array / circular copy records of the used-up solids (dropped with them; Keep brings them back too). */
    const usedRecords: ArrayRecord[] = [];
    let keep = false;
    const panel = this.toolPanel(label, { label: "Done ⏎", primary: true }, () => finish());
    const showPanel = () =>
      panel.set(
        // Pro layout: just the target, the count and the option.
        `<div>Target: <b>${escapeHtml(target.name)}</b></div>` +
          (isPro() ? "" : `<div class="tp-tip">Click a solid to ${verb} it — or a group / object in the Bodies panel. Keep clicking for more.</div>`) +
          (isPro() && !count ? "" : `<div class="tp-count">${count ? `${count} done` : "None yet"}</div>`) +
          (used.length ? `<label class="tp-check"><input type="checkbox" data-act="keep"${keep ? " checked" : ""}> Keep the clicked solid</label>` : "") +
          (isPro() ? "" : `<div class="tp-tip">Done, Enter, Esc or a click on empty space finishes.</div>`),
      );
    /** Bring the clicked solids back (keep on), or take them away again (one undo step). */
    const setKeep = (on: boolean) => {
      keep = on;
      const ids = new Set(used.map((b) => b.id));
      // (bringing solids back means drawing them all again: the busy dialog if that will take a while)
      this.runBusy(on && this.viewport.drawCost(used.map((b) => b.shape)) > BUSY_DRAW_MS, `Bringing back ${used.length} solid${used.length > 1 ? "s" : ""}…`, () => {
        const others = this.doc.bodies.filter((b) => !ids.has(b.id));
        const arrays = on ? [...this.doc.arrays, ...usedRecords.filter((r) => !this.doc.arrays.includes(r))] : this.doc.arrays;
        this.doc.commit(on ? [...others, ...used] : others, on ? "Keep clicked solid" : "Use up clicked solid", this.doc.guides, this.doc.dimensions, arrays);
        show(null);
        showPanel();
      });
    };
    panel.body.addEventListener("change", (e) => {
      const box = e.target as HTMLInputElement;
      if (box.dataset.act === "keep") setKeep(box.checked);
    });
    const show = (hover: number | null) =>
      this.viewport.setHighlight([{ kind: "body", body: targetId, id: 0 }], hover === null ? null : { kind: "body", body: hover, id: 0 });
    /** Union: does solid `id` touch the result so far? (by id; forgotten when the result changes — boxes apart: no, without the kernel) */
    const touching = new Map<number, boolean>();
    let touchFor: Body | undefined;
    /** The last pointer move (a native answer of `touches` redoes the hover with it). */
    let lastMove: PointerEvent | null = null;
    /** Union of two flat discs, touching or not: the belt round them (rustocc flat_face_boolean). */
    const belt = (a: Body, b: Body) => op === "union" && a.kind === "face" && b.kind === "face" && !!nx.nativeDisc(a.shape as Shape) && !!nx.nativeDisc(b.shape as Shape);
    const touches = (id: number): boolean => {
      const t = this.doc.get(targetId), b = this.doc.get(id);
      if (!t || !b || !isBrep(t) || !isBrep(b)) return true; // (not a solid: applyBoolean says why)
      if (belt(t, b)) return true;
      if (t !== touchFor) touching.clear(), (touchFor = t);
      let yes = touching.get(id);
      if (yes === undefined && mn.goesNative(t.shape) && mn.goesNative(b.shape)) {
        // (kernel=native: asked of the doc kernel — touching meanwhile; the hover done again when it has come)
        touching.set(id, true);
        void mp.touchesAsync(t.shape, b.shape).then((v) => {
          if (touchFor !== t) return;
          touching.set(id, v);
          if (this.tool === tool && lastMove) tool.move(lastMove);
        }, () => {});
        return true;
      }
      if (yes === undefined) {
        const [a0, a1] = t.shape.boundingBox.bounds, [b0, b1] = b.shape.boundingBox.bounds;
        const tol = 1e-3;
        yes = [0, 1, 2].every((k) => a0[k] <= b1[k] + tol && b0[k] <= a1[k] + tol);
        try {
          if (yes) yes = shapesTouch(t.shape, b.shape);
        } catch {
          yes = true; // (can't tell: the join itself checks)
        }
        touching.set(id, yes);
      }
      return yes;
    };
    /** Two solids touch: natively (the touches row) if both are native bodies, else kernel.ts shapesTouch. */
    const touchPair = (a: Body, b: Body): Promise<boolean> =>
      mn.goesNative(a.shape) && mn.goesNative(b.shape) ? mp.touchesAsync(a.shape as Shape, b.shape as Shape) : Promise.resolve(shapesTouch(a.shape as Shape, b.shape as Shape));
    /** Union: of `ids`, those not joined to the result even through each other (a group touching in a chain is fine). */
    const apartOf = async (ids: number[]): Promise<number[]> => {
      if (op !== "union") return [];
      const t = this.doc.get(targetId);
      // (the result's own check first — the hover's answers kept; a solid or face that isn't a B-rep: applyBoolean says why)
      const first = await Promise.all(ids.map(async (id) => {
        const b = this.doc.get(id), known = t === touchFor ? touching.get(id) : undefined;
        if (!t || !b || !isBrep(t) || !isBrep(b) || belt(t, b)) return true;
        return known ?? (await touchPair(t, b).catch(() => true));
      }));
      const joined = ids.filter((_, i) => first[i]);
      let left = ids.filter((_, i) => !first[i]);
      for (let grew = joined.length > 0; grew && left.length; ) {
        grew = false;
        const next: number[] = [];
        for (const id of left) {
          const b = this.doc.get(id);
          let near = false;
          if (b && isBrep(b)) {
            for (const j of joined) {
              const o = this.doc.get(j);
              if (o && isBrep(o) && (await touchPair(o, b).catch(() => true))) {
                near = true;
                break;
              }
            }
          }
          if (near) joined.push(id), (grew = true);
          else next.push(id);
        }
        left = next;
      }
      return left;
    };
    const finish = () => {
      this.endTool();
      this.setSelection(this.doc.get(targetId) ? [{ kind: "body", body: targetId, id: 0 }] : []);
    };
    /** Apply with these solids (a click in the viewport: one; in the Bodies panel: one, or a whole group). */
    const apply = (ids: number[]) => {
      ids = ids.filter((id) => id !== targetId);
      if (!ids.length) return;
      const faceTarget = this.doc.get(targetId)?.kind === "face";
      const odd = ids.map((id) => this.doc.get(id)).find((b) => (b?.kind === "face") !== faceTarget);
      if (odd) {
        this.toast(`Booleans: all solids or all flat faces — "${faceTarget ? (this.doc.get(targetId)?.name ?? target.name) : odd.name}" is a flat face (Push/Pull it first to combine it with a solid)`, "error");
        return;
      }
      // Union: a solid apart from the result is refused before joining (the join can take a while)
      void apartOf(ids).then((far) => {
        const apart = far.map((id) => `"${this.doc.get(id)!.name}"`);
        if (apart.length) {
          const list = apart.length === 1 ? apart[0] : `${apart.slice(0, -1).join(", ")} and ${apart[apart.length - 1]}`;
          this.toast(`"${this.doc.get(targetId)?.name ?? target.name}" and ${list} don't touch — nothing to join`, "error");
          return;
        }
        join(ids);
      }, (e) => this.fail(e));
    };
    /** apply's join, the solids checked. */
    const join = (ids: number[]) => {
      // (always in the background: see boolean)
      this.runBusy(true, `${label === "Subtract" ? "Subtracting" : label === "Intersect" ? "Intersecting" : "Joining"} ${ids.length} solid${ids.length > 1 ? "s" : ""}…`, async () => {
        try {
          const tools = ids.map((id) => this.doc.get(id)!);
          const records = this.doc.arrays.filter((r) => [...r.sources, ...r.copies].some((id) => ids.includes(id)));
          if (await this.applyBoolean(op, targetId, ids, label, op === "subtract" && keep, true, hollow)) {
            if (op === "subtract") usedRecords.push(...records.filter((r) => !usedRecords.includes(r)));
            count += ids.length;
            if (op === "subtract") used.push(...tools);
          }
        } catch (err) {
          if (err instanceof JobCancelled) this.toast(`${label} stopped — nothing changed`);
          else this.fail(err);
        }
        show(null);
        this.hint(msg());
        showPanel();
      });
    };
    const tool: Tool = {
      name: label,
      move: (e) => {
        lastMove = e;
        const id = pickAt(e);
        const bad = id !== null && op === "union" && !touches(id);
        show(bad ? null : id);
        this.viewport.canvas.style.cursor = bad ? "not-allowed" : "pointer";
        this.hint(bad ? `${label}: "${this.doc.get(id)!.name}" doesn't touch "${this.doc.get(targetId)?.name ?? target.name}" — nothing to join` : msg());
      },
      down: (e) => {
        const id = pickAt(e);
        if (id === null) return finish();
        apply([id]);
      },
      key: (e) => {
        if (e.key === "Enter" || e.key === " ") {
          finish();
          return true;
        }
        return false;
      },
      dispose: () => {
        if (this.outlinerPick === apply) this.outlinerPick = null;
        panel.remove();
      },
    };
    this.setMode("body");
    this.startTool(tool);
    this.outlinerPick = apply;
    this.viewport.canvas.style.cursor = "pointer";
    show(null);
    this.hint(msg());
    showPanel();
    this.toast(`${label} tool: click solids to ${verb} "${target.name}" — or a group in the Bodies panel · Esc to finish`);
  }

  // ================================================================ transforms

  private startTransform(mode: "translate" | "rotate", keep = false, pivot?: V3, frame?: GizmoFrame): void {
    pivot ??= keep ? this.xf?.pivot : undefined;
    frame ??= keep ? this.xf?.frame : undefined;
    if (mode !== "translate") frame = undefined; // (rotate: world axes, for now)
    if (!keep) {
      this.endTool();
      this.cancelOp();
      this.lastXf = null;
      this.repeatOps = [];
      this.placing = null; // a new move session is its own undo step (Duplicate sets it again after this)
    }
    // (keeping the gizmo: on the bodies it was on, should the selection have gone)
    let ids = this.selectedBodyIds();
    if (!ids.length && keep && this.xf) ids = this.xf.ids.filter((id) => this.doc.get(id));
    if (!ids.length) {
      this.toast(`${mode === "translate" ? "Move" : "Rotate"}: select one or more solids first`, "error");
      return;
    }
    const xf = (this.xf = { mode, ids, pivot, frame });
    const turnedHint = (d: V3) => {
      const [x, y, z] = this.viewport.toGizmoAxes(d).map((n) => +n.toFixed(3));
      const steps = this.snap > 0 ? this.viewport.stepTip(`${this.snap} mm steps`) : "free";
      const off = x || y ? ` (off the axis: X ${x}, Y ${y})` : "";
      return `Slide along the dashed axis: drag the blue arrow (${steps}) · moved ${z} mm${off} · Tab: type mm · Enter/Esc: done`;
    };
    const show = () => {
      this.viewport.startTransform(mode, ids, this.snap, (r) => this.applyTransform(r), pivot, frame ? (d) => this.hint(turnedHint(d)) : undefined, frame);
      this.renderToolbarState();
      this.hint(frame ? turnedHint([0, 0, 0]) : `${mode === "translate" ? "Move" : "Rotate"}: drag the gizmo handles (${this.viewport.snapTip("grid / 5° / points")})${mode === "translate" ? " · click a round or slanted edge: slide along its axis / the edge" : " · Shift: turn finely"} · Tab: type exact values · Enter/Esc: done`);
    };
    // (native bodies: their exact boxes from the doc kernel first — the gizmo sits on them; big ones' full facts
    // aren't asked for, and their replicad shapes aren't made for it — the gizmo shown when they've come)
    const unboxed = nativeBodies() ? ids.map((id) => this.doc.get(id)).filter((b) => !!b && b.kind !== "mesh" && isNShape(b.shape) && !mn.knownBox(b.shape)) : [];
    if (unboxed.length) {
      const version = this.doc.version;
      void Promise.all(unboxed.map((b) => mn.boundsAsync(b!.shape as Shape))).then(() => this.xf === xf && this.doc.version === version && show(), (e) => this.fail(e));
      return;
    }
    show();
  }

  /** G with edges selected: drag them with the gizmo, reshaping their (flat-faced) solids. */
  private startEdgeMove(keep = false, checked?: { ok: boolean; ends: [V3, V3] | null }): void {
    if (!keep) {
      this.endTool();
      this.cancelOp();
      this.lastXf = null;
      this.repeatOps = [];
    }
    const edges = this.selection.filter((s) => s.kind === "edge");
    const bodies = [...new Set(edges.map((s) => s.body))];
    // (kernel=native: whether they can move asked of the doc kernel, the first one's ends from its facts — then here again)
    if (!checked && edges.length && bodies.every((id) => mn.goesNative(this.doc.get(id)?.shape))) {
      const sel = this.selection;
      void Promise.all(bodies.map((id) => {
        const b = this.doc.get(id)!;
        return b.kind === "solid" ? nf.canMoveEdgesAsync(b.shape as Shape, edges.filter((s) => s.body === id).map((s) => s.id)) : false;
      })).then((oks) => {
        if (this.selection !== sel) return;
        this.startEdgeMove(true, { ok: oks.every(Boolean), ends: this.edgeEndsNow(edges[0]) });
      }, (e) => this.fail(e));
      return;
    }
    const ok = checked ? checked.ok : edges.length > 0 && bodies.every((id) => {
      const b = this.doc.get(id);
      return b?.kind === "solid" && canMoveEdges(b.shape, new Set(edges.filter((s) => s.body === id).map((s) => s.id)));
    });
    const ends = !ok ? null : checked ? checked.ends : edgeEnds(this.brep(edges[0].body), edges[0].id);
    if (!ends) {
      this.stopTransform();
      this.toast(MOVE_EDGE_REFUSED, "error");
      return;
    }
    const mid: V3 = [(ends[0][0] + ends[1][0]) / 2, (ends[0][1] + ends[1][1]) / 2, (ends[0][2] + ends[1][2]) / 2];
    this.edgePreview = null;
    this.viewport.clearGhost();
    this.xf = { mode: "translate", ids: [], pivot: mid, edges };
    this.viewport.startTransform("translate", [], this.snap, (r) => r.type === "translate" && this.applyEdgeMove(r.vector, true), mid, (d) => this.previewEdgeMove(d));
    this.renderToolbarState();
    this.hint(`Move edge: drag the gizmo (${this.viewport.snapTip("grid / points")}) · Tab: exact offset · Enter/Esc: done`);
  }

  /** G with a guide line selected: move it with the gizmo (Ctrl snaps to points, other guides, axes). */
  private startGuideMove(keep = false): void {
    if (!keep) {
      this.endTool();
      this.cancelOp();
      this.lastXf = null;
      this.repeatOps = [];
    }
    const g = this.selGuide;
    const guide = this.doc.guides[g];
    if (!guide) return this.stopTransform();
    const mid = this.viewport.guidePivot(guide.a, guide.b);
    this.xf = { mode: "translate", ids: [], pivot: mid, guide: g };
    this.viewport.snapSkipGuide = g;
    this.viewport.startTransform("translate", [], this.snap, (r) => r.type === "translate" && this.applyGuideMove(r.vector, true), mid, (d) => this.previewGuideMove(d));
    this.renderToolbarState();
    this.hint(`Move guide: drag the gizmo (${this.viewport.snapTip("grid / points / other guides")}) · Tab: exact offset · Enter/Esc: done`);
  }

  private movedGuides(v: V3): { a: V3; b: V3 }[] {
    const g = this.xf?.guide ?? -1;
    const add = (p: V3): V3 => [p[0] + v[0], p[1] + v[1], p[2] + v[2]];
    return this.doc.guides.map((gd, i) => (i === g ? { ...gd, a: add(gd.a), b: add(gd.b) } : gd));
  }

  private previewGuideMove(d: V3): void {
    if (this.xf?.guide === undefined) return;
    this.viewport.setGuides(this.movedGuides(d), this.selGuide, -1);
    this.hint(`Move guide: Δ ${d.map((n) => +n.toFixed(2)).join(", ")} · release to apply · Tab: exact offset · Enter/Esc: done`);
  }

  private applyGuideMove(v: V3, dragged = false): void {
    if (this.xf?.guide === undefined) return;
    if (Math.hypot(...v) > 1e-12) {
      this.doc.setGuides(this.movedGuides(v), "Move guide");
      this.lastGuideMove = dragged ? { v, guide: this.xf.guide, version: this.doc.version } : null;
    }
    this.startGuideMove(true); // the gizmo follows the guide for the next drag
  }

  /** An edge's ends: a native body's from its facts, else kernel.ts edgeEnds. */
  private edgeEndsNow(e: SelItem): [V3, V3] | null {
    const b = this.doc.get(e.body), v = b && nativeView(b.shape);
    if (!v) return edgeEnds(this.brep(e.body), e.id);
    const f = v.info.edges[mn.placeOf(b!.shape as Shape, "edge", e.id)];
    return f?.start && f.end ? [f.start, f.end] : null;
  }

  /** The native bodies' solids reshaped by moving `edges` by `d` (the moveEdges row), keyed by body id; a preview unless `keep`. */
  private async edgeMoveShapesAsync(edges: SelItem[], d: V3, keep: boolean): Promise<Map<number, Shape>> {
    const byBody = new Map<number, number[]>();
    for (const e of edges) byBody.set(e.body, [...(byBody.get(e.body) ?? []), e.id]);
    return new Map(await Promise.all([...byBody].map(async ([id, ids]) => [id, await nf.edgesMoved(this.doc.get(id)!.shape as Shape, ids, d, keep)] as const)));
  }
  /** Native edge-move previews: the one being worked out, the newest offset asked meanwhile (latest wins). */
  private edgeJob: { busy: boolean; next: V3 | null } = { busy: false, next: null };

  /** The solids reshaped by moving `edges` by `d`, keyed by body id. Throws if a solid can't take it. */
  private edgeMoveShapes(edges: SelItem[], d: V3): Map<number, Shape> {
    const byBody = new Map<number, Set<number>>();
    for (const e of edges) byBody.set(e.body, (byBody.get(e.body) ?? new Set<number>()).add(e.id));
    const out = new Map<number, Shape>();
    for (const [id, ids] of byBody) out.set(id, moveEdges(this.doc.get(id)!.shape as Solid, ids, d));
    return out;
  }

  private previewEdgeMove(d: V3): void {
    // (kernel=native: in the doc kernel, one at a time — the newest offset next)
    const xe = this.xf?.edges;
    if (xe && xe.every((e) => mn.goesNative(this.doc.get(e.body)?.shape))) {
      this.edgeJob.next = d;
      if (this.edgeJob.busy) return;
      const run = () => {
        const v = this.edgeJob.next, edges = this.xf?.edges;
        this.edgeJob.next = null;
        if (!v || !edges) return void (this.edgeJob.busy = false);
        this.edgeJob.busy = true;
        void this.edgeMoveShapesAsync(edges, v, false).then((shapes) => {
          if (this.xf?.edges !== edges) return;
          this.viewport.showGhost(shapes);
          this.hint(`Move edge: Δ ${v.map((n) => +n.toFixed(2)).join(", ")} · release to apply · Tab: exact offset · Enter/Esc: done`);
        }, (e) => {
          if (this.xf?.edges !== edges) return;
          this.viewport.clearGhost();
          this.hint(`Move edge: ${errorMessage(e)}`);
        }).finally(run);
      };
      return run();
    }
    const queued = this.edgePreview !== null;
    this.edgePreview = d;
    if (queued) return;
    requestAnimationFrame(() => {
      const v = this.edgePreview;
      this.edgePreview = null;
      if (!v || !this.xf?.edges) return;
      try {
        this.viewport.showGhost(this.edgeMoveShapes(this.xf.edges, v));
        this.hint(`Move edge: Δ ${v.map((n) => +n.toFixed(2)).join(", ")} · release to apply · Tab: exact offset · Enter/Esc: done`);
      } catch (e) {
        this.viewport.clearGhost();
        this.hint(`Move edge: ${errorMessage(e)}`);
      }
    });
  }

  private applyEdgeMove(v: V3, dragged = false): void {
    const edges = this.xf?.edges;
    if (!edges) return;
    this.edgePreview = null;
    this.edgeJob.next = null;
    this.viewport.clearGhost();
    // (kernel=native: the doc kernel's solids; the moved edges found again there — edgeBetween)
    if (edges.every((e) => mn.goesNative(this.doc.get(e.body)?.shape))) {
      const before = edges.map((e) => ({ body: e.body, ends: this.edgeEndsNow(e) })), version = this.doc.version;
      void this.edgeMoveShapesAsync(edges, v, true).then(async (shapes) => {
        if (this.doc.version !== version) return;
        this.doc.replaceShapes(shapes, edges.length > 1 ? "Move edges" : "Move edge");
        const now = this.doc.version;
        const add = (p: V3): V3 => [p[0] + v[0], p[1] + v[1], p[2] + v[2]];
        const next = (await Promise.all(before.map(async ({ body, ends }): Promise<SelItem[]> => {
          const b = this.doc.get(body);
          const id = b && isBrep(b) && ends ? await nf.edgeBetweenAsync(b.shape as Shape, add(ends[0]), add(ends[1])) : null;
          return id !== null ? [{ kind: "edge", body, id }] : [];
        }))).flat();
        if (this.doc.version !== now) return;
        this.lastEdgeMove = dragged ? { v, edges, after: next, version: now } : null;
        this.setSelection(next);
        if (!next.length) this.toast("Edge moved (it merged into a neighbouring face)");
      }, (e) => {
        this.toast(errorMessage(e), "error");
        this.startEdgeMove(true); // gizmo back on the unchanged edge
      });
      return;
    }
    let shapes: Map<number, Shape>;
    try {
      shapes = this.edgeMoveShapes(edges, v);
    } catch (e) {
      this.toast(errorMessage(e), "error");
      this.startEdgeMove(true); // gizmo back on the unchanged edge
      return;
    }
    const before = edges.map((e) => ({ body: e.body, ends: edgeEnds(this.brep(e.body), e.id) }));
    this.doc.replaceShapes(shapes, edges.length > 1 ? "Move edges" : "Move edge");
    const version = this.doc.version;
    // Keep the moved edges selected (their ids change with the rebuilt solid); the gizmo follows them.
    const add = (p: V3): V3 => [p[0] + v[0], p[1] + v[1], p[2] + v[2]];
    const next = before.flatMap(({ body, ends }): SelItem[] => {
      const b = this.doc.get(body), shape = b && isBrep(b) ? b.shape : null;
      const id = shape && ends ? edgeBetween(shape, add(ends[0]), add(ends[1])) : null;
      return id !== null && id !== undefined ? [{ kind: "edge", body, id }] : [];
    });
    this.lastEdgeMove = dragged ? { v, edges, after: next, version } : null;
    this.setSelection(next);
    if (!next.length) this.toast("Edge moved (it merged into a neighbouring face)");
  }

  /** Why Divide face can't work on this body (shown to the user), or null if it can. */
  private divideRefusal(bodyId: number): string | null {
    const body = this.doc.get(bodyId);
    if (!body) return "Divide face: click an edge of a solid";
    if (body.kind === "face") return `Divide face works on solids only — "${body.name}" is a flat face. Push/Pull it (P) into a solid first.`;
    if (body.kind === "mesh") return `Divide face can't edit "${body.name}" — it's an imported STL mesh`;
    return null;
  }

  /**
   * Divide face: draw lines across flat faces, one after another (each its own undo step); Done / Enter / Esc ends,
   * the new edges left selected (G lifts them, e.g. a ridge into a gable).
   */
  private startDivideFace(): void {
    this.endInteractions();
    const shapeOf = (id: number) => {
      const b = this.doc.get(id);
      return b && isBrep(b) ? b.shape : null;
    };
    const made: { body: number; a: V3; b: V3 }[] = [];
    const finish = async () => {
      this.endTool();
      // (the edges found again on the final shapes: a later line can cut an earlier one in pieces; undone ones are gone —
      // kernel=native: in the doc kernel, the edgesOnSegment row)
      const version = this.doc.version;
      const edges = (await Promise.all(made.map(async ({ body, a, b }) => {
        const shape = shapeOf(body);
        if (!shape) return [];
        const ids = mn.goesNative(shape) ? await nf.edgesOnSegmentAsync(shape as Shape, a, b, 1e-3).catch(() => []) : edgesOnSegment(shape, a, b, 1e-3);
        return ids.map((id): SelItem => ({ kind: "edge", body, id }));
      }))).flat().filter((s, i, all) => all.findIndex((x) => x.body === s.body && x.id === s.id) === i);
      if (!made.length || this.doc.version !== version) return;
      this.setMode("edge");
      this.setSelection(edges);
      this.toast(`${made.length} line${made.length > 1 ? "s" : ""} drawn — G moves the new edge${edges.length > 1 ? "s" : ""}`);
    };
    const panel = this.toolPanel("Divide face", { label: "Done ⏎", primary: true }, finish);
    const tool = new DivideFaceTool(this, (id, a, b) => {
      const done = this.divideFace(id, a, b);
      const took = (ok: boolean) => (ok && made.push({ body: id, a, b }), ok);
      return done instanceof Promise ? done.then(took) : took(done);
    }, (id) => this.divideRefusal(id), shapeOf, (st) => {
      if (!st) return panel.remove();
      panel.set(
        `<div class="tp-count">${st.lines ? `${st.lines} line${st.lines > 1 ? "s" : ""} drawn` : "No lines yet"}</div>` +
          (isPro() ? "" : `<div class="tp-tip">${st.started ? "Click the end point on another edge of the same face — near X / Y / Z it locks parallel. Esc drops the start." : "Click a point on an edge of a flat face (corners / midpoints snap), then the end point. Keep drawing for more lines."}</div>` +
            `<div class="tp-tip">Done, Enter or Esc finishes.</div>`),
      );
    }, finish);
    this.startTool(tool.start());
  }

  /**
   * A guide line selected, Shift+P: the flat faces of the solids it runs across divided along it, and the faces on their
   * other side (facing the other way: the same line moved straight through — a profile's back) — one undo step; shown,
   * unlocked solids; the guide stays selected (G moves it out of the way).
   */
  private divideByGuide(): void {
    const guide = this.doc.guides[this.selGuide];
    if (!guide) return;
    this.endInteractions();
    const d = new THREE.Vector3(...guide.b).sub(new THREE.Vector3(...guide.a)).normalize().toArray();
    // (the guide's line through a solid's bounds at all — quick, before looking at its faces)
    const nearLine = (lo: V3, hi: V3): boolean => {
      const e = 1e-3 * Math.max(1, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
      let t0 = -Infinity, t1 = Infinity;
      for (let i = 0; i < 3; i++) {
        if (Math.abs(d[i]) < 1e-12) {
          if (guide.a[i] < lo[i] - e || guide.a[i] > hi[i] + e) return false;
          continue;
        }
        const u = (lo[i] - e - guide.a[i]) / d[i], v = (hi[i] + e - guide.a[i]) / d[i];
        t0 = Math.max(t0, Math.min(u, v));
        t1 = Math.min(t1, Math.max(u, v));
      }
      return t0 <= t1;
    };
    const changed = new Map<number, Shape>(), made: { body: number; a: V3; b: V3 }[] = [];
    let why = "";
    for (const body of this.doc.bodies) {
      if (body.kind !== "solid" || !isBrep(body) || body.locked || this.hidden.has(body.id) || !nearLine(...roughBounds(body.shape))) continue;
      let shape = body.shape as Solid;
      const split = (spans: [V3, V3, V3][]) => {
        for (const [a, b] of spans) {
          try {
            shape = splitFaceByLine(shape, a, b);
            made.push({ body: body.id, a, b });
          } catch (e) {
            why = errorMessage(e);
          }
        }
      };
      const own = guideSpans(shape, guide.a, guide.b);
      split(own);
      // The other side: each plane facing the other way, the guide moved onto it along the normal
      const dot = (p: V3, q: V3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
      for (const n of own.map((x) => x[2]).filter((n, i, all) => all.findIndex((m) => dot(m, n) > 1 - 1e-9) === i)) {
        const offsets = new Set<number>();
        for (const f of shape.faces) {
          if (f.geomType !== "PLANE" || dot(f.normalAt(f.center).normalized().toTuple() as V3, n) > -1 + 1e-9) continue;
          const c = f.center.toTuple() as V3;
          offsets.add(+dot([c[0] - guide.a[0], c[1] - guide.a[1], c[2] - guide.a[2]], n).toFixed(6));
        }
        for (const k of offsets) {
          const move = (p: V3): V3 => [p[0] + n[0] * k, p[1] + n[1] * k, p[2] + n[2] * k];
          split(guideSpans(shape, move(guide.a), move(guide.b)).filter((x) => dot(x[2], n) < -1 + 1e-9));
        }
      }
      if (shape !== body.shape) changed.set(body.id, shape);
    }
    if (!changed.size) return this.toast(why || "Shift+P on a guide line divides the flat faces of solids it runs across — this one runs across none (draw it on a face)", "error");
    this.doc.replaceShapes(changed, "Divide face by guide");
    // (the guide stays selected: G moves it out of the way)
    this.setSelection([]);
    this.showGuides();
    this.hint("Guide line selected · G moves it · Shift+D copies it · Shift+P divides the faces it runs across · Del removes it");
    this.toast(`Face${made.length > 1 ? "s" : ""} divided along the guide${why ? ` (not all: ${why})` : ""} — G moves the guide line`);
  }

  /**
   * Divide face: split the face under the line a–b (one undo step); false (said why) if it can't. kernel=native: in the
   * doc kernel (the splitFaceByLine row) — its answer as a promise.
   */
  private divideFace(bodyId: number, a: V3, b: V3): boolean | Promise<boolean> {
    const why = this.divideRefusal(bodyId);
    if (why) return this.toast(why, "error"), false;
    const body = this.doc.get(bodyId)!;
    if (mn.goesNative(body.shape as Geom | undefined)) {
      const version = this.doc.version;
      return nf.splitByLine(body.shape as Shape, a, b).then((s) => {
        if (this.doc.version !== version) return false;
        this.doc.replaceShapes(new Map([[bodyId, s]]), "Divide face");
        return true;
      }, (e) => (this.toast(errorMessage(e), "error"), false)); // (the tool kept: the user can retry)
    }
    let shape: Solid;
    try {
      shape = splitFaceByLine(body.shape as Solid, a, b);
    } catch (e) {
      return this.toast(errorMessage(e), "error"), false; // keep the tool so the user can retry
    }
    this.doc.replaceShapes(new Map([[bodyId, shape]]), "Divide face");
    return true;
  }

  /** Adjacent flat faces of an edge, each with the edge seen from that face. */
  private edgeSides(bodyId: number, edgeId: number): EdgeSides | null {
    const b = this.doc.get(bodyId);
    if (!b || !isBrep(b)) return null;
    // (kernel=native: from the doc kernel — the edgeSides row — the first time asked: none till it has come)
    if (mn.goesNative(b.shape)) {
      const got = nf.edgeSidesNow(b.shape as Shape, edgeId);
      return got?.length ? { bodyId, faces: got } : null;
    }
    // (only the faces the edge bounds: a solid of thousands of faces took seconds per edge hovered)
    const faces = edgeFaceIds(b.shape, edgeId).flatMap((faceId) => {
      const ref = faceRefEdges(b.shape, faceId)?.edges.find((e) => e.id === edgeId);
      return ref ? [{ faceId, ref }] : [];
    });
    return faces.length ? { bodyId, faces } : null;
  }

  /** Measure (=): hover a point, edge or face to see its sizes in the HUD. */
  private startMeasure(): void {
    const shapeOf = (id: number) => {
      const b = this.doc.get(id);
      return b && isBrep(b) ? b.shape : null;
    };
    const dims = {
      preview: (d: Dimension | null) => this.showDimensions(d),
      add: (d: Dimension) => {
        this.doc.setDimensions([...this.doc.dimensions, d], "Add dimension");
        this.toast("Dimension added — click its text to select it, Del removes it");
      },
      count: () => this.doc.dimensions.length,
      clear: () => {
        const n = this.doc.dimensions.length;
        if (!n) return;
        this.selDim = -1;
        this.doc.setDimensions([], "Delete all dimensions");
        this.toast(`Deleted ${n} dimension${n > 1 ? "s" : ""} — Ctrl+Z brings ${n > 1 ? "them" : "it"} back`);
      },
    };
    this.startTool(new MeasureTool(this, shapeOf, (item) => this.viewport.setHighlight(this.selection, item), () => this.endTool(), dims).start());
  }

  /** Label (+): click where the arrow points, then where the text goes; it reads "Label" (double-click it to type). */
  private startLabel(): void {
    const dims = {
      preview: (d: Dimension | null) => this.showDimensions(d),
      add: (d: Dimension) => {
        this.endTool();
        this.doc.setDimensions([...this.doc.dimensions, d], "Add label");
        this.selectDimension(this.doc.dimensions.length - 1);
      },
    };
    this.startTool(new LabelTool(this, dims).start());
  }

  /** Type a label's text in place (double-click on it); an empty one goes back to "Label". */
  private editLabel(i: number): void {
    const d = this.doc.dimensions[i];
    if (d?.kind !== "label") return;
    this.viewport.editLabel(i, (text) => {
      const t = text?.trim() || LABEL_TEXT;
      if (text === null || t === (d.text || LABEL_TEXT) || this.doc.dimensions[i] !== d) return this.showDimensions();
      this.doc.setDimensions(this.doc.dimensions.map((x, k) => (k === i ? { ...x, text: t } : x)), "Label text");
    });
    this.hint("Label: type its text · Enter: done · Esc: keep the old text");
  }

  /** The system's fonts for Text (asked for once). */
  private textFonts: Promise<{ family: string; style: string; file: string }[]> | null = null;

  /** Load a Text font (the built-in ones first; a system font's file once); false if it can't be read or used. */
  /** The Text tool's letters made in the background kernel (ToolHost): the font file sent along the first time it's used there. */
  textInBackground(job: TextJob): Promise<Shape[]> | null {
    if (!this.bgKernel.ready) return null;
    return (async () => {
      const font = job.o.font ?? "";
      const send = !!font && !font.startsWith("builtin:") && !this.bgKernel.fonts.has(font);
      const fontData = send ? ((await window.yddd.readFont(font)) ?? undefined) : undefined;
      const res = await this.bgKernel.run({
        op: "text", text: job.text, o: job.o, fontData,
        ...(job.curved ? { wrap: { ...this.brepFor(job.curved.shape, job.curved.faceId), at: job.curved.at } } : { frame: job.frame, anchor: job.anchor }),
      });
      if (send) this.bgKernel.fonts.add(font);
      return res.faces.map((f) => solidFrom(f) as unknown as Shape);
    })();
  }

  /** kernel.ts textPlacement — kernel=native with native letters: in the doc kernel (mainNativeSweep textPlacementNative). */
  private async textPlacementOf(src: TextRecord, letters: Shape[]): Promise<TextPlacement | null> {
    if (letters.length && letters.every((l) => mn.goesNative(l) && isNShape(l))) {
      try {
        return await ms.textPlacementNative(src, letters);
      } catch {
        return null;
      }
    }
    return textPlacement(src, letters);
  }

  private async useTextFont(file: string): Promise<boolean> {
    try {
      if (!textFontReady()) await loadTextFont();
      if (!file || textFontReady(file)) return true;
      if (file.startsWith("builtin:")) return false; // (all loaded with the default)
      if (!(await (this.textFonts ??= window.yddd.listFonts().catch(() => []))).some((f) => f.file === file)) return false;
      const data = await window.yddd.readFont(file);
      if (!data) return false;
      await loadTextFont(file, data);
      return textFontReady(file);
    } catch {
      return false;
    }
  }

  /**
   * Can a Text group's text still be edited (its pencil in the Bodies panel)? null: yes; a string: why not (cut,
   * filleted, its font missing...); undefined: being checked — in the background (its letters are made again and
   * compared, tens of ms; the font may need loading), the panel redrawn when it's known. Kept until its letters change.
   */
  private textEditable(group: string, members: readonly Body[]): string | null | undefined {
    const letters = members.filter((b) => b.text);
    const known = this.textChecks.get(group);
    if (known && known.letters.length === letters.length && known.letters.every((b, i) => b === letters[i])) return known.why;
    const entry: { letters: readonly Body[]; why: string | null | undefined } = { letters, why: undefined };
    this.textChecks.set(group, entry);
    void (async () => {
      await new Promise((r) => setTimeout(r, 0)); // (after this panel update)
      const src = letters[0].text!;
      let why: string | null = null;
      if (letters.some((b) => JSON.stringify(b.text) !== JSON.stringify(src))) why = "This group holds letters of more than one text";
      else if (!(await this.useTextFont(src.font))) why = `Its font isn't on this computer (${src.font.split(/[\\/]/).pop()}) — the text can't be edited`;
      else if (!(await this.textPlacementOf(src, letters.map((b) => b.shape as Shape)))) why = "Its letters were changed since (cut, filleted, some deleted...) — the text can't be edited";
      if (this.textChecks.get(group) !== entry) return;
      entry.why = why;
      if (why) this.renderOutliner();
    })();
    return undefined;
  }
  private textChecks = new Map<string, { letters: readonly Body[]; why: string | null | undefined }>();

  /**
   * The text T edits: a Text tool text's letters selected (one or all; flat or pushed) — all its letters (same
   * text, same group), in order. Null: nothing like that selected.
   */
  private textToEdit(): { letters: Body[]; src: TextRecord } | null {
    const picked = [...new Set(this.selection.map((s) => s.body))].map((id) => this.doc.get(id));
    const first = picked[0];
    if (!first?.text || picked.some((b) => !b?.text)) return null;
    const key = JSON.stringify(first.text);
    if (picked.some((b) => JSON.stringify(b!.text) !== key || b!.group !== first.group)) return null;
    return { letters: this.doc.bodies.filter((b) => b.group === first.group && JSON.stringify(b.text) === key), src: first.text };
  }

  /**
   * Text (T, A T): click where it starts, then type it in the panel (shown live) — Enter / Create adds a
   * flat face per letter outline, as one new group named after the words (Text "I love…"). `editMode` (the pencil
   * by a Text group in the Bodies panel, the text selected): edit it — the panel as it was made, the text where it
   * is now (moved, turned, scaled, pushed...); Done replaces its letters (pushed ones pushed as far again).
   */
  private async startText(editMode = false): Promise<void> {
    if (!textFontReady()) {
      try {
        await loadTextFont();
      } catch (e) {
        return this.toast(`Text: the font couldn't be loaded — ${errorMessage(e)}`, "error");
      }
    }
    // The fonts to choose from: the built-in one, then the system's (by family, each with its styles: Regular first)
    this.textFonts ??= window.yddd.listFonts().catch(() => []);
    const families = new Map<string, { style: string; file: string }[]>();
    for (const f of BUILT_IN_FONTS) families.set(BUILT_IN_FAMILY(f.family), [...(families.get(BUILT_IN_FAMILY(f.family)) ?? []), { style: f.style, file: f.key }]);
    for (const f of [...(await this.textFonts)].sort((a, b) => a.family.localeCompare(b.family))) {
      if (!families.has(f.family)) families.set(f.family, []);
      families.get(f.family)!.push({ style: f.style, file: f.file });
    }
    const regular = (st: string) => (/^(regular|book|normal|roman)$/i.test(st) ? 0 : /^medium$/i.test(st) ? 1 : 2);
    for (const styles of families.values()) styles.sort((a, b) => regular(a.style) - regular(b.style) || a.style.localeCompare(b.style));
    const familyOf = (file: string) => [...families].find(([, st]) => st.some((x) => x.file === file))?.[0];
    const useFont = (file: string) => this.useTextFont(file);
    // Editing a text: where its letters are now
    const edit = editMode ? this.textToEdit() : null;
    if (editMode && !edit) return this.toast("Edit text: this group holds letters of more than one text — select one text's letters", "error");
    let place: TextPlacement | null = null;
    // (editing a text leaves the settings for the next new one as they were)
    const forNew = TextTool.settings;
    if (edit) {
      const src = edit.src;
      if (!(await useFont(src.font))) return this.toast(`Edit text: its font isn't on this computer (${src.font.split(/[\\/]/).pop()}) — the text can't be made again`, "error");
      place = await this.textPlacementOf(src, edit.letters.map((b) => b.shape as Shape));
      if (!place) return this.toast("Edit text: its letters were changed since (cut, filleted, some deleted...) — it can't be edited", "error");
      const k = place.scale, mm = (v: number) => +(v * k).toFixed(4);
      TextTool.settings = { text: src.text, font: src.font, height: mm(src.height), align: src.align, letterSpacing: mm(src.letterSpacing), lineSpacing: src.lineSpacing };
    }
    // The last font used (if it's still there)
    const last = localStorage.getItem(TEXT_FONT_KEY) ?? "";
    if (!edit && TextTool.settings.font === "" && last && familyOf(last) && (await useFont(last))) TextTool.settings = { ...TextTool.settings, font: last };
    if (TextTool.settings.font && !familyOf(TextTool.settings.font)) TextTool.settings = { ...TextTool.settings, font: "" };
    let panel: ReturnType<App["toolPanel"]> | null = null;
    const tool: TextTool = new TextTool(this, () => {
      panel = this.toolPanel(edit ? "Edit text" : "Text", { label: edit ? "Done ⏎" : "Create ⏎", primary: true }, () => tool.create());
      const s = TextTool.settings;
      const fam = familyOf(s.font ?? "") ?? BUILT_IN_FAMILY(BUILT_IN_FONTS[0].family);
      const opts = (items: [string, string][], sel: string) => items.map(([v, label]) => `<option value="${escapeHtml(v)}"${v === sel ? " selected" : ""}>${escapeHtml(label)}</option>`).join("");
      const styleOpts = (family: string) => opts(families.get(family)!.map((x) => [x.file, x.style]), s.font ?? "");
      const align = (["left", "center", "right"] as const).map((a) => `<option value="${a}"${s.align === a ? " selected" : ""}>${a[0].toUpperCase() + a.slice(1)}</option>`).join("");
      panel.set(
        `<div class="tp-text"><textarea data-k="text" rows="2" spellcheck="false">${escapeHtml(s.text)}</textarea><button type="button" class="tp-sym" title="Symbols: ♥ ☺ ★ ✿ ♪ ✓ … — click one to put it in the text">☺▾</button></div>` +
          `<label class="tp-field">Font<select data-k="family">${opts([...families.keys()].map((f) => [f, f]), fam)}</select></label>` +
          `<label class="tp-field">Style<select data-k="font">${styleOpts(fam)}</select></label>` +
          `<label class="tp-field">Height (mm)<input data-k="height" type="number" min="0" step="1" value="${s.height}"></label>` +
          `<label class="tp-field">Align<select data-k="align">${align}</select></label>` +
          `<label class="tp-field">Letter spacing (mm)<input data-k="letterSpacing" type="number" step="0.1" value="${s.letterSpacing ?? 0}"></label>` +
          `<label class="tp-field">Line spacing<input data-k="lineSpacing" type="number" min="0.1" step="0.1" value="${s.lineSpacing}"></label>` +
          `<div class="tp-error"></div>` +
          (isPro() ? "" : `<div class="tp-tip">Height: a capital letter. Shift+Enter: a new line. Click elsewhere to move the text.</div>`),
      );
      const body = panel.body, err = body.querySelector<HTMLElement>(".tp-error")!;
      tool.changed = () => (err.textContent = tool.problem); // (letters made in the background: their problem, if any, once they come)
      const update = () => {
        const v = (k: string) => body.querySelector<HTMLInputElement>(`[data-k="${k}"]`)!.value;
        const num = (k: string, d: number) => (Number.isFinite(parseFloat(v(k))) ? parseFloat(v(k)) : d);
        tool.set({ text: v("text"), height: num("height", 0), align: v("align") as TextSettings["align"], letterSpacing: num("letterSpacing", 0), lineSpacing: num("lineSpacing", 1) });
        err.textContent = tool.problem;
      };
      body.addEventListener("input", (e) => {
        if (!(e.target as HTMLElement).closest("[data-k=family], [data-k=font]")) update();
      });
      // A font chosen: loaded (the first time), then the text redrawn in it; one that can't be used: back to the one before
      const famSel = body.querySelector<HTMLSelectElement>("[data-k=family]")!, styleSel = body.querySelector<HTMLSelectElement>("[data-k=font]")!;
      const setFont = async (file: string) => {
        const before = TextTool.settings.font ?? "";
        err.textContent = "Loading the font…";
        if (await useFont(file)) {
          tool.set({ font: file });
          if (!edit) localStorage.setItem(TEXT_FONT_KEY, file);
          err.textContent = tool.problem;
        } else {
          famSel.value = familyOf(before) ?? BUILT_IN_FAMILY(BUILT_IN_FONTS[0].family);
          styleSel.innerHTML = styleOpts(famSel.value);
          styleSel.value = before;
          err.textContent = "This font can't be used for text (opentype.js can't read it) — choose another";
        }
      };
      famSel.addEventListener("change", () => {
        styleSel.innerHTML = opts(families.get(famSel.value)!.map((x) => [x.file, x.style]), "");
        void setFont(styleSel.value);
      });
      styleSel.addEventListener("change", () => void setFont(styleSel.value));
      body.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          tool.create();
        } else if (e.key === "Escape") {
          e.preventDefault();
          this.endTool();
        }
      });
      const text = body.querySelector<HTMLTextAreaElement>("textarea")!;
      const symBtn = body.querySelector<HTMLElement>(".tp-sym")!;
      symBtn.addEventListener("pointerdown", (e) => e.preventDefault()); // (the text keeps its cursor)
      symBtn.addEventListener("click", () => openSymbols(symBtn, text, update));
      text.focus();
      text.select();
      update();
    }, async (faces, s) => {
      // (kernel=native: the letters read into the doc kernel — native bodies)
      try {
        faces = await this.nativeShapes(faces);
      } catch (e) {
        return this.fail(e);
      }
      if (tool.wrapped) {
        // Wrapped round a curved face: its letters stood on it — no TextRecord (they can't be refitted to edit them)
        this.endTool();
        const words = s.text.trim().replace(/\s+/g, " ");
        const group = this.uniqueGroupName(`Text "${words.length > TEXT_NAME_MAX ? words.slice(0, TEXT_NAME_MAX - 1).trimEnd() + "…" : words}"`);
        const made = faces.map((f) => ({ ...this.doc.makeBody(f, "Text", "face"), group }));
        this.doc.commit([...this.doc.bodies, ...made], "Create text");
        this.setMode("body");
        this.setSelection(made.map((m) => ({ kind: "body", body: m.id, id: 0 })));
        this.toast(`${group}: ${made.length} letter face${made.length > 1 ? "s" : ""} round the curve — P pushes them out; move them a little into the side, then Union to join (wrapped text can't be edited again as a text)`);
        return;
      }
      const record: TextRecord = { text: s.text, font: s.font ?? "", height: s.height, align: s.align, letterSpacing: s.letterSpacing ?? 0, lineSpacing: s.lineSpacing, frame: tool.placement() };
      // Named after its words: Text "I love you", longer ones cut short (Text "I love my cat a…")
      const words = s.text.trim().replace(/\s+/g, " ");
      const named = `Text "${words.length > TEXT_NAME_MAX ? words.slice(0, TEXT_NAME_MAX - 1).trimEnd() + "…" : words}"`;
      if (edit && place) {
        // The new letters replace the old ones where they were (in the list too); pushed ones pushed as far again
        let shapes: Shape[];
        try {
          // (kernel=native: made in the doc kernel — mainNativeEdit textLettersNative; else kernel.ts, read in)
          shapes = (nativeBodies() ? await nx.textLettersNative({ ...record }, place.push, !tool.moved && place.flip) : null) ?? (await this.nativeShapes(textLetters({ ...record }, place.push, !tool.moved && place.flip)));
        } catch (e) {
          return this.fail(e);
        }
        this.endTool();
        const old = new Set(edit.letters.map((b) => b.id)), oldGroup = edit.letters[0].group;
        // (the group is renamed after the new words — unless it was given a name of its own, or holds other things too)
        const ownName = oldGroup !== undefined && (!oldGroup.startsWith('Text "') || this.doc.bodies.some((b) => b.group === oldGroup && !old.has(b.id)));
        const group = ownName ? oldGroup : oldGroup === undefined ? undefined : named === oldGroup.replace(/ \d+$/, "") ? oldGroup : this.uniqueGroupName(named);
        // Its colour kept: the letters' own (all alike, or letter by letter when there are as many; else the first's)
        // and the group's, taken along when the group is renamed
        const was = edit.letters.map((b) => b.look);
        const alike = was.every((l) => JSON.stringify(l) === JSON.stringify(was[0]));
        const lookAt = (i: number) => (alike || was.length !== shapes.length ? was[0] : was[i]);
        const made = shapes.map((sh, i) => {
          const look = lookAt(i);
          return { ...this.doc.makeBody(sh, "Text", place!.push === null ? "face" : "solid"), ...(group ? { group } : {}), text: record, ...(look ? { look } : {}) };
        });
        const groupLook = oldGroup !== undefined ? this.doc.groupLooks[oldGroup] : undefined;
        const looks = groupLook && group && group !== oldGroup ? { ...this.doc.groupLooks, [group]: groupLook } : this.doc.groupLooks;
        const at = this.doc.bodies.findIndex((b) => old.has(b.id));
        const rest = this.doc.bodies.filter((b) => !old.has(b.id));
        this.doc.commit([...rest.slice(0, at), ...made, ...rest.slice(at)], "Edit text", this.doc.guides, this.doc.dimensions, this.doc.arrays, looks);
        this.setMode("body");
        this.setSelection(made.map((m) => ({ kind: "body", body: m.id, id: 0 })));
        this.toast(`Text changed${group ? ` — ${group}` : ""}`);
        return;
      }
      this.endTool();
      const group = this.uniqueGroupName(named);
      const made = faces.map((f) => ({ ...this.doc.makeBody(f, "Text", "face"), group, text: record }));
      this.doc.commit([...this.doc.bodies, ...made], "Create text");
      this.setMode("body");
      this.setSelection(made.map((m) => ({ kind: "body", body: m.id, id: 0 })));
      this.toast(`${group}: ${made.length} face${made.length > 1 ? "s" : ""} — press P to push/pull them · the pencil by it in the Bodies panel edits it`);
    });
    tool.noWrap = !!edit;
    const dispose = tool.dispose.bind(tool);
    tool.dispose = () => {
      dispose();
      closeSymbols();
      panel?.remove();
      if (edit) {
        this.viewport.clearGhost();
        TextTool.settings = forNew;
      }
    };
    this.startTool(tool.start());
    if (edit && place) {
      // (its letters hidden while it's being edited: the preview shows the new ones)
      this.viewport.showGhost(new Map(), edit.letters.map((b) => b.id));
      tool.placeAt(place.frame);
    }
  }

  /**
   * Sketch (K) on the selected flat face (or flat face object) — a curved face: on the plane touching
   * it under the cursor (or at its middle) — or, with nothing like that selected, on the ground; in the Front / Right view
   * (or Back / Left: keys 1 / 3, V): on the upright plane through the origin facing the view. Done adds the closed outlines as flat faces.
   */
  /** Sketch (K) on a native body's curved face: the touching plane the doc kernel gave (startSketch asks, then runs again). */
  private tangentPending: { shape: unknown; faceId: number; t: { frame: Frame; at: V3 } | null } | null = null;

  private startSketch(): void {
    // Face objects / paths selected (whole objects): edit them in the sketch.
    const objs = this.selection.map((x) => (x.kind === "body" ? this.doc.get(x.body) : undefined));
    // (a picture isn't edited — Exit Sketch would replace it, its image lost: a picture alone, sketched on, kept)
    const editable = objs.filter((b) => !b?.picture);
    if (editable.length && objs.every((b) => b?.kind === "face" || b?.kind === "path")) return this.editInSketch([...new Set(editable as Body[])]);
    let frame = { origin: new THREE.Vector3(), x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
    let center = new THREE.Vector3(), what = "the ground";
    const s = this.selection.length === 1 ? this.selection[0] : null;
    const b = s ? this.doc.get(s.body) : undefined;
    const faceId = s?.kind === "face" ? s.id : s?.kind === "body" && b?.kind === "face" ? b.shape.faces[0].hashCode : null;
    let curved = false, viewRadius = 0;
    const look = this.viewport.axisView;
    if (!(b && faceId !== null) && look && Math.abs(look.z) < 1e-6) {
      // Front / Back / Right / Left view: the plane square to it through the origin (XZ / YZ), facing the camera, Z up
      const z = look.clone().negate().normalize(), up = new THREE.Vector3(0, 0, 1);
      frame = { origin: new THREE.Vector3(), x: up.clone().cross(z).normalize(), y: up, z };
      const t = this.viewport.cameraState().target;
      center = t.clone().addScaledVector(z, -t.dot(z)); // (where the view is, on the plane: no jump)
      what = `the ${z.x > 0.5 ? "right" : z.x < -0.5 ? "left" : z.y < -0.5 ? "front" : "back"} plane (${Math.abs(z.x) > 0.5 ? "YZ" : "XZ"})`;
    }
    if (b?.kind === "mesh" && faceId !== null) {
      // A mesh's flat face (Convert to mesh keeps the faces): the sketch on its plane, as on a solid's
      const mf = meshHasFaces(b.shape) ? meshFlatFace(b.shape, faceId) : null;
      if (!mf) return this.toast("Sketch: select a flat face of the mesh — its curved faces are facets", "error");
      const f = frameOnPlane(mf.center, mf.normal), v = (t: V3) => new THREE.Vector3(...t);
      frame = { origin: v(f.origin), x: v(f.x), y: v(f.y), z: v(f.z) };
      if (Math.abs(frame.z.z) <= 0.9) frame = { ...frame, x: frame.y.clone().negate(), y: frame.x };
      center = v(mf.center);
      what = `a face of "${b.name}"`;
      viewRadius = mf.radius;
    } else if (b && faceId !== null) {
      if (!isBrep(b)) return this.toast("Sketch: select a flat face — or nothing, to sketch on the ground", "error");
      // (kernel=native: the face's frame, centre and box asked for first — mainNativeSweep faceSketch; a curved face's
      // touching plane still read from its replicad view)
      const native = mn.goesNative(b.shape), nf = native ? ms.cachedFaceSketch(b.shape, faceId) : undefined;
      if (native && nf === undefined) {
        const sel = this.selection;
        void ms.faceSketchAsync(b.shape, faceId).then(() => this.selection === sel && !(this.tool instanceof SketchTool) && this.startSketch(), (e) => this.fail(e));
        return;
      }
      const flat = nf && !(nf instanceof Error) && nf.frame ? nf : null;
      // (kernel=native, a curved face: its facts came — no frame —, the touching plane asked for below)
      const nfacts = native && nf && !(nf instanceof Error) ? nf : null;
      let f = flat ? flat.frame : nfacts ? null : planarFaceFrame(b.shape, faceId), at: V3 | undefined;
      if (!f) {
        // A curved face: the flat plane touching it where the cursor is on it (else at its middle).
        const hit = this.viewport.pick(this.pointer.x, this.pointer.y, "face");
        const near = hit && hit.body === b.id && hit.id === faceId ? (hit.point.toArray() as V3) : undefined;
        let t: { frame: Frame; at: V3 } | null;
        if (nfacts) {
          // (kernel=native: the doc kernel's — mainNativeBg tangentFrame —, then K again with it)
          const pre = this.tangentPending;
          this.tangentPending = null;
          if (pre && pre.shape === b.shape && pre.faceId === faceId) t = pre.t;
          else {
            const sel = this.selection;
            void mb.tangentFrame(b.shape as Shape, faceId, near).then((t) => {
              if (this.selection !== sel || this.tool instanceof SketchTool) return;
              this.tangentPending = { shape: b.shape, faceId, t };
              this.startSketch();
            }, (e) => this.fail(e));
            return;
          }
        } else t = tangentFaceFrame(b.shape, faceId, near);
        if (!t) return this.toast("Sketch: select a flat face — or nothing, to sketch on the ground", "error");
        ({ frame: f, at } = t);
        curved = true;
      }
      const v = (t: V3) => new THREE.Vector3(...t);
      frame = { origin: v(f.origin), x: v(f.x), y: v(f.y), z: v(f.z) };
      // A side face's frame has x up the wall: turn it a quarter so y is up (the view stays upright, width runs along)
      if (Math.abs(frame.z.z) <= 0.9) frame = { ...frame, x: frame.y.clone().negate(), y: frame.x };
      center = v(at ?? (flat ? flat.center : faceAxis(b.shape, faceId)?.center) ?? f.origin);
      what = b.kind === "face" ? `"${b.name}"` : `a ${curved ? "curved " : ""}face of "${b.name}"`;
      // (the view shows the face and a little round it — not every body: in a city, the face was a speck far away)
      const fb = flat ? flat.box : nfacts ? nfacts.box : findFace(b.shape, faceId)?.boundingBox.bounds;
      if (fb) viewRadius = Math.hypot(fb[1][0] - fb[0][0], fb[1][1] - fb[0][1], fb[1][2] - fb[0][2]) / 2 + center.distanceTo(v(fb[0]).add(v(fb[1])).multiplyScalar(0.5));
    }
    this.endInteractions();
    this.setSelection([]); // (the face's selection colour would cover the sketch)
    const tool: SketchTool = new SketchTool(this, frame, center, what, async (faces, paths, guides) => {
      const taken = new Set(tool.taken); // (objects dragged in from the Bodies panel: replaced)
      this.endSketch();
      const nextGuides = this.sketchGuides(tool, guides);
      if (!faces.length && !paths.length && !nextGuides && !taken.size) return this.toast("Sketch closed — nothing drawn to keep");
      try {
        faces = await this.nativeShapes(faces);
        // (kernel=native: paths the sketch made in WASM — its native finish makes them natively — read in: native path bodies)
        paths = await this.nativeShapes(paths);
      } catch (e) {
        return this.fail(e);
      }
      const made = [...faces.map((f) => this.doc.makeBody(f, "Sketch", "face")), ...paths.map((w) => this.doc.makeBody(w, "Path", "path"))];
      this.doc.commit([...this.doc.bodies.filter((b) => !taken.has(b.id)), ...made], "Sketch", nextGuides ?? this.doc.guides);
      if (nextGuides) this.showGuides();
      if (!made.length) return this.toast(`Sketch closed — its guide lines kept (${guides.length})`);
      this.setMode("body");
      this.setSelection(made.map((m) => ({ kind: "body", body: m.id, id: 0 })));
      const n = (k: number, what: string) => (k ? `${k} ${what}${k > 1 ? "s" : ""}` : "");
      this.toast(`${[n(faces.length, "face"), n(paths.length, "path")].filter(Boolean).join(" and ")} from the sketch${faces.length ? " — press P to push/pull a face" : ""}`);
    }, () => {
      this.endSketch();
      this.toast("Sketch cancelled");
    });
    tool.viewRadius = viewRadius * 1.25;
    this.sketchFrames.set(tool, frame);
    this.openSketch(tool.loadGuides(this.doc.guides));
    if (curved) this.toast("Curved face: the sketch is on the flat plane touching it at that point — what you draw stays flat, it doesn't follow the curve");
  }

  /**
   * K with face objects / paths selected: the sketch opens on their plane with them in it, to edit
   * (however they were moved / rotated since). Done replaces them (one undo step); Cancel keeps them.
   */
  private editInSketch(bodies: Body[]): void {
    // (kernel=native: face objects' edge points, outlines and frame asked for first — mainNativeSweep sketchFacts)
    const ask = bodies.filter((b) => mn.goesNative(b.shape) && !ms.cachedSketchFacts(b.shape));
    if (ask.length) {
      const version = this.doc.version;
      void Promise.all(ask.map((b) => ms.sketchFactsAsync(b.shape as Shape, b.name, b.kind === "face")))
        .then(() => this.doc.version === version && !(this.tool instanceof SketchTool) && this.editInSketch(bodies), (e) => this.fail(e));
      return;
    }
    const facts = (b: Body) => (mn.goesNative(b.shape) ? ms.cachedSketchFacts(b.shape) : undefined);
    const names = bodies.map((b) => `"${b.name}"`).join(", ");
    // Points along every edge: the plane they share, and the middle to look at.
    const pts: THREE.Vector3[] = [];
    for (const b of bodies) {
      const nf = facts(b);
      if (nf) for (const p of nf.pts) pts.push(new THREE.Vector3(...p));
      else for (const e of (b.shape as Shape | Wire).edges) for (const t of [0, 0.25, 0.5, 0.75, 1]) pts.push(new THREE.Vector3(...(e.pointAt(t).toTuple() as V3)));
    }
    const box = new THREE.Box3().setFromPoints(pts), size = box.getSize(new THREE.Vector3()).length();
    const tol = 1e-6 * Math.max(1, size);
    const v = (t: V3) => new THREE.Vector3(...t);
    let frame: SketchFrame | null = null;
    const face = bodies.find((b) => b.kind === "face") as ShapeBody | undefined;
    if (face) {
      const f = facts(face) ? facts(face)!.frame : planarFaceFrame(face.shape, face.shape.faces[0].hashCode);
      if (!f) return this.toast(`Sketch: "${face.name}" isn't flat — it can't be edited in the sketch`, "error");
      frame = { origin: v(f.origin), x: v(f.x), y: v(f.y), z: v(f.z) };
      // A side face's frame has x up the wall: turned a quarter so y is up (as K on a side face)
      if (Math.abs(frame.z.z) <= 0.9) frame = { ...frame, x: frame.y.clone().negate(), y: frame.x };
    } else {
      // Paths only: the plane they lie in — flat ones: level at their height; one straight line: the upright plane through it.
      const p0 = pts[0], far = pts.reduce((a, p) => (p.distanceTo(p0) > a.distanceTo(p0) ? p : a), p0);
      const u = far.clone().sub(p0).normalize();
      const off = pts.reduce((a, p) => { const d = p.clone().sub(p0); d.addScaledVector(u, -d.dot(u)); return d.length() > a.length() ? d : a; }, new THREE.Vector3());
      const level = pts.every((p) => Math.abs(p.z - p0.z) < tol);
      const z = level ? new THREE.Vector3(0, 0, 1) : off.length() > tol ? u.clone().cross(off).normalize() : Math.abs(u.z) < 0.999 ? u.clone().cross(new THREE.Vector3(0, 0, 1)).normalize() : new THREE.Vector3(0, -1, 0);
      if (z.z < -1e-9 || (Math.abs(z.z) < 1e-9 && z.y > 1e-9)) z.negate(); // (facing up / toward the front)
      const x = Math.abs(z.z) > 0.999 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1).cross(z).normalize();
      frame = { origin: level ? new THREE.Vector3(0, 0, p0.z) : p0.clone(), x, y: z.clone().cross(x), z };
    }
    const fz = frame.z, fo = frame.origin;
    if (pts.some((p) => Math.abs(p.clone().sub(fo).dot(fz)) > tol * 10)) {
      return this.toast(`Sketch: ${names} aren't on one flat plane — select ones that lie on the same plane`, "error");
    }
    const parts: { id: number; loops: SketchLoop[]; opens: SketchSeg[][] }[] = [];
    try {
      for (const b of bodies) {
        const got = facts(b)?.got;
        if (got instanceof Error) throw got;
        parts.push({ id: b.id, ...(got ?? sketchOfShape(b.shape as Shape | Wire, b.name)) });
      }
    } catch (e) {
      return this.toast(errorMessage(e), "error");
    }
    const ids = new Set(bodies.map((b) => b.id));
    const group = bodies.every((b) => b.group && b.group === bodies[0].group) ? bodies[0].group : undefined;
    this.endInteractions();
    this.setSelection([]);
    const tool: SketchTool = new SketchTool(this, frame, box.getCenter(new THREE.Vector3()), names, async (faces, paths, guides) => {
      const taken = new Set(tool.taken); // (the objects edited — and any dragged in meanwhile)
      this.endSketch();
      const nextGuides = this.sketchGuides(tool, guides);
      try {
        faces = await this.nativeShapes(faces);
        // (kernel=native: paths the sketch made in WASM — its native finish makes them natively — read in: native path bodies)
        paths = await this.nativeShapes(paths);
      } catch (e) {
        return this.fail(e);
      }
      const made = [...faces.map((f) => this.doc.makeBody(f, "Sketch", "face")), ...this.keptPaths(paths, [...taken]).map(({ wire, was }) => (was ? (withShape(was, wire as unknown as Geom) as Body) : this.doc.makeBody(wire, "Path", "path")))].map((m) => (group ? { ...m, group } : m));
      this.doc.commit([...this.doc.bodies.filter((b) => !taken.has(b.id)), ...made], "Edit in sketch", nextGuides ?? this.doc.guides);
      if (nextGuides) this.showGuides();
      this.setMode("body");
      this.setSelection(made.map((m) => ({ kind: "body", body: m.id, id: 0 })));
      const n = (k: number, what: string) => (k ? `${k} ${what}${k > 1 ? "s" : ""}` : "");
      this.toast(made.length ? `${names} replaced by ${[n(faces.length, "face"), n(paths.length, "path")].filter(Boolean).join(" and ")} from the sketch` : `${names} removed — the sketch was left empty`);
    }, () => {
      this.endSketch();
      this.toast(`Sketch cancelled — ${names} unchanged`);
    });
    tool.viewRadius = box.getBoundingSphere(new THREE.Sphere()).radius * 1.25; // (the outlines and a little round them)
    tool.taken = [...ids];
    for (const p of parts) tool.load(p.loops, p.opens, p.id); // (each object's own: see giveBack)
    this.sketchFrames.set(tool, frame);
    this.openSketch(tool.loadGuides(this.doc.guides));
  }

  /**
   * Edit in sketch: the paths it gives back, each with the edited path it stands for (its id and name kept — a Fit to
   * paths circle stays linked to it) when as many came back as were taken in: each to the nearest one (box middles).
   */
  private keptPaths(wires: Wire[], taken: number[]): { wire: Wire; was?: Body }[] {
    const olds = taken.map((id) => this.doc.get(id)).filter((b): b is Body => b?.kind === "path");
    if (!wires.length || olds.length !== wires.length) return wires.map((wire) => ({ wire }));
    const mid = (s: Wire) => {
      // (native paths: their facts' boxes — mainNativePaths pathBox)
      const bb = mp.pathBox(s);
      return bb ? new THREE.Vector3(...bb[0]).add(new THREE.Vector3(...bb[1])).multiplyScalar(0.5) : new THREE.Vector3();
    };
    const left = olds.map((b) => ({ b, m: mid(b.shape as Wire) }));
    return wires.map((wire) => {
      const m = mid(wire);
      const i = left.reduce((best, o, k) => (o.m.distanceTo(m) < left[best].m.distanceTo(m) ? k : best), 0);
      return { wire, was: left.splice(i, 1)[0].b };
    });
  }

  /**
   * The model's guide lines after a sketch: those it didn't take in, then its own (the ones on its plane — kept, moved,
   * new; deleted ones gone) — null if nothing changed.
   */
  private sketchGuides(tool: SketchTool, guides: Guide[]): Guide[] | null {
    const taken = new Set(tool.loadedGuides);
    const before = this.doc.guides.filter((_, i) => taken.has(i));
    // (each as an endless line: a point on it nearest the origin and its direction — a guide given back longer is the same)
    const lineKey = (g: Guide) => {
      const a = new THREE.Vector3(...g.a), d = new THREE.Vector3(...g.b).sub(a).normalize();
      if (d.x < -1e-9 || (Math.abs(d.x) < 1e-9 && (d.y < -1e-9 || (Math.abs(d.y) < 1e-9 && d.z < 0)))) d.negate();
      const p = a.clone().addScaledVector(d, -a.dot(d));
      return [...p.toArray(), ...d.toArray()].map((v) => (Math.abs(v) < 1e-6 ? 0 : v).toFixed(4)).join();
    };
    const key = (gs: readonly Guide[]) => gs.map(lineKey).sort().join("|");
    if (key(before) === key(guides)) return null;
    // (one given back unchanged: the model's own, as it was — its group, its ends)
    const old = new Map(before.map((g) => [lineKey(g), g]));
    return [...this.doc.guides.filter((_, i) => !taken.has(i)), ...guides.map((g) => old.get(lineKey(g)) ?? g)];
  }

  /** Guide line tool; with an edge given (tests) it starts from that edge. */
  private startGuide(bodyId?: number, edgeId?: number): void {
    if (bodyId !== undefined && edgeId !== undefined && !this.edgeSides(bodyId, edgeId)) {
      return this.toast("Guide line: the edge must be straight and next to a flat face", "error");
    }
    this.endInteractions();
    const tool = new GuideTool(this, (bid, eid) => this.edgeSides(bid, eid), (lines) => {
      this.endTool();
      // Fix each guide's cut direction now: the face it lies on, or the view it was drawn in.
      const view = this.viewDir();
      const ids = this.doc.bodies.map((b) => b.id);
      // More than 4 at once: one group, listed in the Bodies panel (select / hide / delete them together).
      let group: string | undefined;
      if (lines.length > GUIDE_GROUP_MIN) {
        const taken = new Set(this.doc.guides.map((g) => g.group));
        for (let k = 1; !group; k++) if (!taken.has(`Guides ${k}`)) group = `Guides ${k}`;
      }
      const add = (normals: V3[]) => {
        const made = lines.map((l, i) => ({ ...l, n: normals[i], ...(group ? { group } : {}) }));
        this.doc.setGuides([...this.doc.guides, ...made], lines.length > 1 ? `Add ${lines.length} guides` : "Add guide");
        this.toast(`Added ${lines.length} guide line(s)${group ? ` as "${group}" in the Bodies panel` : ""} — ${this.viewport.autoSnap ? "tools snap to them" : "hold Ctrl to snap to them"}`);
      };
      // (kernel=native: lying along native bodies — worked out in the doc kernel, mainNativeHoles guideNormal)
      const along = lines.map((l) => this.shapesAlong(l.a, l.b, ids));
      if (along.some((sh) => sh.length && sh.every((x) => isNShape(x)))) {
        const version = this.doc.version;
        void Promise.all(lines.map((l, i) => (along[i].length && along[i].every((x) => isNShape(x)) ? mh.guideNormal(along[i], l.a, l.b, view) : guidePlaneNormal(along[i], l.a, l.b, view)))).then((ns) => this.doc.version === version && add(ns), (e) => this.fail(e));
        return;
      }
      add(lines.map((l, i) => guidePlaneNormal(along[i], l.a, l.b, view)));
    }, (st) => (st ? showPanel(st) : panel.remove()));
    this.startTool(tool);
    const panel = this.toolPanel("Guide line", { label: "Cancel" }, () => this.endTool());
    let shown = "";
    const showPanel = (st: GuideState) => {
      // (Pro layout: just what it starts from and the distance — no instructions)
      const pro = isPro();
      const tip = {
        start: "Click an edge or an X / Y / Z axis for a parallel guide — or a point (corner / midpoint / centre; in Top / Front / Right view anywhere) to draw a guide through two points.",
        second: "Click the second point — near an X / Y / Z direction it locks on.",
        offset: "Move across, type a distance or Tab for distance / % / count — Enter or a click adds.",
      }[st.step];
      const html =
        `<div>From: ${st.from ? `<b>${escapeHtml(st.from)}</b>` : pro ? "—" : "<i>click an edge, axis or point</i>"}</div>` +
        (st.step === "offset" ? `<div>Distance: <b>${fmt(st.dist)} mm${st.count > 1 ? ` ×${st.count}` : ""}</b></div>` : "") +
        (pro ? "" : `<div class="tp-tip">${tip}</div><div class="tp-tip">Cancel or Esc exits.</div>`);
      if (html !== shown) panel.set((shown = html));
    };
    tool.start(bodyId, edgeId);
  }

  /**
   * Dots on the selection to click: the one selected flat face's centre (see pointCenter; G pulls the face to a
   * point), the selected solid's sharp tips (see solidTips; F rounds one).
   */
  private dots: { body: number; at: V3; face?: number; tip?: Tip }[] = [];
  /** The clicked dot (dots[selDot]; the face / solid itself isn't selected then), -1: none. */
  private selDot = -1;
  private hoverDot = -1;

  /** Work out the dots for the selection (kept while one is selected) and show them (not while an op panel is open). */
  private updateDots(): void {
    if (this.selDot < 0) {
      this.dots = [];
      const s = this.selection.length === 1 ? this.selection[0] : null;
      const b = s && this.doc.get(s.body);
      if (s && b && isBrep(b) && (b.kind === "solid" || b.kind === "face")) {
        try {
          const faceId = s.kind === "face" ? s.id : s.kind === "body" && b.kind === "face" ? mn.idAt(b.shape, "face", 0) : undefined;
          const tips = b.kind === "solid" && s.kind !== "edge";
          // (a native body: its centre / tips from the doc kernel — asked once, the dots shown when they come)
          const got = isNShape(b.shape) ? mn.dotsOf(b.shape, faceId, tips) : { center: faceId !== undefined ? pointCenter(b.shape, faceId) : null, tips: tips ? solidTips(b.shape) : [] };
          if (!got) {
            const sel = this.selection;
            void mn.dotsAsync(b.shape, faceId, tips).then(() => this.selection === sel && this.updateDots(), (e) => console.warn("dots:", e));
          } else {
            const p = got.center;
            if (p) this.dots.push({ body: b.id, face: faceId!, at: p.center });
            for (const tip of got.tips) this.dots.push({ body: b.id, tip, at: tip.at });
          }
        } catch (err) {
          console.warn("dots:", err); // (a shape already freed, e.g. mid-replace: no dots)
          this.dots = [];
        }
      }
    }
    if (this.hoverDot >= this.dots.length) this.hoverDot = -1;
    const look = (i: number) => (i === this.selDot ? "selected" : i === this.hoverDot ? "hover" : "shown");
    this.viewport.showDots(this.op ? [] : this.dots.map((d, i) => ({ p: new THREE.Vector3(...d.at), look: look(i) })));
  }

  /** The dot under the pointer (index into dots), -1: none. */
  private dotAt(e: { clientX: number; clientY: number }): number {
    let best = -1, bd = 10;
    this.dots.forEach((d, i) => {
      const p = new THREE.Vector3(...d.at), s = this.viewport.toScreen(p), dist = Math.hypot(e.clientX - s.x, e.clientY - s.y);
      if (this.viewport.inView(p, 0) && dist < bd) [best, bd] = [i, dist];
    });
    return best;
  }

  private dropDot(): void {
    this.selDot = -1;
    this.updateDots();
    this.renderProps();
  }

  /** G on a flat face's centre dot: the face becomes a cone (a circle) or a pyramid, its tip that far out — or a flat top. */
  private opPullToPoint(given?: ReturnType<typeof pointCenter>): void {
    const dot = this.dots[this.selDot];
    if (dot.face === undefined) return this.toast("G on a tip: nothing to move — F rounds it (G pulls a face's centre dot)", "error");
    const body = this.shapeBody(dot.body, "Pull to a point");
    // (kernel=native: the face's centre asked of the doc kernel first — then here again with it)
    const native = !!body && mn.goesNative(body.shape);
    if (native && given === undefined) {
      const at = this.selDot;
      return void nf.pointCenterAsync(body!.shape as Shape, dot.face).then((c) => this.selDot === at && this.opPullToPoint(c), (e) => this.fail(e));
    }
    const p = body && (given !== undefined ? given : pointCenter(body.shape, dot.face));
    if (!body || !p) return this.dropDot();
    const faceId = dot.face;
    const size = p.circle ?? Math.max(...p.corners!.map((c) => Math.hypot(c[0] - p.center[0], c[1] - p.center[1], c[2] - p.center[2])));
    // (Top size in mm: the circle's radius / diameter, as set — else the longest side)
    const side = p.circle ? circleSize.shown(p.circle) : Math.max(...p.corners!.map((c, i, all) => Math.hypot(...[0, 1, 2].map((k) => all[(i + 1) % all.length][k] - c[k]))));
    const isFace = body.kind === "face";
    /** A face body's result in its place (one undo step). */
    const putFace = (piece: Shape, top: number) => {
      const name = p.circle ? "Cone" : top > 0 ? "Block" : "Pyramid";
      const nb = extrudedFrom(this.doc.makeBody(piece, name), body);
      this.doc.commit(this.doc.bodies.map((b) => (b.id === body.id ? nb : b)), "Pull to a point");
      return { select: [nb.id], solidMode: true };
    };
    const spec: OpSpec = {
      title: `Pull to a point → ${p.circle ? "cone" : "pyramid"}`,
      label: "Pull to a point",
      note: `<span class="op-help">Top size: 0 a point · a % or mm (${p.circle ? `its ${circleSize.word}` : "its longest side"}, ${fmt(side)} mm now) a flat top — over 100% it widens${isFace ? "" : " · out of the solid: added to it · into it (a minus height): cut out of it"}</span>`,
      fields: [
        { key: "h", label: "Height (mm)", value: +Math.max(1, Math.round(size)).toFixed(0), step: 1 },
        { key: "top", label: "Top size (% or mm)", value: 0, step: 10, min: 0, mm: side },
      ],
      compute: ({ h, top }) => {
        const piece = pullToPoint(body.shape, faceId, h, top / 100);
        if (isFace) return { ghost: new Map([[body.id, piece]]), commit: () => putFace(piece, top) };
        const result = booleanOp(h > 0 ? "union" : "subtract", this.solidOf(body.id, "Pull to a point"), [piece]);
        return { ghost: new Map([[body.id, result]]), commit: () => this.replaceOutcome(new Map([[body.id, result]]), "Pull to a point").commit() };
      },
      ...(native
        ? {
            computeAsync: async ({ h, top }: Record<string, number>): Promise<OpOutcome> => {
              const got = await nf.pulledToPoint(body.shape as Shape, faceId, h, top / 100, isFace, false);
              if (!isFace) return this.nativeReplace({ ghost: new Map([[body.id, got]]), commit: () => ({ select: [] }) }, "Pull to a point");
              const before = this.doc.bodies;
              return this.nativeOutcome({
                ghost: new Map([[body.id, got]]),
                commitAsync: async () => {
                  const kept = await nx.withText(got);
                  return this.doc.bodies === before ? putFace(kept, top) : null;
                },
              });
            },
          }
        : {}),
      drag: { origin: p.center, dir: p.normal, key: "h" },
    };
    this.startOp(native ? this.nativeSpec(spec) : spec);
    this.updateDots(); // (hidden while the panel is open; back with the selection when it closes)
  }

  /** F on a tip's dot: round the point with a ball of that radius (a cone's: smoothly; a pyramid's: smooth along its edges). */
  private opRoundTip(): void {
    const dot = this.dots[this.selDot];
    if (!dot.tip) return this.toast("F on a face's centre dot: nothing to round — G pulls it to a point (F rounds a tip)", "error");
    const body = this.shapeBody(dot.body, "Round tip");
    if (!body) return this.dropDot();
    const tip = dot.tip, max = tipRadiusMax(tip);
    const value = max > 2 ? 1 : +(max / 2).toPrecision(2);
    // (kernel=native: in the doc kernel — the roundTip row)
    const native = mn.goesNative(body.shape);
    const spec: OpSpec = {
      title: "Round tip",
      label: "Round tip",
      note: `<span class="op-help">${tip.cone ? "A cone's point: the ball blends into its side" : "A pointed corner: the ball blends into its edges"} · </span>under ${fmt(max)} mm`,
      fields: [{ key: "r", label: "Radius (mm)", value, step: value < 1 ? 0.1 : 0.5, min: 0 }],
      compute: ({ r }) => {
        const result = roundTip(this.solidOf(body.id, "Round tip"), tip, r);
        return { ghost: new Map([[body.id, result]]), commit: () => this.replaceOutcome(new Map([[body.id, result]]), "Round tip").commit() };
      },
      ...(native
        ? { computeAsync: async ({ r }: Record<string, number>): Promise<OpOutcome> => this.nativeReplace({ ghost: new Map([[body.id, await nf.roundedTip(body.shape as Shape, tip, r, false)]]), commit: () => ({ select: [] }) }, "Round tip") }
        : {}),
    };
    this.startOp(native ? this.nativeSpec(spec) : spec);
    this.updateDots();
  }

  private selGuide = -1;
  private hoverGuide = -1;
  /** A guide group selected in the Bodies panel (all its lines lit; Del removes them), and the groups hidden there (eye). */
  private selGuideGroup: string | null = null;
  private hiddenGuideGroups = new Set<string>();
  /** Selected dimension (click its text), -1 = none. */
  private selDim = -1;

  /**
   * Linked dimensions following a preview (Push/Pull, Move, Rotate, Scale — see DimMove), made on document `version`; the
   * change it previews, committed, uses it too (see relinkDims). `xf`: the gizmo's (cleared when its bodies are put back).
   */
  private dimMove: { version: number; moves: Map<number, DimMove>; xf: boolean } | null = null;
  /** YDDD's own menu bar (see menubar.ts). */
  menubar!: MenuBar;

  private setDimMove(moves: Map<number, DimMove> | null, xf = false): void {
    const had = this.dimMove;
    this.dimMove = moves && { version: this.doc.version, moves, xf };
    if (!had && !moves) return;
    const follows = (id: number) => !!moves?.has(id) || (!!had && had.version === this.doc.version && had.moves.has(id));
    if (this.doc.dimensions.some((d) => d.body !== undefined && follows(d.body))) this.showDimensions();
  }

  /** The dimensions as shown: linked ones moved with a preview (see dimMove). */
  private liveDims(dims = this.doc.dimensions): readonly Dimension[] {
    return this.dimsMover()(dims);
  }

  /** liveDims as the preview is now (kept for a relink answered later: see relinkDimsAsync). */
  private dimsMover(): (dims: readonly Dimension[]) => readonly Dimension[] {
    const m = this.dimMove;
    return m && m.version === this.doc.version ? (dims) => movedDims(dims, m.moves) : (dims) => dims;
  }

  /** Push/Pull's linked dimensions follow the pushed faces (`perBody`: per solid) `d` mm. */
  private pushPullDims(perBody: Map<number, number[]>, d: number): void {
    const moves = new Map<number, DimMove>();
    for (const [id, faces] of perBody) {
      const pts = this.doc.dimensions.flatMap((x) => (x.body === id ? [x.a, x.b, ...(x.c ? [x.c] : [])] : []));
      if (!pts.length) continue;
      const k = `${this.doc.version}:${id}:${faces.join()}`;
      let unit = this.ppDimMoves.get(k);
      if (!unit) {
        if (this.ppDimMoves.size > 20) this.ppDimMoves.clear();
        try {
          const solid = this.solidOf(id, "Push/Pull");
          // (kernel=native: asked for when the panel opened — pushPullDimsAsync)
          const nat = mn.goesNative(solid) ? nx.cachedPointMoves(solid, faces, pts) : null;
          if (nat === undefined) {
            void nx.pointMovesAsync(solid, faces, pts);
            continue;
          }
          if (nat instanceof Error) throw nat;
          const got = nat ?? pushPullPointMoves(solid, faces, pts);
          unit = new Map(pts.map((p, i) => [p.join(), got[i]]));
        } catch {
          unit = new Map(); // (a curved wall: they wait for Apply)
        }
        this.ppDimMoves.set(k, unit);
      }
      const u = unit;
      moves.set(id, { shift: (p) => (u.get(p.join()) ?? [0, 0, 0]).map((n) => n * d) as V3 });
    }
    this.setDimMove(moves.size ? moves : null);
  }

  /** kernel=native: what pushPullDims reads, asked for (before the panel opens). */
  private pushPullDimsAsync(perBody: Map<number, number[]>): Promise<unknown> {
    return Promise.all([...perBody].map(([id, faces]) => {
      const pts = this.doc.dimensions.flatMap((x) => (x.body === id ? [x.a, x.b, ...(x.c ? [x.c] : [])] : []));
      const b = this.doc.get(id);
      return pts.length && b && isBrep(b) && mn.goesNative(b.shape) ? nx.pointMovesAsync(b.shape, faces, pts) : null;
    }));
  }

  /** Per mm of a push/pull, where linked dimensions' points go (cached as ppMoves). */
  private ppDimMoves = new Map<string, Map<string, V3>>();

  /** Draw the dimensions (and `preview`, one being placed by Measure + Tab). */
  private showDimensions(preview: Dimension | null = null): void {
    if (this.selDim >= this.doc.dimensions.length) this.selDim = -1;
    const opDims = this.op?.result?.dims ?? [];
    this.viewport.setDimensions(this.liveDims(), this.selDim, opDims.length ? [...(preview ? [preview] : []), ...opDims] : preview);
  }

  private selectDimension(i: number): void {
    if (i < 0) return;
    this.selDim = i;
    this.selGuide = -1;
    this.showGuides();
    this.setSelection([]);
    this.showDimensions();
    this.hint(this.doc.dimensions[i]?.kind === "label" ? "Label selected · double-click its text to type · Del removes it · Esc deselects" : "Dimension selected · Del removes it · Esc deselects");
  }

  private showGuides(): void {
    if (this.selGuide >= this.doc.guides.length) this.selGuide = -1;
    if (this.hoverGuide >= this.doc.guides.length) this.hoverGuide = -1;
    const inGroups = (names: { has(g: string): boolean }) => new Set(this.doc.guides.flatMap((g, i) => (g.group !== undefined && names.has(g.group) ? [i] : [])));
    if (this.selGuideGroup !== null && !this.doc.guides.some((g) => g.group === this.selGuideGroup)) this.selGuideGroup = null;
    const sel = this.selGuideGroup !== null ? inGroups(new Set([this.selGuideGroup])) : this.selGuide;
    // (an open sketch's own copies: the model's guides it took in left out, so one it deletes goes from view)
    const hidden = inGroups(this.hiddenGuideGroups);
    for (const i of this.sketchTaken) hidden.add(i);
    this.viewport.setGuides(this.doc.guides, sel, this.hoverGuide, hidden);
  }

  /** The model's guide lines an open sketch took in (it draws them itself — see SketchTool.loadGuides). */
  private sketchTaken = new Set<number>();

  /** Start a sketch tool: the model's guides it took in hidden while it's open, and the objects it edits. */
  private openSketch(tool: SketchTool): void {
    this.startTool(tool.start());
    this.sketchTaken = new Set(tool.loadedGuides);
    if (this.sketchTaken.size) this.showGuides();
    if (tool.taken.length) this.sketchTakenChanged(tool.taken);
  }

  /** A sketch closed (Exit or Cancel): the model's guides shown again (as they are now), and the objects it had. */
  private endSketch(): void {
    this.endTool();
    if (this.sketchBodies.size) {
      this.sketchBodies = new Set();
      this.showHidden();
    }
    if (!this.sketchTaken.size) return;
    this.sketchTaken = new Set();
    this.showGuides();
  }

  /** The face objects / paths an open sketch edits (hidden meanwhile: it draws them itself). */
  private sketchBodies = new Set<number>();

  sketchTakenChanged(ids: readonly number[]): void {
    this.sketchBodies = new Set(ids);
    this.showHidden();
    this.renderOutliner();
  }

  /** ToolHost: a shown path's end at `p` — the way out of the path there (see DrawTool.frameUnder). */
  pathEndAt(p: THREE.Vector3): THREE.Vector3 | null {
    const tol = 1e-6 * Math.max(1, p.length());
    for (const b of this.doc.bodies) {
      if (b.kind !== "path" || this.hidden.has(b.id)) continue;
      let ends = this.pathEndsOf.get(b.shape);
      // (a native path: its ends as the doc kernel gave them — asked for as it was made; not here yet: not snapped to)
      if (!ends) {
        const got = mp.pathEndsNow(b.shape);
        if (!got) continue;
        this.pathEndsOf.set(b.shape, (ends = got));
      }
      const e = ends.find((x) => Math.hypot(x.point[0] - p.x, x.point[1] - p.y, x.point[2] - p.z) < tol);
      if (e) return new THREE.Vector3(...e.dir).negate(); // (pathEnds: into the path)
    }
    return null;
  }
  private pathEndsOf = new WeakMap<Wire, { point: V3; dir: V3 }[]>();

  /** The hidden objects off in the viewport — and those an open sketch edits (it draws them itself). */
  private showHidden(): void {
    this.viewport.setHidden(this.sketchBodies.size ? new Set([...this.hidden, ...this.sketchBodies]) : this.hidden);
  }

  /**
   * The Bodies panel's eye / lock on objects while sketching: one the sketch edits is handed back to the model first
   * (giveBack — its outlines out of the sketch, Exit Sketch leaves it as it is). false: one was changed in the sketch
   * (a toast says so) — leave the eye / lock as it is.
   */
  private sketchGiveBack(ids: number[], why: string): boolean {
    const tool = this.tool;
    if (!(tool instanceof SketchTool)) return true;
    const changed = ids.filter((id) => tool.taken.includes(id) && !tool.giveBack(id));
    if (!changed.length) return true;
    const names = changed.map((id) => `"${this.doc.get(id)?.name ?? ""}"`).join(", ");
    this.toast(`Sketch: ${names} ${changed.length > 1 ? "were" : "was"} changed in this sketch — part of the drawing now, it can't be ${why} (Exit Sketch first, or Ctrl+Z back to before the change)`, "error");
    return false;
  }

  /** Face objects / paths dragged from the Bodies panel onto the sketch: taken in to edit (on its plane only). */
  private dropIntoSketch(ids: number[]): void {
    const tool = this.tool;
    if (!(tool instanceof SketchTool)) return;
    // (kernel=native: face objects' and paths' points / outlines asked for first — mainNativeSweep sketchFacts)
    const ask = ids.map((id) => this.doc.get(id)).filter((b): b is Body => !!b && (b.kind === "face" || b.kind === "path") && mn.goesNative(b.shape) && !ms.cachedSketchFacts(b.shape));
    if (ask.length) {
      void Promise.all(ask.map((b) => ms.sketchFactsAsync(b.shape as Shape, b.name, b.kind === "face"))).then(() => this.tool === tool && this.dropIntoSketch(ids), (e) => this.fail(e));
      return;
    }
    const facts = (b: Body) => (mn.goesNative(b.shape) ? ms.cachedSketchFacts(b.shape) : undefined);
    const sf = this.sketchFrames.get(tool), o = sf?.origin.toArray() as V3, z = sf?.z.toArray() as V3;
    const took: string[] = [], refused: string[] = [];
    for (const id of ids) {
      const b = this.doc.get(id);
      if (!b || (b.kind !== "face" && b.kind !== "path") || tool.taken.includes(id)) continue;
      if (b.locked || this.hidden.has(id)) { // (the eye / lock: left out of the sketch — see sketchGiveBack)
        this.toast(`Sketch: "${b.name}" is ${b.locked ? "locked — unlock it" : "hidden — show it"} first to edit it here`, "error");
        continue;
      }
      if (b.picture) { // (Exit Sketch would replace it: its image lost)
        this.toast(`Sketch: "${b.name}" is a picture — it stays as it is (draw over it)`, "error");
        continue;
      }
      const nf = facts(b);
      if (!(nf && sf ? ms.onPlaneOf(nf, o, z) : tool.onPlane(b.shape as Shape | Wire))) {
        refused.push(b.name);
        continue;
      }
      try {
        if (nf?.got instanceof Error) throw nf.got;
        const got = nf ? (nf.got as Exclude<ms.SketchFacts["got"], Error>) : sketchOfShape(b.shape as Shape | Wire, b.name);
        tool.takeIn(id, got.loops, got.opens);
        took.push(b.name);
      } catch (e) {
        this.toast(errorMessage(e), "error");
      }
    }
    if (refused.length) this.toast(`Sketch: ${refused.map((n) => `"${n}"`).join(", ")} ${refused.length > 1 ? "aren't" : "isn't"} on the sketch's plane — only objects lying in it come in`, "error");
    if (took.length) this.toast(`${took.map((n) => `"${n}"`).join(", ")} in the sketch to edit — Exit Sketch replaces ${took.length > 1 ? "them" : "it"} with what's drawn (Ctrl+Z: back out)`);
  }

  /** Drop the Bodies panel's guide group selection (another click took over). */
  private clearGuideGroup(): void {
    if (this.selGuideGroup === null) return;
    this.selGuideGroup = null;
    this.showGuides();
    this.renderOutliner();
  }

  /**
   * Shift+G / Shift+R: more marks to start from — each selected face's centre (a round face's: its circle's) and, on
   * each full circle round it, its 4 quarter points (along the circle's plane, from X — Y for a circle across X); on any
   * other flat closed outline round it (a spline's, a loft's end), its 4 farthest points those ways. A whole solid
   * selected: those of its closed outlines (up to CIRCLE_MARKS of them — a plate of holes: none).
   */
  private selectedFaceMarks(items: readonly SelItem[] = this.selection): { point: THREE.Vector3; kind: SnapKind }[] {
    const CIRCLE_MARKS = 12;
    const out: { point: THREE.Vector3; kind: SnapKind }[] = [];
    type Loop = { circle: { center: V3; normal: V3; r: number } | null; edge: Shape["edges"][number] };
    const closedLoops = (b: Body & { shape: Shape }, edgeIds: Iterable<number>): Loop[] => [...edgeIds].flatMap((id) => {
      const e = b.shape.edges.find((x) => x.hashCode === id);
      if (!e) return [];
      const p = e.startPoint.toTuple(), q = e.endPoint.toTuple();
      if (Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) >= 1e-6) return [];
      const circle = e.geomType === "CIRCLE" ? circleOfEdge(b.shape, id) : null;
      return e.geomType === "CIRCLE" && !circle ? [] : [{ circle, edge: e }];
    });
    // (X along the plane — Y for a plane across X — and the way square to it in the plane)
    const planeAxes = (normal: THREE.Vector3) => {
      const n = normal.clone().normalize(), u = new THREE.Vector3(1, 0, 0);
      if (Math.abs(n.x) > 0.9) u.set(0, 1, 0);
      u.addScaledVector(n, -u.dot(n)).normalize();
      return [u, n.clone().cross(u)];
    };
    const quarters = (c: { center: V3; normal: V3; r: number }) => {
      const [u, v] = planeAxes(new THREE.Vector3(...c.normal));
      for (const d of [u, v, u.clone().negate(), v.clone().negate()]) out.push({ point: new THREE.Vector3(...c.center).addScaledVector(d, c.r), kind: "vertex" });
    };
    // A closed outline that isn't a circle (flat): its farthest points along ±X / ±Y of its plane — from 256 points along
    // it, each then narrowed down on the curve itself
    const extremes = (e: Loop["edge"]) => {
      const N = 256, at = (t: number) => new THREE.Vector3(...(e.pointAt(((t % 1) + 1) % 1).toTuple() as V3));
      const pts = Array.from({ length: N }, (_, k) => at(k / N));
      const n = new THREE.Vector3(); // (Newell: the plane's normal)
      pts.forEach((a, k) => {
        const b = pts[(k + 1) % N];
        n.x += (a.y - b.y) * (a.z + b.z); n.y += (a.z - b.z) * (a.x + b.x); n.z += (a.x - b.x) * (a.y + b.y);
      });
      if (n.lengthSq() < 1e-18) return;
      n.normalize();
      if (pts.some((p) => Math.abs(p.clone().sub(pts[0]).dot(n)) > 1e-4 * (1 + p.distanceTo(pts[0])))) return; // (not flat)
      const [u, v] = planeAxes(n);
      for (const d of [u, v, u.clone().negate(), v.clone().negate()]) {
        let k = 0;
        pts.forEach((p, i) => { if (p.dot(d) > pts[k].dot(d)) k = i; });
        let lo = (k - 1) / N, hi = (k + 1) / N;
        for (let i = 0; i < 40; i++) {
          const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
          if (at(m1).dot(d) < at(m2).dot(d)) lo = m1;
          else hi = m2;
        }
        out.push({ point: at((lo + hi) / 2), kind: "vertex" });
      }
    };
    const marksOf = (loops: Loop[]) => loops.forEach((l) => (l.circle ? quarters(l.circle) : extremes(l.edge)));
    for (const s of items) {
      const b = this.doc.get(s.body);
      if (!b || !isBrep(b)) continue;
      if (s.kind === "body") {
        const loops = closedLoops(b, b.shape.edges.map((e) => e.hashCode));
        if (loops.length <= CIRCLE_MARKS) marksOf(loops);
        continue;
      }
      if (s.kind !== "face") continue;
      const loops = closedLoops(b, facesBorderEdgeIds(b.shape, new Set([s.id])));
      // (the biggest circle round it: its rim — a ring's outer one)
      const rim = loops.reduce<{ center: V3; normal: V3; r: number } | null>((m, l) => (l.circle && (!m || l.circle.r > m.r) ? l.circle : m), null);
      const centre = rim?.center ?? faceAxis(b.shape, s.id)?.center;
      if (centre) out.push({ point: new THREE.Vector3(...centre), kind: "center" });
      marksOf(loops);
    }
    return out;
  }

  /**
   * selectedFaceMarks, native bodies' items from the doc kernel (the faceMarks row: no replicad copy of the body —
   * kernel=native), the others' as selectedFaceMarks; in the selection's order.
   */
  private async faceMarksAsync(): Promise<{ point: THREE.Vector3; kind: SnapKind }[]> {
    const items = this.selection.filter((s) => s.kind === "body" || s.kind === "face");
    if (!items.some((s) => mn.goesNative(this.doc.get(s.body)?.shape))) return this.selectedFaceMarks(items);
    const lists = await Promise.all(items.map(async (s) => {
      const b = this.doc.get(s.body);
      if (!b || !isBrep(b)) return [];
      if (!mn.goesNative(b.shape)) return this.selectedFaceMarks([s]);
      const got = await mp.faceMarksOf(b.shape, s.kind === "face" ? s.id : null);
      return got.map((m) => ({ point: new THREE.Vector3(...m.point), kind: m.kind as SnapKind }));
    }));
    return lists.flat();
  }

  /** Base-point move: pick a point on/near the selection, then a target point. */
  private startPointMove(): void {
    const ids = this.selectedBodyIds();
    if (!ids.length) {
      this.toast("Move from point: select one or more solids first", "error");
      return;
    }
    // (the selection's marks first — native bodies': from the doc kernel)
    const sel = this.selection;
    void this.faceMarksAsync().then((marks) => {
      if (this.selection !== sel) return;
      this.startTool(
        new PointMoveTool(this, ids, (d) => {
          this.endTool();
          this.repeatOps = [{ type: "translate", vector: d }];
          const version = this.doc.version;
          void this.steppedShapes(ids, [{ type: "translate", vector: d }]).then((shapes) => {
            if (this.doc.version !== version) return;
            this.setDimMove(new Map(ids.map((id) => [id, { matrix: new THREE.Matrix4().makeTranslation(...d) }])), true);
            this.doc.replaceShapes(shapes, "Move");
            this.setDimMove(null);
          }, (e) => this.fail(e));
        },
          (p, frame) => {
            this.endTool();
            this.setSelection(ids.map((id) => ({ kind: "body", body: id, id: 0 })));
            this.startTransform("translate", false, [...p] as V3, frame);
            if (!frame) this.hint(`Move: drag the gizmo from the picked mark (${this.viewport.snapTip("grid / points")}) · Tab: exact values · Enter/Esc: done`);
          },
          (e) => this.slideEdgeAt(e),
          () => this.endTool(),
          false,
          marks,
        ).start(),
      );
    }, (e) => this.fail(e));
  }

  /**
   * Rotate from point (Shift+R), as Shift+G: the selection's marks shown — a click on one puts the rotate gizmo there
   * (turning about that point); a round edge: about its centre. (World X / Y / Z rings, as R.)
   */
  private startPointRotate(): void {
    const ids = this.selectedBodyIds();
    if (!ids.length) return this.toast("Rotate from point: select one or more solids first", "error");
    const pick = (p: V3) => {
      this.endTool();
      this.setSelection(ids.map((id) => ({ kind: "body", body: id, id: 0 })));
      this.startTransform("rotate", false, p);
      this.hint(`Rotate about the picked point: drag a ring (${this.viewport.snapTip("5° steps")}; Shift: finely) · Tab: type the angles · Enter/Esc: done`);
    };
    // (the selection's marks first — native bodies': from the doc kernel)
    const sel = this.selection;
    void this.faceMarksAsync().then((marks) => {
      if (this.selection !== sel) return;
      this.startTool(
        new PointMoveTool(this, ids, () => {}, pick, (e) => {
          // (a round edge: its centre; a straight one: no pivot of its own — the marks are)
          const c = this.slideEdgeAt(e);
          const hit = c && this.viewport.pick(e.clientX, e.clientY, "edge");
          const b = hit?.kind === "edge" ? this.doc.get(hit.body) : null;
          // (kernel=native: from the edge's facts — mainNativePaths edgeShapeNow; null there: not a native body)
          const nat = b && isBrep(b) ? mp.edgeShapeNow(b.shape, hit!.id) : undefined;
          const circle = !b || !isBrep(b) ? null : nat === null ? circleOfEdge(b.shape, hit!.id) : (nat?.circle ?? null);
          return circle ? { point: circle.center, frame: c!.frame } : null;
        }, () => this.endTool(), true, marks).start(),
      );
    }, (e) => this.fail(e));
  }

  /**
   * G / Shift+G: the edge under the cursor to slide along, and the turned axes for the move gizmo (Z the
   * way to slide). A round edge (circle / arc, any solid): Z along its axis (the way facing the eye),
   * X to its centre. A slanted straight edge: Z along the edge (an edge along X / Y / Z: none — the
   * plain gizmo slides that way already).
   */
  private slideEdgeAt(e: PointerEvent): { point: V3; frame: GizmoFrame } | null {
    const hit = this.viewport.pick(e.clientX, e.clientY, "edge");
    const b = hit?.kind === "edge" ? this.doc.get(hit.body) : null;
    if (!hit || !b || !isBrep(b)) return null;
    // (kernel=native: from the edge's facts — a B-spline one asked for the first time: none till it has come)
    const nat = mp.edgeShapeNow(b.shape, hit.id);
    if (nat === undefined) return null;
    const line = nat ? nat.line : lineOfEdge(b.shape, hit.id);
    if (line) {
      const A = new THREE.Vector3(...line[0]), z = new THREE.Vector3(...line[1]).sub(A);
      if (z.lengthSq() < 1e-12) return null;
      z.normalize();
      const big = Math.max(...z.toArray().map(Math.abs));
      if (big > 1 - 1e-6) return null; // (along X / Y / Z)
      if (z.toArray().find((n) => Math.abs(n) === big)! < 0) z.negate(); // (its main way positive)
      const point = A.clone().addScaledVector(z, hit.point.clone().sub(A).dot(z));
      // X across the screen, Y towards the eye
      const eye = this.viewport.camera.position.clone().sub(point);
      const x = z.clone().cross(eye);
      if (x.lengthSq() < 1e-12) x.copy(Math.abs(z.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0)).cross(z);
      x.normalize();
      const y = z.clone().cross(x);
      return { point: point.toArray() as V3, frame: { x: x.toArray() as V3, y: y.toArray() as V3, z: z.toArray() as V3, toAxis: 0 } };
    }
    const c = nat ? nat.circle : circleOfEdge(b.shape, hit.id);
    if (!c) return null;
    const C = new THREE.Vector3(...c.center), z = new THREE.Vector3(...c.normal);
    const out = hit.point.clone().sub(C);
    out.addScaledVector(z, -out.dot(z)); // (into the circle's plane)
    if (out.lengthSq() < 1e-12) return null;
    out.normalize();
    if (z.dot(this.viewport.camera.position.clone().sub(C)) < 0) z.negate();
    const x = out.clone().negate(), y = z.clone().cross(x);
    const point = C.clone().addScaledVector(out, c.r);
    return { point: point.toArray() as V3, frame: { x: x.toArray() as V3, y: y.toArray() as V3, z: z.toArray() as V3, toAxis: c.r } };
  }

  /**
   * Copies just made by Shift+D: moving them in that same gizmo session is part of the Duplicate
   * undo step (so Undo removes the copy, not just its move, which would leave it hidden in place).
   */
  private placing: { ids: string; version: number } | null = null;

  /** Commit gizmo / Tab moves of the transformed bodies (folded into Duplicate while placing a copy). */
  private commitTransform(shapes: Map<number, Geom>, label: string): void {
    this.carrySelection(shapes);
    const p = this.placing;
    if (p && this.xf && p.ids === this.xf.ids.join() && p.version === this.doc.version) {
      this.doc.amend(this.doc.bodies.map((b) => (shapes.has(b.id) ? withShape(b, shapes.get(b.id)!) : b)));
      p.version = this.doc.version;
    } else {
      this.doc.replaceShapes(shapes, label);
    }
  }

  /**
   * Selected faces / edges of bodies about to be moved: their ids in the moved shapes (new shapes
   * have new ids — otherwise the selection, and with it the gizmo's next start, would be dropped).
   */
  private carrySelection(shapes: Map<number, Geom>): void {
    this.selection = this.selection.map((s) => {
      const b = this.doc.get(s.body), to = shapes.get(s.body);
      if (s.kind === "body" || !b || !to) return s;
      const ids = isNShape(b.shape) || isNShape(to) ? (isBrep(b) && !isMesh(to) ? mn.movedIdsAny(b.shape, to as Shape) : null) : movedIds(b.shape, to);
      const id = ids && (s.kind === "face" ? ids.faces : ids.edges).get(s.id);
      return id === undefined || id === null ? s : { ...s, id };
    });
  }

  /**
   * Bodies `ids` moved / turned by `steps`, by id: natively (kernel=native: solids and faces — mainNativeOps.ts), the
   * rest (meshes, paths; kernel=wasm everything) with kernel.ts as before.
   */
  private async steppedShapes(ids: readonly number[], steps: TransformResult[]): Promise<Map<number, Geom>> {
    const shapes = new Map<number, Geom>();
    const xform = (s: Geom): Geom => steps.reduce<Geom>((acc, r) => (r.type === "translate" ? translateShape(acc, r.vector) : rotateShape(acc, r.angleDeg, r.center, r.axis)), s);
    await Promise.all(
      ids.map(async (id) => {
        const b = this.doc.get(id);
        if (!b) return;
        shapes.set(id, mn.goesNative(b.shape) ? await mn.transformed(b.shape, steps) : xform(b.shape));
      }),
    );
    return shapes;
  }

  /** Last gizmo drag, so Tab can prefill (and correct) it. */
  private lastXf: { r: TransformResult; ids: string } | null = null;

  private applyTransform(r: TransformResult): Promise<void> {
    if (!this.xf) return Promise.resolve();
    this.lastXf = { r, ids: this.xf.ids.join() };
    this.repeatOps.push(r);
    this.shiftPivot([r]);
    // (one at a time: a drag while another is still being made — a heavy solid's, seconds in the doc kernel — waits,
    // then goes on from where that one leaves the bodies, as the drag did; was dropped, the model having changed)
    const ids = this.xf.ids.join();
    this.xfPending++;
    const run = this.xfQueue.then(() => this.applyTransformNow(r, ids)).finally(() => {
      this.xfPending--;
      // (a click while it was being made: now)
      const click = this.xfPending ? null : this.xfClickAfter;
      if (click) {
        this.xfClickAfter = null;
        this.click(click);
      }
      // (Enter while it was being made: done now)
      if (!this.xfPending && this.xfDoneAfter) {
        this.xfDoneAfter = false;
        if (this.xf) {
          const done = this.xf.mode === "translate" ? "Move done" : "Rotate done";
          this.stopTransform();
          this.toast(done);
        }
      }
    });
    this.xfQueue = run.catch(() => {});
    return run;
  }

  private async applyTransformNow(r: TransformResult, ids: string): Promise<void> {
    const why = !this.xf ? "the move ended" : this.xf.ids.join() !== ids ? "other objects selected" : null;
    if (why) return this.transformDropped(r, why);
    const xf = this.xf!, version = this.doc.version;
    const m = r.type === "translate"
      ? new THREE.Matrix4().makeTranslation(...r.vector)
      : new THREE.Matrix4().makeTranslation(...r.center)
          .multiply(new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(...r.axis).normalize(), THREE.MathUtils.degToRad(r.angleDeg)))
          .multiply(new THREE.Matrix4().makeTranslation(-r.center[0], -r.center[1], -r.center[2]));
    // (native bodies: moved in the doc kernel — meanwhile shown where the drag left them, not back where they were)
    const native = xf.ids.some((id) => mn.goesNative(this.doc.get(id)?.shape));
    if (native) this.viewport.showGhostTransformed(xf.ids, m);
    let shapes: Map<number, Geom>;
    try {
      shapes = await this.steppedShapes(xf.ids, [r]);
    } catch (e) {
      return this.fail(e);
    } finally {
      if (native) this.viewport.clearGhost();
    }
    // (changed meanwhile — Esc, other bodies, another step: this one dropped; the gizmo only brought up again on the same
    // bodies — a selection refresh while a heavy solid was moved natively: kept — user 2026-12-17, Shell2's 8000-face
    // solid went back to where it was on every move)
    if (!this.xf || this.xf.ids.join() !== ids || this.doc.version !== version) {
      return this.transformDropped(r, !this.xf ? "the move ended" : this.xf.ids.join() !== ids ? "other objects selected" : `a step meanwhile: ${this.doc.undoLabel ?? "?"}`);
    }
    const mode = this.xf.mode;
    this.setDimMove(new Map(this.xf.ids.map((id) => [id, { matrix: m }])), true);
    this.commitTransform(shapes, mode === "translate" ? "Move" : "Rotate");
    this.setDimMove(null);
    this.startTransform(mode, true); // keep the gizmo on the moved bodies
  }

  /** A gizmo move / turn not applied, the model having changed while it was made: said, with why. */
  private transformDropped(r: TransformResult, why: string): void {
    console.warn(`[transform] dropped — ${why}`);
    this.toast(`${r.type === "translate" ? "Move" : "Rotate"}: the model changed while it was being made — not applied (${why})`, "error", 9000);
  }

  /** Gizmo moves / turns being made (applyTransform's queue, awaiting the doc kernel): a canvas click, Enter wait. */
  private xfPending = 0;
  private xfQueue: Promise<void> = Promise.resolve();
  /** Enter pressed while moves were being made: the gizmo closed once they're in. */
  private xfDoneAfter = false;
  /** The last canvas click while moves were being made: handled once they're in. */
  private xfClickAfter: PointerEvent | null = null;

  /** Keep an explicit gizmo pivot (from Shift+G) on the moved bodies. */
  private shiftPivot(rs: TransformResult[]): void {
    const p = this.xf?.pivot;
    if (!p) return;
    for (const r of rs) if (r.type === "translate") for (let k = 0; k < 3; k++) p[k] += r.vector[k];
  }

  /** Move/rotate steps of the current transform session (for Ctrl+Shift+R). */
  private repeatOps: TransformResult[] = [];
  /** Ids of the bodies made by the last duplicate: moving them makes Ctrl+Shift+R copy again. */
  private repeatCopyIds = "";

  /** Ctrl+Shift+R: repeat the last move/rotate on the selection; if it was a copy+move, copy again (array). */
  private repeatLast(): void {
    const ops = [...this.repeatOps];
    if (!ops.length) return this.toast("Repeat: move or rotate something first (e.g. Shift+D then drag)", "error");
    const ids = this.selectedBodyIds();
    if (!ids.length) return this.toast("Repeat: select solids first", "error");
    const xform = (s: Geom): Geom =>
      ops.reduce<Geom>((acc, r) => (r.type === "translate" ? translateShape(acc, r.vector) : rotateShape(acc, r.angleDeg, r.center, r.axis)), s);
    // Rotations pivot on their original centre; moving that centre along with the copy keeps polar arrays working.
    const shiftOps = (): void => {
      let off: V3 = [0, 0, 0];
      for (const r of ops) {
        if (r.type === "translate") off = [off[0] + r.vector[0], off[1] + r.vector[1], off[2] + r.vector[2]];
      }
      this.repeatOps = ops.map((r) => (r.type === "rotate" ? { ...r, center: [r.center[0] + off[0], r.center[1] + off[1], r.center[2] + off[2]] as V3 } : r));
    };
    const mode = this.xf?.mode;
    // (native bodies: in the doc kernel — those steps made at once, then here as before)
    if (ids.some((id) => mn.goesNative(this.doc.get(id)?.shape))) {
      const version = this.doc.version;
      void this.steppedShapes(ids, ops).then((moved) => {
        if (this.doc.version !== version) return;
        if (this.repeatCopyIds === ids.join()) {
          const copies = ids.map((id) => {
            const b = this.doc.get(id)!;
            return this.doc.makeBody(moved.get(id)!, b.name.replace(/\s+\d+$/, ""), b.kind);
          });
          this.doc.commit([...this.doc.bodies, ...copies], "Repeat copy");
          this.setSelection(copies.map((b) => ({ kind: "body", body: b.id, id: 0 })));
          this.repeatCopyIds = copies.map((b) => b.id).join();
          this.toast(`Repeated copy (${copies.length})`);
        } else {
          this.carrySelection(moved);
          this.doc.replaceShapes(moved, "Repeat");
          this.toast("Repeated move/rotate");
        }
        this.shiftPivot(ops);
        shiftOps();
        if (mode) this.startTransform(mode, true);
      }, (e) => this.fail(e));
      return;
    }
    if (this.repeatCopyIds === ids.join()) {
      const copies = ids.map((id) => {
        const b = this.doc.get(id)!;
        return this.doc.makeBody(xform(cloneShape(b.shape)), b.name.replace(/\s+\d+$/, ""), b.kind);
      });
      this.doc.commit([...this.doc.bodies, ...copies], "Repeat copy");
      this.setSelection(copies.map((b) => ({ kind: "body", body: b.id, id: 0 })));
      this.repeatCopyIds = copies.map((b) => b.id).join();
      this.toast(`Repeated copy (${copies.length})`);
    } else {
      const shapes = new Map<number, Geom>();
      for (const id of ids) {
        const b = this.doc.get(id);
        if (b) shapes.set(id, xform(b.shape));
      }
      this.carrySelection(shapes);
      this.doc.replaceShapes(shapes, "Repeat");
      this.toast("Repeated move/rotate");
    }
    this.shiftPivot(ops);
    shiftOps();
    if (mode) this.startTransform(mode, true);
  }

  /** Tab during Move/Rotate: exact offset or angles. */
  private transformDialog(): void {
    if (!this.xf) return;
    const r3 = (n: number) => +n.toFixed(3);
    // (after a drag: the cursor in the field it changed — the biggest, if a plane square moved two)
    const moved = (v: number[]) => v.reduce((m, x, k) => (Math.abs(x) > Math.abs(v[m]) ? k : m), 0);
    // (after a drag along an arrow: just its field, along a plane square: those two — the rest behind More…; no drag: all three)
    const fields = (v: V3) => {
      const dragged = v.some((x) => Math.abs(x) > 1e-9);
      return [{ label: "ΔX", value: r3(v[0]) }, { label: "ΔY", value: r3(v[1]) }, { label: "ΔZ", value: r3(v[2]) }].map((f, k) => ({ ...f, focus: k === moved(v), more: dragged && Math.abs(v[k]) < 1e-9 }));
    };
    const same = (a: V3, b: number[]) => a.every((x, k) => Math.abs(x - b[k]) < 1e-9);
    if (this.xf.guide !== undefined) {
      // Just moved (dragged)? Prefilled with that move; OK replaces it (one undo step).
      const last = this.lastGuideMove?.version === this.doc.version && this.lastGuideMove.guide === this.xf.guide ? this.lastGuideMove : null;
      this.propsDialog(last ? "Move guide (last drag)" : "Move guide by", fields(last?.v ?? [0, 0, 0]), ([x, y, z]) => {
        if (last) {
          if (same(last.v, [x, y, z])) return;
          this.doc.undo();
        }
        if (x || y || z || last) this.applyGuideMove([x, y, z]);
      }, "Move");
      return;
    }
    if (this.xf.edges) {
      // Just moved (dragged)? Prefilled with that move; OK replaces it (one undo step).
      // (only while the gizmo is still on the edges that drag left — not after picking others)
      const key = (items: SelItem[]) => items.map((x) => `${x.body}:${x.id}`).sort().join();
      const last = this.lastEdgeMove?.version === this.doc.version && key(this.lastEdgeMove.after) === key(this.xf.edges) ? this.lastEdgeMove : null;
      this.propsDialog(last ? "Move edge (last drag)" : "Move edge by", fields(last?.v ?? [0, 0, 0]), ([x, y, z]) => {
        if (!last) {
          if (x || y || z) this.applyEdgeMove([x, y, z]);
          return;
        }
        if (same(last.v, [x, y, z])) return;
        const moved = this.selection;
        this.doc.undo();
        const version = this.doc.version;
        this.setSelection(last.edges); // (the gizmo back on the edges where they were)
        if (!(x || y || z)) return; // (all 0: the drag is just taken back)
        this.applyEdgeMove([x, y, z]);
        if (this.doc.version === version) {
          // (refused: put the dragged move back)
          this.doc.redo();
          this.setSelection(moved);
        }
      }, "Move");
      return;
    }
    const { mode, ids } = this.xf;
    const apply = (fn: (s: Geom) => Geom, label: string, ...rs: TransformResult[]): void => {
      this.repeatOps.push(...rs);
      this.shiftPivot(rs);
      // (native bodies: the same steps in the doc kernel — rs are what fn does)
      if (ids.some((id) => mn.goesNative(this.doc.get(id)?.shape))) {
        const version = this.doc.version;
        void this.steppedShapes(ids, rs).then((shapes) => {
          if (this.doc.version !== version) return;
          this.commitTransform(shapes, label);
          this.startTransform(mode, true);
        }, (e) => this.fail(e));
        return;
      }
      const shapes = new Map<number, Geom>();
      for (const id of ids) {
        const b = this.doc.get(id);
        if (b) shapes.set(id, fn(b.shape));
      }
      this.commitTransform(shapes, label);
      this.startTransform(mode, true);
    };
    // Just dragged the gizmo? Edit that drag: same axis, prefilled with the dragged amount.
    const last = this.lastXf && this.lastXf.ids === ids.join() ? this.lastXf.r : null;
    if (last?.type === "rotate" && mode === "rotate") {
      const ax = last.axis.map((n) => Math.abs(n));
      const name = ax[0] > 0.999 ? "X" : ax[1] > 0.999 ? "Y" : ax[2] > 0.999 ? "Z" : "gizmo axis";
      this.propsDialog(`Rotate about ${name} (last drag)`, [{ label: "Angle °", value: r3(last.angleDeg), step: 15 }], ([a]) => {
        const extra = a - last.angleDeg;
        if (Math.abs(extra) > 1e-9) apply((s) => rotateShape(s, extra, last.center, last.axis), "Rotate", { ...last, angleDeg: extra });
        this.lastXf = { r: { ...last, angleDeg: a }, ids: ids.join() };
      }, "Rotate");
      return;
    }
    // A turned gizmo (a round / slanted edge): typed along its axes — Z along the circle's axis / the edge.
    const frame = this.xf.frame;
    const world = (n: number[]): V3 => (frame ? [0, 1, 2].map((k) => frame.x[k] * n[0] + frame.y[k] * n[1] + frame.z[k] * n[2]) : [n[0], n[1], n[2]]) as V3;
    const moveFields = (v: V3) => frame
      ? [{ label: "Along the axis (mm)", value: r3(v[2]) }, { label: frame.toAxis ? "Off the axis: X (to centre)" : "Off the axis: X", value: r3(v[0]), more: true }, { label: "Off the axis: Y (across)", value: r3(v[1]), more: true }].map((f, k) => ({ ...f, focus: k === moved([v[2], v[0], v[1]]) }))
      : fields(v);
    // (the dialog's order back to X, Y, Z)
    const typed = (n: number[]): number[] => (frame ? [n[1], n[2], n[0]] : n);
    if (last?.type === "translate" && mode === "translate") {
      const v = last.vector;
      const shown = this.viewport.toGizmoAxes(v);
      this.propsDialog(frame ? "Slide along the axis (last drag)" : "Move (last drag)", moveFields(shown), (raw) => {
        const n = world(typed(raw));
        const d: V3 = [n[0] - v[0], n[1] - v[1], n[2] - v[2]];
        if (d.some((x) => Math.abs(x) > 1e-9)) apply((s) => translateShape(s, d), "Move", { type: "translate", vector: d });
        this.lastXf = { r: { type: "translate", vector: [n[0], n[1], n[2]] }, ids: ids.join() };
      }, "Move");
      return;
    }
    if (mode === "translate") {
      this.propsDialog(frame ? "Slide along the axis by" : "Move by", moveFields([0, 0, 0]), (raw) => {
        const [x, y, z] = world(typed(raw));
        if (x || y || z) apply((s) => translateShape(s, [x, y, z]), "Move", { type: "translate", vector: [x, y, z] });
      }, "Move");
      return;
    }
    // Rotate about the selection's bounding-box centre, X then Y then Z.
    const centre = async (): Promise<V3> => {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (const id of ids) {
        const g = this.doc.get(id)?.shape;
        // (a native body's box from the doc kernel — kernel.ts boundsOf's quickExactBoxes)
        const bb = !g ? null : isNShape(g) ? await mn.boundsAsync(g as Shape) : g.boundingBox.bounds;
        if (!bb) continue;
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], bb[0][k]);
          hi[k] = Math.max(hi[k], bb[1][k]);
        }
      }
      return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    };
    const f = (label: string): PropField => ({ label, value: 0, step: 15 });
    this.propsDialog("Rotate by (about selection centre)", [f("X °"), f("Y °"), f("Z °")], async ([ax, ay, az]) => {
      if (!ax && !ay && !az) return;
      const c = await centre();
      apply((s) => {
        let r = s;
        if (ax) r = rotateShape(r, ax, c, [1, 0, 0]);
        if (ay) r = rotateShape(r, ay, c, [0, 1, 0]);
        if (az) r = rotateShape(r, az, c, [0, 0, 1]);
        return r;
      }, "Rotate", ...([[ax, [1, 0, 0]], [ay, [0, 1, 0]], [az, [0, 0, 1]]] as [number, V3][])
        .filter(([a]) => a)
        .map(([a, axis]): TransformResult => ({ type: "rotate", angleDeg: a, axis, center: c })));
    }, "Rotate");
  }

  private stopTransform(): void {
    this.xfForPictures = false;
    if (!this.xf) return;
    if (this.xf.edges) {
      this.edgePreview = null;
      this.viewport.clearGhost();
    }
    const wasGuide = this.xf.guide !== undefined;
    this.viewport.snapSkipGuide = -1;
    this.xf = null;
    this.placing = null;
    if (wasGuide) this.showGuides(); // drop any unapplied preview
    this.viewport.stopTransform();
    this.viewport.showSnapMarker(null); // (a round / slanted edge's mark, see processHover)
    this.refreshSelection();
  }

  // ================================================================ edit

  private undoRedo(which: "undo" | "redo"): void {
    this.endInteractions();
    // Going back to solids no longer on screen means drawing them again (e.g. 17 sweeps a Subtract
    // used up: ~1.5 s): behind the busy dialog when that will take a while.
    const step = this.doc.peek(which);
    const slow = !!step && this.viewport.drawCost(step.bodies.map((b) => b.shape)) > BUSY_DRAW_MS;
    this.runBusy(slow, `${which === "undo" ? "Undoing" : "Redoing"} ${step?.label ?? ""}…`, () => {
      const label = which === "undo" ? this.doc.undo() : this.doc.redo();
      if (label) this.toast(`${which === "undo" ? "Undo" : "Redo"}: ${label}`);
    });
  }

  private deleteSelected(): void {
    // Sketching: Delete is the sketch's (its lines) — the model's objects (picked in the Bodies panel) stay till Exit Sketch
    if (this.tool instanceof SketchTool) return this.toast("Sketch: Delete only deletes the sketch's lines — Exit Sketch to delete objects", "error");
    this.endInteractions();
    if (this.selDim >= 0) {
      const i = this.selDim;
      this.selDim = -1;
      return this.doc.setDimensions(this.doc.dimensions.filter((_, k) => k !== i), "Delete dimension");
    }
    if (this.selGuideGroup !== null) {
      const g = this.selGuideGroup, n = this.doc.guides.filter((x) => x.group === g).length;
      this.selGuideGroup = null;
      this.doc.setGuides(this.doc.guides.filter((x) => x.group !== g), `Delete ${g}`);
      return this.toast(`Deleted ${n} guide lines — Ctrl+Z brings them back`);
    }
    if (this.selGuide >= 0) {
      const i = this.selGuide;
      this.selGuide = -1;
      return this.doc.setGuides(this.doc.guides.filter((_, k) => k !== i), "Delete guide");
    }
    // Rims of round holes / pins (Edge mode): fill the holes, take off the pins.
    if (this.needLoops(() => this.deleteSelected())) return; // (kernel=native: rims / holes of the selected edges first)
    const rims = this.selectedRims();
    if (rims) return this.deleteRounds(rims);
    const holes = this.selectedHoles();
    if (holes) return this.deleteHoles(holes);
    // Faces of solids (Face mode): taken off, the gap closed — a fillet / chamfer: the sharp edge back
    const faces = this.selectedSolidFaces();
    if (faces) return this.deleteFaces(faces);
    // (a path's line picked in Edge mode: the path — it is only its lines; a face object's face picked in Face mode: the
    // object — it is only that face, part of no solid)
    const whole = (s: SelItem) => s.kind === "body" || (s.kind === "edge" && this.doc.get(s.body)?.kind === "path") || (s.kind === "face" && this.doc.get(s.body)?.kind === "face");
    const ids = new Set(this.selection.filter(whole).map((s) => s.body));
    if (!ids.size) {
      this.toast("Delete: select objects (Solid mode, key 1) — or the rims of round holes / pins (Edge mode) to fill them, or a solid's faces (Face mode: a fillet / chamfer taken off)", "error");
      return;
    }
    this.doc.commit(this.doc.bodies.filter((b) => !ids.has(b.id)), ids.size > 1 ? `Delete ${ids.size} objects` : "Delete");
    this.setSelection([]);
  }

  /** Only faces of BRep solids selected: their face ids by solid. */
  private selectedSolidFaces(): Map<number, number[]> | null {
    if (!this.selection.length || this.selection.some((x) => x.kind !== "face")) return null;
    const out = new Map<number, number[]>();
    for (const x of this.selection) {
      const b = this.doc.get(x.body);
      if (!b || b.kind !== "solid" || !isBrep(b)) return null;
      out.set(x.body, [...(out.get(x.body) ?? []), x.id]);
    }
    return out;
  }

  /** Delete with faces of solids selected (user 2026-12-20): taken off, the gap closed by the faces around (a fillet's
   * face: the whole fillet if need be, the sharp edge back); one undo step; the solids are selected. */
  private deleteFaces(perBody: Map<number, number[]>): void {
    const n = [...perBody.values()].reduce((a, fs) => a + fs.length, 0);
    const label = n === 1 ? "Delete face" : `Delete ${n} faces`;
    const done = (shapes: Map<number, Shape>) => {
      this.doc.replaceShapes(shapes, label);
      this.setMode("body");
      this.setSelection([...shapes.keys()].map((id) => ({ kind: "body", body: id, id: 0 })));
      this.toast(`${label}, the gap closed — Ctrl+Z brings ${n === 1 ? "it" : "them"} back`);
    };
    // (kernel=native: in the doc kernel — mainNativeHoles removedFaces)
    if ([...perBody.keys()].every((id) => mn.goesNative(this.doc.get(id)?.shape))) {
      const version = this.doc.version;
      return void Promise.all([...perBody].map(async ([id, fs]) => [id, await mh.removedFaces(this.solidOf(id, "Delete"), fs)] as const)).then((l) => {
        if (this.doc.version === version) done(new Map(l));
      }, (e) => this.toast(errorMessage(e), "error"));
    }
    try {
      done(new Map([...perBody].map(([id, fs]) => [id, removeFaces(this.solidOf(id, "Delete"), fs)])));
    } catch (e) {
      this.toast(errorMessage(e), "error");
    }
  }

  /** Delete with hole / pin rims selected: the holes filled, the pins taken off (one undo step); the solids are selected. */
  private deleteRounds(rims: { body: number; rim: RoundRim }[]): void {
    const perBody = new Map<number, RoundRim[]>();
    for (const { body, rim } of rims) perBody.set(body, [...(perBody.get(body) ?? []), rim]);
    const holes = rims.filter((r) => r.rim.kind === "hole").length, pins = rims.length - holes;
    const many = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
    const label = [holes ? `Fill ${many(holes, "hole")}` : "", pins ? `Remove ${many(pins, "pin")}` : ""].filter(Boolean).join(", ");
    // (kernel=native: in the doc kernel — mainNativeHoles filledRounds)
    if ([...perBody.keys()].every((id) => mn.goesNative(this.doc.get(id)?.shape))) {
      const version = this.doc.version;
      return void Promise.all([...perBody].map(async ([id, rs]) => [id, await mh.filledRounds(this.solidOf(id, "Delete"), rs)] as const)).then((l) => {
        if (this.doc.version !== version) return;
        this.doc.replaceShapes(new Map(l), label);
        this.setMode("body");
        this.setSelection(l.map(([id]) => ({ kind: "body", body: id, id: 0 })));
        this.toast(`${label} — Ctrl+Z brings ${rims.length === 1 ? "it" : "them"} back`);
      }, (e) => this.toast(errorMessage(e), "error"));
    }
    let shapes: Map<number, Shape>;
    try {
      shapes = new Map([...perBody].map(([id, rs]) => [id, fillRounds(this.solidOf(id, "Delete"), rs)]));
    } catch (e) {
      return this.toast(errorMessage(e), "error");
    }
    this.doc.replaceShapes(shapes, label);
    this.setMode("body");
    this.setSelection([...shapes.keys()].map((id) => ({ kind: "body", body: id, id: 0 })));
    this.toast(`${label} — Ctrl+Z brings ${rims.length === 1 ? "it" : "them"} back`);
  }

  /**
   * Copies of `ids`: the groups selected whole (every member in `ids`) → the new group their copies
   * go in ("Bracket 1" → "Bracket 2"); copies of the rest of a group's members aren't grouped.
   */
  private copyGroupNames(ids: number[]): Map<string, string> {
    const idSet = new Set(ids);
    const whole = [...new Set(ids.map((id) => this.doc.get(id)!.group))].filter(
      (g): g is string => !!g && this.doc.bodies.every((b) => b.group !== g || idSet.has(b.id)));
    const newGroup = new Map<string, string>();
    const taken = new Set(this.doc.bodies.map((b) => b.group));
    for (const g of whole) {
      const base = g.replace(/\s+\d+$/, "") || "Group";
      let n = 1;
      while (taken.has(`${base} ${n}`)) n++;
      taken.add(`${base} ${n}`);
      newGroup.set(g, `${base} ${n}`);
    }
    return newGroup;
  }

  /** The group looks with copied groups (see copyGroupNames) looking like the groups they were copied from. */
  private copiedLooks(newGroup: Map<string, string>): GroupLooks {
    const looks = this.doc.groupLooks, add = [...newGroup].filter(([g]) => looks[g]);
    return add.length ? { ...looks, ...Object.fromEntries(add.map(([g, copy]) => [copy, looks[g]])) } : looks;
  }

  /** Ctrl+C: what Ctrl+V copies (the selection then). */
  private clipboard: SelItem[] = [];

  /** This window, told apart from other YDDD windows in what Ctrl+C leaves for them (see copySelection). */
  private readonly windowTag = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

  /**
   * Ctrl+C: the selection noted for Ctrl+V here; whole objects also written for every YDDD window (a file of YDDD's
   * own, not the system clipboard: other apps never see it) — their shapes, groups, colours, text records, pictures.
   * Faces / edges: written as what Duplicate makes of them (flat faces, paths — see partCopies); mixed with whole
   * objects: only here (the file then says so, for the other windows).
   */
  private copySelection(): void {
    if (!this.selection.length) return this.toast("Copy: select something first", "error");
    this.clipboard = [...this.selection];
    const whole = this.selection.every((x) => x.kind === "body");
    const parts = whole ? null : this.partCopies();
    // (kernel=native: edges' paths made in the doc kernel — written when they come)
    if (parts instanceof Promise) return void parts.then((bodies) => this.writeCopy(bodies, whole), () => this.writeCopy([], whole));
    this.writeCopy(parts ?? this.selectedBodyIds().flatMap((id) => this.doc.get(id) ?? []), whole);
  }

  /** copySelection's file for the other windows, of `bodies`. */
  private writeCopy(bodies: Body[], whole: boolean): void {
    const groups = new Set(bodies.flatMap((b) => (b.group ? [b.group] : [])));
    const looks = Object.fromEntries(Object.entries(this.doc.groupLooks).filter(([g]) => groups.has(g)));
    const pictures = new Set(bodies.flatMap((b) => (b.picture ? [b.picture.img] : [])));
    const copy: CopiedObjects = {
      format: "yddd-copy",
      version: 1,
      from: this.windowTag,
      bodies: bodies.map((b) => this.savedBody(b)),
      ...(Object.keys(looks).length ? { looks } : {}),
      ...(pictures.size ? { images: imagesOf(pictures) } : {}),
    };
    void window.yddd.clipWrite(JSON.stringify(copy)).catch(() => {});
    this.toast(whole || bodies.length ? "Copied — Ctrl+V to paste a copy (here or in another YDDD window)" : "Copied — Ctrl+V to paste a copy (faces / edges with whole objects: in this window)");
  }

  /**
   * The selected faces / edges as Duplicate copies them, for another YDDD window (not added here): a closed loop of
   * edges as a flat face, other edges as paths, faces as face objects. Anything else (or mixed): none.
   */
  private partCopies(): Body[] | Promise<Body[]> {
    const sel = this.selection, part = (shape: Geom, name: string, kind: "face" | "path"): Body => ({ id: 0, name, kind, shape }) as Body;
    try {
      if (sel.every((x) => x.kind === "face")) {
        // (kernel=native: the faces copied in the doc kernel — mainNativePaths faceCopied)
        if (sel.some((x) => mn.goesNative(this.doc.get(x.body)?.shape))) {
          return Promise.all(sel.map((x) => {
            const b = this.doc.get(x.body);
            return b && isBrep(b) ? mp.faceCopied(b.shape, x.id) : null;
          })).then((fs) => fs.flatMap((f) => (f ? [part(f, "Face", "face")] : [])));
        }
        return sel.flatMap((x) => {
          const b = this.doc.get(x.body);
          const f = b && isBrep(b) && findFace(b.shape, x.id);
          return f ? [part(cloneShape(f), "Face", "face")] : [];
        });
      }
      if (!sel.every((x) => x.kind === "edge")) return [];
      const one = new Set(sel.map((x) => x.body)).size === 1 ? this.doc.get(sel[0].body) : undefined;
      if (one && isBrep(one) && (mp.isEdgeLoopNow(one.shape, sel.map((x) => x.id)) ?? isEdgeLoop(one.shape, sel.map((x) => x.id)))) {
        // (kernel=native: the face made in the doc kernel — mainNativePaths loopFace; refused: nothing copied)
        if (mn.goesNative(one.shape)) return mp.loopFace(one.shape, sel.map((x) => x.id)).then((f) => [part(f, "Face", "face")]);
        return [part(edgeLoopFace(one.shape, sel.map((x) => x.id)), "Face", "face")];
      }
      // (kernel=native: the paths made in the doc kernel — mainNativePaths edgePathsOf)
      const from = [...new Set(sel.map((x) => x.body))].map((id) => this.doc.get(id)).filter((b): b is Body => !!b && (isBrep(b) || b.kind === "path"));
      if (from.some((b) => mn.goesNative(b.shape))) {
        return Promise.all(from.map((b) => mp.edgePathsOf(b.shape as Shape | Wire, sel.filter((x) => x.body === b.id).map((x) => x.id)))).then((ws) => ws.flat().map((w) => part(w, "Path", "path")));
      }
      return [...new Set(sel.map((x) => x.body))].flatMap((id) => {
        const b = this.doc.get(id);
        if (!b || (!isBrep(b) && b.kind !== "path")) return [];
        return edgePaths(b.shape as Shape | Wire, sel.filter((x) => x.body === id).map((x) => x.id)).map((w) => part(w, "Path", "path"));
      });
    } catch {
      return [];
    }
  }

  /**
   * Ctrl+V: what Ctrl+C copied in another YDDD window, if that's the latest copy (see copySelection); else Duplicate
   * what was copied here (still there), or the selection if nothing was.
   */
  private async paste(): Promise<void> {
    let copy: CopiedObjects | null = null;
    try {
      const t = await window.yddd.clipRead();
      copy = t ? (JSON.parse(t) as CopiedObjects) : null;
    } catch {
      copy = null;
    }
    if (copy?.format === "yddd-copy" && copy.from !== this.windowTag && Array.isArray(copy.bodies)) {
      if (!copy.bodies.length) return this.toast("Paste: faces / edges copied with whole objects in another YDDD window paste only there — copy them apart to paste them here", "error");
      return await this.pasteCopied(copy);
    }
    const items = this.clipboard.filter((x) => this.doc.get(x.body));
    if (items.length) {
      this.setMode(items[0].kind);
      this.setSelection(items);
    }
    this.duplicate();
  }

  /**
   * Objects copied in another YDDD window, added here (one undo step): their names numbered on here, a group whose
   * name is taken here renamed ("Bracket" → "Bracket 2"), its colour going with it; selected and moved like Duplicate.
   */
  private async pasteCopied(copy: CopiedObjects): Promise<void> {
    this.endInteractions();
    let made: Body[];
    const renamed = new Map<string, string>();
    try {
      loadImages(copy.images);
      const used = new Set(this.doc.bodies.map((b) => b.group));
      for (const g of new Set(copy.bodies.flatMap((r) => (r.group ? [r.group] : [])))) renamed.set(g, used.has(g) ? this.uniqueGroupName(g) : g);
      const geoms = await Promise.all(copy.bodies.map((r) => this.geomOfAsync(r.kind, (r.kind === "mesh" ? r.mesh : r.brep) ?? "")));
      made = copy.bodies.map((r, i) => {
        const { kind, shape } = geoms[i];
        const b = this.doc.makeBody(shape, r.name.replace(/\s+\d+$/, "") || "Object", kind);
        return { ...b, ...(r.group ? { group: renamed.get(r.group)! } : {}), ...(r.text ? { text: r.text } : {}), ...(r.look ? { look: r.look } : {}), ...(r.picture ? { picture: r.picture } : {}), ...(r.gear ? { gear: r.gear } : {}), ...(r.faceColors ? { faceColors: r.faceColors } : {}) } as Body;
      });
    } catch (e) {
      return this.toast(`Paste: the copied objects couldn't be read (${errorMessage(e)})`, "error");
    }
    // Many / big objects (a city's 112: ~4 s to mesh here, the window stuck): meshed in the background kernel first,
    // behind the busy dialog ("drawing 12 of 112", Stop: nothing pasted) — then added at once
    const breps = copy.bodies.map((r, i) => (r.brep && (made[i].kind === "solid" || made[i].kind === "face") ? r.brep : null));
    if (!nativeBodies() && this.bgKernel.ready && breps.reduce((n, b) => n + (b?.length ?? 0), 0) > PASTE_BUSY_BYTES) {
      const n = made.length, what = `${n} object${n > 1 ? "s" : ""}`;
      let stopped = false;
      const busy = this.showBusy(`Pasting ${what}…`, () => ((stopped = true), this.bgKernel.cancel()));
      try {
        // (all asked at once: the kernel goes from one to the next without waiting)
        const jobs = breps.map((b) => (b ? this.bgKernel.run({ op: "mesh", brep: b }) : null));
        for (const j of jobs) void j?.catch(() => {});
        for (let i = 0; i < n && !stopped; i++) {
          busy.say(`Pasting ${what} — drawing ${i + 1} of ${n}…`);
          try {
            const r = jobs[i] && (await jobs[i]);
            if (r) takeMesh(made[i].shape as Shape, r.mesh);
          } catch (e) {
            if (e instanceof JobCancelled) break;
            // (meshed here then)
          }
        }
      } finally {
        busy.close();
      }
      if (stopped) return this.toast("Paste stopped — nothing added");
    }
    const looks = { ...this.doc.groupLooks };
    for (const [g, look] of Object.entries(copy.looks ?? {})) if (renamed.has(g)) looks[renamed.get(g)!] = look;
    this.doc.commit([...this.doc.bodies, ...made], made.length > 1 ? `Paste ${made.length} objects` : `Paste ${made[0].name}`, this.doc.guides, this.doc.dimensions, this.doc.arrays, looks);
    this.toast(`Pasted ${made.length > 1 ? `${made.length} objects` : `"${made[0].name}"`} from another YDDD window — move into place`);
    this.setMode("body");
    this.setSelection(made.map((b) => ({ kind: "body", body: b.id, id: 0 })));
    this.startTransform("translate");
    this.placing = this.xf ? { ids: this.xf.ids.join(), version: this.doc.version } : null;
    this.repeatCopyIds = made.map((b) => b.id).join();
  }

  private duplicate(): void {
    // A guide line selected (nothing else): a copy of it, selected, to move with the gizmo (left out of its guide group)
    const g = this.selection.length ? -1 : this.selGuide;
    if (g >= 0 && this.doc.guides[g]) {
      this.endInteractions();
      const { group: _group, ...copy } = this.doc.guides[g];
      this.doc.setGuides([...this.doc.guides, copy], "Duplicate guide");
      this.selGuide = this.doc.guides.length - 1;
      this.showGuides();
      this.startGuideMove(true);
      this.toast("Guide copied — drag the gizmo to move it (Tab: exact offset)");
      return;
    }
    this.endInteractions();
    const edgeSel = this.selection.filter((x) => x.kind === "edge");
    // A closed loop of edges (a circle, or edges end to end round a face / a hole): copied as a flat face.
    const loopBody = edgeSel.length === this.selection.length && new Set(edgeSel.map((x) => x.body)).size === 1 ? this.doc.get(edgeSel[0].body) : undefined;
    if (loopBody && isBrep(loopBody) && (mp.isEdgeLoopNow(loopBody.shape, edgeSel.map((x) => x.id)) ?? isEdgeLoop(loopBody.shape, edgeSel.map((x) => x.id)))) {
      // (kernel=native: the face made in the doc kernel — mainNativePaths loopFace — then as below)
      if (mn.goesNative(loopBody.shape)) {
        const version = this.doc.version;
        void mp.loopFace(loopBody.shape, edgeSel.map((x) => x.id)).then((f) => void (this.doc.version === version && this.loopDuplicated(f)), (e) => this.toast(errorMessage(e), "error"));
        return;
      }
      let face: Shape;
      try {
        face = edgeLoopFace(loopBody.shape, edgeSel.map((x) => x.id));
      } catch (e) {
        return this.toast(errorMessage(e), "error");
      }
      return this.loopDuplicated(face);
    }
    // Edges (one, or several end to end — of solids, faces or paths): copied as paths, selected, with the move gizmo
    // (e.g. to sweep along a rim); edges in separate runs: a path each
    if (edgeSel.length && edgeSel.length === this.selection.length) {
      const from = [...new Set(edgeSel.map((x) => x.body))].map((id) => this.doc.get(id)).filter((b): b is Body => !!b && (isBrep(b) || b.kind === "path"));
      const failed = (e: unknown) => this.toast(`Duplicate: the edges couldn't be copied as a path — ${errorMessage(e)}`, "error");
      const done = (paths: Body[]) => {
        if (!paths.length) return this.toast("Duplicate: could not copy the edges", "error");
        this.doc.commit([...this.doc.bodies, ...paths], paths.length > 1 ? "Duplicate edges" : "Duplicate edge");
        this.setMode("body");
        this.setSelection(paths.map((b) => ({ kind: "body", body: b.id, id: 0 })));
        this.toast(`${paths.length > 1 ? `${paths.length} paths` : "A path"} copied from the edge${edgeSel.length > 1 ? "s" : ""} — move ${paths.length > 1 ? "them" : "it"}; S W sweeps a face along a path`);
        this.startTransform("translate");
        this.placing = this.xf ? { ids: this.xf.ids.join(), version: this.doc.version } : null;
        this.repeatCopyIds = paths.map((b) => b.id).join();
        return;
      };
      // (kernel=native: the paths made in the doc kernel — native path bodies, mainNativePaths edgePathsOf)
      if (from.some((b) => mn.goesNative(b.shape))) {
        const version = this.doc.version;
        void Promise.all(from.map((b) => mp.edgePathsOf(b.shape as Shape | Wire, edgeSel.filter((x) => x.body === b.id).map((x) => x.id)))).then(
          (ws) => void (this.doc.version === version && done(ws.flat().map((w) => this.doc.makeBody(w, "Path", "path")))),
          failed,
        );
        return;
      }
      const paths: Body[] = [];
      try {
        for (const b of from) for (const w of edgePaths(b.shape as Shape | Wire, edgeSel.filter((x) => x.body === b.id).map((x) => x.id))) paths.push(this.doc.makeBody(w, "Path", "path"));
      } catch (e) {
        return failed(e);
      }
      return done(paths);
    }
    const faceSel = this.selection.filter((x) => x.kind === "face");
    if (faceSel.length && faceSel.length === this.selection.length) {
      // (kernel=native: the faces copied in the doc kernel — mainNativePaths faceCopied — then as below)
      if (faceSel.some((x) => mn.goesNative(this.doc.get(x.body)?.shape))) {
        const version = this.doc.version;
        void Promise.all(faceSel.map((x) => {
          const b = this.doc.get(x.body);
          return b && isBrep(b) ? mp.faceCopied(b.shape, x.id) : null;
        })).then((fs) => void (this.doc.version === version && this.facesDuplicated(fs.flatMap((f) => (f ? [this.doc.makeBody(f, "Face", "face")] : [])))), (e) => this.fail(e));
        return;
      }
      return this.facesDuplicated(faceSel.flatMap((x) => {
        const b = this.doc.get(x.body);
        const f = b && isBrep(b) && findFace(b.shape, x.id);
        return f ? [this.doc.makeBody(cloneShape(f), "Face", "face")] : [];
      }));
    }
    const ids = this.selectedBodyIds();
    if (!ids.length) {
      this.toast("Duplicate: select solids first", "error");
      return;
    }
    // (native bodies: copied in the doc kernel, then as below)
    if (ids.some((id) => mn.goesNative(this.doc.get(id)?.shape))) {
      const version = this.doc.version;
      void Promise.all(ids.map((id) => {
        const g = this.doc.get(id)!.shape;
        return mn.goesNative(g) ? mn.cloned(g) : cloneShape(g);
      })).then((shapes) => {
        if (this.doc.version === version) this.duplicateBodies(ids, shapes);
      }, (e) => this.fail(e));
      return;
    }
    this.duplicateBodies(ids, ids.map((id) => cloneShape(this.doc.get(id)!.shape)));
  }

  /** Duplicate of a closed loop of edges: `face` (filling it) added, selected, with the move gizmo. */
  private loopDuplicated(face: Shape): void {
    const b = this.doc.makeBody(face, "Face", "face");
    this.doc.commit([...this.doc.bodies, b], "Duplicate loop");
    this.setMode("body");
    this.setSelection([{ kind: "body", body: b.id, id: 0 }]);
    this.toast("Loop copied as a face — move it, then P to push/pull");
    this.startTransform("translate");
    this.placing = this.xf ? { ids: this.xf.ids.join(), version: this.doc.version } : null;
    this.repeatCopyIds = String(b.id);
  }

  /** Duplicate of faces: their copies `faces` (face bodies) added, selected, with the move gizmo. */
  private facesDuplicated(faces: Body[]): void {
    if (!faces.length) return this.toast("Duplicate: could not copy face", "error");
    this.doc.commit([...this.doc.bodies, ...faces], "Duplicate face");
    this.setMode("body");
    this.setSelection(faces.map((b) => ({ kind: "body", body: b.id, id: 0 })));
    this.toast(`${faces.length} face${faces.length > 1 ? "s" : ""} copied — move it, then P to push/pull`);
    this.startTransform("translate");
    this.placing = this.xf ? { ids: this.xf.ids.join(), version: this.doc.version } : null;
    this.repeatCopyIds = faces.map((b) => b.id).join();
  }

  /** Duplicate's copies of whole bodies `ids` (their shapes copied: `shapes`), selected, with the move gizmo. */
  private duplicateBodies(ids: number[], shapes: Geom[]): void {
    const copies = ids.map((id, i) => {
      const b = this.doc.get(id)!;
      return withTextOf(this.doc.makeBody(shapes[i], b.name.replace(/\s+\d+$/, ""), b.kind), b);
    });
    // A whole group selected: its copies are a new group of their own ("Circular 1" → "Circular 2"), and
    // an array / circular copy's record goes with them (the copy can be changed from its icon too).
    const copyOf = new Map(ids.map((id, i) => [id, copies[i].id]));
    const newGroup = this.copyGroupNames(ids), whole = [...newGroup.keys()];
    const grouped = copies.map((c, i) => {
      const g = newGroup.get(this.doc.get(ids[i])!.group ?? "");
      return g ? { ...c, group: g } : c;
    });
    const records = this.doc.arrays.flatMap((r) => {
      const g = newGroup.get(r.group);
      if (!g || ![...r.sources, ...r.copies].every((id) => copyOf.has(id))) return [];
      return [{ ...r, group: g, sources: r.sources.map((id) => copyOf.get(id)!), copies: r.copies.map((id) => copyOf.get(id)!) }];
    });
    this.doc.commit([...this.doc.bodies, ...grouped], whole.length ? `Duplicate ${whole.join(", ")}` : "Duplicate", this.doc.guides, this.doc.dimensions, [...this.doc.arrays, ...records], this.copiedLooks(newGroup));
    if (whole.length) this.toast(`Copied as ${[...newGroup.values()].join(", ")} — move it into place`);
    this.setMode("body");
    this.setSelection(copies.map((b) => ({ kind: "body", body: b.id, id: 0 })));
    this.startTransform("translate");
    this.placing = this.xf ? { ids: this.xf.ids.join(), version: this.doc.version } : null;
    this.repeatCopyIds = copies.map((b) => b.id).join();
  }

  /**
   * Circular copy (corner button by Revolve): `n` objects round an axis — the original counts — in one
   * undo step. The axis: the X / Y / Z axis line (through the origin), a guide line, or a circle /
   * arc edge (its centre axis), picked from the list or clicked in the view. A total angle of 360°
   * spreads them evenly all round; less puts the first and last at its two ends. "Turn copies" off:
   * the copies only move round (they keep facing the same way).
   */
  private circularCopy(rec: ArrayRecord | null = null, boxed = false): void {
    const edit = rec?.circular ? rec : null;
    const ids = edit ? [...edit.sources] : this.selectedBodyIds();
    if (!ids.length) return this.toast("Circular copy: select objects first (Solid mode, key 1)", "error");
    // (native bodies: their boxes from the doc kernel first — the panel reads them on every change)
    if (!boxed && ids.some((id) => mn.goesNative(this.doc.get(id)?.shape))) {
      const version = this.doc.version;
      return void ma.boxesAsync(ids.map((id) => this.doc.get(id)!.shape)).then(() => this.doc.version === version && this.circularCopy(rec, true), (e) => this.fail(e));
    }
    const along = (a: V3, b: V3): Axis => ({ origin: a, dir: [b[0] - a[0], b[1] - a[1], b[2] - a[2]] });
    const axes: { name: string; axis: Axis | null; guide?: number }[] = [
      ...["X", "Y", "Z"].map((n, k) => ({ name: `${n} axis`, axis: { origin: [0, 0, 0] as V3, dir: [0, 1, 2].map((j) => (j === k ? 1 : 0)) as V3 } })),
      ...this.doc.guides.map((g, i) => ({ name: `Guide line ${i + 1}`, axis: along(g.a, g.b), guide: i })),
      { name: "Circle edge (click one)", axis: null },
    ];
    const CIRCLE = axes.length - 1;
    // Changing a circular copy: its own axis first choice (moved with the group if it was moved).
    if (edit) {
      const c = edit.circular!, d = this.circularShift(edit) ?? [0, 0, 0];
      axes.push({ name: `As before: ${c.name}`, axis: { origin: [0, 1, 2].map((k) => c.axis.origin[k] + d[k]) as V3, dir: [...c.axis.dir] as V3 } });
    }
    /** The clicked circle edge: its centre axis. */
    let circle: { axis: Axis; body: number; edge: number } | null = null;
    /** What a click at `e` picks: a circle / arc edge, a guide line or a world axis line. */
    const axisAt = (e: PointerEvent): { i: number; circle?: { axis: Axis; body: number; edge: number }; at?: THREE.Vector3 } | null => {
      const h = this.viewport.pick(e.clientX, e.clientY, "edge");
      const hb = h && this.doc.get(h.body);
      // (kernel=native: from the edge's facts — another curve asked the first time: not a circle till it has come)
      const c = h && hb && isBrep(hb) ? (mn.goesNative(hb.shape) ? mp.circleOfNow(hb.shape, h.id) : circleOf(hb.shape, h.id)) : null;
      if (c) return { i: CIRCLE, circle: { axis: { origin: c.center, dir: c.normal }, body: h!.body, edge: h!.id }, at: h!.point };
      const g = this.viewport.guideAt(e.clientX, e.clientY);
      if (g >= 0) return { i: 3 + g };
      const w = this.viewport.axisUnder(e.clientX, e.clientY);
      if (w < 0) return null;
      // (the point on that axis line nearest the cursor ray, for its label)
      const ray = this.viewport.ray(e.clientX, e.clientY), dir = new THREE.Vector3().setComponent(w, 1);
      const b = ray.direction.dot(dir), d = ray.direction.dot(ray.origin), f = dir.dot(ray.origin);
      return { i: w, at: dir.multiplyScalar((f - b * d) / (1 - b * b)) };
    };
    const select = () => this.op?.inputs.find((i) => i.dataset.key === "axis");
    const copyName = (b: Body) => b.name.replace(/\s+\d+$/, "");
    this.startOp({
      title: edit ? `Change ${edit.group}` : "Circular copy",
      label: "Circular copy",
      applyLabel: "Done",
      fields: [
        { key: "n", label: "Copies (the original counts)", value: edit?.n ?? 6, step: 1, min: 2 },
        { key: "angle", label: "Total angle (°, 360: all round)", value: edit?.circular!.angle ?? 360, step: 15 },
        { key: "axis", label: "Axis", type: "select", options: axes.map((a) => a.name), value: edit ? axes.length - 1 : 2 },
        { key: "turn", label: "Turn copies (off: they only move round)", value: edit?.circular!.turn ?? 1, type: "checkbox" },
      ],
      hint: "Circular copy: click the X / Y / Z axis line, a guide line or a circle edge to copy round it · copies, total angle · Enter or Done apply · Esc cancel",
      pick: (e) => {
        const t = axisAt(e), sel = select();
        if (!t || !sel) return;
        if (t.circle) circle = t.circle;
        sel.value = String(t.i);
        this.previewOp();
      },
      hover: (e) => {
        const t = axisAt(e);
        this.viewport.setHighlight(this.selection, t?.circle ? { kind: "edge", body: t.circle.body, id: t.circle.edge } : null);
        const shown = axes[Number(select()?.value ?? -1)];
        this.viewport.setGuides(this.doc.guides, shown?.guide ?? -1, t && axes[t.i].guide !== undefined ? axes[t.i].guide! : -1);
        this.hud(t?.at ? (t.circle ? "Circle edge: its centre axis" : axes[t.i].name) : null, t?.at);
        this.viewport.canvas.style.cursor = t ? "pointer" : "crosshair";
      },
      compute: ({ n: count, angle, axis: ai, turn }) => {
        const a = axes[ai];
        this.viewport.setGuides(this.doc.guides, a?.guide ?? -1, -1); // (the guide used as the axis shows selected)
        const ax = ai === CIRCLE ? circle?.axis : a?.axis;
        if (!ax) throw new OpWaiting("Click a circle edge: the copies go round its centre");
        if (!(count >= 2) || count !== Math.round(count)) throw new Error("Copies must be a whole number, 2 or more (the original counts)");
        if (count > 500) throw new Error("At most 500 copies");
        if (!(Math.abs(angle) > 1e-9) || Math.abs(angle) > 360 + 1e-9) throw new Error("Total angle: between −360° and 360°, not 0");
        const len = Math.hypot(...ax.dir);
        if (len < 1e-9) throw new Error("That axis has no direction");
        const u = new THREE.Vector3(...ax.dir).divideScalar(len), o = new THREE.Vector3(...ax.origin);
        const step = Math.abs(Math.abs(angle) - 360) < 1e-9 ? angle / count : angle / (count - 1);
        // The selection's centre: how far round it goes (and, with Turn off, where each copy moves to).
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (const id of ids) {
          const [p, q] = ma.boxNow(this.doc.get(id)!.shape); // (remembered: slow on curved shapes, asked on every change)
          for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], q[k]); }
        }
        const c = new THREE.Vector3((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2);
        const rel = c.clone().sub(o), off = rel.clone().sub(u.clone().multiplyScalar(rel.dot(u))).length();
        if (off < 1e-6 && !turn) throw new Error("The objects sit on the axis: the copies would be on top of each other");
        const place = (shape: Geom, k: number): Geom => {
          const deg = step * k;
          if (turn) return rotateShape(shape, deg, ax.origin, ax.dir);
          const to = rel.clone().applyAxisAngle(u, THREE.MathUtils.degToRad(deg)).add(o).sub(c);
          return translateShape(shape, to.toArray() as V3);
        };
        // The preview: each object's mesh on screen turned / moved there (nothing built or meshed — instant even for
        // many heavy objects); the copies themselves are built on Apply.
        const matrixOf = (k: number): THREE.Matrix4 => {
          const deg = step * k;
          if (!turn) return new THREE.Matrix4().makeTranslation(rel.clone().applyAxisAngle(u, THREE.MathUtils.degToRad(deg)).add(o).sub(c));
          // (about the axis through `o`: there, turn, back)
          return new THREE.Matrix4().makeTranslation(o).multiply(new THREE.Matrix4().makeRotationAxis(u, THREE.MathUtils.degToRad(deg))).multiply(new THREE.Matrix4().makeTranslation(o.clone().negate()));
        };
        const preview: { id: number; matrix: THREE.Matrix4 }[] = [];
        for (let k = 1; k < count; k++) {
          const m = matrixOf(k);
          for (const id of ids) preview.push({ id, matrix: m });
        }
        /** Copy k's steps (kernel=native: made in the doc kernel — mainNativeArray). */
        const stepsOf = (k: number): mn.Step[] => {
          const deg = step * k;
          if (turn) return [{ type: "rotate", angleDeg: deg, center: ax.origin, axis: ax.dir }];
          return [{ type: "translate", vector: rel.clone().applyAxisAngle(u, THREE.MathUtils.degToRad(deg)).add(o).sub(c).toArray() as V3 }];
        };
        const native = ids.some((id) => mn.goesNative(this.doc.get(id)!.shape));
        /** The copies made (`shapeOf(j, k)`: source j's copy k) put in the model, one undo step. */
        const finish = (shapeOf: (j: number, k: number) => Geom) => {
          const copies: Body[] = [];
          for (let k = 1; k < count; k++) {
            copies.push(...ids.map((id, j) => {
              const b = this.doc.get(id)!;
              return withTextOf(this.doc.makeBody(shapeOf(j, k), copyName(b), b.kind), b);
            }));
          }
          // The ring is a group: the originals' own group if they share one, else a new "Circular N".
          const idSet = new Set(ids), groups = new Set(ids.map((id) => this.doc.get(id)!.group));
          const group = edit ? edit.group : groups.size === 1 && [...groups][0] ? [...groups][0]! : this.newGroupName("Circular");
          const gone = new Set(edit ? edit.copies : []);
          const bodies = this.doc.bodies.filter((b) => !gone.has(b.id)).map((b) => (idSet.has(b.id) ? { ...b, group } : b));
          const made: ArrayRecord = {
            group, sources: ids, copies: copies.map((b) => b.id), n: count, gap: 0, total: 0, dir: 0, centre: 0, offsets: [],
            circular: {
              axis: { origin: [...ax.origin] as V3, dir: [...ax.dir] as V3 },
              name: ai === CIRCLE ? "Circle edge" : axes[ai].name.replace(/^As before: /, ""),
              angle, turn: turn ? 1 : 0, centre: c.toArray() as V3,
              boxes: ids.map((id) => ma.boxNow(this.doc.get(id)!.shape)),
            },
          };
          const arrays = [...this.doc.arrays.filter((r) => r !== edit), made];
          this.doc.commit([...bodies, ...copies.map((b) => ({ ...b, group }))], edit ? `Change ${group} ×${count}` : `Circular copy ×${count}`, this.doc.guides, this.doc.dimensions, arrays);
          return {
            select: [...ids, ...copies.map((b) => b.id)],
            solidMode: true,
            then: () => {
              this.repeatOps = [];
              this.repeatCopyIds = "";
              this.toast(edit ? `${group}: now ${count} round` : `${count} round the ${ai === CIRCLE ? "circle's centre" : axes[ai].name} (${count - 1} new) — to change it later: its icon in the Bodies panel`);
            },
          };
        };
        const ks = Array.from({ length: count - 1 }, (_, i) => i + 1);
        const out = {
          ghost: new Map(),
          placed: preview,
          // Changing a circular copy: its old copies make way for the new ones.
          hide: edit ? [...edit.copies] : [],
        };
        if (native) {
          // (kernel=native: each source's copies in one doc-kernel call, their meshes moved from its own)
          return this.nativeOutcome({
            ...out,
            commitAsync: async () => {
              const version = this.doc.version;
              const made = await Promise.all(ids.map((id) => {
                const g = this.doc.get(id)!.shape;
                return mn.goesNative(g) ? ma.copiesOf(g, ks.map(stepsOf)) : ks.map((k) => place(cloneShape(g), k));
              }));
              if (this.doc.version !== version) return null;
              return this.thenAfter(finish((j, k) => made[j][k - 1]));
            },
          });
        }
        return { ...out, commit: () => finish((j, k) => place(cloneShape(this.doc.get(ids[j])!.shape), k)) };
      },
    });
  }

  /**
   * Mirror (M): a mirrored copy of the selected objects beyond one side of their box — click a
   * ±X / ±Y / ±Z mark; the mirror plane is that side, so the copy touches the original. Then (or
   * instead) a click on a guide line (or a straight path, or a world axis line) moves the plane to it, square to that axis — the right leg
   * mirrored about the body's middle guide: the left leg (no mark clicked: the axis the guide lies
   * across, the one the objects are furthest from it along). The copies stay apart (Union joins
   * them). One undo step; a whole group's copies go in a new group (as Duplicate). To flip: delete the original.
   */
  private mirrorCopy(pre?: { boxes: Map<number, [V3, V3]>; sides: Map<number, number[]> }): void {
    const ids = this.selectedBodyIds();
    if (!ids.length) return this.toast("Mirror: select objects first (Solid mode, key 1)", "error");
    // (native bodies: their boxes and how far they really reach each way — exactSide — from the doc kernel first)
    const native = ids.some((id) => mn.goesNative(this.doc.get(id)?.shape));
    if (native && !pre) {
      const version = this.doc.version;
      void Promise.all(ids.map(async (id) => {
        const g = this.doc.get(id)!.shape;
        if (!mn.goesNative(g)) return [id, boundsOf(g), [0, 1, 2, 3, 4, 5].map((d) => exactSide(g, d >> 1, d & 1 ? -1 : 1))] as const;
        const ref = await mn.refFor(g);
        return [id, await mn.boundsAsync(g), await Promise.all([0, 1, 2, 3, 4, 5].map((d) => kn.exactSide(ref, d >> 1, d & 1 ? -1 : 1)))] as const;
      })).then((all) => {
        if (this.doc.version === version) this.mirrorCopy({ boxes: new Map(all.map(([id, b]) => [id, b])), sides: new Map(all.map(([id, , sd]) => [id, sd])) });
      }, (e) => this.fail(e));
      return;
    }
    const DIRS = ["+X", "−X", "+Y", "−Y", "+Z", "−Z"];
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const id of ids) {
      const [p, q] = pre?.boxes.get(id) ?? boundsOf(this.doc.get(id)!.shape);
      for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], q[k]); }
    }
    const c = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) as V3, ext = [0, 1, 2].map((k) => hi[k] - lo[k]);
    /** Side `dir` (index into DIRS) of the box: where its mark's line starts; the plane there unless moved (`at`). */
    const sideAt = (dir: number): V3 => {
      const axis = dir >> 1, point = [...c] as V3;
      point[axis] = dir & 1 ? lo[axis] : hi[axis];
      return point;
    };
    /** Where side `dir` really is (exactSide: the box can stand off a free-form face — the copy would leave a gap). */
    const touching = new Map<number, number>();
    const sidePlane = (dir: number): number => {
      let at = touching.get(dir);
      if (at === undefined) {
        const axis = dir >> 1, s = dir & 1 ? -1 : 1;
        const all = ids.map((id) => pre?.sides.get(id)?.[dir] ?? exactSide(this.doc.get(id)!.shape, axis, s));
        touching.set(dir, (at = s > 0 ? Math.max(...all) : Math.min(...all)));
      }
      return at;
    };
    /** The mirror plane: square to side `dir`'s axis, at `at` along it. */
    const plane = (dir: number, at: number): { point: V3; normal: V3 } => {
      const axis = dir >> 1, point = [...c] as V3, normal: V3 = [0, 0, 0];
      point[axis] = at;
      normal[axis] = 1;
      return { point, normal };
    };
    const input = (k: string) => this.op?.inputs.find((i) => i.dataset.key === k);
    /** Sets the side (and the plane's place) and previews. */
    const setSide = (dir: number, at: number) => {
      const d = input("dir"), a = input("at");
      if (!d || !a) return;
      d.value = String(dir + 1);
      a.value = fmt(at);
      sideSet = dir + 1;
      // (the exact place, not the rounded one shown: 0.0001 mm off is a gap)
      if (this.op) this.op.exact = { key: "at", shown: a.value, value: at };
      a.dispatchEvent(new Event("input", { bubbles: true }));
    };
    /**
     * The guide line — or straight path (not one being mirrored) — under the cursor and where the plane goes there
     * (side `dir`), or why not; null: neither. `guide`: the guide's index (a path: -1, `path` its id).
     */
    const guidePlane = (e: PointerEvent): ({ guide: number; path?: number; axis?: number } & ({ dir: number; at: number } | { error: string })) | null => {
      const g = this.viewport.guideAt(e.clientX, e.clientY);
      if (g >= 0) return { guide: g, ...linePlane(this.doc.guides[g], "guide") };
      const p = this.viewport.pick(e.clientX, e.clientY, "body"), pb = p && this.doc.get(p.body);
      if (pb?.kind !== "path" || ids.includes(pb.id)) {
        // A world axis line (red X / green Y / blue Z): the mirror plane through the origin
        const w = this.viewport.axisUnder(e.clientX, e.clientY);
        if (w < 0) return null;
        const b: V3 = [0, 0, 0];
        b[w] = 1;
        return { guide: -1, axis: w, ...linePlane({ a: [0, 0, 0], b }, `${"XYZ"[w]} axis line`) };
      }
      const line = this.straightPath(pb.id);
      if (!line) return { guide: -1, path: pb.id, error: `"${pb.name}" isn't one straight line — only a straight path (or a guide line) can be the mirror line` };
      return { guide: -1, path: pb.id, ...linePlane(line, "path") };
    };
    /** The mirror plane on the line a–b (a guide / path), square to an axis it lies across. */
    const linePlane = ({ a, b }: { a: V3; b: V3 }, what: string): { dir: number; at: number } | { error: string } => {
      const d = [0, 1, 2].map((k) => b[k] - a[k]), len = Math.hypot(...d) || 1;
      const mid = [0, 1, 2].map((k) => (a[k] + b[k]) / 2);
      const across = (k: number) => Math.abs(d[k]) / len < 0.05; // (within ~3° of square to axis k)
      const cur = Number(input("dir")?.value ?? 0);
      let axis = cur >= 1 ? (cur - 1) >> 1 : -1;
      if (axis >= 0 && !across(axis)) return { error: `That ${what} runs along ${"XYZ"[axis]} — click one across it (or another ±X / ±Y / ±Z mark)` };
      if (axis < 0) {
        const ks = [0, 1, 2].filter(across);
        if (!ks.length) return { error: `That ${what} is slanted — click a ±X / ±Y / ±Z mark first, then a ${what} square to it` };
        axis = ks.reduce((best, k) => (Math.abs(c[k] - mid[k]) > Math.abs(c[best] - mid[best]) ? k : best), ks[0]);
      }
      // (the side of the objects facing the line)
      return { dir: axis * 2 + (mid[axis] >= c[axis] ? 0 : 1), at: mid[axis] };
    };
    let pickedGuide = -1;
    /** The side setSide last set: picked in the Side list instead, the plane goes to that side of the box. */
    let sideSet = 0;
    const copyName = (b: Body) => b.name.replace(/\s+\d+$/, "");
    /** Each object's mirror image. */
    const results = (dir: number, at: number) => {
      const { point, normal } = plane(dir, at);
      return ids.map((id) => {
        const b = this.doc.get(id)!;
        return { b, image: mirrorShape(b.shape, point, normal) as Geom };
      });
    };
    /** The same, native bodies' in the doc kernel. */
    const resultsAsync = (dir: number, at: number) => {
      const { point, normal } = plane(dir, at);
      return Promise.all(ids.map(async (id) => {
        const b = this.doc.get(id)!;
        return { b, image: (mn.goesNative(b.shape) ? await mn.mirrored(b.shape, point, normal) : mirrorShape(b.shape, point, normal)) as Geom };
      }));
    };
    /** The panel's side and plane (`d`: 1-based side) as compute takes them. */
    const sideAndPlane = (d: number, at: number): { dir: number; at: number } => {
      if (!(d >= 1)) throw new OpWaiting("Click a ±X / ±Y / ±Z mark (the side to mirror across), a guide line, a straight path or an axis line (the mirror plane)");
      const dir = d - 1;
      if (d !== sideSet) {
        sideSet = d;
        pickedGuide = -1;
        at = sidePlane(dir);
        const a = input("at");
        if (a) {
          a.value = fmt(at);
          if (this.op) this.op.exact = { key: "at", shown: a.value, value: at };
        }
      }
      return { dir, at };
    };
    this.startOp({
      title: "Mirror",
      label: "Mirror",
      applyLabel: "Done",
      fields: [
        { key: "dir", label: "Side", type: "select", options: ["— click a mark —", ...DIRS], value: 0 },
        { key: "at", label: "Mirror plane at (mm along that axis — click a guide line, straight path or axis line)", value: NaN, step: 1, off: (v) => !(v.dir >= 1) },
      ],
      hint: "Mirror: click a ±X / ±Y / ±Z mark — the copy appears beyond that side, touching it · then a guide line, a straight path or an axis line (red X / green Y / blue Z, through the origin): the mirror plane there (e.g. the body's middle: the other leg) · Enter or Done apply · Esc cancel",
      pick: (e) => {
        const t = guidePlane(e);
        if (!t) return;
        if ("error" in t) return this.toast(t.error, "error");
        pickedGuide = t.guide;
        setSide(t.dir, t.at);
      },
      hover: (e) => {
        const t = guidePlane(e);
        this.viewport.setGuides(this.doc.guides, pickedGuide, t ? t.guide : -1);
        // (a path under the cursor lit, as a guide is)
        this.viewport.setHighlight(this.selection, t?.path !== undefined ? { kind: "body", body: t.path, id: 0 } : null);
        this.hud(t?.axis !== undefined ? `${"XYZ"[t.axis]} axis — mirror through the origin` : null);
        this.viewport.canvas.style.cursor = t ? ("error" in t ? "not-allowed" : "pointer") : "crosshair";
      },
      // ±X / ±Y / ±Z marks just outside the objects' sides (axis colours)
      choices: (() => {
        const out = Math.max(...ext) * 0.2 + 4;
        const AXIS_COLORS = ["#d9534f", "#5cb85c", "#4a90e2"]; // (as the world axes)
        return DIRS.map((label, dir) => {
          const axis = dir >> 1, from = sideAt(dir), at = [...from] as V3;
          at[axis] += (dir & 1 ? -1 : 1) * out;
          return {
            at, from, key: "dir", value: dir + 1, label, color: AXIS_COLORS[axis], title: `Mirror across the ${label} side`,
            pick: () => {
              pickedGuide = -1;
              this.viewport.setGuides(this.doc.guides, -1, -1);
              setSide(dir, sidePlane(dir));
            },
            get on() { return Number(input("dir")?.value) === dir + 1; },
          };
        });
      })(),
      compute: ({ dir: d, at: at0 }) => {
        const { dir, at } = sideAndPlane(d, at0);
        return this.mirrorOutcome(ids, dir, at, results(dir, at), DIRS, pickedGuide, sidePlane, copyName);
      },
      computeAsync: native ? async ({ dir: d, at: at0 }) => {
        const { dir, at } = sideAndPlane(d, at0);
        return this.mirrorOutcome(ids, dir, at, await resultsAsync(dir, at), DIRS, pickedGuide, sidePlane, copyName);
      } : undefined,
    });
  }

  /** Mirror's preview and commit for its images `got` (side `dir`, plane at `at`). */
  private mirrorOutcome(ids: number[], dir: number, at: number, got: { b: Body; image: Geom }[], DIRS: string[], pickedGuide: number, sidePlane: (dir: number) => number, copyName: (b: Body) => string): OpOutcome {
    {
      {
        const ghost = new Map<number, Shape | TriMesh>();
        got.forEach(({ b, image }, j) => {
          if (b.kind === "solid" || b.kind === "face" || b.kind === "path" || b.kind === "mesh") ghost.set(-(j + 1), image as Shape | TriMesh); // (a path: its lines; a mesh as a mesh)
        });
        return {
          ghost,
          commit: () => {
            const groups = this.copyGroupNames(ids);
            const copies = got.map(({ b, image }) => {
              const m = withTextOf(this.doc.makeBody(image, copyName(b), b.kind), b), g = groups.get(b.group ?? "");
              return g ? { ...m, group: g } : m;
            });
            this.doc.commit([...this.doc.bodies, ...copies], `Mirror ${DIRS[dir]}`, this.doc.guides, this.doc.dimensions, this.doc.arrays, this.copiedLooks(groups));
            return {
              select: [...ids, ...copies.map((b) => b.id)],
              solidMode: true,
              then: () => this.toast(
                (pickedGuide >= 0 ? `Mirrored about the guide line (${"XYZ"[dir >> 1]} ${fmt(at)})` : Math.abs(at - sidePlane(dir)) < 1e-9 ? `Mirrored across the ${DIRS[dir]} side` : `Mirrored at ${"XYZ"[dir >> 1]} ${fmt(at)}`) +
                  (groups.size ? ` · copies in ${[...groups.values()].join(", ")}` : ""),
              ),
            };
          },
        };
      }
    }
  }

  /** Array copy (corner button): a row of copies of the selected objects. */
  /**
   * Array copy: new copies of the selection (an array's group again: a grid). `change` (an array
   * group's icon in the Bodies panel): change that array instead — its copies rebuilt.
   */
  private arrayCopy(change = false): void {
    const ids = this.selectedBodyIds();
    // A path selected besides the objects: copies along it
    const paths = ids.filter((id) => this.doc.get(id)?.kind === "path");
    if (!change && paths.length === 1 && ids.length > 1) return this.opPathArray(ids.filter((id) => id !== paths[0]), paths[0]);
    if (!ids.length && !change) return this.waitForArrayObjects();
    if (!ids.length) return this.toast("Array copy: select objects first (Solid mode, key 1)", "error");
    // (native bodies: the group's boxes / probe points first — arrayToChange reads them)
    if (nativeBodies()) {
      const g = this.doc.get(ids[0])?.group;
      const shapes = this.doc.bodies.filter((b) => ids.includes(b.id) || (!!g && b.group === g)).map((b) => b.shape);
      if (!ma.factsReady(shapes)) {
        const version = this.doc.version;
        return void ma.prepAsync(shapes).then(() => this.doc.version === version && this.arrayCopy(change), (e) => this.fail(e));
      }
    }
    const rec = this.arrayToChange(ids);
    if (change && typeof rec === "string") return this.toast(rec, "error");
    if (change && !rec) return this.toast("Change the array: select an array's whole group (click its name in the Bodies panel)", "error");
    if (change && rec && typeof rec !== "string" && rec.circular) return this.circularCopy(rec);
    const r = typeof rec === "string" ? null : rec;
    // (native bodies: their boxes from the doc kernel first — the panel reads them on every change)
    const all = [...new Set([...ids, ...(r?.sources ?? [])])].map((id) => this.doc.get(id)?.shape);
    if (all.some((g) => mn.goesNative(g))) {
      const version = this.doc.version;
      return void ma.prepAsync(all.filter((g): g is Geom => !!g)).then(() => this.doc.version === version && this.opArrayCopy(ids, r, change), (e) => this.fail(e));
    }
    this.opArrayCopy(ids, r, change);
  }

  /**
   * Array copy with nothing selected: the panel opens and waits for the objects to copy — a click (or a
   * row in the Bodies panel) picks one and goes on; Shift+click picks several, Enter goes on with them.
   */
  private waitForArrayObjects(): void {
    const picked: number[] = [];
    const go = (ids: number[]) => {
      this.closeOpPanel();
      this.setMode("body");
      this.setSelection(ids.map((id) => ({ kind: "body", body: id, id: 0 })));
      this.arrayCopy();
    };
    const take = (id: number | undefined, more: boolean) => {
      if (id === undefined) return;
      const k = picked.indexOf(id);
      if (k >= 0 && more) picked.splice(k, 1);
      else if (k < 0) picked.push(id);
      if (!more) return go(picked);
      const note = this.opPanel.querySelector(".op-note");
      if (note) note.textContent = `Objects: ${picked.length ? picked.map((i) => this.doc.get(i)!.name).join(", ") : "—"}`;
      if (this.op) this.op.result = null; // (the panel's values didn't change: worked out again)
      this.previewOp();
      this.viewport.setHighlight(shown(), null);
    };
    const shown = (): SelItem[] => picked.map((id) => ({ kind: "body", body: id, id: 0 }));
    const todo = "click an object to copy (Shift+click: several, then Enter)";
    this.startOp({
      title: "Array copy",
      label: "Array copy",
      note: "Objects: —",
      hint: `Array copy: ${todo} · Esc cancel`,
      fields: [],
      applyLabel: "Next ⏎",
      compute: () => {
        if (!picked.length) throw new OpWaiting(todo[0].toUpperCase() + todo.slice(1));
        return { ghost: new Map(), commit: () => ({ select: [], then: () => go([...picked]) }) };
      },
      pick: (e) => take(this.viewport.pick(e.clientX, e.clientY, "body")?.body, e.shiftKey || e.ctrlKey),
      pickBody: (id) => take(id, false),
      hover: (e) => {
        const hit = this.viewport.pick(e.clientX, e.clientY, "body");
        this.viewport.setHighlight(shown(), hit ? { kind: "body", body: hit.body, id: 0 } : null);
        this.viewport.canvas.style.cursor = hit ? "pointer" : "crosshair";
      },
    });
  }

  private arrayGroupCache = { version: -1, map: new Map<string, ArrayRecord | string | null>() };

  /** The array group `g` is (see arrayToChange) — cached for the document version (the Bodies panel asks often). */
  private arrayOfGroup(g: string): ArrayRecord | string | null {
    const c = this.arrayGroupCache;
    if (c.version !== this.doc.version) {
      c.version = this.doc.version;
      c.map.clear();
    }
    if (!c.map.has(g)) {
      const ids = this.doc.bodies.filter((b) => b.group === g).map((b) => b.id);
      c.map.set(g, this.doc.arrays.some((r) => r.group === g) && ids.length ? this.arrayToChange(ids) : null);
    }
    return c.map.get(g)!;
  }

  /**
   * The array the selection is — a whole group made by Array copy — if it can still be changed: the
   * group's last array, nothing else in the group, each copy still where the array put it. A string
   * says why not (the selection is an array, but it was changed since).
   */
  private arrayToChange(ids: number[]): ArrayRecord | string | null {
    const group = this.doc.get(ids[0])?.group;
    if (!group || ids.some((id) => this.doc.get(id)?.group !== group)) return null;
    const rec = [...this.doc.arrays].reverse().find((r) => r.group === group);
    if (!rec) return null;
    const members = this.doc.bodies.filter((b) => b.group === group).map((b) => b.id);
    if (members.length !== ids.length) return null; // (part of a group)
    const why = (what: string) => `${group} can't be changed any more (${what}) — ${rec.circular ? "Circular" : "Array"} copy still makes new copies`;
    const made = new Set([...rec.sources, ...rec.copies]);
    const slots = copySlots(rec);
    if (rec.copies.length !== slots.length || members.length !== made.size || members.some((id) => !made.has(id))) {
      return why("objects were added to it or taken out");
    }
    // (native bodies whose boxes / probe points aren't here yet — asked for on each change, onDocChangeNow: not known
    // for now, rather than their replicad shapes made)
    if (nativeBodies() && !ma.factsReady(members.map((id) => this.doc.get(id)?.shape))) return null;
    if (rec.circular) return this.circularShift(rec) ? rec : why("an object in it was moved or edited on its own");
    if (!this.copiesInPlace(rec)) {
      const { point } = this.arrayPlacement(rec);
      // (which one, to say so)
      const off = rec.copies.find((id, i) => {
        const [k, j] = slots[i];
        const p = ma.probesNow(this.doc.get(rec.sources[j])!.shape, 1)[0], q = ma.probesNow(this.doc.get(id)!.shape, 1)[0];
        return !p || !q || Math.hypot(...point(p, k).map((x, a) => x - q[a])) > 1e-6;
      });
      return why(`"${this.doc.get(off ?? rec.copies[0])!.name}" was moved or edited on its own`);
    }
    return rec;
  }

  /**
   * Each copy of `rec` still where it puts it (a few corner points of each, against its source's
   * placed there — not bounding boxes, slow on curved shapes), with the same kind and faces.
   */
  private copiesInPlace(rec: ArrayRecord, shift: V3 = [0, 0, 0]): boolean {
    const { point } = this.arrayPlacement(rec, shift), slots = copySlots(rec);
    const faces = (b: Body) => (isBrep(b) ? mn.faceCount(b.shape as Shape) : -1);
    const probes = new Map(rec.sources.map((id) => [id, ma.probesNow(this.doc.get(id)!.shape)]));
    return rec.copies.length === slots.length && rec.copies.every((id, i) => {
      const [k, j] = slots[i], src = this.doc.get(rec.sources[j])!, copy = this.doc.get(id);
      if (!copy || copy.kind !== src.kind || faces(copy) !== faces(src)) return false;
      const ps = probes.get(src.id)!, qs = ma.probesNow(copy.shape);
      if (ps.length !== qs.length) return false;
      return ps.every((p, m) => {
        const want = point(p, k), tol = 1e-6 * (1 + Math.hypot(...want));
        return [0, 1, 2].every((a) => Math.abs(qs[m][a] - want[a]) <= tol);
      });
    });
  }

  /**
   * How far a circular copy's group has moved since it was made (all of it together: its sources'
   * boxes all moved the same, its copies still round the moved axis), or null if one of its objects
   * was moved or edited on its own.
   */
  private circularShift(rec: ArrayRecord): V3 | null {
    const boxes = rec.circular!.boxes;
    if (boxes.length < rec.sources.length) return null;
    const now = rec.sources.map((id) => {
      const b = this.doc.get(id);
      return b && ma.boxNow(b.shape); // (remembered: asked often, e.g. by the Bodies panel)
    });
    if (now.some((b) => !b)) return null;
    const shift = [0, 1, 2].map((k) => now[0]![0][k] - boxes[0][0][k]) as V3;
    const tol = 1e-6 * (1 + Math.hypot(...boxes[0][1]) + Math.hypot(...shift) + Math.hypot(...rec.circular!.axis.origin));
    const moved = now.some((b, i) => [0, 1].some((e) => [0, 1, 2].some((k) => Math.abs(b![e][k] - boxes[i][e][k] - shift[k]) > tol)));
    return moved || !this.copiesInPlace(rec, shift) ? null : shift;
  }

  /**
   * Where row k (0 = the sources) of an array / circular copy sits relative to the sources: `place`
   * puts a source-shaped object there, `unplace` brings one from there back. `shift`: how far the
   * whole group has moved since it was made (circular: see circularShift).
   */
  private arrayPlacement(rec: ArrayRecord, shift: V3 = [0, 0, 0]): { place: (s: Geom, k: number) => Geom; unplace: (s: Geom, k: number) => Geom; point: (p: V3, k: number) => V3; steps: (k: number, sign?: number) => mn.Step[] } {
    const c = rec.circular;
    const plus = (p: V3, d: V3): V3 => [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
    if (!c) {
      const axis = rec.dir >> 1, st = rec.stagger;
      // (staggered: the odd rows half a step along the row too)
      const at = (k: number, sign: number): V3 =>
        [0, 1, 2].map((i) => sign * ((i === axis ? rec.offsets[k] - rec.offsets[0] : 0) + (st && k % 2 && i === st.axis ? st.d : 0))) as V3;
      return { place: (s, k) => (k ? translateShape(s, at(k, 1)) : s), unplace: (s, k) => (k ? translateShape(s, at(k, -1)) : s), point: (p, k) => plus(p, at(k, 1)), steps: (k, sign = 1) => (k ? [{ type: "translate", vector: at(k, sign) }] : []) };
    }
    const step = Math.abs(Math.abs(c.angle) - 360) < 1e-9 ? c.angle / rec.n : c.angle / (rec.n - 1);
    const origin = [0, 1, 2].map((i) => c.axis.origin[i] + shift[i]) as V3;
    const u = new THREE.Vector3(...c.axis.dir).normalize(), o = new THREE.Vector3(...origin);
    if (c.turn) {
      return {
        place: (s, k) => (k ? rotateShape(s, step * k, origin, c.axis.dir) : s),
        unplace: (s, k) => (k ? rotateShape(s, -step * k, origin, c.axis.dir) : s),
        point: (p, k) => new THREE.Vector3(...p).sub(o).applyAxisAngle(u, THREE.MathUtils.degToRad(step * k)).add(o).toArray() as V3,
        steps: (k, sign = 1) => (k ? [{ type: "rotate", angleDeg: sign * step * k, center: origin, axis: c.axis.dir }] : []),
      };
    }
    // Not turned: each copy only moved to where the sources' centre went round to.
    const centre = this.circularCentre(rec);
    const rel = new THREE.Vector3(...centre).add(new THREE.Vector3(...shift)).sub(o);
    const to = (k: number, sign: number) => rel.clone().applyAxisAngle(u, THREE.MathUtils.degToRad(step * k)).sub(rel).multiplyScalar(sign).toArray() as V3;
    return { place: (s, k) => (k ? translateShape(s, to(k, 1)) : s), unplace: (s, k) => (k ? translateShape(s, to(k, -1)) : s), point: (p, k) => plus(p, to(k, 1)), steps: (k, sign = 1) => (k ? [{ type: "translate", vector: to(k, sign) }] : []) };
  }

  /** The sources' centre a circular copy went round from, as it was made (older records: from their boxes). */
  private circularCentre(rec: ArrayRecord): V3 {
    const c = rec.circular!;
    if (c.centre) return c.centre;
    const src = c.boxes.slice(0, rec.sources.length);
    return [0, 1, 2].map((i) => (Math.min(...src.map((b) => b[0][i])) + Math.max(...src.map((b) => b[1][i]))) / 2) as V3;
  }

  /**
   * Linked copies (Doc.linkCopies): in an array / circular copy that can still be changed, one object
   * (a source or any copy) changed shape — filleted, pushed / pulled, scaled, rotated... — and the rest
   * of its column didn't: it becomes the new source, and every copy is made again from it, where it
   * was. A plain Move of one copy only moves that one (it then can't be changed, as before); so does
   * anything once the group is taken apart (Ctrl+Shift+G).
   */
  private linkCopies(prev: readonly Body[], next: readonly Body[], arrays: readonly ArrayRecord[], label: string): { bodies: readonly Body[]; arrays: readonly ArrayRecord[] } | null {
    // (Fit to paths: each copy its own size — not one copied onto the rest)
    if (label === "Move" || label === "Fit to paths") return null;
    const before = new Map(prev.map((b) => [b.id, b])), after = new Map(next.map((b) => [b.id, b]));
    /** Each copy made again: from the edited one `e` (row `ke`) to its own row `k` — `steps` (kernel=native), `make` (here). */
    type Job = { id: number; e: Body; steps: mn.Step[]; make: () => Geom };
    const jobs: Job[] = [];
    const taken = new Set<number>();
    /** Circular records' boxes once the copies are made (by record). */
    const fixes = new Map<ArrayRecord, (shapeOf: (id: number) => Geom) => ArrayRecord>();
    for (const rec of arrays) {
      const S = rec.sources.length, members = [...rec.sources, ...rec.copies], slots = copySlots(rec);
      if (rec.copies.length !== slots.length) continue;
      if (members.some((id) => !before.has(id) || after.get(id)?.group !== rec.group || taken.has(id))) continue;
      const changed = members.filter((id) => after.get(id)!.shape !== before.get(id)!.shape);
      if (!changed.length || changed.length === members.length) continue;
      // (only an array that was still as it was made: its copies are where the record says)
      if (this.arrayToChange(members) !== rec) continue;
      const shift = rec.circular ? this.circularShift(rec) ?? [0, 0, 0] : ([0, 0, 0] as V3);
      const { place, unplace, steps } = this.arrayPlacement(rec, shift);
      // Each source's column: it and its copies, row by row (a staggered grid's shifted rows may lack it)
      const slot = new Map(slots.map(([k, j], i) => [`${k}:${j}`, rec.copies[i]]));
      let did = false;
      for (let j = 0; j < S; j++) {
        const column = Array.from({ length: rec.n }, (_, k) => ({ k, id: k ? slot.get(`${k}:${j}`) : rec.sources[j] })).filter((x): x is { k: number; id: number } => x.id !== undefined);
        const edited = column.find((x) => after.get(x.id)!.shape !== before.get(x.id)!.shape);
        if (!edited || column.every((x) => after.get(x.id)!.shape !== before.get(x.id)!.shape)) continue;
        const e = after.get(edited.id)!;
        if (isMesh(e.shape)) continue;
        let source: Geom | null = null;
        const src = () => (source ??= unplace(e.shape, edited.k));
        for (const { k, id } of column) {
          if (id === edited.id) continue;
          taken.add(id);
          jobs.push({ id, e, steps: [...steps(edited.k, -1), ...steps(k)], make: () => place(k ? cloneShape(src()) : src(), k) });
        }
        did = true;
      }
      if (!did || !rec.circular) continue;
      // Circular: its boxes as they are now (and its axis / centre moved with the group), so it can still be changed.
      const c = rec.circular, centre = this.circularCentre(rec);
      fixes.set(rec, (shapeOf) => ({
        ...rec,
        circular: {
          ...c,
          axis: { origin: [0, 1, 2].map((i) => c.axis.origin[i] + shift[i]) as V3, dir: c.axis.dir },
          centre: [0, 1, 2].map((i) => centre[i] + shift[i]) as V3,
          boxes: rec.sources.map((id) => ma.boxNow(shapeOf(id))),
        },
      }));
    }
    if (!jobs.length) return null;
    const groups = [...new Set(jobs.map((j) => after.get(j.id)!.group))];
    const said = () => setTimeout(() => this.toast(`Every copy in ${groups.join(", ")} changed too (Ctrl+Shift+G takes the group apart to change one alone)`));
    const withShapes = (bodies: readonly Body[], made: Map<number, Geom>, recs: readonly ArrayRecord[]) => {
      const kind = new Map(jobs.map((j) => [j.id, j.e.kind]));
      const out = bodies.map((b) => (made.has(b.id) ? ({ ...b, kind: kind.get(b.id)!, shape: made.get(b.id)! } as Body) : b));
      const now = new Map(out.map((b) => [b.id, b.shape]));
      return { bodies: out, arrays: recs.map((r) => fixes.get(r)?.((id) => now.get(id)!) ?? r) };
    };
    if (!jobs.some((j) => mn.goesNative(j.e.shape))) {
      said();
      return withShapes(next, new Map(jobs.map((j) => [j.id, j.make()])), arrays);
    }
    // kernel=native: the copies made again in the doc kernel just after this step (all of a column's in one call), then
    // folded into it (Doc.amend: the same undo step) — if those objects are still as this step left them.
    this.linking = (async () => {
      const byEdited = new Map<Body, Job[]>();
      for (const j of jobs) (byEdited.get(j.e) ?? byEdited.set(j.e, []).get(j.e)!).push(j);
      const made = new Map<number, Geom>();
      await Promise.all([...byEdited].map(async ([e, list]) => {
        if (!mn.goesNative(e.shape)) return list.forEach((j) => made.set(j.id, j.make()));
        const shapes = await ma.copiesOf(e.shape, list.map((j) => j.steps));
        list.forEach((j, i) => made.set(j.id, shapes[i]));
      }));
      // (the circular ones' sources' boxes, asked for first)
      await ma.boxesAsync([...fixes.keys()].flatMap((r) => r.sources.map((id) => made.get(id) ?? after.get(id)!.shape)));
      const still = jobs.every((j) => this.doc.get(j.id)?.shape === after.get(j.id)!.shape && this.doc.get(j.e.id)?.shape === j.e.shape);
      if (!still) return;
      const r = withShapes(this.doc.bodies, made, this.doc.arrays);
      this.doc.amend(r.bodies, r.arrays);
      said();
    })().catch((e) => console.warn("linked copies:", e));
    return null;
  }
  /** Linked copies being made again in the doc kernel (kernel=native, see linkCopies): done when this is. */
  linking: Promise<void> = Promise.resolve();

  /** Last Array copy gap, direction and "Align centre" (the count starts at 2 each time). */
  private arrayPrefs = { gap: 0, dir: 0, centre: 0 };
  /** Array along a path: the last copies / fill / spacing / turn. */
  private pathArrayPrefs = { n: 10, fill: 1, gap: 10, turn: 1 };

  /**
   * Array along a path (Array copy with a path selected besides the objects): copies spaced along the path by its
   * length — round its arcs and curves too — each keeping its place to the path where the original is; Turn with the
   * curve: turned with it (a circle on a rounded wall stays square to it at its corners too). Fill: from the original
   * to as far from the other end; else Spacing. One undo step; the copies in a group with the originals.
   */
  private opPathArray(ids: number[], pathId: number, boxed = false, walked?: mp.Walked): void {
    // (native bodies: their boxes from the doc kernel first)
    if (!boxed && ids.some((id) => mn.goesNative(this.doc.get(id)?.shape))) {
      const version = this.doc.version;
      return void ma.boxesAsync(ids.map((id) => this.doc.get(id)!.shape)).then(() => this.doc.version === version && this.opPathArray(ids, pathId, true), (e) => this.fail(e));
    }
    const path = this.doc.get(pathId)!, pathWire = path.shape as unknown as Wire;
    const srcs = ids.map((id) => this.doc.get(id)!);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const b of srcs) {
      const [a, c] = ma.boxNow(b.shape);
      for (let i = 0; i < 3; i++) (lo[i] = Math.min(lo[i], a[i])), (hi[i] = Math.max(hi[i], c[i]));
    }
    const mid = [0, 1, 2].map((i) => (lo[i] + hi[i]) / 2) as V3;
    // (kernel=native, a native path: walked in the doc kernel — its length, plane, the original's place along it and the
    // frame there first; each copy's place asked for as the panel's values change: computeAsync below)
    const nativeWalk = mn.goesNative(pathWire);
    if (nativeWalk && !walked) {
      const version = this.doc.version;
      void mp.walked(pathWire, mid, []).then((w) => mp.walked(pathWire, null, [w.s0!]).then((a) => ({ ...w, at: a.at })))
        .then((w) => this.doc.version === version && this.opPathArray(ids, pathId, true, w), (e) => this.toast(`Array along a path: ${errorMessage(e)}`, "error"));
      return;
    }
    const known = new Map<number, { p: V3; t: V3 }>(walked ? [[walked.s0!, walked.at[0]]] : []);
    let walk: PathWalk;
    try {
      walk = walked
        ? { length: walked.length, closed: walked.closed, normal: walked.normal, nearest: () => walked.s0!, at: (s: number) => known.get(s) ?? (() => { throw new Error("native path walk: not asked for"); })() }
        : walkPath(pathWire);
    } catch (e) {
      return this.toast(`Array along a path: ${errorMessage(e)}`, "error");
    }
    const s0 = walk.nearest(mid);
    /** The path's frame at `s`: x along it, z square to its plane (not in a plane: the world Z, made square to x). */
    const frameAt = (s: number): THREE.Matrix4 => {
      const { p, t } = walk.at(s);
      const x = new THREE.Vector3(...t);
      const z = new THREE.Vector3(...(walk.normal ?? (Math.abs(t[2]) > 0.99 ? [1, 0, 0] : [0, 0, 1])));
      z.addScaledVector(x, -z.dot(x)).normalize();
      const y = z.clone().cross(x);
      return new THREE.Matrix4().makeBasis(x, y, z).setPosition(p[0], p[1], p[2]);
    };
    const f0inv = frameAt(s0).invert(), p0 = walk.at(s0).p;
    /** Distances along the path of the original (first) and each copy. */
    const positions = (n: number, fill: boolean, gap: number): number[] => {
      const L = walk.length;
      if (walk.closed) {
        const pitch = fill ? L / n : gap;
        if (!(pitch > 1e-6)) throw new Error("Spacing must be more than 0");
        if (pitch * (n - 1) >= L - 1e-6) throw new Error(`${n} at ${fmt(pitch)} mm don't fit round the path (${fmt(L)} mm)`);
        return Array.from({ length: n }, (_, k) => (s0 + k * pitch) % L);
      }
      // Toward the farther end
      const fwd = s0 <= L - s0, room = fwd ? L - s0 : s0;
      let pitch: number;
      if (fill) {
        const span = Math.abs(L - 2 * s0);
        if (span < 1e-6) throw new Error("The original is in the middle of the path — untick Fill and give a spacing");
        pitch = span / (n - 1);
      } else {
        pitch = gap;
        if (!(pitch > 1e-6)) throw new Error("Spacing must be more than 0");
        if (pitch * (n - 1) > room + 1e-6) throw new Error(`Only ${Math.floor(room / pitch + 1e-9) + 1} fit along the path at ${fmt(pitch)} mm`);
      }
      return Array.from({ length: n }, (_, k) => s0 + (fwd ? 1 : -1) * k * pitch);
    };
    /** The rigid move `m` as steps (a turn about the origin, then a shift). */
    const stepsOf = (m: THREE.Matrix4): mn.Step[] => {
      const pos = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
      m.decompose(pos, q, sc);
      const out: mn.Step[] = [];
      const ang = 2 * Math.acos(Math.min(1, Math.max(-1, q.w))), sn = Math.sin(ang / 2);
      if (ang > 1e-9 && Math.abs(sn) > 1e-12) out.push({ type: "rotate", angleDeg: THREE.MathUtils.radToDeg(ang), center: [0, 0, 0], axis: [q.x / sn, q.y / sn, q.z / sn] });
      if (pos.lengthSq() > 1e-24) out.push({ type: "translate", vector: pos.toArray() as V3 });
      return out;
    };
    /** `shape` moved by the rigid move `m` (kernel=native: mainNativeArray copiesOf, the same steps). */
    const place = (shape: Geom, m: THREE.Matrix4): Geom => {
      let out = shape;
      for (const st of stepsOf(m)) out = st.type === "rotate" ? rotateShape(out, st.angleDeg, st.center, st.axis) : translateShape(out, st.vector);
      return out === shape ? cloneShape(shape) : out;
    };
    const copyName = (b: Body) => b.name.replace(/\s+\d+$/, "");
    const prefs = this.pathArrayPrefs;
    const note = `<span class="op-help">Along "${escapeHtml(path.name)}" (${fmt(walk.length)} mm${walk.closed ? ", closed" : ""}) — the original ${fmt(s0)} mm from its start</span>`;
    this.startOp({
      title: "Array along a path",
      label: "Array along a path",
      note,
      fields: [
        { key: "n", label: "Copies (the original counts)", value: prefs.n, step: 1, min: 2 },
        { key: "fill", label: "Fill the path (to as far from the other end)", value: prefs.fill, type: "checkbox" },
        { key: "gap", label: "Spacing along the path (mm, centre to centre)", value: prefs.gap, step: 0.5, min: 0, off: (v) => !!v.fill },
        { key: "turn", label: "Turn with the curve", value: prefs.turn, type: "checkbox" },
      ],
      // (a native path: each copy's place along it from the doc kernel, then compute)
      computeAsync: nativeWalk ? async (v) => {
        const want = v.n >= 2 && v.n <= 500 && v.n === Math.round(v.n) ? positions(v.n, !!v.fill, v.gap).filter((s) => !known.has(s)) : [];
        if (want.length) (await mp.walked(pathWire, null, want)).at.forEach((a, k) => known.set(want[k], a));
        return this.op!.spec.compute(v);
      } : undefined,
      compute: ({ n, fill, gap, turn }) => {
        if (!(n >= 2) || n !== Math.round(n)) throw new Error("Copies must be a whole number, 2 or more (the original counts)");
        if (n > 500) throw new Error("At most 500 copies");
        const at = positions(n, !!fill, gap);
        const moves = at.map((s, k) => (k === 0 ? new THREE.Matrix4() : turn ? frameAt(s).multiply(f0inv) : (() => {
          const p = walk.at(s).p;
          return new THREE.Matrix4().makeTranslation(p[0] - p0[0], p[1] - p0[1], p[2] - p0[2]);
        })()));
        const preview = moves.slice(1).flatMap((m) => ids.map((id) => ({ id, matrix: m })));
        const finish = (copyOf: (k: number, j: number) => Geom) => {
          const copies = moves.slice(1).flatMap((_, k) => srcs.map((b, j) => withTextOf(this.doc.makeBody(copyOf(k, j), copyName(b), b.kind), b)));
          const groups = new Set(srcs.map((b) => b.group));
          const group = groups.size === 1 && [...groups][0] ? [...groups][0]! : this.newGroupName("Array");
          const idSet = new Set(ids);
          this.doc.commit([...this.doc.bodies.map((b) => (idSet.has(b.id) ? { ...b, group } : b)), ...copies.map((b) => ({ ...b, group }))], `Array along a path ×${n}`);
          return { select: [...ids, ...copies.map((b) => b.id)], solidMode: true, then: () => this.toast(`${n} along "${path.name}" (${n - 1} new) in "${group}"`) };
        };
        if (srcs.some((b) => mn.goesNative(b.shape))) {
          // (kernel=native: each source's copies in one doc-kernel call, their meshes moved from its own)
          return this.nativeOutcome({
            ghost: new Map(),
            placed: preview,
            commitAsync: async () => {
              const version = this.doc.version;
              const made = await Promise.all(srcs.map((b) => (mn.goesNative(b.shape) ? ma.copiesOf(b.shape, moves.slice(1).map(stepsOf)) : moves.slice(1).map((m) => place(b.shape, m)))));
              if (this.doc.version !== version) return null;
              return this.thenAfter(finish((k, j) => made[j][k]));
            },
          });
        }
        return { ghost: new Map(), placed: preview, commit: () => finish((k, j) => place(srcs[j].shape, moves[k + 1])) };
      },
      remember: ({ n, fill, gap, turn }) => (this.pathArrayPrefs = { n, fill, gap, turn }),
      hint: "Array along a path: copies, Fill or spacing, Turn with the curve · Enter apply · Esc cancel",
    });
  }


  /**
   * Array copy: a row of `n` objects — the original counts, so n − 1 copies — along ±X / ±Y / ±Z,
   * `gap` mm apart (edge to edge), in one undo step.
   * With a total length (typed, or a clicked edge / path) the copies are spread instead:
   * - the original stays put (as engineers expect): the last copy the total away from it — on a clicked
   *   edge, as far from the far end as the original is from the near end (a balanced row);
   * - "Align centre": the original and its copies fill the total, equal gaps between them and at both
   *   ends — centred on the edge; the original moves to the first place.
   */
  private opArrayCopy(ids: number[], rec: ArrayRecord | null = null, change = false): void {
    const DIRS = ["+X", "−X", "+Y", "−Y", "+Z", "−Z"];
    const along = (axis: number, d: number): V3 => {
      const v: V3 = [0, 0, 0];
      v[axis] = d;
      return v;
    };
    /** Changing `rec` (not new copies): its sources, back where they were before it (e.g. Align centre moved them). */
    const editing = () => change && !!rec;
    const back = (id: number): Geom => {
      const b = this.doc.get(id)!, d = rec!.offsets[0];
      return Math.abs(d) > 1e-12 ? translateShape(b.shape, along(rec!.dir >> 1, -d)) : b.shape;
    };
    /** What the row is made of: the selection, or (changing an array) its sources where they started. */
    const sourcesOf = (edit: boolean): { id: number; shape: Geom }[] =>
      edit ? rec!.sources.map((id) => ({ id, shape: back(id) })) : ids.map((id) => ({ id, shape: this.doc.get(id)!.shape }));
    // (once per panel: a bounding box is slow on curved shapes — 84 swept tubes, seconds; the sources don't change meanwhile)
    const boxes = new Map<boolean, { lo: number[]; hi: number[] }>();
    const bounds = (edit: boolean) => {
      const known = boxes.get(edit);
      if (known) return known;
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (const id of edit ? rec!.sources : ids) {
        const [a, b] = ma.boxNow(this.doc.get(id)!.shape);
        for (let i = 0; i < 3; i++) {
          lo[i] = Math.min(lo[i], a[i]);
          hi[i] = Math.max(hi[i], b[i]);
        }
      }
      // (changing an array: its sources where they started — see back)
      if (edit && Math.abs(rec!.offsets[0]) > 1e-12) {
        const k = rec!.dir >> 1;
        lo[k] -= rec!.offsets[0];
        hi[k] -= rec!.offsets[0];
      }
      boxes.set(edit, { lo, hi });
      return { lo, hi };
    };
    const copyName = (b: Body) => b.name.replace(/\s+\d+$/, "");
    /** The clicked edge / path: where it runs along `axis` (from `a` to `b`). */
    let span: { axis: number; a: number; b: number } | null = change ? (rec?.span ?? null) : null;
    /**
     * The path, edge or guide line under the cursor (an edge before a guide lying on it): its
     * extent along its longest axis.
     */
    // (`again`: a native body's edge box not here yet — asked of the doc kernel, `again` called when it comes; null now)
    const spanAt = (e: PointerEvent, again?: () => void): { axis: number; a: number; b: number; what: string; item: SelItem | null; guide: number; at: THREE.Vector3 } | null => {
      let hit: { bounds: [V3, V3] | null; what: string; item: SelItem | null; guide?: number; at: THREE.Vector3 } | null = null;
      const p = this.viewport.pick(e.clientX, e.clientY, "body");
      const pb = p && this.doc.get(p.body);
      if (p && pb?.kind === "path") hit = { bounds: mp.pathBox(pb.shape), what: "Path", item: { kind: "body", body: pb.id, id: 0 }, at: p.point };
      else {
        const h = this.viewport.pick(e.clientX, e.clientY, "edge");
        const hb = h && this.doc.get(h.body);
        if (h && hb && isBrep(hb)) {
          const box = mn.goesNative(hb.shape) ? mp.edgeBoxNow(hb.shape, h.id, again) : curveBounds(hb.shape, h.id);
          if (box === undefined) return null;
          hit = { bounds: box, what: "Edge", item: { kind: "edge", body: h.body, id: h.id }, at: h.point };
        }
      }
      const gi = hit ? -1 : this.viewport.guideAt(e.clientX, e.clientY);
      if (gi >= 0) {
        const { a, b } = this.doc.guides[gi];
        const lo = [0, 1, 2].map((k) => Math.min(a[k], b[k])) as V3, hi = [0, 1, 2].map((k) => Math.max(a[k], b[k])) as V3;
        hit = { bounds: [lo, hi], what: "Guide", item: null, guide: gi, at: new THREE.Vector3(...a).add(new THREE.Vector3(...b)).multiplyScalar(0.5) };
      }
      if (!hit?.bounds) return null;
      const [l, u] = hit.bounds;
      const ext = [0, 1, 2].map((k) => u[k] - l[k]);
      const axis = ext.indexOf(Math.max(...ext));
      if (ext[axis] < 1e-6) return null;
      return { axis, a: l[axis], b: u[axis], what: hit.what, item: hit.item, guide: hit.guide ?? -1, at: hit.at };
    };
    /** Light up the guide line under the cursor (edges and paths light up as a hover item). */
    const lightGuide = (g: number) => {
      if (g === this.hoverGuide) return;
      this.hoverGuide = g;
      this.showGuides();
    };
    const input = (key: string) => this.op?.inputs.find((i) => i.dataset.key === key);
    // Stagger (copying a row the other way: a grid): the row's axis and half its step — the row being copied (new
    // copies), or the one this grid was made from (changing it)
    const row = ((): { axis: number; half: number } | null => {
      const of = (r: ArrayRecord) => (r.circular || r.offsets.length < 2 ? null : { axis: r.dir >> 1, half: (r.offsets[1] - r.offsets[0]) / 2 });
      if (!rec) return null;
      if (!change) return of(rec);
      if (rec.stagger) return { axis: rec.stagger.axis, half: rec.stagger.d };
      const mine = new Set(rec.sources);
      const from = this.doc.arrays.find((r) => r !== rec && r.group === rec.group && !r.circular && r.sources.length + r.copies.length === mine.size && [...r.sources, ...r.copies].every((id) => mine.has(id)));
      return from ? of(from) : null;
    })();
    const canStagger = (v: Record<string, number>) => !!row && Math.abs(row.half) > 1e-9 && v.dir >> 1 !== row.axis;
    /** The sources at the row's far end (where the shift goes): left out of the shifted rows ("one fewer"). */
    const farEnd = (srcIds: readonly number[]): Set<number> => {
      if (!row) return new Set();
      const at = srcIds.map((id) => {
        const [a, b] = ma.boxNow(this.doc.get(id)!.shape);
        return (a[row.axis] + b[row.axis]) / 2;
      });
      const end = row.half > 0 ? Math.max(...at) : Math.min(...at), tol = 1e-4 * (1 + Math.abs(end));
      return new Set(at.flatMap((c, j) => (Math.abs(c - end) < tol ? [j] : [])));
    };
    // New copies start from the last ones' gap / direction; changing an array, from its own settings.
    const fresh = { n: 2, gap: this.arrayPrefs.gap, total: 0, dir: this.arrayPrefs.dir, centre: this.arrayPrefs.centre };
    const start = change && rec ? rec : fresh;
    this.startOp({
      title: change && rec ? `Change ${rec.group}` : "Array copy",
      label: "Array copy",
      ...(change ? {} : { note: `<span class="op-help">Click a path: the copies follow it (Array along a path)</span>` }),
      fields: [
        { key: "n", label: "Copies (the original counts)", value: start.n, step: 1, min: 2 },
        { key: "gap", label: "Gap between copies (mm)", value: start.gap, step: 0.5 },
        { key: "total", label: "Total length (mm, 0: use the gap)", value: start.total, step: 1, min: 0 },
        { key: "dir", label: "Direction", value: start.dir, type: "select", options: DIRS },
        { key: "centre", label: "Align centre (the original moves too)", value: start.centre, type: "checkbox" },
        { key: "stagger", label: "Stagger rows (every other row half a step — copying a row the other way)", value: change && rec?.stagger ? 1 : 0, type: "checkbox", off: (v) => !canStagger(v) },
        { key: "fewer", label: "Shifted rows: one fewer (none past the row's end)", value: change && rec?.stagger ? (rec.stagger.skip.length ? 1 : 0) : 1, type: "checkbox", off: (v) => !v.stagger || !canStagger(v) },
      ],
      hint: "Array copy: copies, gap (edge to edge) and direction (click a ±X / ±Y / ±Z mark) — or click an edge or a guide line: the copies spread to its far end (Align centre: the whole row fills it); click a path: the copies follow it · Enter apply · Esc cancel",
      // ±X / ±Y / ±Z marks just outside the objects (axis colours): a click picks the direction
      choices: (() => {
        const { lo, hi } = bounds(editing());
        const c = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) as V3, ext = [0, 1, 2].map((k) => hi[k] - lo[k]);
        const out = Math.max(...ext) * 0.35 + 4;
        const AXIS_COLORS = ["#d9534f", "#5cb85c", "#4a90e2"]; // (as the world axes)
        return DIRS.map((label, dir) => {
          const axis = dir >> 1, at = [...c] as V3;
          at[axis] += (dir & 1 ? -1 : 1) * (ext[axis] / 2 + out);
          return { at, from: c, key: "dir", value: dir, label, color: AXIS_COLORS[axis], title: `Copies along ${label}` };
        });
      })(),
      pick: (e) => {
        // (a native edge's box still coming: the pick once it's here)
        let waiting = false;
        const t = spanAt(e, () => waiting && this.op?.spec.pick?.(e));
        waiting = !t && !!this.viewport.pick(e.clientX, e.clientY, "edge");
        // A path: the copies follow it (Array along a path) — an edge or a guide line: a straight row over its length
        if (t?.what === "Path" && t.item && !change) {
          const pathId = t.item.body;
          this.closeOpPanel();
          return this.opPathArray(ids.filter((id) => id !== pathId), pathId);
        }
        const total = input("total"), dir = input("dir");
        if (!t || !total || !dir) return;
        span = { axis: t.axis, a: t.a, b: t.b };
        total.value = fmt(t.b - t.a);
        // Along the edge, toward its far end (from the original).
        const { lo, hi } = bounds(editing());
        const c = (lo[t.axis] + hi[t.axis]) / 2;
        dir.value = String(t.axis * 2 + (t.b - c < c - t.a ? 1 : 0));
        this.previewOp();
        this.toast(`${t.what} (${fmt(t.b - t.a)} mm): the copies spread along it`);
      },
      hover: (e) => {
        const t = spanAt(e, () => this.op?.spec.hover?.(this.lastPointer ?? e));
        lightGuide(t?.guide ?? -1);
        this.viewport.setHighlight(this.selection, t?.item ?? null);
        this.hud(t ? (t.what === "Path" && !change ? "Path: click — the copies follow it" : `${t.what}: ${fmt(t.b - t.a)} mm along ${"XYZ"[t.axis]}`) : null, t?.at);
        this.viewport.canvas.style.cursor = t ? "pointer" : "crosshair";
      },
      compute: (values) => {
        let { n: count, gap, dir, total, centre: alignCentre } = values;
        const edit = editing(), srcIds = edit ? rec!.sources : ids;
        const { lo, hi } = bounds(edit);
        const typed = { gap, total };
        if (!(count >= 2) || count !== Math.round(count)) throw new Error("Copies must be a whole number, 2 or more (the original counts)");
        if (count > 500) throw new Error("At most 500 copies");
        const n = count - 1; // (new copies)
        const axis = dir >> 1, sign = dir & 1 ? -1 : 1, size = hi[axis] - lo[axis];
        /** Move of the original (k = 0) and of each copy (k = 1..n) along `axis`. */
        let offsets: number[];
        if (total > 0) {
          // Original + copies fill the total: equal gaps between them and at both ends.
          // (the clicked edge's exact length, while the field still shows it — the field rounds to 0.01)
          const s = span && span.axis === axis && fmt(span.b - span.a) === fmt(total) ? span : null;
          if (s) total = s.b - s.a;
          const centre = (lo[axis] + hi[axis]) / 2;
          const gapIn = input("gap");
          let g: number;
          if (alignCentre) {
            const m = count;
            g = (total - m * size) / (m + 1);
            if (g < -1e-9) throw new Error(`${m} × ${fmt(size)} mm don't fit in ${fmt(total)} mm — fewer copies or a longer total`);
            // (no edge picked: from where the original starts, in the direction)
            const [A, B] = s ? [s.a, s.b] : sign > 0 ? [lo[axis], lo[axis] + total] : [hi[axis] - total, hi[axis]];
            offsets = Array.from({ length: m }, (_, k) => (sign > 0 ? A + g + size / 2 + k * (size + g) : B - g - size / 2 - k * (size + g)) - centre);
          } else {
            // The original stays; the last copy `extent` from it: on a clicked edge, as far from the far
            // end as the original is from the near end; typed, the total itself.
            let extent = total;
            if (s) {
              const near = sign > 0 ? centre - s.a : s.b - centre;
              extent = (s.b - s.a) - 2 * near;
              if (extent <= 1e-6) throw new Error("The original is past the middle of the edge: flip the direction");
            }
            const pitch = extent / n;
            g = pitch - size;
            if (g < -1e-9) throw new Error(`${count} × ${fmt(size)} mm don't fit in ${fmt(extent)} mm — fewer copies, or move the original nearer the end`);
            offsets = Array.from({ length: count }, (_, k) => sign * pitch * k);
          }
          if (gapIn && gapIn !== document.activeElement) gapIn.value = fmt(g);
        } else {
          // Flat along the direction (a flat face copied along Z) with no gap: they'd all lie on each other — a gap of
          // its largest size to start with, put in the field (not while it's being typed in)
          const gapIn = input("gap");
          if (size < 1e-6 && gap < 1e-6 && gapIn && gapIn !== document.activeElement) {
            gap = +fmt(Math.max(...[0, 1, 2].map((k) => hi[k] - lo[k]))) || 10;
            gapIn.value = fmt(gap);
            typed.gap = gap;
          }
          const step = size + gap;
          if (!(step > 1e-6)) throw new Error(size < 1e-6 ? `Flat along ${"XYZ"[axis]}: type a gap — the distance between the copies` : "Gap too small: the copies would be on top of each other");
          offsets = Array.from({ length: n + 1 }, (_, k) => sign * step * k);
        }
        const moveOrig = Math.abs(offsets[0]) > 1e-9;
        // Staggered: the odd rows half a step along the row, without its far-end objects ("one fewer")
        const st = values.stagger && canStagger(values) ? row : null;
        const skip = st && values.fewer ? farEnd(srcIds) : new Set<number>();
        const plus = (v: V3, k: number): V3 => (st && k % 2 ? v.map((x, i) => x + (i === st.axis ? st.half : 0)) as V3 : v);
        const left = (k: number, j: number) => k > 0 && k % 2 === 1 && skip.has(j);
        /** Where each source goes (k = 0) — changing an array, from where it started (it may have to move back). */
        const placed = (x: { id: number; shape: Geom }, d: number) => (Math.abs(d) > 1e-12 ? translateShape(x.shape, along(axis, d)) : x.shape);
        const sourceMoves = edit ? Math.abs(offsets[0] - rec!.offsets[0]) > 1e-9 || ((rec!.dir >> 1) !== axis && Math.abs(rec!.offsets[0]) > 1e-9) : moveOrig;
        // The preview: each source's mesh on screen moved there (nothing built or meshed — instant even for many
        // heavy copies); the copies themselves are built on Apply. (Changing an array: from where its sources started.)
        const shift = (d: number): V3 => {
          const v = along(axis, d);
          if (edit) v[rec!.dir >> 1] -= rec!.offsets[0];
          return v;
        };
        const preview: { id: number; matrix: THREE.Matrix4; replaces?: boolean }[] = [];
        offsets.forEach((d, k) => {
          if (k === 0 && !sourceMoves) return;
          srcIds.forEach((id, j) => {
            if (!left(k, j)) preview.push({ id, matrix: new THREE.Matrix4().makeTranslation(...plus(shift(d), k)), replaces: k === 0 });
          });
        });
        /** The row made (`copyOf(k, j)`: source j's copy k; `sourceAt(j)`: source j where it goes) put in the model, one undo step. */
        const finish = (copyOf: (k: number, j: number) => Geom, sourceAt: (j: number) => Geom) => {
          const copies: Body[] = [];
          for (let k = 1; k <= n; k++) {
            copies.push(...srcIds.flatMap((id, j) => {
              if (left(k, j)) return [];
              const b = this.doc.get(id)!;
              return [withTextOf(this.doc.makeBody(copyOf(k, j), copyName(b), b.kind), b)];
            }));
          }
          // The row is a group: the originals' own group if they share one (a second array → a grid), else a new "Array N".
          const idSet = new Set(srcIds);
          const groups = new Set(srcIds.map((id) => this.doc.get(id)!.group));
          const group = edit ? rec!.group : groups.size === 1 && [...groups][0] ? [...groups][0]! : this.newGroupName("Array");
          const gone = new Set(edit ? rec!.copies : []);
          const bodies = this.doc.bodies
            .filter((b) => !gone.has(b.id))
            .map((b) => (idSet.has(b.id) ? { ...(sourceMoves ? withShape(b, sourceAt(srcIds.indexOf(b.id))) : b), group } : b));
          const made: ArrayRecord = {
            group, sources: srcIds, copies: copies.map((b) => b.id), n: count, gap: typed.gap, total: typed.total, dir, centre: alignCentre, offsets,
            ...(total > 0 && span ? { span } : {}),
            ...(st ? { stagger: { axis: st.axis, d: st.half, skip: [...skip] } } : {}),
          };
          const arrays = [...this.doc.arrays.filter((r) => r !== rec || !edit), made];
          this.doc.commit([...bodies, ...copies.map((b) => ({ ...b, group }))], edit ? `Change ${group} ×${count}` : `Array copy ×${count}`, this.doc.guides, this.doc.dimensions, arrays);
          // The whole row stays selected: Array copy again (e.g. along Y) makes a grid.
          return {
            select: [...srcIds, ...copies.map((b) => b.id)],
            solidMode: true,
            then: () => {
              // (Ctrl+Shift+R would move the whole selected row — not repeat this array)
              this.repeatOps = [];
              this.repeatCopyIds = "";
              this.toast(edit ? `${group}: now ${count} in a row` : `${count} in a row (${n} new) — all selected: Array copy again for a grid`);
            },
          };
        };
        const out = {
          ghost: new Map(),
          placed: preview,
          // Changing an array: its old copies make way for the new ones.
          hide: edit ? [...rec!.copies] : [],
        };
        if (srcIds.some((id) => mn.goesNative(this.doc.get(id)!.shape))) {
          // (kernel=native: each source's copies in one doc-kernel call, their meshes moved from its own)
          return this.nativeOutcome({
            ...out,
            commitAsync: async () => {
              const version = this.doc.version;
              // (changing an array: from where its sources started — back — as a step before each copy's own)
              const pre: mn.Step[] = edit && Math.abs(rec!.offsets[0]) > 1e-12 ? [{ type: "translate", vector: along(rec!.dir >> 1, -rec!.offsets[0]) }] : [];
              const d0: mn.Step[] = Math.abs(offsets[0]) > 1e-12 ? [{ type: "translate", vector: along(axis, offsets[0]) }] : [];
              const ks = Array.from({ length: n }, (_, i) => i + 1);
              const made = await Promise.all(srcIds.map(async (id, j) => {
                const g = this.doc.get(id)!.shape;
                if (!mn.goesNative(g)) {
                  const x = sourcesOf(edit)[j];
                  return { copies: ks.map((k) => (left(k, j) ? null : translateShape(cloneShape(x.shape), plus(along(axis, offsets[k]), k)))), source: sourceMoves ? placed(x, offsets[0]) : g };
                }
                const want = ks.filter((k) => !left(k, j));
                const chains: mn.Step[][] = want.map((k) => [...pre, { type: "translate", vector: plus(along(axis, offsets[k]), k) }]);
                const shapes = await ma.copiesOf(g, sourceMoves ? [...chains, [...pre, ...d0]] : chains);
                const byK = new Map(want.map((k, i) => [k, shapes[i]]));
                return { copies: ks.map((k) => byK.get(k) ?? null), source: sourceMoves ? shapes[want.length] : g };
              }));
              if (this.doc.version !== version) return null;
              return this.thenAfter(finish((k, j) => made[j].copies[k - 1]!, (j) => made[j].source));
            },
          });
        }
        return {
          ...out,
          commit: () => {
            const src = sourcesOf(edit);
            return finish((k, j) => translateShape(cloneShape(src[j].shape), plus(along(axis, offsets[k]), k)), (j) => placed(src[j], offsets[0]));
          },
        };
      },
      // (changing an array leaves the new-copies defaults alone)
      remember: ({ gap, dir, centre }) => {
        if (!change) this.arrayPrefs = { gap, dir, centre };
      },
    });
    // Typing a gap switches the total length off (back to "use the gap"); typing a total forgets the picked edge.
    const total = input("total");
    input("gap")?.addEventListener("input", () => {
      span = null;
      if (total && total.value !== "0") total.value = "0";
    });
    total?.addEventListener("input", () => (span = null));
  }

  // ================================================================ document changes

  /** A file was just read (see loadModel): its array copies are linked to their sources before they're drawn. */
  private justLoaded = false;

  /**
   * An opened file's array / circular copies, still where their array put them (checked), noted as moved copies of
   * their sources: drawn with the sources' triangles, boxed from theirs — not meshed / measured one by one
   * (84 copies of a swept tube: seconds).
   */
  private linkArrayCopies(): void {
    for (const rec of this.doc.arrays) {
      const shift = rec.circular ? this.circularShift(rec) : ([0, 0, 0] as V3);
      if (!shift || (!rec.circular && !this.copiesInPlace(rec))) continue;
      const { point } = this.arrayPlacement(rec, shift), slots = copySlots(rec);
      rec.copies.forEach((id, i) => {
        const [k, j] = slots[i], copy = this.doc.get(id), src = this.doc.get(rec.sources[j]);
        if (!copy || !src || copy.kind === "mesh" || src.kind !== copy.kind) return;
        // (p ↦ R·p + t from where the array puts three points)
        const t = point([0, 0, 0], k), cols = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((e) => point(e as V3, k).map((v, a) => v - t[a]));
        noteMoved(copy.shape, src.shape, [0, 1, 2].flatMap((r) => [cols[0][r], cols[1][r], cols[2][r]]), t);
      });
    }
  }

  /** The shapes of the history of the model just opened (linked as copies once it's shown: see onDocChange). */
  private loadedHistoryShapes: BodyGeom["shape"][] = [];

  /** YDDD_TIMING=1 (development): each Apply's steps timed, shown in a toast — see applyOpWhenReady. */
  private readonly timing = new URLSearchParams(location.search).get("timing") === "1";
  /** YDDD_MESH_FALLBACK=1: a failed exact Shell made as a mesh — the draft (see opShell); off by default for now. */
  private readonly meshFallback = new URLSearchParams(location.search).get("meshFallback") === "1";
  /** The time the last model change took to show (onDocChange: the view's meshes, panels, dimensions), ms. */
  private docChangeMs = 0;

  private onDocChange(): void {
    const t0 = performance.now();
    try {
      this.onDocChangeNow();
    } finally {
      this.docChangeMs = performance.now() - t0;
    }
  }

  private onDocChangeNow(): void {
    // (kernel=native: the array / circular copies' boxes and probe points asked for now — the Bodies panel, Cut and
    // linked copies read them synchronously; mainNativeArray)
    // (until they come, what reads them waits — no replicad shape made for them: an opened file's copies are linked
    // then, the Bodies panel / properties drawn again)
    let factsLater = false;
    if (nativeBodies() && this.doc.arrays.length) {
      const shapes = this.doc.arrays.flatMap((r) => [...r.sources, ...r.copies]).flatMap((id) => {
        const b = this.doc.get(id);
        return b && isNShape(b.shape) ? [b.shape] : [];
      });
      factsLater = !ma.factsReady(shapes);
      const version = this.doc.version, link = factsLater && this.justLoaded;
      void ma.prepAsync(shapes).then(() => {
        if (!factsLater || this.doc.version !== version) return;
        if (link) this.linkArrayCopies();
        this.arrayGroupCache.version = -1;
        this.renderOutliner();
        this.renderProps();
      }).catch((e) => console.warn("array facts:", e));
    }
    if (this.justLoaded) {
      this.justLoaded = false;
      if (!factsLater) this.linkArrayCopies();
      // (other copies — moved, turned, scaled: drawn from one mesh; the history's too, after the model's own: a step
      // undone / redone that only moved a solid draws it from the one on screen)
      // (native bodies aren't: their meshes are the doc kernel's)
      linkSimilarCopies([...this.doc.bodies.map((b) => b.shape), ...this.loadedHistoryShapes].filter((g) => !isNShape(g)));
      this.loadedHistoryShapes = [];
    }
    // Hidden ids of bodies gone (an undone add, New / Open) dropped here and in the viewport too, before it builds
    // anything: a body back by Redo (same id) would otherwise come back hidden while its eye says shown.
    const live = new Set(this.doc.bodies.map((b) => b.id));
    for (const id of [...this.hidden]) if (!live.has(id)) this.hidden.delete(id);
    this.showHidden();
    this.viewport.sync(this.doc.bodies);
    this.viewport.setLooks(new Map(this.doc.bodies.map((b) => [b.id, this.doc.lookOf(b)])));
    this.showGuides();
    this.showDimensions();
    if (this.tool instanceof MeasureTool) this.tool.refresh();
    this.viewport.setLocked(new Set(this.doc.bodies.filter((b) => b.locked).map((b) => b.id)));
    this.selection = this.selection.filter((s) => this.viewport.isValid(s) && !this.doc.get(s.body)?.locked);
    if (this.located !== null && !this.doc.get(this.located)?.locked) this.located = null;
    if (this.hover && !this.viewport.isValid(this.hover)) this.hover = null;
    this.refreshSelection();
    this.updateTitle();
  }

  private updateTitle(): void {
    const name = this.doc.filePath ? this.doc.filePath.split(/[\\/]/).pop() : "Untitled";
    window.yddd?.setTitle(`${name}${this.doc.dirty ? " •" : ""} — YDDD`);
    window.yddd?.setDirty(this.doc.dirty && (this.doc.bodies.length > 0 || this.doc.filePath !== null));
    document.title = `${name} — YDDD`;
  }

  // ================================================================ UI rendering

  /** The status bar's hint for the selection mode (Solid mode: the view's mouse gestures as set). */
  private modeHint(): string {
    if (this.mode !== "body" || (["orbit", "pan", "zoom"] as const).every((a) => isDefault(this.keys, `nav.${a}`))) return MODE_HINTS[this.mode];
    const nav = (a: string, what: string) => (keysText(this.keys, `nav.${a}`) ? `${keysText(this.keys, `nav.${a}`)} ${what}` : "");
    return `Solid mode: click to select solids (click again → face / edge), Shift+click to add, drag a box to select several (left → right: wholly inside · right → left: touching · Ctrl: add).  ${[nav("orbit", "orbit"), nav("pan", "pan"), nav("zoom", "zoom")].filter(Boolean).join(" · ")}`;
  }

  /** A toolbar button's tooltip: its label and keys. */
  private toolTitle(it: ToolbarItem): string {
    const k = toolbarKeysText(this.keys, it.cmd);
    return k ? `${it.label} (${k})` : it.label;
  }

  /** New keys ("/"): saved, the menu / toolbar / recent strip show them. */
  private setKeys(keys: Keys): void {
    this.keys = keys;
    this.chord = null;
    saveKeys(keys);
    this.viewport.nav = navGestures(keys);
    window.yddd?.setMenuKeys?.(menuAccelerators(keys));
    if (!this.tool && !this.op && !this.xf) this.hint(this.modeHint());
    for (const b of document.querySelectorAll<HTMLElement>("#toolbar button[data-cmd]")) {
      const it = TOOLBAR_ITEMS.get(b.dataset.cmd!);
      if (!it) continue;
      b.title = this.toolTitle(it);
      const kbd = b.querySelector("kbd");
      if (kbd) kbd.textContent = toolbarKeysText(keys, it.cmd);
    }
    this.renderRecent();
  }

  private buildToolbar(): void {
    const bar = $("toolbar");
    const mkBtn = (it: ToolbarItem, cls: string, html: string): HTMLButtonElement => {
      const b = document.createElement("button");
      b.className = cls;
      b.dataset.cmd = it.cmd;
      b.title = this.toolTitle(it);
      b.innerHTML = html;
      return b;
    };
    for (const group of TOOLBAR) {
      const g = document.createElement("div");
      g.className = "tb-group";
      const btns = document.createElement("div");
      btns.className = "tb-buttons";
      if (!group.drawer) {
        for (const it of group.items) {
          const b = mkBtn(it, "tb-btn", `${ICONS[it.icon]}<span>${it.label}</span>`);
          b.addEventListener("click", () => {
            b.blur();
            this.run(it.cmd);
          });
          btns.appendChild(b);
        }
      } else {
        // Drawer: one button showing the last-used tool; hover opens the full list.
        const drawer = document.createElement("div");
        drawer.className = "tb-drawer";
        drawer.dataset.group = group.title;
        const main = mkBtn(group.items[0], "tb-main", "");
        const setMain = (it: ToolbarItem): void => {
          main.dataset.cmd = it.cmd;
          main.title = this.toolTitle(it);
          main.innerHTML = `${ICONS[it.icon]}<span>${it.label}</span><i class="tb-caret">▾</i>`;
        };
        setMain(group.items[0]);
        main.addEventListener("click", () => {
          main.blur();
          this.run(main.dataset.cmd!);
        });
        const list = document.createElement("div");
        list.className = "tb-flyout";
        for (const it of group.items) {
          const b = mkBtn(it, "tb-btn tb-item", `${ICONS[it.icon]}<span>${it.label}</span><kbd>${toolbarKeysText(this.keys, it.cmd)}</kbd>`);
          b.addEventListener("click", () => {
            b.blur();
            setMain(it);
            drawer.classList.remove("open");
            this.run(it.cmd);
          });
          list.appendChild(b);
        }
        let closeT = 0;
        drawer.addEventListener("mouseenter", () => {
          clearTimeout(closeT);
          for (const d of document.querySelectorAll(".tb-drawer.open")) if (d !== drawer) d.classList.remove("open");
          const r = drawer.getBoundingClientRect();
          list.style.left = `${r.left}px`;
          list.style.top = `${r.bottom}px`;
          drawer.classList.add("open");
        });
        drawer.addEventListener("mouseleave", () => {
          closeT = window.setTimeout(() => drawer.classList.remove("open"), 150);
        });
        drawer.append(main, list);
        btns.appendChild(drawer);
      }
      const label = document.createElement("div");
      label.className = "tb-label";
      label.textContent = group.title;
      g.append(btns, label);
      bar.appendChild(g);
    }
  }

  private renderToolbarState(): void {
    const active = new Set<string>([`mode.${this.mode}`]);
    if (this.viewport.xray) active.add("view.xray");
    if (this.tool) active.add(`tool.${this.tool.name.toLowerCase()}`);
    if (this.xf) active.add(this.xf.mode === "translate" ? "xf.move" : "xf.rotate");
    if (this.op) {
      const map: Record<string, string> = { "Push/Pull": "op.pushpull", Fillet: "op.fillet", Chamfer: "op.chamfer", Shell: "op.shell", Revolve: "op.revolve", Sweep: "op.sweep", "Array copy": "edit.array", "Circular copy": "edit.circular" };
      active.add(map[this.op.spec.label]);
    }
    for (const b of document.querySelectorAll<HTMLButtonElement>("#corner-tools button")) b.classList.toggle("active", active.has(b.dataset.cmd!));
    for (const b of document.querySelectorAll<HTMLButtonElement>(".tb-btn")) {
      const cmd = b.dataset.cmd!;
      b.classList.toggle("active", active.has(cmd));
      if (cmd === "edit.undo") b.disabled = !this.doc.canUndo;
      if (cmd === "edit.redo") b.disabled = !this.doc.canRedo;
    }
    for (const d of document.querySelectorAll<HTMLElement>(".tb-drawer")) {
      const items = [...d.querySelectorAll<HTMLButtonElement>(".tb-item")];
      const on = items.find((b) => b.classList.contains("active"));
      const main = d.querySelector<HTMLButtonElement>(".tb-main")!;
      main.classList.toggle("active", !!on);
      if (on && main.dataset.cmd !== on.dataset.cmd) {
        main.dataset.cmd = on.dataset.cmd;
        main.title = on.title;
        main.innerHTML = on.innerHTML.replace(/<kbd>.*<\/kbd>/, "") + `<i class="tb-caret">▾</i>`;
      }
    }
  }

  // ---------------------------------------------------------------- groups

  /** "Group 1", "Group 2"... — the first not in use. */
  /** `name` if no object uses it as a group yet, else "name 2", "name 3"... */
  uniqueGroupName(name: string): string {
    const used = new Set(this.doc.bodies.map((b) => b.group));
    let n = 2;
    if (!used.has(name)) return name;
    while (used.has(`${name} ${n}`)) n++;
    return `${name} ${n}`;
  }

  newGroupName(base = "Group"): string {
    const used = new Set(this.doc.bodies.map((b) => b.group));
    let n = 1;
    while (used.has(`${base} ${n}`)) n++;
    return `${base} ${n}`;
  }

  /** Ctrl+G: the selected objects become one group (leaving any group they were in). */
  private groupSelected(): void {
    const ids = new Set(this.selectedBodyIds());
    if (ids.size < 2) return this.toast("Group: select two or more objects (Shift+click, or in the Bodies panel)", "error");
    const name = this.newGroupName();
    this.doc.commit(this.doc.bodies.map((b) => (ids.has(b.id) ? { ...b, group: name } : b)), "Group");
    this.olCollapsed.delete(name);
    this.toast(`${name}: ${ids.size} objects — double-click its name in the Bodies panel to rename`);
  }

  /**
   * Ctrl+H: the selected objects are hidden (as the Bodies panel's eye; not an undo step). Edges of solids selected: made
   * soft — drawn in the solid's colour a little lighter, not dark (a seam, a sliver's lines) —, or, all soft already,
   * drawn dark again (one undo step; kept while the solid keeps its edges, see withShape).
   */
  private hideSelected(): void {
    const edges = this.selection.filter((s) => s.kind === "edge" && this.doc.get(s.body)?.kind === "solid");
    if (edges.length) return this.softenEdges(edges);
    const ids = this.selectedBodyIds();
    if (!ids.length) return this.toast("Hide: select the objects to hide — the Bodies panel's eye shows them again", "error");
    this.endInteractions();
    for (const id of ids) this.hidden.add(id);
    this.showHidden();
    this.setSelection([]);
    this.renderOutliner();
    this.toast(ids.length > 1 ? `${ids.length} objects hidden — the eye in the Bodies panel shows them again` : `${this.doc.get(ids[0])?.name ?? "Object"} hidden — its eye in the Bodies panel shows it again`);
  }

  /** "/" Hide / Show all paths, all pictures: every such object's eye in the Bodies panel off / on (not an undo step). */
  private showAllOf(what: "path" | "picture", show: boolean): void {
    const ids = this.doc.bodies.filter((b) => (what === "path" ? b.kind === "path" : !!b.picture) && this.hidden.has(b.id) === show).map((b) => b.id);
    const title = `${show ? "Show" : "Hide"} all ${what}s`;
    if (!ids.length) return this.toast(`${title}: no ${what}s ${show ? "hidden" : "shown"}`);
    if (!show && !this.sketchGiveBack(ids, "hidden")) return;
    for (const id of ids) show ? this.hidden.delete(id) : this.hidden.add(id);
    if (!show) this.setSelection(this.selection.filter((s) => !ids.includes(s.body)));
    this.showHidden();
    this.renderOutliner();
    this.toast(`${ids.length} ${what}${ids.length > 1 ? "s" : ""} ${show ? "shown" : "hidden"}`);
  }

  /**
   * "/" Colour faces: the selected faces of mesh solids (Face mode) coloured — to point them out, to the AI agents too
   * (their scene lists them). Picked from the colour presets / recent ones; "No colour" takes it off. One undo step.
   */
  private colorFaces(): void {
    const faces = this.selection.filter((s) => s.kind === "face" && this.doc.get(s.body)?.kind === "mesh");
    if (!faces.length) return this.toast("Colour faces: select faces of a mesh solid (Face mode, key 2) — Ctrl+M makes a solid a mesh", "error");
    this.endInteractions();
    document.getElementById("look-pop")?.remove();
    const pop = document.createElement("div");
    pop.id = "look-pop";
    pop.className = "popup-menu look-pop";
    const swatches = (list: string[]) => `<div class="look-presets">${list.map((c) => `<button class="look-preset" data-c="${c}" style="background:${c}" title="${c}"></button>`).join("")}</div>`;
    pop.innerHTML = `<h5>Colour ${faces.length} face${faces.length > 1 ? "s" : ""}</h5>` + swatches(LOOK_PRESETS) +
      (recentColors().length ? `<div class="look-sub">Recent</div>` + swatches(recentColors()) : "") +
      `<button class="look-reset">No colour</button>`;
    document.body.appendChild(pop);
    const r = pop.getBoundingClientRect();
    pop.style.left = `${Math.max(4, Math.min(this.pointer.x, innerWidth - r.width - 4))}px`;
    pop.style.top = `${Math.max(4, Math.min(this.pointer.y, innerHeight - r.height - 4))}px`;
    const close = () => {
      pop.remove();
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
    };
    const apply = (color: string | null) => {
      close();
      const per = new Map<number, number[]>();
      for (const f of faces) per.set(f.body, [...(per.get(f.body) ?? []), f.id]);
      this.doc.commit(this.doc.bodies.map((b) => {
        const ids = per.get(b.id);
        if (!ids) return b;
        const next: Record<string, string> = { ...b.faceColors };
        for (const id of ids) color ? (next[id] = color) : delete next[id];
        const { faceColors: _f, ...rest } = b;
        return (Object.keys(next).length ? { ...rest, faceColors: next } : rest) as Body;
      }), color ? "Colour faces" : "No face colour");
      this.setSelection([]);
      this.toast(color ? `${faces.length} face${faces.length > 1 ? "s" : ""} coloured ${color}` : `${faces.length} face${faces.length > 1 ? "s" : ""}: colour taken off`);
    };
    pop.addEventListener("click", (e) => {
      const t = e.target as HTMLElement, c = t.closest<HTMLElement>(".look-preset")?.dataset.c;
      if (c) apply(c);
      else if (t.closest(".look-reset")) apply(null);
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    const onDown = (e: PointerEvent) => {
      if (!pop.contains(e.target as Node)) close();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
  }

  private softenEdges(edges: SelItem[]): void {
    const per = new Map<number, number[]>();
    for (const e of edges) {
      const b = this.doc.get(e.body)!, i = (b.shape as Shape).edges.findIndex((x) => x.hashCode === e.id);
      if (i >= 0) per.set(b.id, [...(per.get(b.id) ?? []), i]);
    }
    const allSoft = [...per].every(([id, is]) => is.every((i) => this.doc.get(id)!.soft?.includes(i)));
    this.doc.commit(this.doc.bodies.map((b) => {
      const is = per.get(b.id);
      if (!is) return b;
      const next = allSoft ? (b.soft ?? []).filter((i) => !is.includes(i)) : [...new Set([...(b.soft ?? []), ...is])].sort((x, y) => x - y);
      const { soft: _s, ...rest } = b;
      return (next.length ? { ...rest, soft: next } : rest) as Body;
    }), allSoft ? "Edges drawn dark" : "Soft edges");
    this.setSelection([]);
    const n = edges.length;
    this.toast(allSoft ? `${n} edge${n > 1 ? "s" : ""} drawn dark again` : `${n} edge${n > 1 ? "s" : ""} made soft — drawn in the solid's colour · select them and Ctrl+H again: dark`);
  }

  /**
   * Convert to mesh: the selected solids made triangle meshes (one undo step) — name, group and look kept, and their faces
   * (so their edges: Cut, Fillet, Chamfer go on on the mesh — see meshops.ts). Meshed at STL export's Fine quality, gaps
   * closed (see meshOfSolid).
   */
  private convertToMesh(): void {
    const ids = this.selectedBodyIds().filter((id) => this.doc.get(id)?.kind === "solid");
    if (!ids.length) return this.toast("Convert to mesh: select one or more solids", "error");
    void this.convertToMeshAsk(ids);
  }

  /** The quality asked first (Draft / Normal / Fine — curves keep it for good), then converted behind the busy dialog. */
  private async convertToMeshAsk(ids: number[]): Promise<void> {
    const solids = ids.map((id) => this.doc.get(id)!.shape as Solid);
    // (kernel=native: from the native facts — no replicad views)
    const big = nativeBodies() ? mb.bigToMesh(solids) : solids.reduce((n, s) => n + s.faces.length, 0) > 150 || solids.some((s) => !isPolyhedral(s) && s.faces.some((f) => f.geomType === "BSPLINE_SURFACE"));
    const q = await this.stlQualityDialog(solids, "mesh", {
      title: `Convert to mesh solid — quality`,
      button: "Convert",
      key: MESH_QUALITY_KEY,
      start: { tolerance: 0.005, angle: 3 },
      note: "Curves keep this smoothness for good — a mesh can't be made finer later. Finer: smoother, but heavier to work on (Fillet, Sand) and bigger files.",
      hints: ["light, curves faceted", "smooth enough for most prints", "smoothest curves — heavy on big parts"],
      countOnAsk: big,
    });
    if (!q) return;
    this.runBusy(true, `Converting ${ids.length > 1 ? `${ids.length} solids` : `"${this.doc.get(ids[0])?.name ?? ""}"`} to a mesh…`, () => this.convertToMeshNow(ids, q));
  }

  private async convertToMeshNow(ids: number[], q: StlQuality): Promise<void> {
    if (ids.some((id) => this.doc.get(id)?.kind !== "solid")) return; // (changed meanwhile)
    const made = new Map<number, Body>();
    for (const id of ids) {
      const b = this.doc.get(id)!;
      made.set(id, { ...this.doc.makeBody(await meshOfSolidAsync(b.shape as Solid, q), "Mesh", "mesh"), name: b.name, ...(b.group ? { group: b.group } : {}), ...(b.look ? { look: b.look } : {}) });
    }
    this.doc.commit(this.doc.bodies.map((b) => made.get(b.id) ?? b), "Convert to mesh");
    this.setMode("body");
    this.setSelection([...made.values()].map((b) => ({ kind: "body", body: b.id, id: 0 })));
    this.toast(`${ids.length > 1 ? `${ids.length} solids` : made.get(ids[0])!.name} made a mesh — its faces and edges kept: Cut, Fillet, Chamfer and booleans go on on it`);
  }

  /** Ctrl+Shift+G: the groups of the selected objects are taken apart (the objects stay). */
  private ungroupSelected(): void {
    const groups = new Set(this.selectedBodyIds().map((id) => this.doc.get(id)?.group).filter((g): g is string => !!g));
    if (!groups.size) return this.toast("Ungroup: select a group (click its name in the Bodies panel)", "error");
    this.doc.commit(this.doc.bodies.map((b) => (b.group && groups.has(b.group) ? (({ group: _g, ...rest }) => rest as Body)(b) : b)), "Ungroup");
    this.toast(groups.size > 1 ? `${groups.size} groups taken apart` : `${[...groups][0]} taken apart`);
  }

  /**
   * Objects dragged in the Bodies panel (one undo step): into `group` (undefined: out of any group), placed before / after
   * the `anchor` body (null: at the end). Nothing changed (dropped back where they were): no step.
   */
  private moveBodies(ids: number[], group: string | undefined, anchor: number | null, after: boolean, label?: string): void {
    const moving = new Set(ids), all = this.doc.bodies;
    if (!all.some((b) => moving.has(b.id))) return;
    if (this.op || this.tool) return this.toast("Finish the current tool first (Enter or Esc), then drag", "error");
    if (this.xf) this.stopTransform();
    const rest = all.filter((b) => !moving.has(b.id));
    const at = anchor === null ? rest.length : all.slice(0, all.findIndex((b) => b.id === anchor)).filter((b) => !moving.has(b.id)).length + (after && !moving.has(anchor) ? 1 : 0);
    const moved = all.filter((b) => moving.has(b.id)).map((b) => {
      if (b.group === group) return b;
      if (group !== undefined) return { ...b, group };
      const { group: _g, ...plain } = b;
      return plain as Body;
    });
    const next = [...rest.slice(0, at), ...moved, ...rest.slice(at)];
    if (next.every((b, i) => b === all[i])) return;
    if (group !== undefined) this.olCollapsed.delete(group);
    const left = all.some((b) => moving.has(b.id) && b.group !== undefined);
    this.doc.commit(next, label ?? (group !== undefined ? `Move into ${group}` : left ? "Move out of group" : "Move"));
  }

  /** The bodies being dragged in the Bodies panel (null: no drag). */
  private olDragIds: number[] | null = null;

  /** Set while Union / Subtract / Intersect waits for solids: a click in the Bodies panel (a row, or a group) goes here. */
  private outlinerPick: ((ids: number[]) => void) | null = null;
  /** A locked body clicked in the Bodies panel: lit in the viewport to show where it is (not selected), null: none. */
  private located: number | null = null;

  /** Lock / unlock bodies (one undo step): a locked one can't be selected or changed, clicks go through it. */
  private lockBodies(ids: number[], on: boolean): void {
    const set = new Set(ids.filter((id) => !!this.doc.get(id)?.locked !== on));
    if (!set.size || (on && !this.sketchGiveBack([...set], "locked"))) return;
    const sketching = this.tool instanceof SketchTool;
    if (this.xf) this.stopTransform();
    this.doc.commit(this.doc.bodies.map((b) => {
      if (!set.has(b.id)) return b;
      const { locked: _old, ...rest } = b;
      return (on ? { ...rest, locked: true } : rest) as Body;
    }), on ? "Lock" : "Unlock");
    const names = [...set].map((id) => this.doc.get(id)?.name ?? "").join(", ");
    if (on) this.toast(`Locked ${names} — clicks go through it; the lock in the Bodies panel unlocks it`);
    else if (sketching) this.toast(`Unlocked ${names} — drag it onto the sketch to edit it here`); // (not selected: the sketch is on)
    else {
      this.located = null;
      this.setMode("body");
      this.setSelection([...set].map((id) => ({ kind: "body", body: id, id: 0 })));
      this.toast(`Unlocked ${names}`);
    }
  }

  private olRows = new Map<number, { row: HTMLElement; body: Body; hidden: boolean; lk: string }>();
  /** Group header rows by group name, and the groups folded shut. */
  private olGroups = new Map<string, HTMLElement>();
  private olCollapsed = new Set<string>();
  /**
   * Kept (the Bodies panel's last group): objects put by, out of the model — undo and redo don't touch them (a path
   * sketched just right, kept while undoing back to cut the solid first, then taken out again). Saved with the file.
   */
  private kept: Body[] = [];
  private keptOpen = true;
  /** A group's header being dragged: its name (its members keep it — moved, not taken out of it). */
  private olDragGroup: string | null = null;
  /** A Kept row being dragged (its objects' places in kept — a group: all of them). */
  private olDragKept: number[] | null = null;

  /**
   * The Bodies panel's drag label: small, see-through, to the right of the cursor — instead of the browser's own drag
   * image (WebKitGTK, the Tauri build: a big opaque copy of the row that hid the rows and the drop line below it).
   */
  private olGhostStart(e: DragEvent, label: string): void {
    let blank = document.getElementById("ol-drag-blank");
    if (!blank) {
      blank = document.createElement("div");
      blank.id = "ol-drag-blank"; // (the browser's image: nothing to see)
      document.body.appendChild(blank);
    }
    e.dataTransfer!.setDragImage(blank, 0, 0);
    document.getElementById("ol-ghost")?.remove();
    const ghost = document.createElement("div");
    ghost.id = "ol-ghost";
    ghost.textContent = label;
    document.body.appendChild(ghost);
    const at = (x: number, y: number) => {
      if (x || y) ghost.style.transform = `translate(${x + 16}px, ${y - 10}px)`;
    };
    at(e.clientX, e.clientY);
    const move = (ev: DragEvent) => at(ev.clientX, ev.clientY);
    const end = () => {
      ghost.remove();
      document.removeEventListener("dragover", move, true);
      document.removeEventListener("dragend", end, true);
      document.removeEventListener("drop", end, true);
    };
    document.addEventListener("dragover", move, true);
    document.addEventListener("dragend", end, true);
    document.addEventListener("drop", end, true);
  }
  private olKeptHead: HTMLElement | null = null;
  private olKeptRows = new Map<Body, { row: HTMLElement; html: string }>();

  /** Objects copied into Kept: the model as it was (no undo step) — kept as they are, undo doesn't touch them. */
  private keepBodies(ids: number[]): void {
    const bodies = this.doc.bodies.filter((b) => ids.includes(b.id));
    if (!bodies.length) return;
    // (copies, as Duplicate makes them — native bodies copied in the doc kernel: put back while the original is still
    // in the model, they're two objects, not one shape twice)
    void Promise.all(bodies.map((b) => (mn.goesNative(b.shape) ? mn.cloned(b.shape) : cloneShape(b.shape)))).then((shapes) => {
      this.kept.push(...bodies.map((b, i) => withShape({ ...b, id: 0 }, shapes[i] as Geom) as Body));
      this.keptOpen = true;
      this.doc.dirty = true;
      this.updateTitle();
      this.renderOutliner();
      this.toast(`${bodies.length > 1 ? `${bodies.length} objects` : `"${bodies[0].name}"`} copied to Kept — undo doesn't touch ${bodies.length > 1 ? "them" : "it"}; drag ${bodies.length > 1 ? "them" : "it"} out of Kept (or ↩) to put ${bodies.length > 1 ? "them" : "it"} back`);
    }, (e) => this.fail(e));
  }

  /** Kept objects back into the model (one undo step: a group comes back whole, its name kept), selected — names kept if free. */
  private restoreKept(is: number[]): void {
    const ks = is.map((i) => this.kept[i]).filter(Boolean);
    if (!ks.length) return;
    this.endInteractions();
    const taken = new Set(this.doc.bodies.map((b) => b.name));
    const back = ks.map((k) => {
      const made = this.doc.makeBody(k.shape as never, k.name.replace(/\s+\d+$/, "") || "Object", k.kind as never) as Body;
      const name = taken.has(k.name) ? made.name : k.name;
      taken.add(name);
      return { ...k, id: made.id, name } as Body;
    });
    this.kept = this.kept.filter((k) => !ks.includes(k));
    const what = ks[0].group && ks.every((k) => k.group === ks[0].group) && ks.length > 1 ? `group ${ks[0].group}` : back.length > 1 ? `${back.length} objects` : back[0].name;
    this.doc.commit([...this.doc.bodies, ...back], `Back from Kept: ${what}`);
    this.setMode("body");
    this.setSelection(back.map((b) => ({ kind: "body", body: b.id, id: 0 })));
  }

  /** Kept objects thrown away (for good). */
  private dropKept(is: number[]): void {
    const ks = is.map((i) => this.kept[i]).filter(Boolean);
    if (!ks.length) return;
    this.kept = this.kept.filter((k) => !ks.includes(k));
    this.doc.dirty = true;
    this.updateTitle();
    this.renderOutliner();
    this.toast(ks.length > 1 ? `${ks.length} objects thrown away` : `"${ks[0].name}" thrown away`);
  }

  /** Kept's rows: each object — or a group's together (one row, its name and count). */
  private keptEntries(): { bodies: Body[]; idx: number[] }[] {
    const out: { bodies: Body[]; idx: number[] }[] = [], byGroup = new Map<string, { bodies: Body[]; idx: number[] }>();
    this.kept.forEach((k, i) => {
      const g = k.group ? byGroup.get(k.group) : undefined;
      if (g) return void (g.bodies.push(k), g.idx.push(i));
      const e = { bodies: [k], idx: [i] };
      if (k.group) byGroup.set(k.group, e);
      out.push(e);
    });
    return out;
  }

  /** Kept's header row in the Bodies panel (always there — the place to drop objects on). */
  private keptHeadRow(): HTMLElement {
    const head = (this.olKeptHead ??= Object.assign(document.createElement("div"), { className: "ol-group ol-kept ol-kept-head" }));
    const html = `<button class="ol-caret" title="${this.keptOpen ? "Fold" : "Unfold"}">${this.keptOpen ? "▾" : "▸"}</button><span class="ol-name" title="Drag objects here to keep a copy of them, out of the model — undo and redo don't touch it; drag it out again (or ↩) to put it back">Kept</span><span class="ol-count">${this.kept.length || ""}</span>`;
    if (this.olHtml.get(head) !== html) {
      head.innerHTML = html;
      this.olHtml.set(head, html);
    }
    head.classList.toggle("empty", !this.kept.length);
    return head;
  }

  /** A Kept row — an object, or a group's objects together: drag it out (or ↩) to put it back, × throws it away. */
  private keptRow(e: { bodies: Body[]; idx: number[] }): HTMLElement {
    const k = e.bodies[0], group = e.bodies.length > 1 || !!k.group;
    const kind = { solid: "Solid", face: "Flat face", mesh: "Mesh", path: "Path" }[k.kind];
    const swatch = group ? `<span class="ol-swatch" title="A group" style="${swatchStyle(this.doc.lookOf(k))}"></span>` : k.picture ? `<span class="ol-swatch pic">${ICONS.picture}</span>` : `<span class="ol-swatch${k.kind === "solid" ? "" : " " + k.kind}" title="${kind}" style="${k.kind === "path" ? "" : swatchStyle(this.doc.lookOf(k))}"></span>`;
    const name = group ? escapeHtml(k.group ?? k.name) : escapeHtml(k.name);
    const html = `${swatch}<span class="ol-name" title="${group ? `Group — ${e.bodies.length} objects` : kind} — kept: drag it out of Kept to put it back">${name}</span>${group ? `<span class="ol-count">${e.bodies.length}</span>` : ""}<button class="ol-kept-back" title="Put ${group ? "them" : "it"} back in the model">↩</button><button class="ol-kept-drop" title="Throw ${group ? "them" : "it"} away (for good)">×</button>`;
    let entry = this.olKeptRows.get(k);
    if (!entry) {
      const row = document.createElement("div");
      row.className = "ol-row ol-kept in-group";
      row.draggable = true;
      entry = { row, html: "" };
      this.olKeptRows.set(k, entry);
    }
    if (entry.html !== html) {
      entry.row.innerHTML = html;
      entry.html = html;
    }
    entry.row.dataset.kept = e.idx.join(",");
    return entry.row;
  }

  /** The auto groups seen (folded the first time — see olGroupOf). */
  private olAutoSeen = new Set<string>();

  /**
   * A body's group in the Bodies panel: its own, else — a path or a picture — the auto group of all of them (one eye /
   * lock for every path or picture; not in the model: it's how the panel lists them).
   */
  private olGroupOf(b: Body): string | undefined {
    return b.group ?? (b.picture ? AUTO_PICTURES : b.kind === "path" ? AUTO_PATHS : undefined);
  }
  /** Guide group rows (see Guide.group) by group name. */
  private olGuideGroups = new Map<string, HTMLElement>();
  /** The last row clicked (without Shift) in the Bodies panel: where a Shift+click range starts. */
  private olAnchor: number | null = null;
  private olBound = false;
  /** The body rows' ids in the panel's order (see renderOutliner); the row height and the spacers of a long list. */
  private olIds: number[] = [];
  private olRowH = 30;
  /** A body picked outside the Bodies panel: its row scrolled to the panel's middle at the next redraw (see setSelection). */
  private olScrollTo: number | null = null;
  /** A click in the panel is being handled (its picks don't scroll the panel). */
  private olFromPanel = false;
  private olSpacers: HTMLElement[] = [];

  private renderOutliner(): void {
    const el = $("outliner");
    if (!this.olBound) {
      this.olBound = true;
      // One delegated listener set instead of three listeners per row.
      const bodyOf = (e: Event) => {
        const row = (e.target as HTMLElement).closest<HTMLElement>(".ol-row");
        return row ? this.doc.get(Number(row.dataset.id)) ?? null : null;
      };
      const groupOf = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>(".ol-group")?.dataset.group ?? null;
      const members = (g: string) => this.doc.bodies.filter((b) => this.olGroupOf(b) === g);
      // (a click in the panel picks what's under the mouse: the list mustn't jump — see olScrollTo)
      // (cleared once the whole click is handled — not in a microtask: with a real mouse click the browser runs those
      // between one listener and the next, so it was cleared before the click below picked the row: the list jumped)
      el.addEventListener("click", () => {
        this.olFromPanel = true;
        setTimeout(() => (this.olFromPanel = false));
      }, true);
      el.addEventListener("click", (e) => {
        const t = e.target as HTMLElement;
        if (t.closest("input")) return;
        // Kept: fold / unfold, put back, throw away
        if (t.closest(".ol-kept-head")) {
          if (t.closest(".ol-caret") || t.closest(".ol-name")) {
            this.keptOpen = !this.keptOpen;
            this.renderOutliner();
          }
          return;
        }
        const keptRow = t.closest<HTMLElement>(".ol-row.ol-kept");
        if (keptRow) {
          const is = keptRow.dataset.kept!.split(",").map(Number);
          if (t.closest(".ol-kept-back")) this.restoreKept(is);
          else if (t.closest(".ol-kept-drop")) this.dropKept(is);
          return;
        }
        const sw = t.closest<HTMLElement>(".ol-look");
        if (sw) {
          const g = groupOf(e), b = bodyOf(e);
          return this.editLook(g !== null ? { group: g } : { body: b!.id }, sw);
        }
        const gg = t.closest<HTMLElement>(".ol-guides")?.dataset.guides;
        if (gg !== undefined) {
          if (t.closest(".ol-eye")) {
            if (!this.hiddenGuideGroups.delete(gg)) this.hiddenGuideGroups.add(gg);
            if (this.selGuideGroup === gg) this.selGuideGroup = null;
          } else {
            // Select the group's lines (lit in the viewport); clicking it again deselects.
            if (this.xf) this.stopTransform();
            this.selGuide = -1;
            this.selDim = -1;
            this.showDimensions();
            if (this.selection.length) this.setSelection([]);
            this.selGuideGroup = this.selGuideGroup === gg ? null : gg;
            if (this.selGuideGroup !== null) this.hint(`${gg}: ${this.doc.guides.filter((x) => x.group === gg).length} guide lines selected · Del removes them · the eye hides them`);
          }
          this.showGuides();
          return this.renderOutliner();
        }
        const g = groupOf(e);
        if (g !== null) {
          const ms = members(g);
          if (t.closest(".ol-caret")) {
            if (this.olCollapsed.has(g)) this.olCollapsed.delete(g);
            else this.olCollapsed.add(g);
            return this.renderOutliner();
          }
          if (t.closest(".ol-lock")) return this.lockBodies(ms.map((b) => b.id), !ms.every((b) => b.locked));
          const lockedIn = ms.filter((b) => b.locked);
          if (lockedIn.length && t.closest(".ol-edit, .ol-array, .ol-dup")) return this.toast(`${lockedIn.map((b) => b.name).join(", ")} ${lockedIn.length > 1 ? "are" : "is"} locked — unlock ${lockedIn.length > 1 ? "them" : "it"} first (the lock in the Bodies panel)`, "error");
          if (this.outlinerPick && !t.closest(".ol-eye")) {
            // (Union / Subtract... waiting for solids: the group's unlocked ones)
            const free = ms.filter((b) => !b.locked).map((b) => b.id);
            return free.length ? this.outlinerPick(free) : this.toast(`${g}: all locked — unlock them first`, "error");
          }
          if (t.closest(".ol-edit.off")) return this.toast(t.closest<HTMLElement>(".ol-edit")!.title, "error");
          if (t.closest(".ol-edit")) {
            // The pencil on a Text group: edit its text
            this.setMode("body");
            this.setSelection(ms.filter((b) => b.text).map((b) => ({ kind: "body", body: b.id, id: 0 })));
            return void this.startText(true);
          }
          if (t.closest(".ol-dup")) {
            // The copy icon: select the whole group and duplicate it (a new group, moved with the gizmo)
            this.setMode("body");
            this.setSelection(ms.map((b) => ({ kind: "body", body: b.id, id: 0 })));
            return this.run("edit.duplicate");
          }
          if (t.closest(".ol-array")) {
            // The array icon: select the group and change the array (or say why it can't be)
            const why = this.arrayOfGroup(g);
            if (typeof why === "string") return this.toast(why, "error");
            this.setMode("body");
            this.setSelection(ms.map((b) => ({ kind: "body", body: b.id, id: 0 })));
            return this.run("edit.arrayChange");
          }
          if (t.closest(".ol-eye")) {
            // Any shown → hide them all; all hidden → show them all.
            const hide = ms.some((b) => !this.hidden.has(b.id));
            if (hide && !this.sketchGiveBack(ms.map((b) => b.id), "hidden")) return;
            for (const b of ms) hide ? this.hidden.add(b.id) : this.hidden.delete(b.id);
            this.showHidden();
            return this.renderOutliner();
          }
          // The whole group (Shift / Ctrl: added to the selection, or taken out if it's all in) — its locked members left out.
          if (ms.every((b) => b.locked)) return this.toast(`${g}: all locked — the lock unlocks them`, "error");
          this.setMode("body");
          const items: SelItem[] = ms.filter((b) => !b.locked).map((b) => ({ kind: "body", body: b.id, id: 0 }));
          if (e.shiftKey || e.ctrlKey) {
            const all = items.every((it) => this.selection.some((s) => sameItem(s, it)));
            const rest = this.selection.filter((s) => !items.some((it) => sameItem(s, it)));
            this.setSelection(all ? rest : [...rest, ...items]);
          } else this.setSelection(items);
          return;
        }
        const b = bodyOf(e);
        if (!b) return;
        if (t.closest(".ol-lock")) return this.lockBodies([b.id], !b.locked);
        if (b.locked && !t.closest(".ol-eye")) {
          // A locked one: shown where it is (lit, its panel says so), not selected
          if (this.outlinerPick || (this.op?.spec.pickBody && !this.tool)) return this.toast(`${b.name} is locked — unlock it first (its lock)`, "error");
          if (this.xf) this.stopTransform();
          this.setSelection([]);
          this.located = b.id;
          return this.refreshSelection();
        }
        if (this.outlinerPick && !t.closest(".ol-eye")) return this.outlinerPick([b.id]);
        if (this.op?.spec.pickBody && !this.tool && !t.closest(".ol-eye")) return this.op.spec.pickBody(b.id);
        if (t.closest(".ol-eye")) {
          if (!this.hidden.has(b.id) && !this.sketchGiveBack([b.id], "hidden")) return;
          if (this.hidden.has(b.id)) this.hidden.delete(b.id);
          else this.hidden.add(b.id);
          this.showHidden();
          this.renderOutliner();
          return;
        }
        this.setMode("body");
        const item: SelItem = { kind: "body", body: b.id, id: 0 };
        const rows = this.olIds;
        if (e.shiftKey && this.olAnchor !== null && rows.includes(this.olAnchor)) {
          // Shift: every row from the last clicked one to this one, up or down (Ctrl+Shift: added to the selection).
          const [i, j] = [rows.indexOf(this.olAnchor), rows.indexOf(b.id)].sort((p, q) => p - q);
          const range: SelItem[] = rows.slice(i, j + 1).map((id) => ({ kind: "body", body: id, id: 0 }));
          const keep = e.ctrlKey ? this.selection.filter((s) => !range.some((it) => sameItem(s, it))) : [];
          return this.setSelection([...keep, ...range]);
        }
        this.olAnchor = b.id;
        if (e.shiftKey || e.ctrlKey) {
          const exists = this.selection.some((s) => sameItem(s, item));
          this.setSelection(exists ? this.selection.filter((s) => !sameItem(s, item)) : [...this.selection, item]);
        } else this.setSelection([item]);
      });
      // (a long list: the rows coming into view made as it scrolls)
      let queued = false;
      el.parentElement!.addEventListener("scroll", () => {
        if (queued || !el.querySelector(".ol-spacer")) return;
        queued = true;
        requestAnimationFrame(() => {
          queued = false;
          this.renderOutliner();
        });
      });
      // Drag objects into a group or out of it: a selected row drags all the selected ones. Dropped on a group's name: to
      // the end of that group (its top third: just before the group, out of it); on a row: next to it, in its group (or
      // in none); below the rows: to the end, out of any group.
      const panel = el.parentElement!;
      let mark: HTMLElement | null = null;
      const unmark = () => {
        mark?.classList.remove("drop-before", "drop-after", "drop-into");
        mark = null;
      };
      const dropAt = (e: DragEvent): { el: HTMLElement | null; cls: string; group: string | undefined; anchor: number | null; after: boolean; keep?: boolean } | null => {
        const t = e.target as HTMLElement, dragging = new Set(this.olDragIds ?? []);
        if (t.closest(".ol-guides, input")) return null;
        // (onto Kept — its header or rows: kept; a Kept row dragged anywhere else: put back)
        const onKept = t.closest(".ol-kept");
        if (this.olDragKept !== null) return onKept ? null : { el: null, cls: "", group: undefined, anchor: null, after: true };
        if (onKept) return { el: this.olKeptHead, cls: "drop-into", group: undefined, anchor: null, after: true, keep: true };
        const head = t.closest<HTMLElement>(".ol-group");
        if (head) {
          const g = head.dataset.group!, ms = this.doc.bodies.filter((b) => b.group === g), r = head.getBoundingClientRect();
          if (!ms.length) return null;
          if (e.clientY < r.top + r.height / 3) return { el: head, cls: "drop-before", group: undefined, anchor: (ms.find((b) => !dragging.has(b.id)) ?? ms[0]).id, after: false };
          return { el: head, cls: "drop-into", group: g, anchor: ms[ms.length - 1].id, after: true };
        }
        const row = t.closest<HTMLElement>(".ol-row");
        if (row) {
          const b = this.doc.get(Number(row.dataset.id));
          if (!b || dragging.has(b.id)) return null;
          const r = row.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
          return { el: row, cls: after ? "drop-after" : "drop-before", group: b.group, anchor: b.id, after };
        }
        return { el: null, cls: "", group: undefined, anchor: null, after: true };
      };
      el.addEventListener("dragstart", (e) => {
        const kr = (e.target as HTMLElement).closest<HTMLElement>(".ol-row.ol-kept");
        if (kr && e.dataTransfer) {
          this.olDragKept = kr.dataset.kept!.split(",").map(Number);
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", this.kept[this.olDragKept[0]]?.name ?? "");
          const n = this.olDragKept.length;
          this.olGhostStart(e, `${this.kept[this.olDragKept[0]]?.name ?? ""}${n > 1 ? ` +${n - 1}` : ""}`);
          return;
        }
        // (a group's header: the whole group — e.g. into Kept, or next to a row)
        const gh = (e.target as HTMLElement).closest<HTMLElement>(".ol-group[data-group]");
        if (gh && e.dataTransfer) {
          const g = gh.dataset.group!;
          this.olDragIds = this.doc.bodies.filter((x) => this.olGroupOf(x) === g).map((x) => x.id);
          this.olDragGroup = g;
          e.dataTransfer.effectAllowed = "move";
          const gname = isAutoGroup(g) ? (g === AUTO_PATHS ? "Paths" : "Pictures") : g;
          e.dataTransfer.setData("text/plain", gname);
          this.olGhostStart(e, `${gname} (${this.olDragIds.length})`);
          return;
        }
        const b = bodyOf(e);
        if (!b || !e.dataTransfer) return;
        this.olDragGroup = null;
        const sel = this.selectedBodyIds();
        this.olDragIds = sel.includes(b.id) ? this.doc.bodies.filter((x) => sel.includes(x.id)).map((x) => x.id) : [b.id];
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", this.olDragIds.map((id) => this.doc.get(id)?.name ?? "").join(", "));
        const n = this.olDragIds.length;
        this.olGhostStart(e, `${this.doc.get(this.olDragIds[0])?.name ?? ""}${n > 1 ? ` +${n - 1}` : ""}`);
      });
      panel.addEventListener("dragover", (e) => {
        if (!this.olDragIds && this.olDragKept === null) return;
        const at = dropAt(e);
        unmark();
        if (!at) return;
        e.preventDefault();
        e.dataTransfer!.dropEffect = "move";
        if (at.el) (mark = at.el).classList.add(at.cls);
      });
      panel.addEventListener("dragleave", (e) => {
        if (!panel.contains(e.relatedTarget as Node | null)) unmark();
      });
      panel.addEventListener("drop", (e) => {
        if (this.olDragKept !== null) {
          const is = this.olDragKept, at = dropAt(e);
          unmark();
          this.olDragKept = null;
          if (!at) return;
          e.preventDefault();
          return this.restoreKept(is);
        }
        const ids = this.olDragIds, at = ids && dropAt(e);
        unmark();
        if (!ids || !at) return;
        e.preventDefault();
        this.olDragIds = null;
        const dragged = this.olDragGroup;
        this.olDragGroup = null;
        if (at.keep) return this.keepBodies(ids);
        // (a whole group dragged: just moved there, still its own group — dropped on another group: after it, not into it)
        if (dragged !== null) return this.moveBodies(ids, isAutoGroup(dragged) ? undefined : dragged, at.anchor, at.after, isAutoGroup(dragged) ? "Move" : `Move group ${dragged}`);
        this.moveBodies(ids, at.group, at.anchor, at.after);
      });
      el.addEventListener("dragend", () => {
        unmark();
        this.olDragIds = null;
        this.olDragKept = null;
        this.olDragGroup = null;
      });
      el.addEventListener("dblclick", (e) => {
        const cell = (e.target as HTMLElement).closest(".ol-name");
        if (!cell) return;
        const g = groupOf(e);
        if (g !== null) return isAutoGroup(g) ? undefined : this.renameGroup(g, cell);
        const b = bodyOf(e);
        if (b) this.rename(b, cell);
      });
    }
    const selected = new Set(this.selection.map((s) => s.body));
    const guideGroups = new Map<string, number>();
    for (const g of this.doc.guides) if (g.group !== undefined) guideGroups.set(g.group, (guideGroups.get(g.group) ?? 0) + 1);
    // (while sketching: every object too — solids' eyes / locks at hand to see the sketch past them; only face objects
    // and paths drag onto the sketch, dropIntoSketch; Kept not shown)
    const sketching = this.tool instanceof SketchTool;
    const listed = this.doc.bodies;
    if (sketching && !listed.length && !guideGroups.size) {
      this.olRows.clear();
      this.olGroups.clear();
      this.olGuideGroups.clear();
      el.innerHTML = `<div class="ol-empty">No face objects or paths yet — Exit Sketch makes them from what you draw.</div>`;
      return;
    }
    if (!this.doc.bodies.length && !guideGroups.size && !this.kept.length) {
      this.olRows.clear();
      this.olGroups.clear();
      this.olGuideGroups.clear();
      el.innerHTML = `<div class="ol-empty">No bodies yet.<br>Press <kbd>B</kbd> to draw a box.</div>`;
      return;
    }
    el.querySelector(".ol-empty")?.remove();
    // Rows in document order; a group's header where its first member is, its members right under it. Each row is made
    // (or brought up to date) only when it's on the page: a long list shows just the rows in view (see OL_VIRTUAL_MIN).
    const order: (() => HTMLElement)[] = [];
    /** The body rows' ids in that order (for a Shift+click range: most rows may not be on the page). */
    const ids: number[] = [];
    /** Each body's place in `order` (in a folded group: its group's row) — for olScrollTo. */
    const placeOf = new Map<number, number>();
    const live = new Set<number>(), liveGroups = new Set<string>();
    const members = new Map<string, Body[]>();
    for (const b of listed) {
      const g = this.olGroupOf(b);
      if (g) (members.get(g) ?? members.set(g, []).get(g)!).push(b);
    }
    const bodyRow = (b: Body): HTMLElement => {
      const hidden = this.hidden.has(b.id);
      const look = this.doc.lookOf(b), lk = `${look.color}:${look.opacity}`;
      let entry = this.olRows.get(b.id);
      if (!entry || entry.body !== b || entry.hidden !== hidden || entry.lk !== lk) { // (a lock change: a new body object)
        const row = entry?.row ?? document.createElement("div");
        row.className = "ol-row";
        row.draggable = true; // (into a group or out of one — see dropAt)
        row.dataset.id = String(b.id);
        const kind = { solid: "Solid", face: "Flat face", mesh: "Mesh (STL)", path: "Path (open lines from a sketch)" }[b.kind];
        // (a path's lines keep their colour: no look)
        const swatch = b.picture
          ? `<span class="ol-swatch pic ol-look" title="Picture · click: opacity" style="opacity:${Math.max(0.3, look.opacity ?? 1)}">${ICONS.picture}</span>`
          : b.kind === "path"
          ? `<span class="ol-swatch path" title="${kind}"></span>`
          : `<span class="ol-swatch ol-look${b.kind === "solid" ? "" : " " + b.kind}" title="${kind} · click: colour and opacity" style="${swatchStyle(look)}"></span>`;
        const lock = `<button class="ol-lock${b.locked ? " on" : ""}" title="${b.locked ? "Locked: can't be selected or changed, clicks go through it — click to unlock" : "Lock: can't be selected or changed, clicks go through it (still snapped to)"}">${b.locked ? ICONS.lock : ICONS.unlock}</button>`;
        row.innerHTML = `${swatch}<span class="ol-name">${escapeHtml(b.name)}</span>${lock}<button class="ol-eye" title="Show/hide">${hidden ? ICONS.eyeOff : ICONS.eye}</button>`;
        entry = { row, body: b, hidden, lk };
        this.olRows.set(b.id, entry);
      }
      const row = entry.row;
      row.classList.toggle("selected", selected.has(b.id));
      row.classList.toggle("located", this.located === b.id);
      row.classList.toggle("locked", !!b.locked);
      row.classList.toggle("hidden", hidden);
      const og = this.olGroupOf(b);
      row.classList.toggle("in-group", !!og);
      row.classList.toggle("ol-tint-paths", og === AUTO_PATHS);
      row.classList.toggle("ol-tint-pics", og === AUTO_PICTURES);
      return row;
    };
    const groupAt = (g: string) => {
      liveGroups.add(g);
      const ms = members.get(g)!;
      const open = !this.olCollapsed.has(g);
      for (const m of ms) live.add(m.id); // (folded: kept, just not shown)
      for (const m of ms) placeOf.set(m.id, order.length); // (folded: its group's row)
      order.push(() => this.groupRow(g, ms, open, selected));
      if (open) for (const m of ms) {
        ids.push(m.id);
        placeOf.set(m.id, order.length);
        order.push(() => bodyRow(m));
      }
    };
    for (const b of listed) {
      const g = this.olGroupOf(b);
      if (!g) {
        live.add(b.id);
        ids.push(b.id);
        placeOf.set(b.id, order.length);
        order.push(() => bodyRow(b));
        continue;
      }
      if (liveGroups.has(g) || isAutoGroup(g)) continue; // (listed with its group; the auto ones at the end)
      groupAt(g);
    }
    // (all the paths, all the pictures: at the end — folded the first time)
    for (const g of [AUTO_PATHS, AUTO_PICTURES]) {
      if (!members.has(g)) continue;
      if (!this.olAutoSeen.has(g)) {
        this.olAutoSeen.add(g);
        this.olCollapsed.add(g);
      }
      groupAt(g);
    }
    // Guide groups (more than 4 guides from one Guide tool run), after the bodies.
    for (const [g, n] of guideGroups) order.push(() => this.guideGroupRow(g, n));
    // Kept, last (not while sketching): its header always — the place to drop objects on — and its objects
    if (!sketching) {
      order.push(() => this.keptHeadRow());
      if (this.keptOpen) for (const en of this.keptEntries()) order.push(() => this.keptRow(en));
      for (const k of [...this.olKeptRows.keys()]) if (!this.kept.includes(k)) this.olKeptRows.delete(k);
    }
    for (const g of [...this.olGuideGroups.keys()]) if (!guideGroups.has(g)) this.olGuideGroups.delete(g);
    for (const g of [...this.hiddenGuideGroups]) if (!guideGroups.has(g)) this.hiddenGuideGroups.delete(g);
    this.olIds = ids;
    // Selected outside the panel: that row to the panel's middle (or as near as the list's ends let it) — by its place, as
    // in a long list its row may not be on the page yet (the rows in view are made after this, from the new scroll)
    const scrollTo = this.olScrollTo !== null ? placeOf.get(this.olScrollTo) : undefined;
    this.olScrollTo = null;
    if (scrollTo !== undefined) {
      const sc = el.parentElement!;
      sc.scrollTop = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop + scrollTo * this.olRowH
        - (sc.clientHeight - this.olRowH) / 2;
    }
    // A long list: only the rows in view (and a few more each way) on the page, spacers for the rest
    let rows: HTMLElement[], above = 0, below = 0;
    if (order.length <= OL_VIRTUAL_MIN) rows = order.map((make) => make());
    else {
      // (the panel scrolls, the list in it: how far the list's top is above the panel's, and the panel's height)
      const sc = el.parentElement!, top = Math.max(0, sc.getBoundingClientRect().top - el.getBoundingClientRect().top);
      const h = this.olRowH, last = Math.min(order.length, Math.ceil((top + sc.clientHeight) / h) + 15);
      const first = Math.max(0, Math.min(Math.floor(top / h) - 15, last - Math.ceil(sc.clientHeight / h) - 30));
      rows = order.slice(first, last).map((make) => make());
      [above, below] = [first * h, (order.length - last) * h];
    }
    const spacer = (k: 0 | 1, px: number): HTMLElement[] => {
      if (!px) return [];
      const sp = (this.olSpacers[k] ??= Object.assign(document.createElement("div"), { className: "ol-spacer" }));
      sp.style.height = `${px}px`;
      return [sp];
    };
    const shownRows = [...spacer(0, above), ...rows, ...spacer(1, below)];
    // Keep DOM order in sync (no-op when already correct); rows out of view and folded members leave the DOM.
    let prev: Element | null = null;
    for (const row of shownRows) {
      const want: Element | null = prev ? prev.nextElementSibling : el.firstElementChild;
      if (want !== row) el.insertBefore(row, want);
      prev = row;
    }
    const shown = new Set<Element>(shownRows);
    for (const child of [...el.children]) if (!shown.has(child)) child.remove();
    // (the row height — from one row's top to the next's, margins included: what the spacers stand for)
    // (it was only guessed — or the font size changed: the spacers again, with the real height)
    if (rows.length > 1 && rows[1].offsetTop > rows[0].offsetTop) {
      const h = rows[1].offsetTop - rows[0].offsetTop, again = above + below > 0 && Math.abs(h - this.olRowH) > 0.5;
      this.olRowH = h;
      if (again) return this.renderOutliner();
    }
    // (exactly to its row, now it's on the page — the place × row height above was near enough to bring it here)
    if (scrollTo !== undefined) {
      const row = rows[scrollTo - (order.length > OL_VIRTUAL_MIN ? Math.round(above / this.olRowH) : 0)], sc = el.parentElement!;
      if (row) {
        const r = row.getBoundingClientRect();
        sc.scrollTop += r.top + r.height / 2 - (sc.getBoundingClientRect().top + sc.clientTop + sc.clientHeight / 2);
      }
    }
    for (const id of [...this.olRows.keys()]) if (!live.has(id)) this.olRows.delete(id);
    for (const g of [...this.olGroups.keys()]) if (!liveGroups.has(g)) this.olGroups.delete(g);
    for (const g of [...this.olCollapsed]) if (!liveGroups.has(g)) this.olCollapsed.delete(g);
  }

  /** A group's header row in the Bodies panel (made once, brought up to date). */
  /** The HTML last put in a group row (see groupRow). */
  private olHtml = new WeakMap<HTMLElement, string>();

  private groupRow(g: string, ms: Body[], open: boolean, selected: Set<number>): HTMLElement {
    {
      const allHidden = ms.every((x) => this.hidden.has(x.id)), allLocked = ms.every((x) => x.locked);
      let head = this.olGroups.get(g);
      if (!head) {
        head = document.createElement("div");
        head.className = "ol-group";
        head.dataset.group = g;
        head.draggable = true; // (the whole group — into Kept, or next to a row)
        this.olGroups.set(g, head);
      }
      // Made by Array copy: an icon to change it (dimmed, saying why, once it can't be)
      const arr = this.arrayOfGroup(g);
      const round = arr !== null && !![...this.doc.arrays].reverse().find((r) => r.group === g)?.circular, arrIcon = round ? ICONS.circular : ICONS.array;
      const arrBtn = arr === null ? "" : typeof arr === "string"
        ? `<button class="ol-array off" title="${escapeHtml(arr)}">${arrIcon}</button>`
        : `<button class="ol-array" title="${round ? `Circular copy (${arr.n} round)` : `Array copy (${arr.n} in a row)`}: click to change it">${arrIcon}</button>`;
      // Made by the Text tool: a pencil to edit its text (dimmed, saying why, once it can't be)
      const why = ms.some((x) => x.text) ? this.textEditable(g, ms) : null;
      const editBtn = !ms.some((x) => x.text) ? "" : why ? `<button class="ol-edit off" title="${escapeHtml(why)}">${ICONS.edit}</button>` : `<button class="ol-edit" title="Edit the text">${ICONS.edit}</button>`;
      const gl = this.doc.groupLooks[g] ?? {};
      const lockBtn = allLocked ? `<button class="ol-lock on" title="All locked — click to unlock them">${ICONS.lock}</button>` : `<button class="ol-lock" title="Lock the group: its solids can't be selected or changed">${ICONS.unlock}</button>`;
      const eyeBtn = `<button class="ol-eye" title="Show/hide the group">${allHidden ? ICONS.eyeOff : ICONS.eye}</button>`;
      // (all the paths / pictures: listed together — one eye, one lock; no colour, copy or rename: not a group of the model)
      const auto = g === AUTO_PATHS ? "Paths" : g === AUTO_PICTURES ? "Pictures" : null;
      const html = auto
        ? `<button class="ol-caret" title="${open ? "Fold" : "Unfold"}">${open ? "▾" : "▸"}</button>${g === AUTO_PATHS ? `<span class="ol-swatch path" title="All the paths not in a group of their own"></span>` : `<span class="ol-swatch pic" title="All the pictures not in a group of their own">${ICONS.picture}</span>`}<span class="ol-name ol-auto" title="Click: select them all · the eye / lock: all of them">${auto}</span><span class="ol-count">${ms.length}</span>${lockBtn}${eyeBtn}`
        : `<button class="ol-caret" title="${open ? "Fold" : "Unfold"}">${open ? "▾" : "▸"}</button><span class="ol-swatch ol-look" title="The group's colour and opacity (members without their own take it) · click to change" style="${swatchStyle(gl)}"></span><span class="ol-name" title="Click: select the group · double-click: rename">${escapeHtml(g)}</span><span class="ol-count">${ms.length}</span>${editBtn}${arrBtn}<button class="ol-dup" title="Copy the group (Shift+D): its copies as a new group">${ICONS.duplicate}</button>${lockBtn}${eyeBtn}`;
      // (against the last one set, not innerHTML — the browser writes that back its own way, so it never matched: the row was
      // made again on each redraw, the name under the mouse too — a click's redraw lost the double-click, no rename)
      if (this.olHtml.get(head) !== html && !head.querySelector("input")) {
        head.innerHTML = html;
        this.olHtml.set(head, html);
      }
      head.classList.toggle("selected", ms.every((x) => selected.has(x.id)));
      head.classList.toggle("hidden", allHidden);
      head.classList.toggle("ol-tint-paths", g === AUTO_PATHS);
      head.classList.toggle("ol-tint-pics", g === AUTO_PICTURES);
      return head;
    }
  }

  /** A guide group's row in the Bodies panel. */
  private guideGroupRow(g: string, n: number): HTMLElement {
    {
      let head = this.olGuideGroups.get(g);
      if (!head) {
        head = document.createElement("div");
        head.className = "ol-group ol-guides";
        head.dataset.guides = g;
        this.olGuideGroups.set(g, head);
      }
      const hidden = this.hiddenGuideGroups.has(g);
      const html = `<span class="ol-swatch guide" title="Guide lines"></span><span class="ol-name" title="Click: select its guide lines (Del removes them)">${escapeHtml(g)}</span><span class="ol-count">${n}</span><button class="ol-eye" title="Show/hide these guide lines">${hidden ? ICONS.eyeOff : ICONS.eye}</button>`;
      if (this.olHtml.get(head) !== html) {
        head.innerHTML = html;
        this.olHtml.set(head, html);
      }
      head.classList.toggle("selected", this.selGuideGroup === g);
      head.classList.toggle("hidden", hidden);
      return head;
    }
  }

  /** Double-click a group's name: rename it (all its members move to the new name; one undo step). */
  private renameGroup(group: string, cell: Element): void {
    const input = document.createElement("input");
    input.value = group;
    cell.replaceChildren(input);
    input.focus();
    input.select();
    let done = false;
    const commit = (save: boolean) => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      const taken = name !== group && this.doc.bodies.some((b) => b.group === name);
      if (save && taken) this.toast(`There is already a group called "${name}"`, "error");
      if (save && name && name !== group && !taken) {
        if (this.olCollapsed.delete(group)) this.olCollapsed.add(name);
        this.olGroups.delete(group);
        const { [group]: look, ...looks } = this.doc.groupLooks;
        this.doc.commit(this.doc.bodies.map((b) => (b.group === group ? { ...b, group: name } : b)), "Rename group", this.doc.guides, this.doc.dimensions, this.doc.arrays, look ? { ...looks, [name]: look } : this.doc.groupLooks);
      } else {
        const head = this.olGroups.get(group);
        if (head) {
          head.replaceChildren(); // (redrawn below)
          this.olHtml.delete(head);
        }
        this.renderOutliner();
      }
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") commit(true);
      if (e.key === "Escape") commit(false);
    });
    input.addEventListener("blur", () => commit(true));
  }

  /**
   * The colour / opacity pop-up of a body's swatch (several selected: all of them) or a group's. Changes show at once;
   * closing it (a click elsewhere, Enter) makes them one undo step, Esc takes them back. A group's colour goes to its
   * members without their own; if some have their own, YDDD asks whether it goes to all of them.
   */
  private editLook(target: { body: number } | { group: string }, anchor: HTMLElement): void {
    document.getElementById("look-pop")?.remove();
    const group = "group" in target ? target.group : null;
    const body = "body" in target ? this.doc.get(target.body) : undefined;
    if (!group && !body) return;
    const sel = this.selectedBodyIds();
    const ids = body ? (sel.includes(body.id) && sel.length > 1 ? sel : [body.id]).filter((id) => this.doc.get(id)?.kind !== "path") : [];
    const members = group ? this.doc.bodies.filter((b) => b.group === group) : [];
    // The bodies being coloured are deselected: the selection's gold fill would hide the colour (e.g. a box just drawn).
    const coloured = new Set(group ? members.map((b) => b.id) : ids);
    if (this.selection.some((s) => coloured.has(s.body))) this.setSelection(this.selection.filter((s) => !coloured.has(s.body)));
    const start: Look = group ? (this.doc.groupLooks[group] ?? {}) : (body!.look ?? {});
    const shown = group ? start : this.doc.lookOf(body!);
    const plain = body?.kind === "face" ? "#6f9bd1" : "#9aa5b1";
    /** What it shows without a look of its own: a member, its group's. */
    const inherited: Look = body?.group ? (this.doc.groupLooks[body.group] ?? {}) : {};
    let look: Look = { ...start };
    const pop = document.createElement("div");
    pop.id = "look-pop";
    pop.className = "popup-menu look-pop";
    const title = group ? `Group: ${group}` : ids.length > 1 ? `${ids.length} objects` : body!.name;
    const op = Math.round((shown.opacity ?? 1) * 100);
    // A picture: its image's colours — only how see-through it is
    const pictures = !group && ids.every((id) => this.doc.get(id)?.picture);
    pop.innerHTML = pictures
      ? `<h5>${escapeHtml(title)}</h5><label class="look-field">Opacity <input type="range" class="look-op" min="10" max="100" step="5" value="${op}"><span class="look-pct">${op} %</span></label><input type="color" class="look-color" hidden><button class="look-reset">Full opacity</button>`
      : `<h5>${escapeHtml(title)}</h5>` +
      `<div class="look-presets">${LOOK_PRESETS.map((c) => `<button class="look-preset" data-c="${c}" style="background:${c}" title="${c}"></button>`).join("")}</div>` +
      (recentColors().length ? `<div class="look-sub">Recent</div><div class="look-presets look-recent">${recentColors().map((c) => `<button class="look-preset" data-c="${c}" style="background:${c}" title="${c}"></button>`).join("")}</div>` : "") +
      `<label class="look-field">Colour <input class="look-hex" value="${shown.color ?? plain}" maxlength="7" spellcheck="false" title="Hex colour code (#rrggbb) — type one, Enter applies"><input type="color" class="look-color" value="${shown.color ?? plain}"></label>` +
      `<label class="look-field">Opacity <input type="range" class="look-op" min="10" max="100" step="5" value="${op}"><span class="look-pct">${op} %</span></label>` +
      `<button class="look-reset">${group ? "No group colour (members: their own / default)" : body!.group ? "Use the group's colour" : "Default colour"}</button>`;
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect(), pr = pop.getBoundingClientRect();
    pop.style.left = `${Math.max(4, Math.min(r.left - pr.width - 8, innerWidth - pr.width - 4))}px`;
    pop.style.top = `${Math.min(r.top - 8, innerHeight - pr.height - 4)}px`;
    const colorIn = pop.querySelector<HTMLInputElement>(".look-color")!, opIn = pop.querySelector<HTMLInputElement>(".look-op")!;
    // The hex code beside the picker: follows the colour as it's dragged, a swatch's under the mouse, takes a typed one
    const hexIn = pop.querySelector<HTMLInputElement>(".look-hex");
    const hexOf = (v: string): string | null => {
      const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(v.trim());
      if (!m) return null;
      const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
      return `#${h.toLowerCase()}`;
    };
    const showHex = (v: string) => {
      if (hexIn && document.activeElement !== hexIn) hexIn.value = v;
    };
    pop.addEventListener("pointerover", (e) => {
      const c = (e.target as HTMLElement).closest<HTMLElement>(".look-preset")?.dataset.c;
      showHex(c ?? colorIn.value);
    });
    hexIn?.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== "Escape") e.stopPropagation(); // typing isn't a shortcut
    });
    hexIn?.addEventListener("blur", () => (hexIn.value = colorIn.value));
    /** The bodies and group looks with `look` applied (`all`: also to the group's members with their own). */
    const result = (all: boolean) => {
      const clean = (l: Look): Look | undefined => {
        // (100 % is only kept against a see-through group)
        const op = l.opacity !== undefined && (l.opacity < 1 || inherited.opacity !== undefined) ? { opacity: l.opacity } : {};
        const out: Look = { ...(l.color ? { color: l.color } : {}), ...op };
        return out.color || out.opacity !== undefined ? out : undefined;
      };
      const withLook = (b: Body, l: Look | undefined): Body => {
        const { look: _old, ...rest } = b;
        return (l ? { ...rest, look: l } : rest) as Body;
      };
      if (!group) {
        const set = new Set(ids), l = clean(look);
        return { bodies: this.doc.bodies.map((b) => (set.has(b.id) ? withLook(b, l) : b)), looks: this.doc.groupLooks };
      }
      const { [group]: _g, ...rest } = this.doc.groupLooks;
      const l = clean(look);
      const looks = l ? { ...rest, [group]: l } : rest;
      if (!all) return { bodies: this.doc.bodies, looks };
      // All members: their own colour / opacity goes where the group's changed.
      const cc = look.color !== start.color, oc = look.opacity !== start.opacity;
      const bodies = this.doc.bodies.map((b) => {
        if (b.group !== group || !b.look) return b;
        return withLook(b, clean({ color: cc ? undefined : b.look.color, opacity: oc ? undefined : b.look.opacity }));
      });
      return { bodies, looks };
    };
    const preview = () => {
      const { bodies, looks } = result(true);
      this.viewport.setLooks(new Map(bodies.map((b) => [b.id, lookOf(b, looks)])));
      colorIn.value = look.color ?? inherited.color ?? plain;
      showHex(colorIn.value);
      const pct = Math.round((look.opacity ?? inherited.opacity ?? 1) * 100);
      opIn.value = String(pct);
      pop.querySelector(".look-pct")!.textContent = `${pct} %`;
    };
    pop.addEventListener("input", (e) => {
      if (e.target === colorIn) look = { ...look, color: colorIn.value };
      if (hexIn && e.target === hexIn) {
        const c = hexOf(hexIn.value);
        if (!c) return; // (half typed)
        look = { ...look, color: c };
      }
      if (e.target === opIn) look = { ...look, opacity: Number(opIn.value) / 100 };
      preview();
    });
    pop.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      const c = t.closest<HTMLElement>(".look-preset")?.dataset.c;
      if (c) look = { ...look, color: c };
      if (t.closest(".look-reset")) look = {};
      preview();
    });
    let done = false;
    const close = async (keep: boolean) => {
      if (done) return;
      done = true;
      pop.remove();
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
      const same = look.color === start.color && (look.opacity ?? 1) === (start.opacity ?? 1);
      if (!keep || same) return this.viewport.setLooks(new Map(this.doc.bodies.map((b) => [b.id, this.doc.lookOf(b)])));
      let all = true;
      if (group) {
        const cc = look.color !== start.color, oc = (look.opacity ?? 1) !== (start.opacity ?? 1);
        const own = members.filter((b) => (cc && b.look?.color) || (oc && b.look?.opacity !== undefined));
        if (own.length) {
          const what = cc && oc ? "colour and opacity" : cc ? "colour" : "opacity";
          const choice = await window.yddd.ask({
            message: `Apply the ${what} to all ${members.length} members of "${group}"?`,
            detail: `${own.length} of them ${own.length === 1 ? "has its" : "have their"} own ${what}: ${own.slice(0, 5).map((b) => b.name).join(", ")}${own.length > 5 ? "…" : ""}.`,
            buttons: ["Apply to all members", `Only the ${members.length - own.length} without their own`, "Cancel"],
          });
          if (choice === 2) return this.viewport.setLooks(new Map(this.doc.bodies.map((b) => [b.id, this.doc.lookOf(b)])));
          all = choice === 0;
        }
      }
      const { bodies, looks } = result(all);
      this.doc.commit(bodies, group ? `Colour of ${group}` : "Colour", this.doc.guides, this.doc.dimensions, this.doc.arrays, looks);
      // A custom colour applied (not a preset): first in the Recent row
      const c = look.color?.toLowerCase();
      if (c && c !== start.color?.toLowerCase() && !LOOK_PRESETS.includes(c))
        localStorage.setItem(RECENT_COLORS_KEY, JSON.stringify([c, ...recentColors().filter((x) => x.toLowerCase() !== c)].slice(0, RECENT_COLORS_MAX)));
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" && e.key !== "Enter") return;
      e.preventDefault();
      e.stopPropagation();
      void close(e.key === "Enter");
    };
    const onDown = (e: PointerEvent) => {
      if (!pop.contains(e.target as Node)) void close(true);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
  }

  private rename(body: Body, cell: Element): void {
    const input = document.createElement("input");
    input.value = body.name;
    cell.replaceChildren(input);
    input.focus();
    input.select();
    let done = false;
    const commit = (save: boolean) => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      if (save && name && name !== body.name) {
        this.doc.commit(this.doc.bodies.map((b) => (b.id === body.id ? { ...b, name } : b)), "Rename");
      } else {
        const cached = this.olRows.get(body.id);
        if (cached) cached.hidden = !cached.hidden; // mark stale so the row is re-rendered in place
        this.renderOutliner();
      }
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") commit(true);
      if (e.key === "Escape") commit(false);
    });
    input.addEventListener("blur", () => commit(true));
  }

  private renderProps(): void {
    const el = $("props");
    const sel = this.selection;
    const tip = (html: string) => `<div class="tip">${html}</div>`;
    // A hint's keys and words, clicked anywhere: runs the command (as the keys do).
    const job = (cmd: string, keys: string, label: string) => `<span class="tip-job" data-cmd="${cmd}">${keys ? keys.split(" ").map((k) => `<kbd>${k}</kbd>`).join(" ") + " " : ""}${label}</span>`;
    const found = !sel.length && this.located !== null ? this.doc.get(this.located) : undefined;
    if (found) {
      el.innerHTML = `<table><tr><td>Name</td><td>${escapeHtml(found.name)}</td></tr><tr><td>Locked</td><td>yes</td></tr></table>` +
        tip(`Can't be selected or changed — clicks go through it (it's still snapped to) · ${job("body.unlock", "", "unlock it")}`);
      return;
    }
    const dot = !sel.length ? this.dots[this.selDot] : undefined;
    if (dot) {
      const b = this.doc.get(dot.body);
      const rows = [["Selected", dot.tip ? (dot.tip.cone ? "Cone's tip" : "Pointed tip") : "Face's centre point"], ...(b ? [["Solid", escapeHtml(b.name)]] : [])];
      el.innerHTML = `<table>${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join("")}</table>` +
        tip(`${dot.tip ? job("op.fillet", "F", "round the tip") : job("xf.move", "G", "pull the face to a point (cone / pyramid)")} · <kbd>Esc</kbd> deselect`);
      return;
    }
    if (!sel.length) {
      el.innerHTML = `<div class="muted">Nothing selected</div>` +
        tip(`Solids: ${job("tool.box", "B B", "box")} · ${job("tool.cylinder", "B C", "cylinder")} · ${job("tool.sphere", "B S", "sphere")} · ${job("tool.cone", "B O", "cone")}<br>Faces: ${job("tool.rectangle", "A A", "rectangle")} · ${job("tool.circle", "A C", "circle")} · ${job("tool.polygon", "A P", "polygon")} · ${job("tool.text", "T", "text")} → ${job("op.pushpull", "P", "push/pull")}<br>${job("mode.body", "1", "solid")} · ${job("mode.face", "2", "face")} · ${job("mode.edge", "3", "edge mode")}<br>${job("help.shortcuts", "F1", "all shortcuts")}`);
      return;
    }
    const kind = sel[0].kind;
    const rows: [string, string][] = [];
    let hints = "";
    if (kind === "body") {
      rows.push(["Objects", String(sel.length)]);
      if (sel.length === 1) {
        const b = this.doc.get(sel[0].body);
        if (b) {
          // (its drawn box only with a spline face: the exact one can take ~0.7 s there, on every click — elsewhere it's
          // quick, and the drawn one can be 0.01 mm short, e.g. a sphere's)
          // (a native body: its facts — the box once its full facts are in, its drawn box till then)
          const isAnalytic = (types: string[]) => types.every((t) => ["PLANE", "CYLINDER", "CONE", "SPHERE", "TORUS"].includes(t));
          const nat = isBrep(b) ? mn.nativeFacts(b.shape, () => this.selection === sel && this.renderProps(), isAnalytic) : null;
          const analytic = isBrep(b) && isAnalytic(nat ? nat.types : b.shape.faces.map((f) => f.geomType));
          const drawn = analytic && !(nat && !nat.box) ? null : this.viewport.drawnBox(b.id)?.getSize(new THREE.Vector3());
          // (a native body neither drawn yet nor its box in — one just back from Kept, a hidden one: its box asked of the
          // doc kernel, "…" till it comes; boundingSize would read a replicad copy — the old WASM kernel loaded, and
          // thrown "loading now" meanwhile)
          const natBox = drawn || !nat || !isBrep(b) ? null : nat.box ?? mn.nativeFacts(b.shape, () => this.selection === sel && this.renderProps(), () => true)?.box ?? null;
          const size = drawn ? drawn.toArray() : natBox ? [0, 1, 2].map((k) => natBox[1][k] - natBox[0][k]) : nat ? null : boundingSize(b.shape);
          rows.unshift(["Name", escapeHtml(b.name)], ["Type", b.kind === "face" ? "Flat face" : b.kind === "mesh" ? "Mesh (STL)" : "Solid"]);
          rows.push(["Size", size ? size.map((x) => fmt(x)).join(" × ") : "…"]);
          if (b.kind === "mesh") rows.push(["Triangles", b.shape.triangleCount.toLocaleString()]);
          else if (b.kind === "path") rows.push(["Lines / arcs", String(b.shape.edges.length)]);
          else if (nat) rows.push(["Faces", String(nat.faces)], ["Edges", String(nat.edges)]);
          else rows.push(["Faces", String(b.shape.faces.length)], ["Edges", String(b.shape.edges.length - seamEdgeIds(b.shape).size)]);
        }
        hints = b?.kind === "face"
          ? `${job("op.pushpull", "P", "push/pull into a new solid")} · ${job("xf.move", "G", "move")} · ${job("xf.rotate", "R", "rotate")} · ${job("xf.scale", "S", "scale")}`
          : b?.kind === "mesh"
          ? `${job("xf.move", "G", "move")} · ${job("xf.rotate", "R", "rotate")} · ${job("xf.scale", "S", "scale")} · ${job("op.cut", "C", "cut by guide")} · ${job("op.fillet", "F", "fillet all edges")} · ${job("edit.duplicate", "Shift+D", "duplicate")}<br>A mesh: its edges (Edge mode) filleted / chamfered, cut, booleans — no Push/Pull, Shell, exact sizes`
          : `${job("xf.move", "G", "move")} · ${job("xf.rotate", "R", "rotate")} · ${job("xf.scale", "S", "scale")} · ${job("op.cut", "C", "cut by guide")} · ${job("op.fillet", "F", "fillet all edges")} · ${job("edit.duplicate", "Shift+D", "duplicate")}`;
        if (b?.group) hints += `<br>Double-click it: its whole group (${escapeHtml(b.group)})`;
      } else {
        hints = `${job("bool.union", "Shift+U", "union")} · ${job("bool.subtract", "−", "subtract")} · ${job("bool.intersect", "Shift+I", "intersect")}<br>(first selected = target — or right-click one: a menu, that one the target)`;
        // A whole array group (changed with its icon in the Bodies panel): what it is, or why it can't be changed now.
        const rec = this.arrayToChange(sel.map((s) => s.body));
        if (rec) rows.unshift(typeof rec !== "string" && rec.circular
          ? ["Circular copy", `${escapeHtml(rec.group)} · ${rec.n} round the ${escapeHtml(rec.circular.name)}${Math.abs(Math.abs(rec.circular.angle) - 360) < 1e-9 ? "" : ` over ${fmt(rec.circular.angle)}°`}`]
          : ["Array", typeof rec === "string" ? escapeHtml(rec) : `${escapeHtml(rec.group)} · ${rec.n} in a row`]);
      }
    } else if (kind === "face") {
      rows.push(["Faces", String(sel.length)]);
      if (sel.length === 1) {
        const b = this.doc.get(sel[0].body);
        const f = b && isBrep(b) && (isNShape(b.shape) ? mn.nativeFace(b.shape, sel[0].id) : findFace(b.shape, sel[0].id));
        if (b) rows.push([b.kind === "face" ? "Flat face" : "Solid", escapeHtml(b.name)]);
        if (f) rows.push(["Surface", f.geomType]);
      }
      hints = `${job("op.pushpull", "P", "push/pull (flat face → new solid)")} · ${job("op.shell", "H", "shell (opens selected faces)")} · ${job("op.offset", "O", "offset")} · ${job("op.fillet", "F", "round its edges")} · ${job("edit.delete", "Del", "take off (a fillet / chamfer: the sharp edge back)")}<br>Double-click a side face: the whole side wall`;
    } else {
      // (a path's lines — picked whole in Edge mode: it's the path)
      const paths = [...new Set(sel.map((s) => s.body))].map((id) => this.doc.get(id));
      if (paths.every((b) => b?.kind === "path")) {
        rows.push([paths.length === 1 ? "Path" : "Paths", paths.length === 1 ? escapeHtml(paths[0]!.name) : String(paths.length)]);
        rows.push(["Lines / arcs", String(sel.length)]);
        hints = `${job("xf.move", "G", "move")} · ${job("op.sweep", "S W", "sweep a face along it")} · ${job("edit.delete", "Del", "delete")}`;
      } else {
        rows.push(["Edges", String(sel.length)]);
        hints = `${job("op.fillet", "F", "fillet")} · ${job("op.chamfer", "Shift+F", "chamfer")} · ${job("op.offset", "O", "offset (strip)")}`;
      }
    }
    el.innerHTML = `<table>${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join("")}</table>` + tip(hints);
  }

  /**
   * What the view turns about (orbit, Top / Front / Right / Iso / opposite side): with Settings → Orbit around: Selection,
   * the selection's middle — none (the view's centre) with nothing selected, a tool / panel open, or View centre set.
   */
  private turnPivot(): THREE.Vector3 | null {
    if (localStorage.getItem(ORBIT_KEY) !== "selection" || this.tool || this.op || this.xf) return null;
    const ids = [...new Set(this.selection.map((s) => s.body))];
    return ids.length ? this.viewport.boundsCenter(ids) : null;
  }

  /** Auto snap on / off (File → Settings → Snap); `remember`: keep it for next time. */
  setAutoSnap(on: boolean, remember = true): void {
    this.viewport.autoSnap = on;
    if (remember) localStorage.setItem(AUTO_SNAP_KEY, on ? "1" : "0");
    // Rewrite the current hint / gizmo snapping for the new setting.
    if (this.xf?.guide !== undefined) this.startGuideMove(true);
    else if (this.xf?.edges) this.startEdgeMove(true);
    else if (this.xf) this.startTransform(this.xf.mode, true);
  }

  private bindStatusBar(): void {
    // (a fresh install: Hold Ctrl — snapping only while Ctrl is held; Auto once chosen in File → Settings)
    this.setAutoSnap(localStorage.getItem(AUTO_SNAP_KEY) === "1", false);
    const select = $<HTMLSelectElement>("snap-select");
    // (the step from last time, if it is still one of the choices)
    const saved = localStorage.getItem(SNAP_STEP_KEY);
    if (saved !== null && [...select.options].some((o) => o.value === saved)) {
      select.value = saved;
      this.snap = Number(saved);
      this.viewport.axisSnapStep = this.snap;
    }
    select.addEventListener("change", () => {
      this.snap = Number(select.value);
      this.viewport.axisSnapStep = this.snap;
      localStorage.setItem(SNAP_STEP_KEY, select.value);
      select.blur();
      if (this.xf?.guide !== undefined) this.startGuideMove(true);
      else if (this.xf?.edges) this.startEdgeMove(true);
      else if (this.xf) this.startTransform(this.xf.mode, true);
    });
  }

  toast(msg: string, kind: "info" | "error" = "info", ms = kind === "error" ? 4500 : 2200): void {
    const t = document.createElement("div");
    t.className = `toast ${kind}`;
    t.textContent = msg;
    const box = $("toasts");
    box.appendChild(t);
    while (box.children.length > 4) box.firstElementChild!.remove();
    setTimeout(() => t.remove(), ms);
  }

  /** Help walkthrough (Bird House, Cable Storage Box, House, Planter): which one, its next step (0 = not started) and the bodies it made. */
  private tut: { def: Tutorial; step: number; ctx: TutCtx } | null = null;

  /** Open a walkthrough (another one replaces it), or close it if it is already open. */
  private toggleTutorial(def?: Tutorial): void {
    const panel = $("tutorial");
    const open = !!def && (panel.hidden === true || this.tut?.def !== def);
    if (open && this.tut?.def !== def) this.tut = { def: def!, step: 0, ctx: new Map() };
    panel.hidden = !open;
    document.body.classList.toggle("tutorial-open", open);
    if (open) this.renderTutorial();
  }

  private renderTutorial(): void {
    if (!this.tut) return;
    const panel = $("tutorial"), { def, step: n } = this.tut, total = def.steps.length;
    const steps = def.steps.map((st, i) => `<li class="${i < n ? "done" : i === n ? "current" : ""}"><b>${st.title}</b><div>${st.how}</div></li>`).join("");
    panel.innerHTML = `<div class="head"><h2>${def.title}</h2><button data-act="close" title="Close">×</button></div>
      <p>Follow each step with the keys shown, or press <b>Do step</b> to see yddd do it (<kbd>Ctrl</kbd>+<kbd>Z</kbd> takes it back).</p>
      <ol>${steps}</ol>
      <div class="actions"><button class="btn" data-act="back" ${n ? "" : "disabled"}>◀ Back</button>
      <button class="btn" data-act="all" ${n < total ? "" : "disabled"}>Do all</button>
      <button data-act="do" class="btn primary" ${n < total ? "" : "disabled"}>${n >= total ? "Done ✓" : `${n ? "Do step" : "Start"} ${n + 1}/${total} ▶`}</button></div>`;
    panel.onclick = (e) => {
      const act = (e.target as HTMLElement).closest("button")?.dataset.act;
      if (act === "close") this.toggleTutorial();
      else if (act === "back") this.tutorialBack();
      else if (act === "do") void this.tutorialDo(1);
      else if (act === "all") void this.tutorialDo(total);
    };
    panel.querySelector("li.current")?.scrollIntoView({ block: "nearest" });
  }

  private tutorialLabel(i: number): string {
    return `${this.tut!.def.title}: ${this.tut!.def.steps[i].title}`;
  }

  /** Do the next `count` walkthrough steps; the first one starts a new document. */
  private async tutorialDo(count: number): Promise<void> {
    if (!textFontReady()) await loadTextFont().catch(() => {}); // (a step may write a label: Cable Storage Box)
    const tut = this.tut;
    if (!tut) return;
    if (tut.step === 0) {
      if (!(await this.confirmDiscard())) return;
      this.endInteractions();
      this.selection = [];
      this.hidden.clear();
      this.doc.reset();
      tut.ctx = new Map();
      this.viewport.setView("iso"); // (the steps say "back left", "front top edge"... as seen from the start-up view)
    }
    this.endInteractions();
    try {
      for (let k = 0; k < count && tut.step < tut.def.steps.length; k++) {
        // (native steps answer later: waited for, so an error toasts and the fit sees the shapes)
        await tut.def.steps[tut.step].run(this.doc, tut.ctx, this.tutorialLabel(tut.step));
        tut.step++;
      }
    } catch (e) {
      this.toast(errorMessage(e), "error");
    }
    this.setSelection([]);
    this.viewport.fit(undefined, $("tutorial").offsetWidth + 24); // keep the model clear of the panel
    this.renderTutorial();
  }

  /** Back one step: undo it if it is the last thing done. */
  private tutorialBack(): void {
    const tut = this.tut;
    if (!tut?.step) return;
    this.endInteractions();
    if (this.doc.undoLabel === this.tutorialLabel(tut.step - 1)) this.doc.undo();
    tut.step--;
    this.setSelection([]);
    this.renderTutorial();
  }

  private toggleHelp(): void {
    const help = $("help");
    if (!help.hidden) {
      help.hidden = true;
      return;
    }
    const rows: [string, string][] = [
      [keysText(this.keys, "help.keys") || "Help → Shortcuts", "All operations and their keys: search, run one, change a key (or mouse side button 4 / 5), ↺ back to the default — the keys below are the defaults"],
      ...((["orbit", "pan", "zoom"] as const).every((a) => isDefault(this.keys, `nav.${a}`))
        ? [["Middle-drag · Alt+Left-drag", "Orbit view"], ["Shift + Left-drag · Shift / Ctrl + Middle-drag", "Pan view"], ["Wheel · two-finger slide (touchpad)", "Zoom to cursor"]] as [string, string][]
        : [[keysText(this.keys, "nav.orbit") || "—", "Orbit view"], [keysText(this.keys, "nav.pan") || "—", "Pan view"], [keysText(this.keys, "nav.zoom") || "—", "Zoom to cursor"]] as [string, string][]),
      ["1 · 2 · 3", "Selection mode: Solid · Face · Edge"],
      ["Click / Shift+click", "Select / add to selection"],
      ["Bodies panel: Shift+click · Ctrl+click", "Select all the rows from the last clicked one to this one (Ctrl+Shift: add them) · add / remove one"],
      ["B B · B C · B S · B O", "Draw solid Box · Cylinder · Sphere · Cone (B O: base, then height — a sharp tip; Tab or height,top size + Enter: a flat top) (B alone starts a box; type numbers + Enter for exact sizes)"],
      ["A · A C · A P", "Draw flat Rectangle · Circle · Polygon face (A alone starts a rectangle; then P to push/pull into a solid)"],
      ["T · A T", "Text: click where it starts (on the ground or a flat face), type it in the panel (Shift+Enter: a new line) with its font (built in: Noto Sans, Noto Serif, Noto Sans Thai — Regular / Bold; on Linux also any TrueType / OpenType font on the system; remembered; letters a font hasn't got, e.g. Thai or ♥, come from the built-in ones, Noto Sans Symbols / Symbols 2 too), height (a capital letter, mm), symbols (the ☺▾ button by the text: ♥ ☺ ★ ✿ ♪ ✓… — a click puts one in, its Recent row remembers the last 8; typed / pasted ones work in any font), alignment, letter spacing (extra mm between letters) and line spacing — click elsewhere to move it · Enter / Create adds a flat face per letter, as one group: P pushes them all into raised letters (or into a solid, then Subtract, for engraved ones); S scales a text evenly only (the ring: its letters keep their shape) · the pencil by a Text group in the Bodies panel edits its text (flat or pushed) — the panel as it was made, the text where it is now (moved, turned, scaled, mirrored); Done replaces its letters, pushed ones pushed as far again (not after Subtract / fillet)"],
      ["K", `Sketch on the selected flat face (a curved face: on the flat plane touching it under the cursor — the sketch stays flat; or the ground — in the Front / Right view, 1 / 3: the upright plane through the origin facing you) — with face objects / paths selected: edit them in the sketch, on their plane (however they were moved or rotated; Exit Sketch replaces them): the view turns square to it with a 3D view in the corner · Tab: exact values (first point X,Y · line length, angle · arc radius, angle · rectangle width, height · circle radius · selection ΔX, ΔY, scale %) · L line · A arc · Shift+C curve (Shift+A too; pulled towards each control point clicked, starting and ending on the first and last — click the start point to close; in Select, its control lines show and its blue points drag) · R rectangle · C circle · F fillet (click the corners where two straight lines meet — an outline: all its corners; again: unpick — then the radius in the panel's box, typed, or dragged with the yellow handle along the line, too big: the largest that fits; Done / Enter rounds them, then pick more) · click the start point to close (Enter or double-click: done — the lines stay open, a path) · typed length / w,h / radius + Enter (arc: its radius, then click where it ends) · Esc drops the outline being drawn · Ctrl+Z undo · Esc again (nothing being drawn) or a right click (keeps what is being drawn): Select — click / Shift+click outlines and paths, drag to move (or type dx,dy), G the move gizmo (red arrow X, green Y, yellow square free; Enter / click elsewhere: done, Esc: back), S scales about the centre — a gizmo: red square X, green Y, yellow ring both (X / Y unevenly: arcs / circles become freeform curves), ${this.viewport.stepTip("round steps")}, Tab: Scale / X / Y %, Enter applies (or type a % + Enter), J joins (outlines into one face, paths end to end), Del deletes · Exit Sketch keeps the closed outlines as flat faces (inside ones become holes) and open lines as paths · bottom-left icons: turn the view a quarter · a picture to trace (only shown while sketching, remembered for the same face): drag moves it, a % + Enter scales it, Match: click 2 points on it, then where they belong on the model · Del removes it`],
      ["Tab (while drawing)", "Property dialog: type exact size, then Create"],
      [". (Box / Rectangle)", "The first click is the centre instead of a corner — press again for a corner (remembered while YDDD runs); while typing a size it's the decimal point"],
      ["Enter (Move G / Rotate R)", "Done — finish the move and hide the gizmo"],
      ["Shift+R", "Rotate from point: show marks — click one (or a round edge: its centre) → the rotate gizmo there, turning about it"],
      ["Ctrl+Shift+R", "Repeat last move/rotate (after Shift+D: copy again → array)"],
      ["Shift while dragging a ring (Rotate R)", "Turn finely: 1/10 as fast, for a little turn (press or let go mid-drag — it carries on from where it is)"],
      ["Tab (Move G / Rotate R)", "Type exact ΔX,ΔY,ΔZ or X/Y/Z angles"],
      ["Toolbar → Divide face", "Divide face: click two points on the edges of a solid's flat face to split it (corners / midpoints snap; move the end along X / Y / Z and it locks parallel to that axis, the line in the axis colour); the new edge is selected"],
      ["G with a guide line selected", `Move the guide with the gizmo (${this.viewport.snapTip("points / other guides")}) · Tab: exact ΔX,ΔY,ΔZ · Enter done`],
      ["G with edges selected", "Move edge: drag the edge, reshaping its flat-faced solid (bent faces split into triangles)"],
      ["Shift+wheel · [ · ] (Polygon tool)", "Fewer / more sides (3–64)"],
      this.viewport.autoSnap
        ? ["Hold Ctrl", "Free: no snapping while held (Auto snap is on — tools snap to object points: corners, midpoints, centres, edges, guide lines, axes, or the grid; 5° while rotating). File → Settings → Snap: Hold Ctrl turns it off: then hold Ctrl to snap"]
        : ["Hold Ctrl", "Snap: object points (corners, midpoints, centres, edges, guide lines, axes) or grid while drawing / moving / dragging Push/Pull or Offset; 5° while rotating (File → Settings → Snap: Auto to snap without Ctrl)"],
      ["Shift+P / Shift+Space", "Punch: select flat faces drawn on a solid's flat face (a circle for a screw hole) — each cut straight through the wall it's on, out the other side whatever its shape (curved, sloped), and no further (a hollow box's far wall stays); no dialog, the faces are used up · a guide line selected instead: divides the flat faces it runs across along it"],
      ["Shift+B", "Bump: select a flat face drawn on a solid's flat face (a window on a wall) — Length and Out (pushed out, joined to the solid) or In (pushed in, cut out of it); the face is used up · with the dialog open, click the next face: this one applied, the same on that one"],
      ["P / Space", "Push/Pull: flat face → new solid (Scale profile %: the far end smaller / larger — a circle → a cone with a flat top); solid face → modify (or tick “New solid”); Shift-click several faces to push them together"],
      ["Dot · G", "Pull to a point: select a flat circle, rectangle or polygon face (or its face object) — a dot shows in its middle; click the dot, G, drag or type the height: a cone / pyramid (out of a solid: added to it; a minus height into it: cut out of it) · Top size %: a flat top instead of a point"],
      ["Tip dot · F", "Round tip: a selected solid shows a dot on each sharp tip (a cone's point, a pyramid's — not box corners); click the dot, F, the radius (mm): the point becomes a ball — on a cone it blends smoothly into the side, on a pyramid into its edges (a slight crease on the flat sides); the panel says the largest radius the tip takes"],
      ["F · Shift+F", "Fillet · Chamfer selected edges, or the edges of selected solids — all, just the vertical ones (box corners) or just the horizontal ones (Edges list); edges it can't do at that size are left sharp — the panel says how many (orange), Apply keeps the rest, and a button sets the largest size that does them all"],
      ["H", "Shell / hollow (opens the selected faces)"],
      ["Shift+H", "Close: a face object that leaves openings (a cylinder's side copied off it, an open box — or several face objects meeting edge to edge) becomes a solid, each flat opening filled — a hole in a curved face (a sphere with a hole) filled with that face's own surface"],
      ["Macro → Box Lid → Inside Lip / Over the Box", "A lid for an open-top box (Box from Face, Shell... — selected first, or click it while the panel waits), made closed on it: Inside Lip — a plate on the rim, a lip under it fitting in the opening (Lip depth 0: a flat lid; Lip wall 0: a solid plug); Over the Box — a cap, bigger, its skirt round the box's outside. Clearance: the gap to the box (0: an exact fit)"],
      ["Macro → Dividers", "Walls in an open-top box (Box from Face, Shell... — selected first, or click it while the panel waits): equal compartments, Columns along its long side and Rows across it (1: no walls that way), the walls following the inside (round corners, an oval) from the floor up; Below the rim: their tops that far under it (room for an Inside Lip lid's lip). Fused into the box: one solid to print"],
      ["Macro → Box from Face", "An open-top box round a flat face — selected first, or click one while the panel waits (a face object, or a flat face of a solid; another click changes it): the face is the box's inside, floor and inner outline (a rectangle: a tray, a circle: a cup), so the inside keeps its size — Wall grows out from it, Bottom down under it, Inside depth up from it; Round vertical edges: the inside corners get the radius, the outside ones radius + wall"],
      ["C", "Cut by guide or axis: press C — the panel waits for the solid(s) / flat face(s) (selected first, or click them; Shift+click more) and a guide line, a red X / green Y / blue Z axis line (an axis cuts on the world plane through it that faces you most) or a straight path from the sketch (cuts upright through it) — split into 2 objects by the plane through the guide, straight across the face it lies on (off a flat face, e.g. on a sphere: along the line as seen in the view); the upper part is selected (Del removes it)"],
      ["O", "Offset: new flat face on the selected face's plane, larger by the distance (negative = smaller), optionally with round corners, or Make ring for just the band between the two outlines; then P to push/pull · several flat faces on one plane (a text's letters, a logo): each grown, the outlines joined where they meet — Fill holes keeps only the outer outlines (a name keychain's plate), One plate bridges letters standing apart (the margin kept)"],
      ["Modify menu", "Revolve: turn the selected flat face (or flat face object) about an axis into a solid (nothing selected: the panel waits — click the face, or a face object's row) — a guide line (draw one with Guide line for an exact axis), one of the face's straight edges or the world X / Y / Z axis (pick it in the panel or just click it in the view); 360° = all the way round (a circle beside the axis → a donut)"],
      ["Modify menu", "Sweep: a flat face (the profile) runs along a path or guide line into a solid — a flat ring (Offset → Make ring) makes a tube. Uses what is selected (a face, a path, a guide line); the panel then waits: click the profile face and the path / guide line (what a click would pick lights up). The profile moves onto the nearest end of the path, square to it (Turn profile: its angle round the path; Profile size %: sweep it smaller or larger, the face itself stays; End size % makes the far end smaller / larger, evenly on the way — a spout along a curved path; a straight path: Twist ° turns it evenly on the way — a propeller blade); one already sitting on the path end stays put (tick Centre to centre it). Corners: sharp or round where a path turns."],
      ["O with edges selected", "Offset edges: new flat strip centred on the selected straight edges, the distance to each side, in the plane of the adjacent face (tick “Other face” for the other plane); closed loops of edges (a circle, a whole outline with arcs) give a ring on each: Distance + outside the loop, − inside (3 mm to start; curved edges: closed loops only)"],
      ["Toolbar → Guide line", `Guide line: click a reference edge, slide across a face (type / Tab: distance, %, count), Enter adds — or click two points (corners / midpoints / centres; Ctrl: edges, guides, axes) for a guide between them (in Top / Front / Right view: click anywhere — on a face, or on the grid) — near an X / Y / Z direction it locks on (red / green / blue) · click a guide + Del removes · more than 4 at once (Count): one group in the Bodies panel — click it to select them all (Del removes), the eye hides them · ${this.viewport.autoSnap ? "tools snap to guides" : "Ctrl snaps to guides"}`],
      ["Shift+U · − · Shift+I  (also Num+ · Shift+S)", "Union · Subtract · Intersect (first selected = target)"],
      ["+ (Shift+=)", "Label: click the point the arrow points at, then where its text goes — it reads \"Label\"; double-click the text to type your own (Enter done, Esc keeps the old) · click its text + Del removes it"],
            ["=", "Measure: click 2 points for the length (ΔX ΔY ΔZ, slope; off a corner or edge the 2nd point locks onto X / Y / Z when moved nearly along it), a 3rd for the angle at the 2nd — shown in the corner panel; Esc clears a result, Esc again (or Cancel) exits · Tab: add a dimension — of the angle (3 points clicked; move to size its arc), of the length between the 2 clicked points, or (none clicked) of the straight edge under the cursor, or the radius of the circle / arc under it (move to set its distance, or where a radius points, click to place; click its text + Del removes it) · hover a point (corner / midpoint / centre: X Y Z), an edge (length; circle / arc: radius, Ø, angle) or a face (area; rectangle sides, cylinder radius / height, sphere radius...) · Esc done"],
      ["G · R", "Move · Rotate gizmo — while moving, click a round edge (circle / arc): slide along its axis (a dashed line) — or a slanted straight edge: slide along it, the blue arrow in mm steps, Tab: the distance along it"],
      ["S", `Scale selected objects about their bottom centre: drag the ring for Scale % or the red / green / blue boxes for X / Y / Z % (${this.viewport.autoSnap ? "snaps, Ctrl: free" : "Ctrl snaps"}; per-axis works on curved shapes too)`],
      ["S with hole rims selected", "Resize hole / pin: Edge mode, click the rim of a round hole or pin (Shift+click more), S — type the new diameter (holes of different sizes: how much bigger, e.g. 0.2 for a looser fit) or drag the ring on the rim; a hole grows into the solid, a pin out of it · any other hole (rectangle, slot, a sketched shape): click one edge of its rim, S — Bigger by (mm): every wall moves out by half of it, corners stay sharp"],
      ["Click a selected solid again", "Drill down: selects the edge (near one) or face under the cursor and switches to Edge / Face mode"],
      ["Right-click a solid", "Switches to Solid mode and selects it (Shift+right-click adds)"],
      ["Click an edge of a selected face", "Face mode: selects that edge and switches to Edge mode"],
      ["Shift+G", "Move from point: show marks — click one → move gizmo there; or drag a mark to the target (snapping: the solid under the cursor shows its corners / midpoints / circle and face centres — centre to centre); click a round edge (circle / arc) or a slanted straight edge → slide along its axis / the edge, as with G"],
      ["Array along a path", "Select the object(s) and a path (Shift+D on edges makes one), then Array copy: copies spaced along the path by its length — round its arcs and curves too — each keeping its place to the path (Turn with the curve: turned with it, e.g. square to a rounded wall); Fill the path, or a spacing — also by clicking a path in the Array copy panel"],
      ["Ctrl+G / Ctrl+Shift+G", "Group the selected objects / take their group apart — in the Bodies panel: click a group to select it, ▸ folds it, double-click renames, the eye hides it (Array copy groups its row itself)"],
      ["Shift+D / Ctrl+D (or Ctrl+C, Ctrl+V)", "Duplicate solids, copy selected faces (then move), on a closed loop of edges (a circle, or edges round a face): copy it as a flat face (then move, P), on other edges (one, or several end to end): copy them as a path (then move; S W sweeps along it)"],
      ["M", "Mirror the selected objects: click a ±X / ±Y / ±Z mark — a mirrored copy beyond that side of them, touching it (a whole group's copies: a new group) · Join: a solid and its copy become one where they touch (a half dome on its flat side, −Z: a ball) · to flip instead: delete the original"],
      ["Del / X", "Delete selected objects — with hole rims selected (Edge mode, one edge of each; any shape): fill the holes; round pins' rims: take off the pins"],
      ["Ctrl+H", "Hide the selected objects (the Bodies panel's eye shows them again) · selected edges: soft (in the solid's colour), again: dark"],
      ["Ctrl+Z · Ctrl+R (or Ctrl+Shift+Z)", "Undo · Redo"],
      ["Home · .", "Fit all · Fit selection"],
      ["5 · 7 · Num 1 · Num 3", "Iso · Top · Front · Right view"],
      ["Shift+X", "Toggle x-ray (semi-transparent solids, on by default)"],
      ["V", "View menu at the cursor: Top 7 · Front 1 · Right 3 · Iso 5 · V again = opposite side (e.g. bottom)"],
      ["Enter · Esc", "Apply · Cancel / clear selection"],
      ["Ctrl+S · Ctrl+O", "Save · Open"],
    ];
    help.innerHTML = `<div class="card"><h2>Keyboard &amp; mouse</h2><table>${rows.map(([k, v]) => `<tr><td><kbd>${k}</kbd></td><td>${v}</td></tr>`).join("")}</table></div>`;
    help.hidden = false;
    help.onclick = () => (help.hidden = true);
  }

  // ================================================================ files

  private async confirmDiscard(): Promise<boolean> {
    if (!this.doc.dirty || !this.doc.bodies.length) return true;
    return window.yddd ? window.yddd.confirm("You have unsaved changes. Discard them?") : confirm("Discard unsaved changes?");
  }

  /**
   * File → New: a new YDDD window (another copy of the app — this one keeps its model, nothing to save first); this
   * window empty already (no objects, no file, nothing kept): just this one, started over.
   */
  private async fileNew(): Promise<void> {
    if (this.doc.bodies.length || this.doc.filePath || this.kept.length || this.doc.guides.length) {
      if (window.yddd?.newWindow) {
        window.yddd.newWindow();
        return this.toast("Starting a new YDDD window… (this one keeps its model)");
      }
    }
    if (!(await this.confirmDiscard())) return;
    this.endInteractions();
    this.selection = [];
    this.hidden.clear();
    this.kept = [];
    this.doc.reset();
    this.viewport.fit();
    this.dropRecovery();
  }

  private async fileOpen(): Promise<void> {
    if (!(await this.confirmDiscard())) return;
    // (the Tauri build: its own Open window — the files' pictures, STEP and STL too; else the system's dialog)
    if (openDialogAvailable()) {
      const dir = this.doc.filePath ? this.doc.filePath.replace(/[\\/][^\\/]*$/, "") : null;
      const pick = await openDialog({ startDir: dir, makePicture: (kind, data) => this.filePicture(kind, data) });
      if (!pick) return;
      if (pick.kind !== "yddd") return this.openForeign(pick.path, pick.kind);
      const text = await window.yddd.readFile(pick.path);
      if (text === null) return this.toast(`Couldn't read ${pick.path.split(/[\\/]/).pop()}`, "error");
      return this.openYddd(text, pick.path);
    }
    const file = await window.yddd.openFile({ title: "Open model", filters: [{ name: "YDDD model", extensions: ["yddd", "y3d"] }], binary: false });
    if (file) await this.openYddd(file.data as string, file.path);
  }

  /** A .yddd file's text opened as the model (File → Open). */
  private async openYddd(text: string, path: string): Promise<void> {
    try {
      if (!(await this.openModel(text, path))) return;
      this.toast(`Opened ${path.split(/[\\/]/).pop()}`);
      this.dropRecovery();
      void window.yddd.addRecent(path);
      this.keepPreviewOf(path, text);
    } catch (e) {
      this.fail(e);
    }
  }

  /**
   * File → Open of a STEP / STL file: a new model of its solids (or mesh) — as Import STEP / STL into an empty one, not
   * changed yet; no .yddd of it yet (Save asks where).
   */
  private async openForeign(path: string, kind: "step" | "stl"): Promise<void> {
    const name = path.split(/[\\/]/).pop()!;
    const data = await window.yddd.readFileBytes!(path);
    if (!data) return this.toast(`Couldn't read ${name}`, "error");
    this.newModel();
    const base = name.replace(/\.(step|stp|stl)$/i, "");
    if (kind === "step") await this.importStepData(data, base);
    else this.importStlData(data, base);
    this.doc.dirty = false;
    this.updateTitle();
  }

  /** The Open window's picture of a STEP / STL file (a JPEG data URL; null: it can't be read). */
  private async filePicture(kind: "step" | "stl", data: Uint8Array): Promise<string | null> {
    if (kind === "stl") {
      const m = parseStl(data);
      return m.triangleCount ? this.viewport.meshPicture([{ positions: m.positions }]) : null;
    }
    // (read by the doc kernel: the WASM kernel's build — YDDD_KERNEL=wasm — makes none)
    if (!nativeBodies()) return null;
    const meshes = await mb.stepPictureMeshes(data);
    return this.viewport.meshPicture(meshes.map((m) => ({ positions: m.positions, normals: m.normals, indices: m.indices, edges: m.edgeLines })));
  }

  /** The model's picture for a saved file (modelText): none if it can't be drawn — the save goes on without. */
  private modelPicture(): string | undefined {
    try {
      return this.viewport.modelPicture() ?? undefined;
    } catch (e) {
      console.warn("no preview picture:", e);
      return undefined;
    }
  }

  /**
   * A .yddd opened without a picture (saved before they were): one kept in the preview cache for the Open window, drawn
   * a few seconds on (its meshes made) — unless it changed meanwhile (the picture wouldn't be the file's).
   */
  private keepPreviewOf(path: string, text: string): void {
    if (!window.yddd.previewPut || text.slice(0, 400).includes('"preview":"data:image/')) return;
    const version = this.doc.version;
    setTimeout(() => {
      if (this.doc.filePath !== path || this.doc.version !== version) return;
      const url = this.modelPicture();
      if (url) void window.yddd.previewPut!(path, dataUrlBytes(url));
    }, 3000);
  }

  /** File → Open Recent: open that model again (a file no longer there is taken off the list). */
  async openRecent(filePath: string): Promise<void> {
    if (!(await this.confirmDiscard())) return;
    const name = filePath.split(/[\\/]/).pop();
    const text = await window.yddd.readFile(filePath);
    if (text === null) {
      void window.yddd.removeRecent(filePath);
      return this.toast(`${name} is no longer there (moved or deleted) — taken off the recent list`, "error");
    }
    try {
      if (!(await this.openModel(text, filePath))) return;
      this.toast(`Opened ${name}`);
      this.dropRecovery();
      void window.yddd.addRecent(filePath);
      this.keepPreviewOf(filePath, text);
    } catch (e) {
      this.fail(e);
    }
  }

  /** Each shape's B-rep / mesh text, made once (shapes never change): Save and autosave reuse it. */
  private shapeTexts = new WeakMap<object, string>();

  private geomText(b: Body): string {
    let t = this.shapeTexts.get(b.shape);
    if (t === undefined) {
      t = b.kind === "mesh" ? b.shape.toBase64() : brepText(b.shape);
      this.shapeTexts.set(b.shape, t);
    }
    return t;
  }

  /** A body as it's saved in a .yddd file (and copied with Ctrl+C): its B-rep / mesh text and what goes with it. */
  private savedBody(b: Body): SavedBody {
    return {
      ...(b.kind === "mesh" ? { name: b.name, kind: b.kind, mesh: this.geomText(b) } : { name: b.name, kind: b.kind, brep: this.geomText(b) }),
      ...(b.group ? { group: b.group } : {}),
      ...(b.text ? { text: b.text } : {}),
      ...(b.look ? { look: b.look } : {}), ...(b.locked ? { locked: true as const } : {}), ...(b.picture ? { picture: b.picture } : {}), ...(b.gear ? { gear: b.gear } : {}),
      // (path ids: only read back with the history, where ids are kept)
      ...(b.fit ? { fit: b.fit } : {}),
      ...(b.soft ? { soft: b.soft } : {}), ...(b.inside ? { inside: b.inside } : {}),
      ...(b.faceColors ? { faceColors: b.faceColors } : {}),
    };
  }

  /** A saved body's shape (see savedBody): read back from its B-rep / mesh text. */
  private geomOf(kind: string | undefined, text: string): BodyGeom {
    if (kind === "mesh") return { kind: "mesh", shape: TriMesh.fromBase64(text) };
    const shape = deserialize(text);
    if (kind === "path") return { kind: "path", shape: shape as unknown as Wire };
    const k = kind === "face" || kind === "solid" ? kind : kindOf(shape);
    // (kernel=native: read by the doc kernel too on open — web/display-mesh.ts gave it its ShapeRef: the body is that
    // one, its replicad shape the one just read — see mainNative.ts)
    const ref = nativeBodies() ? twinOf(shape) : null;
    return { kind: k, shape: ref ? nshapeOf(ref, text, shape) : shape };
  }

  /** geomOf in the doc kernel (kernel=native: paste — no replicad shape made); else geomOf. */
  private async geomOfAsync(kind: string | undefined, text: string): Promise<BodyGeom> {
    if (!nativeBodies() || kind === "mesh") return this.geomOf(kind, text);
    // (a path: a native path body too, with its full facts — mainNative pathShape)
    if (kind === "path") return { kind: "path", shape: nshapeOf(await docRead(text, { mesh: "auto", info: "full" }), text) as unknown as Wire };
    const ref = await docRead(text, { mesh: "auto", info: "fast" });
    const k = kind === "face" || kind === "solid" ? kind : ref.kind === "face" ? "face" : "solid";
    return { kind: k, shape: nshapeOf(ref, text) };
  }

  /**
   * The model as a .yddd file (JSON with one B-rep per body), with its undo / redo history: the last
   * SAVED_HISTORY steps, each body and shape stored once (a step lists the bodies it had). Older
   * YDDD versions read the model and ignore the history. `preview`: a small picture of it near the start (Save /
   * Save As — the Open window reads just that much; not autosave's), which older versions ignore too.
   */
  private modelText(preview = false): string {
    const cur = this.doc.bodies;
    const index = new Map(cur.map((b, i) => [b.id, i]));
    const h = this.doc.history();
    // History: body / shape references — negative: the model's own bodies[-r - 1]; else the history's lists.
    const bodyRef = new Map<Body, number>(cur.map((b, i) => [b, -(i + 1)]));
    const shapeRef = new Map<object, number>(cur.map((b, i) => [b.shape, -(i + 1)]));
    const pool: { id: number; name: string; kind: string; group?: string; text?: TextRecord; look?: Look; locked?: true; picture?: PictureRecord; gear?: GearRecord; fit?: Body["fit"]; soft?: readonly number[]; inside?: Body["inside"]; faceColors?: FaceColors; s: number }[] = [];
    const shapes: string[] = [];
    let size = 0;
    const refBody = (b: Body): number => {
      let r = bodyRef.get(b);
      if (r !== undefined) return r;
      let sr = shapeRef.get(b.shape);
      if (sr === undefined) {
        sr = shapes.length;
        shapes.push(this.geomText(b));
        size += shapes[sr].length;
        shapeRef.set(b.shape, sr);
      }
      r = pool.length;
      pool.push({ id: b.id, name: b.name, kind: b.kind, ...(b.group ? { group: b.group } : {}), ...(b.text ? { text: b.text } : {}), ...(b.look ? { look: b.look } : {}), ...(b.locked ? { locked: true as const } : {}), ...(b.picture ? { picture: b.picture } : {}), ...(b.gear ? { gear: b.gear } : {}), ...(b.fit ? { fit: b.fit } : {}), ...(b.soft ? { soft: b.soft } : {}), ...(b.inside ? { inside: b.inside } : {}), ...(b.faceColors ? { faceColors: b.faceColors } : {}), s: sr });
      bodyRef.set(b, r);
      return r;
    };
    const step = (e: HistoryEntry) => ({ label: e.label, bodies: e.bodies.map(refBody), guides: e.guides, dims: e.dims, arrays: e.arrays, ...(Object.keys(e.looks).length ? { looks: e.looks } : {}) });
    /** Newest steps first, until SAVED_HISTORY of them or the history's shapes reach HISTORY_BYTES (big meshes). */
    const keep = (list: readonly HistoryEntry[]) => {
      const out = [];
      for (let i = list.length - 1; i >= 0 && out.length < SAVED_HISTORY && size < HISTORY_BYTES; i--) out.push(step(list[i]));
      return out.reverse();
    };
    const undo = keep(h.undo), redo = keep(h.redo);
    const pictureIds = new Set([...cur, ...pool].flatMap((b) => (b.picture ? [b.picture.img] : [])));
    return JSON.stringify({
      format: "yddd",
      version: 1,
      units: "mm",
      // (a JPEG data URL — openDialog.ts reads it from the file's first bytes)
      ...(preview ? { preview: this.modelPicture() } : {}),
      bodies: cur.map((b) => this.savedBody(b)),
      // (Kept: put by, out of the model and its history — see kept)
      ...(this.kept.length ? { kept: this.kept.map((b) => this.savedBody(b)) } : {}),
      // Pictures' images (File → Open Picture…), by id: each kept once, for the model and its undo history.
      ...(pictureIds.size ? { images: imagesOf(pictureIds) } : {}),
      // Group colours / opacities by group name (see GroupLooks).
      ...(Object.keys(this.doc.groupLooks).length ? { looks: this.doc.groupLooks } : {}),
      guides: this.doc.guides,
      // A linked dimension's body as its index in `bodies` (ids are renumbered on open).
      dimensions: this.doc.dimensions.map(({ body, ...d }) => {
        const i = body === undefined ? -1 : (index.get(body) ?? -1);
        return i < 0 ? d : { ...d, body: i };
      }),
      // Array copies that can be changed later: bodies by index too.
      arrays: this.doc.arrays
        .map((r) => ({ ...r, sources: r.sources.map((id) => index.get(id) ?? -1), copies: r.copies.map((id) => index.get(id) ?? -1) }))
        .filter((r) => r.sources.every((i) => i >= 0)),
      // Undo / redo: bodies keep their ids here (the steps refer to each other by id).
      history: { ids: cur.map((b) => b.id), dims: this.doc.dimensions, arrays: this.doc.arrays, bodies: pool, shapes, undo, redo, counters: h.counters, nextId: h.nextId },
      // The view it was saved in (Open shows it again)
      view: this.savedView(),
    });
  }

  /**
   * Open a .yddd file's contents (throws if it isn't one). Its solids heavy to mesh (a thread: ~5 s) are drawn from a
   * stand-in at once, their real meshes made in the background (see Viewport.meshLater). True: opened.
   */
  private async openModel(text: string, filePath: string | null): Promise<boolean> {
    this.loadModel(text, filePath);
    return true;
  }

  /**
   * A shape's display mesh made in the background kernel (waiting for it to start; again if a Stop elsewhere cancelled
   * it), given to the shape — null if it can't be (meshed here then).
   */
  private async meshInBackground(shape: Shape): Promise<Tessellation | null> {
    // (a native body read on open: its replicad shape's mesh, which open's jobs make — else the doc kernel's display
    // mesh of it: mainNativeBg meshLaterNative, no background kernel)
    // (moved / copied while its source's was still being made: the source's moved — mainNativeOps lateMesh)
    if (isNShape(shape)) return mn.lateMesh(shape, mb.meshLaterNative);
    // (kernel=native, a replicad shape: meshed here — the background kernel isn't started for it)
    if (!this.bgKernel.started) return null;
    for (let k = 0; k < 600 && !this.bgKernel.ready; k++) await new Promise((r) => setTimeout(r, 50));
    if (!this.bgKernel.ready) return null;
    const brep = serializeShape(shape);
    for (let tries = 0; tries < 3; tries++) {
      try {
        const { mesh } = await this.bgKernel.run({ op: "mesh", brep });
        takeMesh(shape, mesh);
        return tessellate(shape); // (the mesh by id, as takeMesh keeps it)
      } catch (e) {
        if (!(e instanceof JobCancelled)) return null;
      }
    }
    return null;
  }

  /** Replace the document with a .yddd file's contents (throws if it isn't one). */
  private loadModel(text: string, filePath: string | null): void {
    const json = JSON.parse(text) as {
      format: string;
      bodies: { name: string; kind?: BodyKind; brep?: string; mesh?: string; group?: string; text?: TextRecord; look?: Look; locked?: true; picture?: PictureRecord; gear?: GearRecord; fit?: Body["fit"]; soft?: readonly number[]; inside?: Body["inside"]; faceColors?: FaceColors }[];
      looks?: GroupLooks;
      images?: Record<string, string>;
      guides?: Guide[];
      dimensions?: Dimension[];
      arrays?: ArrayRecord[];
      history?: SavedHistory;
      view?: SavedView;
      kept?: SavedBody[];
    };
    if (json.format !== "yddd" && json.format !== "y3d") throw new Error("not a YDDD file");
    this.justLoaded = true; // (cleared by the change it makes — see onDocChange)
    const geom = (kind: string | undefined, text: string): BodyGeom => this.geomOf(kind, text);
    loadImages(json.images);
    const bodies = json.bodies.map((b): BodyGeom & { name: string; group?: string; text?: TextRecord; look?: Look; locked?: true; picture?: PictureRecord; gear?: GearRecord; soft?: readonly number[]; inside?: Body["inside"]; faceColors?: FaceColors } => {
      const group = typeof b.group === "string" && b.group ? { group: b.group } : {};
      return { name: b.name, ...geom(b.kind, b.kind === "mesh" ? b.mesh! : b.brep!), ...group, ...(b.text ? { text: b.text } : {}), ...(b.look ? { look: b.look } : {}), ...(b.locked ? { locked: true as const } : {}), ...(b.picture ? { picture: b.picture } : {}), ...(b.gear ? { gear: b.gear } : {}), ...(b.soft ? { soft: b.soft } : {}), ...(b.inside ? { inside: b.inside } : {}), ...(b.faceColors ? { faceColors: b.faceColors } : {}) };
    });
    const looks = json.looks ?? {};
    this.endInteractions();
    this.selection = [];
    this.hidden.clear();
    // (Kept: as saved — its objects aren't in the model; a file without: none)
    this.kept = [];
    for (const r of json.kept ?? []) {
      try {
        const g = geom(r.kind, (r.kind === "mesh" ? r.mesh : r.brep) ?? "");
        this.kept.push({ id: 0, name: r.name, ...g, ...(r.group ? { group: r.group } : {}), ...(r.text ? { text: r.text } : {}), ...(r.look ? { look: r.look } : {}), ...(r.picture ? { picture: r.picture } : {}), ...(r.gear ? { gear: r.gear } : {}), ...(r.soft ? { soft: r.soft } : {}), ...(r.inside ? { inside: r.inside } : {}), ...(r.faceColors ? { faceColors: r.faceColors } : {}) } as Body);
      } catch {
        /* (one that can't be read: left out) */
      }
    }
    const h = json.history;
    if (h && Array.isArray(h.ids) && h.ids.length === bodies.length) {
      try {
        const current = bodies.map((b, i) => ({ ...b, id: h.ids[i], ...(json.bodies[i].fit ? { fit: json.bodies[i].fit } : {}) }) as Body);
        const made = new Map<number, Body>();
        const shapeOf = new Map<number, BodyGeom["shape"]>();
        const body = (r: number): Body => {
          if (r < 0) return current[-r - 1];
          let b = made.get(r);
          if (!b) {
            const p = h.bodies[r];
            let shape = p.s < 0 ? current[-p.s - 1].shape : shapeOf.get(p.s);
            if (!shape) shapeOf.set(p.s, (shape = geom(p.kind, h.shapes[p.s]).shape));
            b = { id: p.id, name: p.name, kind: p.kind, shape, ...(p.group ? { group: p.group } : {}), ...(p.text ? { text: p.text } : {}), ...(p.look ? { look: p.look } : {}), ...(p.locked ? { locked: true as const } : {}), ...(p.picture ? { picture: p.picture } : {}), ...(p.gear ? { gear: p.gear } : {}), ...(p.fit ? { fit: p.fit } : {}), ...(p.soft ? { soft: p.soft } : {}), ...(p.inside ? { inside: p.inside } : {}), ...(p.faceColors ? { faceColors: p.faceColors } : {}) } as Body;
            made.set(r, b);
          }
          return b;
        };
        const entry = (e: SavedStep): HistoryEntry => ({ label: e.label, bodies: e.bodies.map(body), guides: e.guides ?? [], dims: e.dims ?? [], arrays: e.arrays ?? [], looks: e.looks ?? {} });
        const undo = h.undo.map(entry), redo = h.redo.map(entry);
        this.loadedHistoryShapes = [...shapeOf.values()];
        this.doc.restore(
          { label: "", bodies: current, guides: json.guides ?? [], dims: h.dims ?? [], arrays: h.arrays ?? [], looks },
          { undo, redo, counters: h.counters ?? [], nextId: h.nextId ?? 1 },
          filePath,
        );
        this.showSavedView(json.view);
        return;
      } catch (e) {
        console.warn("undo history not readable", e);
        this.toast("Opened without its undo history (it could not be read)", "error");
      }
    }
    this.doc.reset(bodies, filePath, json.guides ?? [], json.dimensions ?? [], json.arrays ?? [], looks);
    this.showSavedView(json.view);
  }

  /** The view a file was saved with (older files: none — everything fitted in). */
  private showSavedView(v: SavedView | undefined): void {
    const ok = (a: unknown): a is V3 => Array.isArray(a) && a.length === 3 && a.every((x) => Number.isFinite(x));
    if (!v || !ok(v.position) || !ok(v.target) || !ok(v.up) || !(v.fov > 0)) return this.viewport.fit();
    const vec = (a: V3) => new THREE.Vector3(...a);
    this.viewport.restoreCamera({ position: vec(v.position), target: vec(v.target), up: vec(v.up), fov: v.fov, orthoDir: v.ortho && ok(v.ortho) ? vec(v.ortho) : null });
    this.viewport.requestRender();
  }

  /** The camera as saved in a file (see SavedView). */
  private savedView(): SavedView {
    const c = this.viewport.cameraState(), arr = (v: THREE.Vector3): V3 => v.toArray().map((x) => +x.toFixed(6)) as V3;
    return { position: arr(c.position), target: arr(c.target), up: arr(c.up), fov: c.fov, ...(c.orthoDir ? { ortho: arr(c.orthoDir) } : {}) };
  }

  /** Save to `path` as File → Save would (AI agents: agent.ts). */
  async saveTo(path: string): Promise<void> {
    // (dimensions of native bodies relinked in the doc kernel: their answers in first — a save right after an edit wrote the old points)
    await this.doc.whenRelinked();
    await window.yddd.writeFile(path, this.modelText(true));
    this.doc.filePath = path;
    this.doc.dirty = false;
    this.updateTitle();
    this.dropRecovery();
    void window.yddd.addRecent(path);
  }

  /** File → New without its question (AI agents: agent.ts — unsaved changes are its to check): empty, no file yet. */
  newModel(): void {
    this.endInteractions();
    this.selection = [];
    this.hidden.clear();
    this.kept = [];
    this.doc.reset();
    this.viewport.fit();
    this.updateTitle();
    this.dropRecovery();
  }

  /** Open the model at `path` (AI agents: agent.ts — unsaved changes are its to check). */
  async openFrom(path: string): Promise<void> {
    const text = await window.yddd.readFile(path);
    if (text === null) throw new Error(`no file at ${path}`);
    if (!(await this.openModel(text, path))) throw new Error(`${path} wasn't opened`);
    this.dropRecovery();
    void window.yddd.addRecent(path);
  }

  private async fileSave(saveAs: boolean): Promise<void> {
    // (native bodies' dimensions relinked / Fit to paths circles sized in the doc kernel: their answers in first, as saveTo)
    await this.doc.whenRelinked();
    const data = this.modelText(true);
    let path = this.doc.filePath;
    if (saveAs || !path) {
      path = await window.yddd.saveFile({ title: "Save model", defaultPath: "untitled.yddd", filters: [{ name: "YDDD model", extensions: ["yddd"] }], data });
      if (!path) return;
    } else {
      await window.yddd.writeFile(path, data);
    }
    this.doc.filePath = path;
    this.doc.dirty = false;
    this.updateTitle();
    this.toast(`Saved ${path.split(/[\\/]/).pop()}`);
    this.dropRecovery();
    void window.yddd.addRecent(path);
  }

  // ---------------------------------------------------------------- autosave / crash recovery

  /** Version of the document last autosaved (or known safe on disk). */
  private autosavedVersion = -1;
  private autosaveTimer = 0;
  /** When the oldest change not yet autosaved was made (autosave at most 30 s after it). */
  private unsavedSince = 0;

  /**
   * Unsaved work is written to a recovery file ~5 s after the last change (at most 30 s after the
   * first one), so a crash loses a few seconds at most; it is offered on the next start.
   */
  private scheduleAutosave(): void {
    if (!window.yddd?.writeRecovery) return;
    if (!this.unsavedSince) this.unsavedSince = performance.now();
    clearTimeout(this.autosaveTimer);
    const wait = Math.max(0, Math.min(5000, this.unsavedSince + 30000 - performance.now()));
    this.autosaveTimer = window.setTimeout(() => void this.autosave(), wait);
  }

  private async autosave(): Promise<void> {
    // Not in the middle of an operation or a drag (no hitch there): try again shortly.
    if (this.op || this.tool || this.xf) {
      this.autosaveTimer = window.setTimeout(() => void this.autosave(), 2000);
      return;
    }
    const version = this.doc.version;
    this.unsavedSince = 0;
    if (version === this.autosavedVersion) return;
    if (!this.doc.dirty || (!this.doc.bodies.length && !this.doc.guides.length && !this.doc.dimensions.length)) {
      this.dropRecovery();
      return;
    }
    try {
      await window.yddd.writeRecovery({ savedAt: Date.now(), filePath: this.doc.filePath, data: this.modelText() });
      this.autosavedVersion = version;
    } catch (e) {
      console.warn("autosave failed", e);
    }
  }

  /** The work is safe on disk (saved / opened / new): no recovery needed. */
  private dropRecovery(): void {
    clearTimeout(this.autosaveTimer);
    this.unsavedSince = 0;
    this.autosavedVersion = this.doc.version;
    void window.yddd?.clearRecovery?.();
  }

  /**
   * On start: offer unsaved work autosaved before a crash (or a forced quit) — each copy of YDDD keeps its own recovery
   * file, so with several left over (two copies crashed) each is offered, newest first: Discard goes on to the next;
   * Recover takes it in (this window holds one model — the others wait for the next start or another copy).
   */
  async offerRecovery(): Promise<void> {
    // (the operations log: what was running when it stopped, never finished — the likely cause)
    const cause = lastUnfinished();
    if (cause) console.warn(`YDDD stopped last time during: ${cause}`);
    for (let first = true; ; first = false) {
      const rec = await window.yddd?.readRecovery?.();
      if (!rec) {
        if (first && cause) this.toast(`Last time YDDD stopped during: ${cause.slice(0, 200)} — the operations log (oplog.txt, beside the recovery files) has the details`, "error");
        return;
      }
      const when = new Date(rec.savedAt);
      const time = when.toDateString() === new Date().toDateString() ? when.toLocaleTimeString() : when.toLocaleString();
      const name = rec.filePath ? rec.filePath.split(/[\\/]/).pop() : "an unsaved model";
      const choice = await window.yddd.ask({
        message: "Recover unsaved work?",
        detail: `YDDD closed unexpectedly${first && cause ? ` during: ${cause.slice(0, 300)}` : ""}. Changes to ${name}, autosaved at ${time}, can be recovered.` +
          (rec.more ? ` (${rec.more} more from other YDDD windows ${rec.more === 1 ? "is" : "are"} offered after this one, or the next time YDDD starts.)` : ""),
        buttons: ["Recover", "Discard"],
      });
      if (choice !== 0) {
        await window.yddd.clearRecovery(rec.file);
        continue;
      }
      await window.yddd.adoptRecovery(rec.file);
      try {
        if (!(await this.openModel(rec.data, rec.filePath))) return; // (stopped: its file kept, offered again next time)
        // Not saved yet: keep it marked unsaved (and keep the recovery file until it is).
        this.doc.dirty = true;
        this.autosavedVersion = this.doc.version;
        this.updateTitle();
        this.toast(`Recovered work autosaved at ${time} — save it to keep it` + (rec.more ? ` · ${rec.more} more: start another YDDD window to recover ${rec.more === 1 ? "it" : "them"}` : ""));
      } catch (e) {
        this.fail(e);
      }
      return;
    }
  }

  /** Stress-test scene: `n` separate solids (alternating boxes / cylinders) on a square grid. */
  loadStressScene(n: number): void {
    const t0 = performance.now();
    const ground: Frame = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
    const cols = Math.ceil(Math.sqrt(n));
    const pitch = 20;
    const bodies: (BodyGeom & { name: string })[] = [];
    for (let i = 0; i < n; i++) {
      const x = (i % cols) * pitch, y = Math.floor(i / cols) * pitch;
      const h = 5 + ((i * 7) % 11);
      const cyl = i % 2 === 1;
      const shape = cyl ? makeCylinder(ground, [x, y, 0], 5, h) : makeBox(ground, [x, y, 0], 10, 10, h);
      bodies.push({ name: `${cyl ? "Cylinder" : "Box"} ${i + 1}`, kind: "solid", shape });
    }
    this.doc.reset(bodies);
    this.viewport.setView("iso");
    this.viewport.fit();
    this.toast(`Stress scene: ${n} solids in ${Math.round(performance.now() - t0)} ms`);
  }

  private async fileImportStep(): Promise<void> {
    const file = await window.yddd.openFile({ title: "Import STEP", filters: [{ name: "STEP", extensions: ["step", "stp"] }], binary: true });
    if (file) await this.importStepData(file.data as Uint8Array, file.path.split(/[\\/]/).pop()!.replace(/\.(step|stp)$/i, ""));
  }

  /** Add a STEP file's solids to the model (see fileImportStep). */
  async importStepData(data: Uint8Array, base: string): Promise<void> {
    try {
      // Read in the background kernel (with the display meshes): the app stays live while a big file loads
      // (kernel=native: read by the doc kernel — native bodies; mainNativeBg importedStep)
      const shapes = nativeBodies() ? (this.toast("Reading the STEP file…"), await mb.importedStep(data)) : this.bgKernel.ready ? (this.toast("Reading the STEP file…"), (await this.bgKernel.run({ op: "importStep", data })).solids.map(solidFrom)) : await importStep(data);
      const bodies = shapes.map((s) => this.doc.makeBody(s, base));
      this.doc.commit([...this.doc.bodies, ...bodies], "Import STEP");
      this.viewport.fit();
      this.toast(`Imported ${bodies.length} solid(s)`);
    } catch (e) {
      this.fail(e);
    }
  }

  /**
   * STL import. A small closed mesh (a CAD part) becomes editable solids; a big one (a scan, a
   * sculpt, a 3D-print model) or one with holes stays a mesh: turning 200k triangles into B-rep
   * faces takes minutes and gives a solid too heavy to edit anyway.
   */
  private async fileImportStl(): Promise<void> {
    const file = await window.yddd.openFile({ title: "Import STL", filters: [{ name: "STL", extensions: ["stl"] }], binary: true });
    if (file) this.importStlData(file.data as Uint8Array, file.path.split(/[\\/]/).pop()!.replace(/\.stl$/i, ""));
  }

  /** File → Open Picture…: an image as a flat face object (see addPicture). */
  private async fileOpenPicture(): Promise<void> {
    const file = await window.yddd.openFile({ title: "Open Picture", filters: [{ name: "Pictures", extensions: Object.keys(PICTURE_TYPES) }], binary: true });
    if (!file) return;
    const name = file.path.split(/[\\/]/).pop()!;
    try {
      await this.addPicture(file.data as Uint8Array<ArrayBuffer>, name);
    } catch (e) {
      this.toast(`Couldn't read the picture "${name}"${e instanceof Error && e.message ? ` (${e.message})` : ""}`, "error");
    }
  }

  /**
   * A picture file's bytes (`file`: its name, the type from its extension) as a new object: a flat face on the
   * ground under the middle of the view, 100 mm on its long side, the image on it (its top towards +Y), selected.
   * Returns its id.
   */
  async addPicture(data: Uint8Array<ArrayBuffer>, file: string): Promise<number> {
    const ext = file.split(".").pop()!.toLowerCase();
    const blob = new Blob([data], { type: PICTURE_TYPES[ext] ?? "image/png" });
    const url = await new Promise<string>((ok, fail) => {
      const r = new FileReader();
      r.onload = () => ok(r.result as string);
      r.onerror = () => fail(r.error ?? new Error("not readable"));
      r.readAsDataURL(blob);
    });
    const img = new Image();
    img.src = url;
    await img.decode();
    if (!img.width || !img.height) throw new Error("no picture in it");
    const k = 100 / Math.max(img.width, img.height), w = img.width * k, h = img.height * k;
    const t = this.viewport.cameraState().target;
    const c: V3 = [t.x, t.y, 0];
    const ground: Frame = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
    const face = makeRectFace(ground, c, w, h);
    // Which corner (in the outline's order) is the image's bottom left, and which way round its bottom right is.
    const corners = pointCenter(face, face.faces[0].hashCode)?.corners ?? [];
    const near = (p: V3, x: number, y: number) => Math.hypot(p[0] - x, p[1] - y) < 1e-6;
    const corner = corners.findIndex((p) => near(p, c[0] - w / 2, c[1] - h / 2));
    if (corners.length !== 4 || corner < 0) throw new Error("its face could not be made");
    const dir = near(corners[(corner + 1) % 4], c[0] + w / 2, c[1] - h / 2) ? 1 : -1;
    const body: Body = { ...this.doc.makeBody(face, "Picture", "face"), picture: { img: addImage(url), corner, dir } };
    this.doc.commit([...this.doc.bodies, body], "Open Picture");
    this.setMode("body");
    this.setSelection([{ kind: "body", body: body.id, id: 0 }]);
    this.toast(`Picture "${file}" added on the ground (${fmt(w)} × ${fmt(h)} mm) — move, turn or scale it like any object (S to size it)`);
    return body.id;
  }

  /** Add an STL file's contents to the model (see fileImportStl). Returns the new bodies' ids. */
  importStlData(data: Uint8Array, base: string): number[] {
    try {
      const mesh = parseStl(data);
      if (!mesh.triangleCount) throw new Error("The STL file has no triangles");
      let solids: Solid[] = [];
      let why = `${mesh.triangleCount.toLocaleString()} triangles`;
      if (mesh.triangleCount <= STL_SOLID_MAX) {
        try {
          const r = importStl(data);
          if (r.open) why = "the mesh has holes";
          else solids = r.solids;
        } catch {
          why = "the mesh has holes";
        }
      }
      // Exporters keep their own origin (an assembly position, a print-bed corner), so the model
      // could land far away: centre it on the origin in X/Y with its bottom on the ground.
      const [lo, hi] = mesh.boundingBox.bounds;
      const d: V3 = [-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -lo[2]];
      const place = <T extends Solid | TriMesh>(g: T): T => (d.some((x) => Math.abs(x) > 1e-9) ? translateShape(g, d) : g);
      const bodies = solids.length ? solids.map((s) => this.doc.makeBody(place(s), base)) : [this.doc.makeBody(place(mesh), base, "mesh")];
      this.doc.commit([...this.doc.bodies, ...bodies], "Import STL");
      this.setMode("body");
      this.setSelection(bodies.map((b) => ({ kind: "body", body: b.id, id: 0 })));
      this.viewport.fit();
      if (solids.length) this.toast(`Imported ${solids.length} solid(s), ${solids.reduce((n, s) => n + s.faces.length, 0)} faces`);
      else this.toast(`Imported as a mesh (${why}): move, rotate, scale, copy and export it with your solids — it can't be edited`);
      return bodies.map((b) => b.id);
    } catch (e) {
      this.fail(e);
      return [];
    }
  }

  /** File → Settings: a Radius | Diameter switch for circles, cylinders, spheres and polygons (corner to corner); Snap: Auto (Ctrl: free) | Hold Ctrl; Orbit around: View centre | Selection; solids' opacity (normal / x-ray). Saved at once (localStorage). */
  private settingsDialog(): void {
    document.getElementById("props-dlg")?.remove();
    const dlg = document.createElement("form");
    dlg.id = "props-dlg";
    dlg.innerHTML =
      `<h4>Settings</h4>` +
      `<label class="range-row" title="The size of the text on the menu bar and its menus, the toolbar, the Recent strip and the Sketch bar"><span>UI Scale</span><input type="range" data-k="tbtext" min="80" max="160" step="10"><output></output></label>` +
      `<div class="seg-row"><span>Circles, cylinders, spheres, polygons</span><span class="seg"><button type="button" class="btn" data-v="r">Radius</button><button type="button" class="btn" data-v="d">Diameter</button></span></div>` +
      `<div class="seg-row" title="Auto: tools snap without a key, Ctrl places freely. Hold Ctrl: no snapping unless Ctrl is held"><span>Snap</span><span class="seg snap-seg"><button type="button" class="btn" data-v="auto">Auto (Ctrl: free)</button><button type="button" class="btn" data-v="ctrl">Hold Ctrl</button></span></div>` +
      `<div class="seg-row" title="Selection: orbiting — and Top / Front / Right / Iso — turn about the selected objects, which stay put on screen (nothing selected: the view's centre)"><span>Orbit around</span><span class="seg orbit-seg"><button type="button" class="btn" data-v="view">View centre</button><button type="button" class="btn" data-v="selection">Selection</button></span></div>` +
      `<label class="range-row" title="How solid the solids look normally — 100%: opaque"><span>Solid opacity</span><input type="range" data-k="solid" min="5" max="100" step="5"><output></output></label>` +
      `<label class="range-row" title="How solid the solids look in X-ray (Shift+X), where hidden faces and edges show through"><span>X-ray opacity</span><input type="range" data-k="xray" min="5" max="100" step="5"><output></output></label>` +
      `<div class="op-buttons"><button type="submit" class="btn primary">Done</button></div>`;
    const vp = this.viewport;
    const tb = dlg.querySelector<HTMLInputElement>("input[data-k=tbtext]")!, tbOut = tb.nextElementSibling!;
    tb.value = String(toolbarTextSetting());
    tbOut.textContent = `${tb.value}%`;
    tb.addEventListener("input", () => {
      tbOut.textContent = `${tb.value}%`;
      localStorage.setItem(TB_TEXT_KEY, tb.value);
      applyToolbarText(Number(tb.value));
    });
    for (const r of dlg.querySelectorAll<HTMLInputElement>(".range-row input[data-k=solid], .range-row input[data-k=xray]")) {
      const solid = r.dataset.k === "solid", out = r.nextElementSibling!;
      r.value = String(Math.round((solid ? vp.solidOpacity : vp.xrayOpacity) * 100));
      out.textContent = `${r.value}%`;
      r.addEventListener("input", () => {
        const v = Number(r.value) / 100;
        out.textContent = `${r.value}%`;
        localStorage.setItem(solid ? SOLID_OPACITY_KEY : XRAY_OPACITY_KEY, r.value);
        vp.setOpacity(solid ? v : vp.solidOpacity, solid ? vp.xrayOpacity : v);
      });
    }
    const seg = [...dlg.querySelectorAll<HTMLButtonElement>(".seg:not(.snap-seg):not(.orbit-seg) button")];
    const snapSeg = [...dlg.querySelectorAll<HTMLButtonElement>(".snap-seg button")];
    const orbitSeg = [...dlg.querySelectorAll<HTMLButtonElement>(".orbit-seg button")];
    const show = () => {
      seg.forEach((b) => b.classList.toggle("primary", (b.dataset.v === "d") === byDiameter()));
      snapSeg.forEach((b) => b.classList.toggle("primary", (b.dataset.v === "auto") === vp.autoSnap));
      orbitSeg.forEach((b) => b.classList.toggle("primary", (b.dataset.v === "selection") === (localStorage.getItem(ORBIT_KEY) === "selection")));
    };
    for (const b of orbitSeg)
      b.addEventListener("click", () => {
        localStorage.setItem(ORBIT_KEY, b.dataset.v!);
        show();
      });
    for (const b of snapSeg)
      b.addEventListener("click", () => {
        this.setAutoSnap(b.dataset.v === "auto");
        show();
      });
    for (const b of seg)
      b.addEventListener("click", () => {
        localStorage.setItem(CIRCLE_SIZE_KEY, b.dataset.v!);
        show();
      });
    const close = () => {
      dlg.remove();
      $("viewport").focus?.();
    };
    dlg.addEventListener("submit", (e) => {
      e.preventDefault();
      close();
    });
    dlg.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") close();
    });
    $("viewport").appendChild(dlg);
    show();
    dlg.querySelector<HTMLButtonElement>("button[type=submit]")!.focus();
  }

  /**
   * STL quality before exporting: Draft / Normal / Fine presets or custom values, with the
   * resulting triangle count and file size. Remembers the last choice. Null if cancelled.
   */
  /**
   * Draft / Normal / Fine / custom mesh quality, with a triangle count — STL / 3MF export's, and (`opts`) Convert to
   * mesh's: its own title, button, note, remembered choice, hints; its count only on asking for a big solid (meshing a
   * car body at Fine to count is a job in itself, each time a preset is clicked).
   */
  private stlQualityDialog(solids: (Solid | TriMesh)[], format = "STL", opts?: { title: string; button: string; key: string; start: StlQuality; note: string; hints: [string, string, string]; countOnAsk: boolean }): Promise<StlQuality | null> {
    const hints = opts?.hints ?? ["quick test prints, previews", "most 3D printing", "resin printers, smooth curves"];
    const PRESETS: { name: string; q: StlQuality; hint: string }[] = [
      { name: "Draft", q: { tolerance: 0.1, angle: 15 }, hint: hints[0] },
      { name: "Normal", q: { tolerance: 0.02, angle: 8 }, hint: hints[1] },
      { name: "Fine", q: { tolerance: 0.005, angle: 3 }, hint: hints[2] },
    ];
    const KEY = opts?.key ?? STL_QUALITY_KEY;
    let last: StlQuality = opts?.start ?? PRESETS[1].q;
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as StlQuality | null;
      if (saved && saved.tolerance > 0 && saved.angle > 0) last = saved;
    } catch {
      // keep Normal
    }
    return new Promise((resolve) => {
      document.getElementById("props-dlg")?.remove();
      const dlg = document.createElement("form");
      dlg.id = "props-dlg";
      dlg.noValidate = true;
      dlg.innerHTML =
        `<h4>${opts ? escapeHtml(opts.title) : `Export ${format} — quality`}</h4>` +
        (opts ? `<div class="op-note">${escapeHtml(opts.note)}</div>` : "") +
        `<div class="stl-presets">${PRESETS.map((p, i) => `<label class="stl-preset"><input type="radio" name="preset" value="${i}"><span><b>${p.name}</b> <small>${p.q.tolerance} mm · ${p.q.angle}° — ${p.hint}</small></span></label>`).join("")}` +
        `<label class="stl-preset"><input type="radio" name="preset" value="custom"><span><b>Custom</b></span></label></div>` +
        `<label><span>Surface accuracy (mm)</span><input type="number" data-k="tolerance" step="0.005" min="0.0005"></label>` +
        `<label><span>Angle (°)</span><input type="number" data-k="angle" step="1" min="0.5"></label>` +
        `<div class="stl-estimate">…</div>` +
        `<div class="op-buttons"><button type="button" class="btn" data-act="cancel">Cancel</button><button type="submit" class="btn primary">${opts ? escapeHtml(opts.button) : "Export…"}</button></div>`;
      const radios = [...dlg.querySelectorAll<HTMLInputElement>("input[name=preset]")];
      const tol = dlg.querySelector<HTMLInputElement>("input[data-k=tolerance]")!, ang = dlg.querySelector<HTMLInputElement>("input[data-k=angle]")!;
      const est = dlg.querySelector<HTMLElement>(".stl-estimate")!;
      const read = (): StlQuality | null => {
        const q = { tolerance: parseFloat(tol.value), angle: parseFloat(ang.value) };
        return q.tolerance >= 0.0005 && q.angle >= 0.5 && q.angle <= 60 ? q : null;
      };
      let timer = 0;
      const estimate = () => {
        clearTimeout(timer);
        if (opts?.countOnAsk) {
          // (a big solid: counted only when asked)
          est.innerHTML = `<button type="button" class="btn" data-act="count">Count triangles</button>`;
          est.querySelector("button")!.addEventListener("click", () => {
            est.textContent = "…";
            setTimeout(count, 30);
          });
          return;
        }
        est.textContent = "…";
        timer = window.setTimeout(count, 250);
      };
      let asked = 0; // (kernel=native: the count comes later — a reply to an older quality is dropped)
      const count = async () => {
        const q = read();
        if (!q) return void (est.textContent = "Accuracy ≥ 0.0005 mm, angle 0.5–60°");
        const mine = ++asked;
        try {
          const n = exportsNatively() ? await stlTriangleCountNative(solids, q) : stlTriangleCount(solids, q);
          if (mine !== asked) return;
          // (a mesh in the .yddd file: 36 bytes a triangle + its face number, as base64 text)
          const mb = opts ? (n * 40 * 4) / 3 / 1e6 : (84 + 50 * n) / 1e6, size = mb < 0.1 ? `${Math.max(1, Math.round(mb * 1000))} KB` : `${mb.toFixed(1)} MB`;
          est.textContent = `≈ ${n.toLocaleString()} triangles · ${opts ? `about ${size} in the file` : size}`;
        } catch (e) {
          if (mine === asked) est.textContent = errorMessage(e);
        }
      };
      const show = (q: StlQuality) => {
        tol.value = String(q.tolerance);
        ang.value = String(q.angle);
        const i = PRESETS.findIndex((p) => p.q.tolerance === q.tolerance && p.q.angle === q.angle);
        radios[i >= 0 ? i : radios.length - 1].checked = true;
        estimate();
      };
      for (const r of radios) r.addEventListener("change", () => (r.value === "custom" ? tol.focus() : show(PRESETS[Number(r.value)].q)));
      for (const i of [tol, ang]) i.addEventListener("input", () => show({ tolerance: parseFloat(tol.value), angle: parseFloat(ang.value) }));
      const close = (q: StlQuality | null) => {
        clearTimeout(timer);
        dlg.remove();
        $("viewport").focus?.();
        resolve(q);
      };
      dlg.addEventListener("submit", (e) => {
        e.preventDefault();
        const q = read();
        if (!q) return this.toast("STL quality: accuracy at least 0.0005 mm, angle 0.5–60°", "error");
        localStorage.setItem(KEY, JSON.stringify(q));
        close(q);
      });
      dlg.querySelector("[data-act=cancel]")!.addEventListener("click", () => close(null));
      dlg.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Escape") close(null);
      });
      $("viewport").appendChild(dlg);
      show(last);
      dlg.querySelector<HTMLButtonElement>("button[type=submit]")!.focus();
    });
  }

  /** Bodies that would print badly: a solid that isn't closed or that OpenCascade finds broken, a mesh with gaps. */
  private async printProblems(bodies: Body[]): Promise<{ body: Body; why: string }[]> {
    const out: { body: Body; why: string }[] = [];
    for (const b of bodies) {
      if (b.kind === "mesh") {
        const open = openEdgeCount(meshForExport(b.shape, { tolerance: 0.02, angle: 8 }));
        if (open) out.push({ body: b, why: `not closed — ${open} open edge${open === 1 ? "" : "s"} (gaps in the mesh)` });
      } else if (b.kind === "solid" && exportsNatively() && isNShape(b.shape)) {
        // (kernel=native: the doc kernel's solidPieces / isValid)
        const p = await mb.solidProblem(b.shape as Shape);
        if (p === "open") out.push({ body: b, why: "not a closed solid (an open surface)" });
        else if (p === "broken") out.push({ body: b, why: "not a valid solid (OpenCascade finds it broken)" });
      } else if (b.kind === "solid") {
        if (!solidPieces(b.shape).length) out.push({ body: b, why: "not a closed solid (an open surface)" });
        else if (!isValidShape(b.shape)) out.push({ body: b, why: "not a valid solid (OpenCascade finds it broken)" });
      }
    }
    return out;
  }

  private async fileExport(kind: "step" | "stl" | "3mf"): Promise<void> {
    const ids = this.selectedBodyIds();
    let bodies = ids.length ? this.doc.bodies.filter((b) => ids.includes(b.id)) : this.doc.bodies.filter((b) => !this.hidden.has(b.id));
    if (bodies.some((b) => b.kind === "path")) {
      this.toast(`${kind.toUpperCase()} skips paths (open lines from a sketch) — they have no surface`);
      bodies = bodies.filter((b) => b.kind !== "path");
    }
    // Only what has a volume, in every format: flat faces are left out.
    const withVolume = bodies.filter((b) => b.kind !== "face");
    if (withVolume.length < bodies.length) this.toast(`${kind.toUpperCase()} skips flat faces (no volume) — exporting solids${kind === "step" ? "" : " and meshes"} only`);
    bodies = withVolume;
    // (STL / 3MF: solids and meshes in one file — a slicer handles touching / overlapping parts)
    if (kind === "step") {
      const solids = bodies.filter((b) => b.kind !== "mesh");
      const meshes = bodies.length - solids.length;
      if (meshes) {
        // STEP holds only solids: say so before writing a file that silently lacks the meshes.
        const names = bodies.filter((b) => b.kind === "mesh").map((b) => `"${b.name}"`).join(", ");
        const buttons = solids.length ? ["Export STEP without meshes", "Export STL instead", "Cancel"] : ["Export STL instead", "Cancel"];
        const choice = await window.yddd.ask({
          message: solids.length ? `STEP will not include ${meshes === 1 ? "the STL mesh" : `${meshes} STL meshes`}` : "STEP can't export STL meshes",
          detail: `${names} ${meshes === 1 ? "is a mesh" : "are meshes"} (imported STL). STEP files hold only solids, so ${meshes === 1 ? "it" : "they"} would be left out.\n\nExport STL keeps the solids and the meshes together in one file.`,
          buttons,
        });
        const act = buttons[choice];
        if (act === "Export STL instead") return this.fileExport("stl");
        if (act !== "Export STEP without meshes") return;
      }
      bodies = solids;
    }
    if (!bodies.length) {
      this.toast("Nothing to export", "error");
      return;
    }
    // Solids OpenCascade finds broken or open, meshes with gaps: say so first (Cancel selects them).
    const problems = await this.printProblems(bodies);
    if (problems.length) {
      const one = problems.length === 1;
      const choice = await window.yddd.ask({
        message: one ? `"${problems[0].body.name}" may not print` : `${problems.length} objects may not print`,
        detail: `${problems.map((p) => `"${p.body.name}": ${p.why}`).join("\n")}\n\nA slicer may refuse ${one ? "it" : "them"} or print ${one ? "it" : "them"} wrong.`,
        buttons: ["Export anyway", "Cancel"],
      });
      if (choice !== 0) {
        this.setMode("body");
        this.setSelection(problems.map((p) => ({ kind: "body", body: p.body.id, id: 0 })));
        return;
      }
    }
    const shapes = bodies.map((b) => b.shape);
    let quality: StlQuality | null = { tolerance: 0.02, angle: 8 };
    if (kind !== "step" && shapes.some(notMesh)) {
      // Only solids are meshed at a chosen quality; meshes are written as they are.
      quality = await this.stlQualityDialog(shapes as (Solid | TriMesh)[], kind.toUpperCase());
      if (!quality) return;
    }
    try {
      let buf: ArrayBuffer | Uint8Array;
      if (exportsNatively()) {
        // (kernel=native: written in the doc kernel — the app stays live; 3MF's ZIP made here, as kernel.ts does)
        this.toast(`Exporting ${kind.toUpperCase()}…`);
        buf =
          kind === "step" ? await exportStepNative(bodies.map((b) => ({ shape: b.shape as Shape, name: b.name })))
          : kind === "3mf" ? await write3mf(await Promise.all(bodies.map(async (b) => ({ name: b.name, mesh: await meshForExportNative(b.shape as Solid | TriMesh, quality!) }))))
          : await exportStlNative(shapes as (Solid | TriMesh)[], quality!);
      } else if (this.bgKernel.ready) {
        // Written in the background kernel: the app stays live meanwhile (a fine STL of a big model takes a while)
        const item = (b: Body): JobShape => (b.kind === "mesh" ? { mesh: b.shape.positions } : { brep: serializeShape(b.shape as Shape) });
        const job: KernelJob =
          kind === "step" ? { op: "exportStep", items: bodies.map((b) => ({ brep: serializeShape(b.shape as Shape), name: b.name })) }
          : kind === "3mf" ? { op: "export3mf", items: bodies.map((b) => ({ ...item(b), name: b.name })), quality: quality! }
          : { op: "exportStl", items: bodies.map(item), quality: quality! };
        this.toast(`Exporting ${kind.toUpperCase()}…`);
        buf = (await this.bgKernel.run(job)).data;
      } else {
        buf =
          kind === "step" ? await exportStep(shapes.filter(notMesh).map((shape, i) => ({ shape, name: bodies[i].name })))
          : kind === "3mf" ? await write3mf(bodies.map((b) => ({ name: b.name, mesh: meshForExport(b.shape as Solid | TriMesh, quality!) })))
          : await exportStl(shapes as (Solid | TriMesh)[], quality!);
      }
      const base = this.doc.filePath?.split(/[\\/]/).pop()?.replace(/\.yddd$/, "") ?? "model";
      const path = await window.yddd.saveFile({
        title: `Export ${kind.toUpperCase()}`,
        defaultPath: `${base}.${kind}`,
        filters: kind === "step" ? [{ name: "STEP", extensions: ["step", "stp"] }] : kind === "3mf" ? [{ name: "3MF", extensions: ["3mf"] }] : [{ name: "STL", extensions: ["stl"] }],
        data: new Uint8Array(buf),
      });
      if (path) this.toast(`Exported ${bodies.length} object(s) to ${path.split(/[\\/]/).pop()}`);
    } catch (e) {
      this.fail(e);
    }
  }

  /**
   * The view as a PNG (no axes, paths, guides). Behind a progress dialog from the key press until the save dialog is up
   * (the system's file dialog can take a while to open): it goes when the save dialog takes the focus (or it's over).
   */
  private async fileExportImage(): Promise<void> {
    if (this.busyNow) return;
    this.busyNow = true;
    const el = document.createElement("div");
    el.id = "busy";
    el.innerHTML = `<div class="busy-box"><div class="spinner"></div><div class="busy-text">Making the image…</div></div>`;
    document.body.appendChild(el);
    const close = () => {
      el.remove();
      this.busyNow = false;
      window.removeEventListener("blur", close);
    };
    try {
      await new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0))); // (the dialog painted first)
      const data = await this.viewport.snapshot();
      const base = this.doc.filePath?.split(/[\\/]/).pop()?.replace(/\.yddd$/, "") ?? "view";
      el.querySelector(".busy-text")!.textContent = "Opening the save dialog…";
      window.addEventListener("blur", close);
      const path = await window.yddd.saveFile({ title: "Save View as Image", defaultPath: `${base}.png`, filters: [{ name: "PNG image", extensions: ["png"] }], data });
      close();
      if (path) this.toast(`Saved the view to ${path.split(/[\\/]/).pop()}`);
    } catch (e) {
      close();
      this.fail(e);
    }
  }
}

/**
 * A solid as a mesh for the mesh tools: at `quality` (Convert asks; Fine otherwise — curves stay as smooth for good, a
 * mesh can't be made finer later), its faces kept, and the gaps a tolerant solid leaves (B-spline faces meeting up to ~0.5 mm apart, each
 * meshed from its own surface) zipped shut — the mesh tools need a closed mesh.
 */
async function meshOfSolidAsync(shape: Solid, quality: StlQuality = { tolerance: 0.005, angle: 3 }): Promise<TriMesh> {
  // (kernel=native: meshed in the doc kernel — the same triangles as kernel.ts solidToMesh's counts / faces)
  const m = exportsNatively() ? await solidToMeshNative(shape, quality) : solidToMesh(shape, quality), closed = closeGaps(m);
  return closed ? new TriMesh(closed.positions, closed.faceIds) : m;
}

// ================================================================ bootstrap

/** Start-up timing (the clock time, ms), in the console — YDDD_STARTUP=1 prints them in the terminal, from the app's start. */
const startupMark = (what: string) => console.info(`[startup] ${what} @${Math.round(performance.timeOrigin + performance.now())}`);

/** WASM OpenCascade events beside the native kernel already in the operations log (each kind once per operation). */
const wasmSeen = new Set<string>();
/**
 * kernel=native: WASM OpenCascade loading / loaded, needed before it loaded (that use failed: "try again in a moment"),
 * a replicad view of a native body, used — to the console, and to the operations log with the operations under way
 * (the same kind during the same operations once: a drag uses it every frame).
 */
const wasmEvent: WasmReport = (event, what) => {
  // (development — setting yddd.wasmSurvey = 1, a build without minifying: each use with the app's code that made it)
  if (wasmSurvey && event !== "loading" && event !== "loaded") return wasmSurveyLine(event, what);
  const during = openOps().join(" / ");
  const key = event === "loading" || event === "loaded" ? `${event} ${what}` : `${event} ${event === "used" ? "" : what} ${during}`;
  if (wasmSeen.has(key)) return;
  wasmSeen.add(key);
  const line = `wasm fallback: ${event} ${what}${during ? ` — during ${during}` : ""}`;
  // (the console line with where it came from — bundle positions, looked up in the package's source maps:
  // rustocc apps/yddd-tauri/tools/stack-lookup.mjs)
  console.warn(`[kernel] ${line}${event === "loading" || event === "loaded" ? "" : ` @ ${stackPlaces()}`}`);
  opNote(line);
};

/** This call's stack as bundle places (file:line:col), the innermost first — this file's reporting frames left out. */
function stackPlaces(): string {
  const at = (new Error().stack ?? "").split("\n").map((l) => /([\w.-]+\.js):(\d+):(\d+)/.exec(l)).filter((m): m is RegExpExecArray => !!m);
  return at.slice(2, 12).map((m) => `${m[1]}:${m[2]}:${m[3]}`).join(" ");
}

const wasmSurvey = (() => {
  try {
    return localStorage.getItem("yddd.wasmSurvey") === "1";
  } catch {
    return false;
  }
})();
/**
 * wasmEvent's survey line: the first frames of the stack outside kernel.ts / replicad / OpenCascade (the code that
 * called into it) — once per those frames; a selftest's own calls marked (theirs, not the app's).
 */
function wasmSurveyLine(event: string, what: string): void {
  const frames = (new Error().stack ?? "").split("\n").slice(1).map((l) => l.trim()).filter((l) => l && !/wasmEvent|wasmSurveyLine|\/(kernel|replicad|replicad_single|y3d_occt|opencascade)[-.]/.test(l) && !/^(at )?(get|Proxy|Object\.get)\b/.test(l));
  const top = frames.slice(0, 4).map((l) => l.replace(/\(?(https?|tauri|file):\/\/[^ )]*\/assets\//, "(").replace(/:\d+\)?$/, ")"));
  const own = frames.some((l) => /selftest/i.test(l));
  const key = `${event} ${top.join(" < ")}`;
  if (wasmSeen.has(key)) return;
  wasmSeen.add(key);
  console.warn(`[wasm-survey] ${own ? "selftest" : "APP"} ${event} ${what} at ${top.join(" < ")}${openOps().length ? ` — during ${openOps().join(" / ")}` : ""}`);
}

async function boot(): Promise<void> {
  const loading = $("loading");
  try {
    startupMark("page loaded");
    // (kernel=native: WASM OpenCascade only when something needs it — each time it's needed or used, logged: wasmEvent)
    if (kernelMode() === "native" && (await nativeReady())) lazyKernel(wasmEvent);
    else {
      // (kernel=native asked for, its process didn't start — kernelClient nativeReady said why: all of it in WASM)
      if (kernelMode() === "native") {
        const line = "wasm fallback: the native kernel didn't start — everything in WASM OpenCascade this session";
        console.warn(`[kernel] ${line}`);
        opNote(line);
      }
      await initKernel();
    }
    startupMark("kernel ready");
    // Manifold (the mesh tools) loads meanwhile — not waited for
    manifoldModule({ locateFile: () => manifoldWasm }).then(useManifold, (e) => console.warn("Manifold (mesh tools) didn't load:", e));
    inchFields();
    const app = new App();
    startupMark("window built");
    requestAnimationFrame(() => requestAnimationFrame(() => startupMark("first frame")));
    (window as unknown as { ydddApp: App }).ydddApp = app; // handy for debugging in DevTools
    (window as unknown as { ydddAgent: Agent }).ydddAgent = new Agent(app); // AI agents (MCP): main.ts's agent port calls it
    (window as unknown as { ydddKernel: object }).ydddKernel = { selectByName, selectByNameAsync, nativeBodies, scrapeSurface, scrapeSplit, extendPath, extendEnds, shellSharpEdges, thickenFaces, loftOutlines, loftPipe, guideSpans, offsetFaces, offsetFacesQuick, sideWallFaceIds, facesBorderEdgeIds, curveFacesOnto, linkSimilarCopies, liesOnSolid, edgeFaceIds, closeShapes, pathEnds, lineWire, probePoints, isValidShape, serializeShape, deserialize, rotateShape, translateShape, scaleShape, pushPull, makeCylinder, makeCone, sweepFace, pointCenter, pullToPoint, solidTips, roundTip, tipRadiusMax, gridfinityBin, gridfinityBaseplate, boltSolid, nutSolid, threadCutter, labelledCutter, nutTrap, METRIC_SIZES, guidePlaneNormal, roughBounds, optimalBounds, wrappedTextFaces, makeBox, importStl, parseStl, exportStl, importStep, exportStep, solidVolume, faceInfo, booleanOp, tessellate, splitFaceByLine, makeCircleFace, makeRectFace, makePolygonFace, makeTextFaces, loadTextFont, BUILT_IN_FONTS, boxFromFace, boxLid, boxDividers, offsetRing, roundSome, meshForExport, write3mf, revolveFace, extrudeFace, extrudeFaceScaled, edgeLoopFace, offsetFace, makeSphereAt, mirrorShape, sketchPath, filletEdges, chamferEdges, shellSolid, shellWallReport, sectionShell, beltFace, splitByPlane, solidPieces, roundRim, resizeRounds, fillRounds, holeAt, edgeChain, circleOf, fillHoles, resizeHoles, seamEdgeIds, smoothSurfaceFaces, standInTessellation, needsBackgroundMesh, lastShellSteps: () => shellSteps, meshops: { manifoldReady, meshEdges, cutMesh, roundMeshEdges, meshBoolean, meshPieces, solidToMesh, sandMesh, closeGaps } }; // used by the tests and npm run bench:ops
    loading.remove();
    // (kernel=native: the doc kernel started now — bodies made from then on are its; mainNative.ts)
    void nativeReady();
    // (development: the native bodies' check — setting yddd.mainSelftest, mainNativeSelftest.ts)
    if (localStorage.getItem("yddd.mainSelftest")) void import("./mainNativeSelftest").then((m) => m.mainSelftest(app, localStorage.getItem("yddd.mainSelftest")!)).catch((e) => console.error(`[main-selftest] FAIL ${(e as Error)?.stack ?? e}`));
    const stress = Number(new URLSearchParams(location.search).get("stress"));
    if (stress > 0) app.loadStressScene(Math.min(stress, 50000));
    else await app.offerRecovery();
  } catch (e) {
    loading.classList.add("error");
    const msg = errorMessage(e);
    const webgl = /webgl/i.test(msg);
    loading.innerHTML = `<div>${webgl ? "Failed to start 3D graphics (WebGL):" : "Failed to start the geometry kernel:"}</div><div>${escapeHtml(msg)}</div>`
      + (webgl ? "<div>Check the graphics drivers, or turn on 3D acceleration if YDDD runs in a virtual machine.</div>" : "");
    console.error(e);
  }
}

void boot();
