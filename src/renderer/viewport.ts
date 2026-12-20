/**
 * 3D viewport: renders bodies (tessellated B-rep), handles picking of
 * bodies / faces / edges, selection highlighting, tool overlays, operation
 * previews ("ghosts") and the move/rotate gizmo.
 *
 * Coordinate system is CAD-style Z-up, units are millimetres.
 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { DEFAULT_KEYS, dragGesture, navAction, wheelGesture, wheelZooms, type NavGestures } from "./keymap";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import type { Body, Dimension, Look } from "./document";
import { deg, num } from "./format";
import { ICONS } from "./icons";
import { faceTessellation, meshHasFaces, type MeshTessellation } from "./meshops";
import { tessellate, circleOf, pointCenter, kindOf, isWire, curvedFaceCenter, cylinderCenter, nearestOnEdge, rigidSource, movedIds, isMesh, needsBackgroundMesh, nearSmoothEdgeIds, standInTessellation, type Geom, type Shape, type Tessellation, TriMesh, type V3 } from "./kernel";
import { imageUrl } from "./picture";
import { twinView } from "./kernelClient";
import { isNShape } from "./mainNative";
import { knownBox, movedIdsAny } from "./mainNativeOps";
import { pictureUVs as kernelPictureUVs } from "./kernelApi.gen";
import { isEdgeRef, isFaceRef, isShapeRef, type ShapeRef } from "./shapeRef";
import { MeshBVH, acceleratedRaycast } from "three-mesh-bvh";

/**
 * Picking a big mesh through a bounds tree: three.js tests every triangle a ray's box takes in — bottle.yddd's
 * 730 000-triangle mesh, tens of ms each hover. Built the first time one is picked (indirect: the triangles keep their
 * order — faceStarts, Sand's slots; not verbose: a mesh with many triangles in one spot stops at depth 40, still right,
 * but warned on the console each time); small ones as before.
 */
const BVH_MIN_TRIANGLES = 20000;
THREE.Mesh.prototype.raycast = function (this: THREE.Mesh, raycaster: THREE.Raycaster, hits: THREE.Intersection[]) {
  const g = this.geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH };
  if (!g.boundsTree && g.attributes.position && !g.morphAttributes.position && !(this as THREE.SkinnedMesh).isSkinnedMesh && (g.index?.count ?? g.attributes.position.count) / 3 >= BVH_MIN_TRIANGLES) g.boundsTree = new MeshBVH(g, { indirect: true, verbose: false });
  acceleratedRaycast.call(this, raycaster, hits);
};

/**
 * A body's exact geometry as the viewport reads it (snap points, straight edges, arcs, boxes): its replicad shape, or —
 * the native kernel on (kernelClient.ts, setting `kernel=native`) — the doc kernel's facts about it (shapeRef.ts: its
 * ShapeRef, or a replicad shape's twin, with the replicad shape's face / edge ids). The same few reads either way.
 */
interface ExactPoint {
  toTuple(): number[];
}
interface ExactEdge {
  hashCode: number;
  geomType: string;
  startPoint: ExactPoint;
  endPoint: ExactPoint;
  pointAt(t: number): ExactPoint;
}
interface ExactFace {
  hashCode: number;
  geomType: string;
  center: ExactPoint;
}
interface Exact {
  edges: ExactEdge[];
  faces: ExactFace[];
  boundingBox: { bounds: [number, number, number][] | number[][] };
}

/**
 * The native facts of a body's shape (a ShapeRef, or a replicad shape's twin), else null (read with replicad). `full`:
 * centres, areas, the box are needed — a twin without them yet is read with replicad meanwhile (they're asked for).
 */
/** Nothing to draw yet (a native body whose mesh is on its way: see the views' build). */
const NO_MESH: Tessellation = { faces: { vertices: [], normals: [], triangles: [], faceGroups: [] }, edges: { lines: [], edgeGroups: [] } };
const nativeOf = (body: Body, full = false): ShapeRef | null => (body.kind === "solid" || body.kind === "face" || body.kind === "path" ? twinView(body.shape, full) : null);

/**
 * A picture's texture coordinates from its face's 4 outline corners (kernel.ts pointCenter): each point of P's place
 * across the edge corner → corner + dir (u) and up corner → corner − dir (v). Null: not 4 corners, or squashed.
 */
function uvsOf(cs: V3[], corner: number, dir: number, P: ArrayLike<number>): Float32Array | null {
  if (cs.length !== 4) return null;
  const o = new THREE.Vector3(...cs[corner]);
  const a = new THREE.Vector3(...cs[(corner + dir + 4) % 4]).sub(o), b = new THREE.Vector3(...cs[(corner - dir + 4) % 4]).sub(o);
  // p − o = u a + v b: solved with the dot products (a and b need not be square to each other)
  const aa = a.dot(a), bb = b.dot(b), ab = a.dot(b), det = aa * bb - ab * ab;
  if (det <= 1e-12) return null;
  const out = new Float32Array((P.length / 3) * 2), d = new THREE.Vector3();
  for (let i = 0, j = 0; i < P.length; i += 3, j += 2) {
    d.set(P[i] - o.x, P[i + 1] - o.y, P[i + 2] - o.z);
    const da = d.dot(a), db = d.dot(b);
    out[j] = (bb * da - ab * db) / det;
    out[j + 1] = (aa * db - ab * da) / det;
  }
  return out;
}

/** A dimension on screen: a panel's measurement may say more than its length ("2 squares · 83.5"). */
export type ShownDimension = Dimension & { readonly text?: string };

export type SelMode = "body" | "face" | "edge";

/** A selectable element. `id` is the face/edge hash (0 for whole bodies). */
export interface SelItem {
  kind: SelMode;
  body: number;
  id: number;
}

export interface Pick extends SelItem {
  point: THREE.Vector3;
}

export const sameItem = (a: SelItem | null, b: SelItem | null): boolean =>
  !!a && !!b && a.kind === b.kind && a.body === b.body && a.id === b.id;

export type TransformResult =
  | { type: "translate"; vector: V3 }
  | { type: "rotate"; angleDeg: number; axis: V3; center: V3 };

const EDGE_PICK_PX = 8;
/** The camera's field of view (degrees). */
const FOV = 35;
/** The view of an empty model (the app's start, File → New) — as set up and saved in startView.yddd, 2026-11-12. */
const START_VIEW = { position: [171.591038, -266.739418, 144.598214] as V3, target: [43.731779, 17.044253, 25.128623] as V3 };
/** The Iso view's direction (from what it looks at to the camera): 30° down from a corner — higher than the start view, so
 *  an open box's inside shows (the cable box steps click on its floor). */
const ISO_DIR: V3 = [1, -1.2, 0.9];
/** Top / Front / Right: so narrow (the camera that much further back) the view looks orthographic — the rest stays perspective maths. */
const ORTHO_FOV = 2;

/** Something modelPicture / meshPicture draw: triangles placed by `matrix`, in `color`, with their edges (segments, 2 points each). */
interface PicturePart {
  geometry: THREE.BufferGeometry;
  matrix: THREE.Matrix4;
  color: number;
  edges: Float32Array | null;
  /** a face body: see-through, as drawn */
  face: boolean;
}

interface BodyView {
  body: Body;
  /** Drawn from a quick stand-in (standInTessellation) while its real mesh is made in the background. */
  standIn?: boolean;
  group: THREE.Group;
  mesh: THREE.Mesh;
  edges: LineSegments2 | null;
  faceIds: number[];
  faceStarts: number[];
  faceIndex: Map<number, number>;
  /** Surface area of each face group (same order as faceIds), used to prefer small faces when picking. */
  faceAreas: number[];
  edgeIds: number[];
  edgeStarts: number[];
  edgeCounts: number[];
  edgeIndex: Map<number, number>;
  /** Edges that coil (a thread's helixes, see coiled): not picked in Edge mode — nothing works on them yet. */
  coils: Set<number>;
  edgePos: Float32Array;
  /** The edges drawn dark: edgePos without the soft ones (Body.soft) — those in softPos, drawn in its colour lighter. */
  drawPos: Float32Array;
  softPos: Float32Array | null;
  proj: Float32Array | null;
  projStamp: number;
  /** [firstVertex, endVertex) per face group, used to recolour faces inside a batch. */
  faceV: number[];
  /** Each face group's material when not hovered / selected: 0, or 3 + k for a face coloured by "/" Colour (Body.faceColors). */
  faceMat: number[];
  /** A mesh body's: which of its triangles each drawn one is (see MeshTessellation; none: the same order). */
  soupOrder?: Uint32Array;
  vertexCount: number;
  chunk: Chunk | null;
  /** Where this body currently lives inside its chunk's merged mesh (null = not batched). */
  slot: { mesh: THREE.Mesh; vOffset: number } | null;
  /** Lazily built snap points (see snapsOf). */
  /** `inner`: points inside the body (sphere centres) — snappable through the body's own surface. */
  /** `curved`: 1 for the midpoint of a curved edge (not a Move from point mark). */
  snaps?: { pts: Float64Array; kinds: Uint8Array; inner: Uint8Array; curved: Uint8Array; proj: Float32Array | null; projStamp: number };
  /** Its straight edges' ends (exact B-rep, 6 numbers an edge): where a guide crosses one snaps (see guideCrossings). */
  lines?: Float64Array;
  /** Its circles and arcs (exact B-rep): where a guide crosses one snaps too (see arcsOf). */
  arcs?: Arc[];
}

/** A circle edge, or an arc of one: centre, unit normal, radius; `u` (to its start) and `w` = normal × u span its
 *  plane; `sweep`: the angle it runs from `u` toward `w` (negative: the other way; 2π: a whole circle). */
interface Arc {
  c: THREE.Vector3;
  n: THREE.Vector3;
  r: number;
  u: THREE.Vector3;
  w: THREE.Vector3;
  sweep: number;
}

/** Object snap kinds, in priority order. */
/** Turned axes for the move gizmo (unit, at right angles), e.g. Z along a circle's axis. */
export interface GizmoFrame {
  x: V3;
  y: V3;
  z: V3;
  /** From the gizmo along X to the axis (a circle's radius): a dashed line is drawn along Z there. */
  toAxis?: number;
}

export type SnapKind = "vertex" | "center" | "midpoint" | "axis" | "edge" | "tangent";
/** A guide along an X / Y / Z axis runs at least this far (mm) each way: shorter ones are short guides (their middle snaps). */
export const AXIS_GUIDE_HALF = 500;
const SNAP_KINDS: SnapKind[] = ["vertex", "center", "midpoint"];
const SNAP_PX = 10;
/** While a move is dragged with snapping: the marks of the solid under the cursor shown within this many px of it. */
const HOVER_PX = 150;
/** Snapping onto a line (an edge, a world X / Y / Z axis): a little tighter than onto a point, so the points on it win. */
const SNAP_LINE_PX = 8;

/**
 * Rendering batch: up to CHUNK_SIZE bodies merged into one solid mesh, one
 * flat-face mesh and one edge line set (3 draw calls instead of 2 per body).
 * Bodies stay separate for picking/selection; only drawing is merged.
 * Only the chunk containing a changed body is rebuilt.
 */
interface Chunk {
  ids: Set<number>;
  root: THREE.Group;
  dirty: boolean;
}

const CHUNK_SIZE = 256;
/** The most triangles kept from views no longer on screen (see Viewport.kept): ~3 million, ~70 MB. */
const KEEP_TRIANGLES = 3_000_000;
// (mesh: light purple — a mesh object, an STL or a Shell made as a mesh, told apart from the solids: it isn't editable)
const COLORS = { solid: 0x9aa5b1, region: 0x6f9bd1, mesh: 0xb39ddb, hover: 0xc0c4c8, selected: 0xf0d78c };
/** How far a selected face's colour is drawn as it is, not shaded (the right side / underside stayed a dull brown-yellow). */
const SELECTED_UNSHADED = 0.75;

/** A batched face material whose selected faces keep their light yellow from any side: the shaded colour mixed towards the plain one by the vertices' `glow` attribute (1 on a selected face). */
function unshadedWhenSelected<M extends THREE.Material>(mat: M): M {
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float glow;\nvarying float vGlow;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGlow = glow;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vGlow;")
      .replace("#include <opaque_fragment>", `outgoingLight = mix(outgoingLight, diffuseColor.rgb, vGlow * ${SELECTED_UNSHADED.toFixed(2)});\n#include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => "glow";
  return mat;
}
/** Flat faces: a light see-through fill (the grid shows through) under a blue outline; drawn without depth, so two on one plane blend, not flicker. */
const REGION_OPACITY = 0.5;
/** A body being moved or turned (G, Shift+G, R, Shift+R): see-through, at most this opaque. */
const MOVING_OPACITY = 0.7;
/** While sketching: how much of their usual opacity the model's bodies and edges keep (they can't be edited there). */
const DIM = 0.35;

/**
 * An angle dimension's lines: an arc of radius r round `vertex` from the arm towards `a` to the arm
 * towards `c`, arrowheads at both ends, the arms drawn out to the arc where it lies past them; the
 * text ("90°") goes mid-arc. Null if an arm has no length or the arms are in line.
 */
function angleDimLines(a: THREE.Vector3, vertex: THREE.Vector3, c: THREE.Vector3, r: number): { pts: THREE.Vector3[]; text: string; at: THREE.Vector3 } | null {
  const u = a.clone().sub(vertex), v = c.clone().sub(vertex);
  const lu = u.length(), lv = v.length();
  if (lu < 1e-9 || lv < 1e-9 || !(r > 1e-9)) return null;
  u.divideScalar(lu);
  v.divideScalar(lv);
  const th = u.angleTo(v);
  if (th < 1e-6 || Math.PI - th < 1e-6) return null;
  const at = (t: number) => u.clone().multiplyScalar(Math.sin((1 - t) * th)).add(v.clone().multiplyScalar(Math.sin(t * th))).divideScalar(Math.sin(th));
  const steps = Math.max(8, Math.ceil(th / 0.05)), pts: THREE.Vector3[] = [];
  for (let k = 0; k < steps; k++) pts.push(at(k / steps).multiplyScalar(r).add(vertex), at((k + 1) / steps).multiplyScalar(r).add(vertex));
  const over = Math.max(1, r * 0.08);
  for (const [dir, l] of [[u, lu], [v, lv]] as const) if (r + over > l) pts.push(vertex.clone().addScaledVector(dir, l), vertex.clone().addScaledVector(dir, r + over));
  // Arrowheads at both ends, barbs back along the arc.
  const arrow = Math.min(r * th * 0.2, Math.max(1, r * 0.08));
  const n = u.clone().cross(v).normalize();
  for (const [dir, s] of [[u, 1], [v, -1]] as const) {
    const p = vertex.clone().addScaledVector(dir, r), tan = n.clone().cross(dir).multiplyScalar(s);
    for (const w of [1, -1]) pts.push(p, p.clone().addScaledVector(tan, arrow).addScaledVector(dir, w * arrow * 0.35));
  }
  return { pts, text: deg(THREE.MathUtils.radToDeg(th)), at: at(0.5).multiplyScalar(r).add(vertex) };
}

export class Viewport {
  readonly canvas: HTMLCanvasElement;
  readonly camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private controls: OrbitControls;
  private tc: TransformControls;
  private pivot = new THREE.Object3D();
  private raycaster = new THREE.Raycaster();

  private views = new Map<number, BodyView>();
  private hidden = new Set<number>();
  private bodyRoot = new THREE.Group();
  private batchRoot = new THREE.Group();
  private chunks: Chunk[] = [];
  private xfSet = new Set<number>();
  /** Bodies drawn on their own, not batched (one being sanded: its triangles blanked as the brush takes them). */
  private solo = new Set<number>();
  private hl = { sel: [] as SelItem[], hover: null as SelItem | null, painted: new Set<number>() };
  /** setHighlight's last hover, as given (redrawn by setHidden). */
  private hlHoverArg: SelItem | null = null;
  /** Object mode: glow round the outline of the hovered body (silver) and selected bodies (blue). */
  private glowBody: number | null = null;
  private glowSel: number[] = [];
  /** While moving / rotating: the preview's matrix, so the selected bodies' glow follows it. */
  private glowXf: { ids: Set<number>; matrix: THREE.Matrix4 } | null = null;
  private glow: SilhouetteGlow | null = null;
  private batchMats = {
    solid: unshadedWhenSelected(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, metalness: 0.05, roughness: 0.55, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 })),
    region: unshadedWhenSelected(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, metalness: 0, roughness: 0.7, side: THREE.DoubleSide, transparent: true, opacity: REGION_OPACITY, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })),
  };
  private ghostRoot = new THREE.Group();
  private overlayRoot = new THREE.Group();
  private guideRoot = new THREE.Group();
  private dimRoot = new THREE.Group();
  /** The X / Y / Z axis lines (left out of a snapshot). */
  private axes: THREE.Line[] = [];
  /** The world X / Y lines drawn bold in the Front / Back, Right / Left views (see render). */
  private boldAxes: LineSegments2[] = [];
  /** Dimension text labels (HTML over the canvas) and the 3D point each one sits at. */
  /** `tip`: a label's point its arrow points at (hidden behind a solid: the label hidden too). */
  private dimLabels: { el: HTMLElement; at: THREE.Vector3; parts: THREE.Object3D[]; tip?: THREE.Vector3 }[] = [];
  private dimLabelBox: HTMLElement | null = null;
  /** Labels' arrowheads (filled cones, the tip at `at`): kept the same size on screen. */
  private labelArrows: { mesh: THREE.Mesh; at: THREE.Vector3 }[] = [];
  /** Clicking a dimension's text (index into the list given to setDimensions; -1 = the preview). */
  onDimensionClick: ((i: number) => void) | null = null;
  /** Double-clicking a label's text (index as for onDimensionClick). */
  onLabelDoubleClick: ((i: number) => void) | null = null;
  /** The last press on a dimension's text, to tell a double click (the texts are made again on the first one). */
  private lastDimDown = { i: -1, at: 0 };
  /** Drawn from a camera that has moved (orbit, Fit, a view button…): the app's marks on the view follow it. */
  onViewChange: (() => void) | null = null;
  private viewKey = "";
  /** Guide lines (snap targets); see setGuides. */
  private guides: { a: THREE.Vector3; b: THREE.Vector3 }[] = [];
  private hoverEdges: LineSegments2;
  private selOutline: LineSegments2;
  private hoverOutline: LineSegments2;
  private selEdges: LineSegments2;

  private stamp = 0;
  private renderQueued = false;
  private width = 1;
  private height = 1;

  private xfIds: number[] = [];
  private xfStart = new THREE.Vector3();
  private xfMode: "translate" | "rotate" = "translate";
  private xfEnd: ((r: TransformResult) => void) | null = null;
  private xfChange: ((d: V3) => void) | null = null;

  /** Shared materials, also used by tools for previews. */
  readonly mats = {
    faces: [
      new THREE.MeshStandardMaterial({ color: 0x9aa5b1, metalness: 0.05, roughness: 0.55, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
      new THREE.MeshStandardMaterial({ color: 0xc0c4c8, metalness: 0.05, roughness: 0.55, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
      new THREE.MeshStandardMaterial({ color: 0xf0d78c, metalness: 0.05, roughness: 0.55, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    ],
    // Flat face bodies: bluish, pulled slightly toward the camera so they win over
    // coplanar solid faces / the grid.
    regionFaces: [
      new THREE.MeshStandardMaterial({ color: 0x6f9bd1, metalness: 0, roughness: 0.7, side: THREE.DoubleSide, transparent: true, opacity: REGION_OPACITY, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
      new THREE.MeshStandardMaterial({ color: 0xc0c4c8, metalness: 0, roughness: 0.7, side: THREE.DoubleSide, transparent: true, opacity: 0.9, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
      new THREE.MeshStandardMaterial({ color: 0xf0d78c, metalness: 0, roughness: 0.7, side: THREE.DoubleSide, transparent: true, opacity: 0.9, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    ],
    edge: new LineMaterial({ color: 0x15171a, linewidth: 1 }),
    /** Flat faces' outlines. */
    regionEdge: new LineMaterial({ color: 0x2f7bea, linewidth: 1 }),
    /** Paths (open lines from a sketch): bright, so they show on the dark background and on solids. */
    pathEdge: new LineMaterial({ color: 0xff69b4, linewidth: 2.4 }),
    /** The world X line in the Front / Back view (Num1), Y in the Right / Left view (Num3): thicker, full red / green — the
     * ground seen edge on, it's the line to read. */
    // (drawn after the grid — see makeGrid's bold)
    axisFront: new LineMaterial({ color: 0xff2020, linewidth: 3, transparent: true }),
    axisSide: new LineMaterial({ color: 0x20e040, linewidth: 3, transparent: true }),
    edgeHover: new LineMaterial({ color: 0xe2e5e8, linewidth: 3.5 }),
    edgeSelected: new LineMaterial({ color: 0xffe08a, linewidth: 3.5 }),
    outlineHover: new LineMaterial({ color: 0x7cc4ff, linewidth: 2 }),
    outlineSelected: new LineMaterial({ color: 0x1e88ff, linewidth: 2 }),
    previewFill: new THREE.MeshStandardMaterial({ color: 0x5aa9ff, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false }),
    previewLine: new THREE.LineBasicMaterial({ color: 0x8fd3ff, depthTest: false, transparent: true }),
    /** What a push takes away (showGhostPrisms): seen through the solid. */
    previewCut: new THREE.MeshBasicMaterial({ color: 0xff6b6b, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthTest: false, depthWrite: false }),
    cursor: new THREE.MeshBasicMaterial({ color: 0xffe066, depthTest: false, transparent: true }),
    // Snap markers (square = corner, circle = centre, ...): fat lines, a plain line is always 1px.
    snapMarker: new LineMaterial({ color: 0x4ade80, linewidth: 2.5, depthTest: false, transparent: true }),
  };

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.canvas = this.renderer.domElement;
    container.appendChild(this.canvas);

    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(...START_VIEW.position);
    this.scene.add(this.camera);

    // Lights follow the camera so shading is consistent from every angle. Their targets ride with
    // it too (at the camera): a target left at the world origin made every light shine from about
    // the camera itself, so all faces in view came out alike. A weak sky light and a key from the
    // upper left: tops bright, the front a step darker, the right side darker still.
    // (The old, flatter look, to go back to: sky 1.6; key 1.6 at (1, 1.5, 2); fill 0.5 at
    // (-2, -1, 0.5); targets not added to the camera; inset light 1.6 at (1, 1.5, 2).)
    this.scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x30343a, 1.0));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(-0.8, 2, 2);
    this.camera.add(key, key.target);
    const fill = new THREE.DirectionalLight(0xffffff, 0.4);
    fill.position.set(1.5, -0.3, 1);
    this.camera.add(fill, fill.target);

    this.scene.add(this.makeGrid(), this.batchRoot, this.bodyRoot, this.ghostRoot, this.overlayRoot, this.guideRoot, this.dimRoot);

    this.hoverEdges = this.makeOverlayLines(this.mats.edgeHover);
    this.selEdges = this.makeOverlayLines(this.mats.edgeSelected);
    this.selOutline = this.makeOverlayLines(this.mats.outlineSelected);
    this.hoverOutline = this.makeOverlayLines(this.mats.outlineHover);
    this.scene.add(this.selEdges, this.hoverEdges, this.selOutline, this.hoverOutline);

    this.controls = new OrbitControls(this.camera, this.canvas);
    // The view's mouse gestures (keymap.ts, changed with "/"): by default middle drag or Alt + left drag orbits (Alt
    // for touchpads / mice without a middle button), Shift + left / Shift or Ctrl + middle drag pans, the wheel (a
    // touchpad's two-finger slide) zooms. A plain left click / drag is the tools' and selection's.
    // Each press sets what its button does for this drag. (OrbitControls swaps orbit and pan while Ctrl / Shift is
    // held, so with those held the other one is asked for.)
    this.canvas.addEventListener("pointerdown", (e) => {
      const g = dragGesture(e), act = g ? navAction(this.nav, g) : null;
      const button = (["LEFT", "MIDDLE", "RIGHT"] as const)[e.button];
      if (button) {
        const swap = e.ctrlKey || e.metaKey || e.shiftKey;
        const { ROTATE, PAN, DOLLY } = THREE.MOUSE;
        const does = act === "zoom" ? DOLLY : act === "orbit" ? (swap ? PAN : ROTATE) : act === "pan" ? (swap ? ROTATE : PAN) : -1;
        (this.controls.mouseButtons as Record<string, number>)[button] = does;
        // An orbit turns about the app's point (Settings → Orbit around: Selection), else the view's centre
        this.orbitAbout = does === ROTATE && !this.viewLocked ? (this.orbitPivot?.() ?? null) : null;
        if (this.orbitAbout) this.targetToDepthOf(this.orbitAbout); // (out of Top / Front / Right: perspective sized at it)
        this.orbitTurn = this.camera.quaternion.clone();
      }
      // Sketch: the view stays square to the plane — pan and zoom only.
      this.controls.enableRotate = !this.viewLocked;
      this.controls.enablePan = true;
      this.controls.enableZoom = true;
      // A left-button view drag works over the move / rotate gizmo too — but Shift on a rotate ring turns it finely.
      if (e.button === 0 && act && e.shiftKey && this.xfMode === "rotate" && this.tc.object && this.tc.axis) this.controls.enabled = false;
      else if (e.button === 0 && act) this.tc.enabled = false;
    }, { capture: true });
    // The wheel zooms only with the keys set for it.
    this.canvas.addEventListener("wheel", (e) => {
      this.controls.enableZoom = wheelZooms(this.nav, wheelGesture(e));
    }, { capture: true, passive: true });

    window.addEventListener("pointerup", () => {
      this.orbitAbout = null;
      this.controls.enableRotate = true;
      this.controls.enablePan = true;
      this.tc.enabled = true;
    }, { capture: true });

    this.controls.screenSpacePanning = true;
    this.controls.zoomToCursor = true;
    this.controls.addEventListener("change", () => {
      if (this.orbitAbout) this.turnedAbout(this.orbitAbout, this.orbitTurn);
      this.orbitTurn.copy(this.camera.quaternion);
      // Orbiting out of a Top / Front / Right view: back to perspective (pan and zoom keep the direction).
      if (this.orthoDir && this.camera.getWorldDirection(new THREE.Vector3()).angleTo(this.orthoDir) > 1e-5) this.setFov(FOV);
      this.updateClipPlanes();
      this.stamp++;
      this.requestRender();
    });

    this.tc = new TransformControls(this.camera, this.canvas);
    this.tc.setSpace("world");
    this.tc.setSize(0.65);
    // (rotate: no grey free-turn circle — the X / Y / Z arcs and the screen ring only, cleaner; nor its grab ball)
    this.tc.showXYZE = false;
    // A little see-through, so the model shows behind it (the handle under the cursor still turns solid).
    const gizmoMats = new Set<THREE.Material>();
    this.tc.getHelper().traverse((o) => {
      const m = (o as THREE.Mesh).material;
      if (m) for (const x of Array.isArray(m) ? m : [m]) gizmoMats.add(x);
    });
    for (const m of gizmoMats) {
      m.transparent = true;
      m.opacity *= 0.7;
    }
    // The centre (move freely) handle: a white ring turned to the screen (was a faint white diamond; it
    // is still picked by the bigger invisible diamond round it). The plane squares sit further out from the
    // centre, away from the ring and the arrows, so they are easy to pick.
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    const PLANE_OUT = 0.15; // added to their 0.15 along each of the plane's two axes
    this.tc.getHelper().traverse((o) => {
      const mesh = o as THREE.Mesh;
      const g = mesh.geometry as THREE.BufferGeometry | undefined;
      if (!g) return;
      if (o.name === "XYZ" && g.type === "OctahedronGeometry" && (g as THREE.OctahedronGeometry).parameters.radius === 0.1) {
        mesh.geometry = new THREE.RingGeometry(0.085, 0.1, 40);
        mesh.material = ringMat;
        mesh.onBeforeRender = (_r, _s, camera) => {
          // Face the camera (updateMatrixWorld turned it back square to the world).
          mesh.quaternion.copy(camera.quaternion);
          mesh.updateMatrix();
          mesh.matrixWorld.multiplyMatrices(mesh.parent!.matrixWorld, mesh.matrix);
        };
      } else if (g.type === "BoxGeometry" && (o.name === "XY" || o.name === "YZ" || o.name === "XZ")) {
        mesh.geometry = g.clone().translate(o.name.includes("X") ? PLANE_OUT : 0, o.name.includes("Y") ? PLANE_OUT : 0, o.name.includes("Z") ? PLANE_OUT : 0);
      }
    });
    this.scene.add(this.pivot, this.tc.getHelper());
    this.tc.addEventListener("change", () => this.requestRender());
    this.tc.addEventListener("dragging-changed", (e) => {
      const dragging = (e as unknown as { value: boolean }).value;
      this.controls.enabled = !dragging;
      if (dragging) Object.assign(this.xfFine, { base: 0, ref: 0, last: 0, lastRaw: 0, q0: this.pivot.quaternion.clone() });
      if (!dragging) {
        this.showSnapMarker(null);
        if (this.hoverKey) this.showPivotDots(null);
        this.finishTransformDrag();
      }
    });
    this.tc.addEventListener("objectChange", () => {
      this.fineTurn();
      this.gridSteps();
      this.snapPivot();
      this.applyPivotToBodies();
      if (this.xfChange && this.xfMode === "translate") {
        const d = this.pivot.position.clone().sub(this.xfStart);
        this.xfChange([d.x, d.y, d.z]);
      }
    });
    // Capture phase on window so the pointer is current before TransformControls handles the move.
    window.addEventListener("pointermove", (e) => {
      this.xfPointer = { x: e.clientX, y: e.clientY, ctrl: e.ctrlKey };
      this.updateXfSnap(e.ctrlKey);
      for (const t of this.turnGizmos) t.tc.setRotationSnap(e.ctrlKey !== this.autoSnap ? THREE.MathUtils.degToRad(5) : null);
      this.setFineTurn(e.shiftKey);
    }, { capture: true });
    window.addEventListener("pointerdown", (e) => { this.updateXfSnap(e.ctrlKey); this.setFineTurn(e.shiftKey); }, { capture: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Shift") this.setFineTurn(e.type === "keydown");
      if (e.key !== "Control") return;
      this.setCtrl(e.type === "keydown");
      if (this.xfPointer) this.xfPointer.ctrl = e.type === "keydown";
      this.updateXfSnap(e.type === "keydown");
    };
    window.addEventListener("keydown", onKey, { capture: true });
    window.addEventListener("keyup", onKey, { capture: true });
    window.addEventListener("blur", () => this.setCtrl(false));

    this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    this.showOriginMark();
    new ResizeObserver(() => this.resize(container)).observe(container);
    this.resize(container);
    this.updateClipPlanes();
  }

  // ------------------------------------------------------------ scene setup

  private makeGrid(): THREE.Group {
    const g = new THREE.Group();
    const minor = new THREE.GridHelper(200, 200, 0x3b3f46, 0x3b3f46);
    const major = new THREE.GridHelper(1000, 100, 0x4b5059, 0x4b5059);
    for (const grid of [minor, major]) {
      grid.rotation.x = Math.PI / 2;
      const m = grid.material as THREE.Material;
      m.transparent = true;
      m.opacity = grid === minor ? 0.35 : 0.6;
      m.depthWrite = false;
      g.add(grid);
    }
    const axis = (from: V3, to: V3, color: number) => {
      const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...from), new THREE.Vector3(...to)]);
      return new THREE.Line(geo, new THREE.LineBasicMaterial({ color }));
    };
    // Red (+X), Green (+Y), Blue (+Z upward into positive space)
    this.axes = [axis([0, 0, 0], [500, 0, 0], 0xd9534f), axis([0, 0, 0], [0, 500, 0], 0x5cb85c), axis([0, 0, 0], [0, 0, 50000], 0x4a90e2)];
    g.add(...this.axes);
    const bold = (to: number[], mat: LineMaterial) => {
      const geo = new LineSegmentsGeometry();
      geo.setPositions([0, 0, 0, ...to]);
      const l = new LineSegments2(geo, mat);
      l.visible = false;
      l.raycast = () => {};
      // (seen straight on the grid is edge-on: its lines in front of the axis, see-through and drawn after the opaque
      // axis, covered it — wholly or not depending on the GPU's depth precision (Tauri / WebKitGTK: a grey line). So the
      // axis is drawn after the grid's lines instead: transparent, later in the order; bodies still hide it)
      l.renderOrder = 1;
      g.add(l);
      return l;
    };
    this.boldAxes = [bold([500, 0, 0], this.mats.axisFront), bold([0, 500, 0], this.mats.axisSide)];
    g.renderOrder = -1;
    return g;
  }

  private makeOverlayLines(mat: LineMaterial): LineSegments2 {
    const l = new LineSegments2(new LineSegmentsGeometry(), mat);
    l.visible = false;
    l.renderOrder = 10;
    l.raycast = () => {};
    return l;
  }

  private resize(container: HTMLElement): void {
    this.width = Math.max(1, container.clientWidth);
    this.height = Math.max(1, container.clientHeight);
    this.renderer.setSize(this.width, this.height);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    for (const m of [this.mats.edge, this.mats.regionEdge, this.mats.pathEdge, this.mats.axisFront, this.mats.axisSide, this.mats.edgeHover, this.mats.edgeSelected, this.mats.outlineHover, this.mats.outlineSelected, this.mats.snapMarker, ...this.glowMats.values(), ...this.softMats.values()]) m.resolution.set(this.width, this.height);
    this.stamp++;
    this.render();
  }

  private updateClipPlanes(): void {
    const d = this.camera.position.distanceTo(this.controls.target);
    let near = d / 2000;
    // A Top / Front / Right view's camera is ~17× further back (nearly orthographic): d / 2000 left the depth buffer
    // ~0.6 mm coarse at a 120 mm model — faces 0.5 mm apart (glass on a car body) flickered through each other. The
    // near plane moved up towards the bodies instead (their boxes as last measured: cheap), with room to spare for a
    // preview pulled out towards the eye (still ~1000× finer than before).
    if (this.orthoDir && this.views.size) {
      const box = new THREE.Box3();
      for (const v of this.views.values()) if (v.group.visible) box.expandByObject(v.mesh, false);
      if (this.ghostRoot.children.length) box.expandByObject(this.ghostRoot, false); // (an op's preview too)
      if (!box.isEmpty()) {
        const s = box.getBoundingSphere(new THREE.Sphere()), dir = this.camera.getWorldDirection(new THREE.Vector3());
        const front = s.center.clone().sub(this.camera.position).dot(dir) - s.radius * 2 - 50;
        if (front > near) near = front;
      }
    }
    this.camera.near = Math.max(0.01, near);
    this.camera.far = Math.max(10000, d * 200);
    this.camera.updateProjectionMatrix();
  }

  requestRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      this.render();
    });
  }

  private render(): void {
    this.flushBatches();
    // (a Top / Front / Right view's near plane follows the bodies: one added, moved or pulled up while it's shown)
    if (this.orthoDir) this.updateClipPlanes();
    this.sizeLabelArrows();
    this.sizeGuideDashes();
    // (dimensions behind a solid hidden before drawing, not a frame later: they flickered)
    this.camera.updateMatrixWorld();
    this.placeDimLabels();
    // Front / Back view: the X line bold, Right / Left: the Y line (the plain one under it hidden)
    for (const k of [0, 1]) {
      const bold = !!this.orthoDir && Math.abs(this.orthoDir.getComponent(1 - k)) > 0.999; // (X read looking along Y)
      if (this.boldAxes[k]) this.boldAxes[k].visible = bold;
      this.axes[k].visible = !bold;
    }
    this.renderer.render(this.scene, this.camera);
    this.renderGlow();
    this.renderOverlay();
    this.renderInset();
    this.placeLockIcons();
    this.placeMeshTags();
    const key = this.camera.matrixWorld.elements.join() + this.camera.projectionMatrix.elements.join() + this.canvas.width + "x" + this.canvas.height;
    if (key !== this.viewKey) {
      this.viewKey = key;
      this.onViewChange?.();
    }
  }

  /**
   * Guide lines' dashes the same size on screen at any zoom (8 px dash, 5 px gap — as in Sketch): sized where each
   * guide comes nearest the point the view turns round.
   */
  private sizeGuideDashes(): void {
    const t = this.controls.target, a = new THREE.Vector3(), b = new THREE.Vector3(), p = new THREE.Vector3();
    for (const o of this.guideRoot.children) {
      if (!(o instanceof THREE.Line) || !(o.material instanceof THREE.LineDashedMaterial)) continue;
      const pos = o.geometry.getAttribute("position");
      a.fromBufferAttribute(pos, 0);
      b.fromBufferAttribute(pos, 1);
      new THREE.Line3(a, b).closestPointToPoint(t, true, p);
      const w = this.worldPerPixel(p);
      o.material.dashSize = w * 8;
      o.material.gapSize = w * 5;
    }
  }

  /** Show / hide the world Z axis line (blue) — off while sketching. */
  setZAxisVisible(on: boolean): void {
    this.axes[2].visible = on;
    this.requestRender();
  }

  /**
   * The view as a PNG, without the axes, paths, guides, dimensions, highlights or the view cube; on the viewport's
   * background (the canvas itself is see-through).
   */
  snapshot(): Promise<Uint8Array> {
    const { sel, hover } = this.hl;
    const glow = { body: this.glowBody, sel: this.glowSel };
    const shown = [...this.axes, ...this.boldAxes, this.guideRoot, this.dimRoot, this.overlayRoot, ...(this.originMark ? [this.originMark] : [])];
    const was = shown.map((o) => o.visible);
    this.setHighlight([], null);
    for (const o of shown) o.visible = false;
    this.mats.pathEdge.visible = false;
    this.flushBatches();
    this.renderer.render(this.scene, this.camera); // (read straight after: the drawing buffer isn't kept)
    const w = this.canvas.width, h = this.canvas.height;
    const out = document.createElement("canvas");
    out.width = w;
    out.height = h;
    const ctx = out.getContext("2d")!;
    // #viewport's background: radial-gradient(ellipse at 50% 30%, #4a4f57 0%, #2c2f34 60%, #1f2125 100%) (farthest corner)
    const rx = (w / 2) * Math.hypot(1, 0.7 / 0.3), ry = rx * ((0.3 * h) / (w / 2));
    ctx.save();
    ctx.translate(w / 2, 0.3 * h);
    ctx.scale(1, ry / rx);
    const bg = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    bg.addColorStop(0, "#4a4f57");
    bg.addColorStop(0.6, "#2c2f34");
    bg.addColorStop(1, "#1f2125");
    ctx.fillStyle = bg;
    ctx.fillRect(-w, -h * (rx / ry), 2 * w, 2 * h * (rx / ry));
    ctx.restore();
    ctx.drawImage(this.canvas, 0, 0);
    shown.forEach((o, i) => (o.visible = was[i]));
    this.mats.pathEdge.visible = true;
    this.setHighlight(sel, hover);
    this.glowBody = glow.body;
    this.glowSel = glow.sel;
    this.stamp++;
    this.render();
    return new Promise((done, fail) =>
      out.toBlob((b) => (b ? b.arrayBuffer().then((a) => done(new Uint8Array(a)), fail) : fail(new Error("Couldn't make the image"))), "image/png")
    );
  }

  // ------------------------------------------------------------ sketch view

  /** Orbit off (pan / zoom still work): the sketch view stays square to its plane. */
  viewLocked = false;

  /** The camera, to put it back after a sketch. */
  cameraState(): { position: THREE.Vector3; target: THREE.Vector3; up: THREE.Vector3; fov: number; orthoDir: THREE.Vector3 | null } {
    return { position: this.camera.position.clone(), target: this.controls.target.clone(), up: this.camera.up.clone(), fov: this.camera.fov, orthoDir: this.orthoDir?.clone() ?? null };
  }

  restoreCamera(s: { position: THREE.Vector3; target: THREE.Vector3; up: THREE.Vector3; fov: number; orthoDir: THREE.Vector3 | null }): void {
    this.camera.fov = s.fov;
    this.camera.updateProjectionMatrix();
    this.orthoDir = s.orthoDir?.clone() ?? null;
    this.camera.up.copy(s.up);
    this.camera.position.copy(s.position);
    this.controls.target.copy(s.target);
    this.camera.lookAt(s.target);
    this.controls.update();
  }

  /**
   * Look straight at a plane (from the `normal` side) with `up` pointing up on screen, centred on
   * `center`, far enough back to see every body (or `radius` around the centre, if larger) — `only`: just
   * `radius` around the centre (a sketch on a face: that face, not a whole city around it far away).
   */
  lookAtPlane(center: THREE.Vector3, normal: THREE.Vector3, up: THREE.Vector3, radius = 0, only = false): void {
    this.setFov(FOV);
    const box = new THREE.Box3();
    if (!only) for (const v of this.views.values()) if (v.group.visible) box.expandByObject(v.mesh);
    let r = Math.max(radius, only ? 5 : 30);
    if (!box.isEmpty()) {
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      r = Math.max(r, sphere.radius + sphere.center.distanceTo(center) * 0.5);
    }
    const dist = (r / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2))) * 1.1 * Math.max(1, this.height / this.width);
    this.camera.up.copy(up).normalize();
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(normal.clone().normalize(), dist);
    this.camera.lookAt(center);
    this.controls.update();
  }

  /** Small 3D preview in the top-right corner (during a sketch): an iso view of the bodies and `extra` points. */
  private inset: { camera: THREE.PerspectiveCamera; light: THREE.Light } | null = null;
  private static readonly INSET = 220;

  setInset(on: boolean, extra: THREE.Vector3[] = []): void {
    if (!on) {
      if (this.inset) this.scene.remove(this.inset.camera);
      this.inset = null;
      this.requestRender();
      return;
    }
    if (!this.inset) {
      const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100000);
      camera.up.set(0, 0, 1);
      const light = new THREE.DirectionalLight(0xffffff, 2.2);
      light.position.set(-0.8, 2, 2);
      light.visible = false; // only while the inset is drawn
      camera.add(light, light.target);
      this.scene.add(camera);
      this.inset = { camera, light };
    }
    const box = new THREE.Box3();
    for (const v of this.views.values()) if (v.group.visible) box.expandByObject(v.mesh);
    for (const p of extra) box.expandByPoint(p);
    if (box.isEmpty()) box.set(new THREE.Vector3(-30, -30, 0), new THREE.Vector3(30, 30, 20));
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const cam = this.inset.camera;
    const dist = (Math.max(sphere.radius, 1) / Math.sin(THREE.MathUtils.degToRad(cam.fov / 2))) * 1.1;
    cam.position.copy(sphere.center).addScaledVector(new THREE.Vector3(1, -1.2, 0.9).normalize(), dist);
    cam.near = Math.max(0.01, dist / 2000);
    cam.far = dist * 200;
    cam.lookAt(sphere.center);
    cam.updateProjectionMatrix();
    this.requestRender();
  }

  // ------------------------------------------------------------ pictures (the Open window's previews)

  /** The model as a small picture (JPEG data URL, `size` px square): its bodies in their colours, nothing selected, seen from the Iso direction. Null: nothing to draw. */
  modelPicture(size = 256): string | null {
    const parts: PicturePart[] = [];
    for (const v of this.views.values()) {
      if (!v.group.visible || this.isPicture(v) || v.body.kind === "path" || !v.vertexCount) continue;
      v.mesh.updateWorldMatrix(true, false);
      parts.push({ geometry: v.mesh.geometry, matrix: v.mesh.matrixWorld, color: this.baseColor(v.body), edges: v.body.kind === "mesh" ? null : v.drawPos, face: v.body.kind === "face" });
    }
    return this.picture(parts, size);
  }

  /** A file's triangles (STL, STEP; normals and edges if it has them) as a small picture, as modelPicture. */
  meshPicture(meshes: { positions: Float32Array; normals?: Float32Array | null; indices?: Uint32Array | null; edges?: Float32Array | null }[], size = 256): string | null {
    const parts: PicturePart[] = meshes.filter((m) => m.positions.length >= 9).map((m) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(m.positions, 3));
      if (m.indices) g.setIndex(new THREE.BufferAttribute(m.indices, 1));
      if (m.normals) g.setAttribute("normal", new THREE.BufferAttribute(m.normals, 3));
      else g.computeVertexNormals();
      return { geometry: g, matrix: new THREE.Matrix4(), color: m.edges ? COLORS.solid : COLORS.mesh, edges: m.edges ?? null, face: false };
    });
    try {
      return this.picture(parts, size);
    } finally {
      for (const p of parts) p.geometry.dispose();
    }
  }

  /** `parts` drawn off screen (lit as the view is, on the view's grey) and read back as a JPEG. */
  private picture(parts: PicturePart[], size: number): string | null {
    const scene = new THREE.Scene(), box = new THREE.Box3(), own: { dispose(): void }[] = [];
    const edgeMat = new THREE.LineBasicMaterial({ color: 0x15171a });
    own.push(edgeMat);
    for (const p of parts) {
      const mat = new THREE.MeshStandardMaterial({ color: p.color, metalness: 0.05, roughness: 0.55, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, ...(p.face ? { transparent: true, opacity: REGION_OPACITY, depthWrite: false } : {}) });
      own.push(mat);
      const m = new THREE.Mesh(p.geometry, mat);
      m.matrixAutoUpdate = false;
      m.matrix.copy(p.matrix);
      scene.add(m);
      if (!p.geometry.boundingBox) p.geometry.computeBoundingBox();
      box.union(p.geometry.boundingBox!.clone().applyMatrix4(p.matrix));
      if (p.edges && p.edges.length >= 6) {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(p.edges, 3));
        own.push(g);
        const l = new THREE.LineSegments(g, edgeMat);
        l.matrixAutoUpdate = false;
        l.matrix.copy(p.matrix);
        scene.add(l);
      }
    }
    if (box.isEmpty()) return null;
    const sphere = box.getBoundingSphere(new THREE.Sphere()), r = Math.max(sphere.radius, 1e-3);
    const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100000);
    camera.up.set(0, 0, 1);
    const dist = (r / Math.sin(THREE.MathUtils.degToRad(FOV / 2))) * 1.05;
    camera.position.copy(sphere.center).addScaledVector(new THREE.Vector3(...ISO_DIR).normalize(), dist);
    camera.near = Math.max(1e-3, (dist - r) * 0.5);
    camera.far = dist + r * 2;
    camera.lookAt(sphere.center);
    camera.updateProjectionMatrix();
    // (the view's lights: see the constructor)
    scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x30343a, 1.0), camera);
    const key = new THREE.DirectionalLight(0xffffff, 2.2), fill = new THREE.DirectionalLight(0xffffff, 0.4);
    key.position.set(-0.8, 2, 2);
    fill.position.set(1.5, -0.3, 1);
    camera.add(key, key.target, fill, fill.target);
    scene.background = new THREE.Color(0x2b2e33);
    const target = new THREE.WebGLRenderTarget(size, size, { samples: 4 });
    target.texture.colorSpace = THREE.SRGBColorSpace;
    own.push(target);
    const r0 = this.renderer, before = r0.getRenderTarget(), px = new Uint8Array(size * size * 4);
    try {
      r0.setRenderTarget(target);
      r0.render(scene, camera);
      r0.readRenderTargetPixels(target, 0, 0, size, size, px);
    } finally {
      r0.setRenderTarget(before);
      for (const o of own) o.dispose();
    }
    // (WebGL's rows go bottom up)
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const img = new ImageData(size, size), row = size * 4;
    for (let y = 0; y < size; y++) img.data.set(px.subarray((size - 1 - y) * row, (size - y) * row), y * row);
    canvas.getContext("2d")!.putImageData(img, 0, 0);
    return canvas.toDataURL("image/jpeg", 0.85);
  }

  private renderInset(): void {
    if (!this.inset) return;
    const r = this.renderer, size = Viewport.INSET, m = 12;
    const x = this.width - size - m, y = this.height - size - m; // (WebGL: y from the bottom)
    const clear = r.getClearColor(new THREE.Color()), alpha = r.getClearAlpha();
    r.setScissorTest(true);
    r.setScissor(x, y, size, size);
    r.setViewport(x, y, size, size);
    r.setClearColor(0x2b2e33, 1);
    this.inset.light.visible = true;
    r.render(this.scene, this.inset.camera);
    this.inset.light.visible = false;
    r.setClearColor(clear, alpha);
    r.setScissorTest(false);
    r.setViewport(0, 0, this.width, this.height);
  }

  /** Soft glow just outside the silhouettes of the selected (blue) and hovered (silver) bodies. */
  private renderGlow(): void {
    const at = (id: number): { mesh: THREE.Mesh; matrix: THREE.Matrix4 } | null => {
      const v = this.views.get(id);
      if (!v) return null;
      v.mesh.updateWorldMatrix(true, false);
      if (this.glowXf?.ids.has(id)) return { mesh: v.mesh, matrix: this.glowXf.matrix.clone().multiply(v.mesh.matrixWorld) };
      return v.group.visible ? { mesh: v.mesh, matrix: v.mesh.matrixWorld } : null;
    };
    const sel = this.glowSel.map(at).filter((x): x is NonNullable<typeof x> => !!x);
    const hov = this.glowBody === null ? null : at(this.glowBody);
    if (!sel.length && !hov) return;
    this.glow ??= new SilhouetteGlow();
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    if (sel.length) this.glow.draw(this.renderer, this.camera, sel, size, SilhouetteGlow.SELECTED);
    if (hov) this.glow.draw(this.renderer, this.camera, [hov], size, SilhouetteGlow.HOVER);
  }

  // ------------------------------------------------------------ bodies

  /**
   * Triangles for a body whose shape is a moved / turned copy of one on screen: that one's,
   * transformed (no meshing again), with the face / edge ids of the new shape. Null otherwise.
   */
  private movedTessellation(body: Body, shown: Map<Geom, BodyView>): Tessellation | undefined {
    if (body.kind === "mesh") return undefined;
    // (the same shape on screen — e.g. only its group or name changed: its own triangles again)
    const src = shown.has(body.shape) ? { from: body.shape, R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] as V3 } : rigidSource(body.shape, (s) => shown.has(s));
    const v = src && shown.get(src.from);
    if (!src || !v || v.body.kind === "mesh") return undefined;
    // (native: by places in the doc kernel's facts — kernel.ts movedIds read their replicad topology, the WASM kernel
    // loaded for it on Undo of a Shell2 result's move, user 2026-12-18)
    const ids = isNShape(src.from) || isNShape(body.shape) ? movedIdsAny(src.from as Shape, body.shape as Shape) : movedIds(src.from, body.shape);
    if (!ids) return undefined;
    const { R, t } = src;
    // (a copy that grew too — Macro → Random's: its normals scaled back to length 1)
    const grow = Math.hypot(R[0], R[3], R[6]), back = Math.abs(grow - 1) > 1e-12 ? 1 / grow : 1;
    const map = (a: ArrayLike<number>, shift: boolean) => {
      const out = new Array<number>(a.length), f = shift ? 1 : back;
      for (let i = 0; i < a.length; i += 3) {
        const x = a[i], y = a[i + 1], z = a[i + 2];
        for (let r = 0; r < 3; r++) out[i + r] = (R[r * 3] * x + R[r * 3 + 1] * y + R[r * 3 + 2] * z) * f + (shift ? t[r] : 0);
      }
      return out;
    };
    const g = v.mesh.geometry;
    return {
      faces: {
        vertices: map(g.attributes.position.array, true),
        normals: map(g.attributes.normal.array, false),
        triangles: Array.from(g.index!.array),
        faceGroups: v.faceIds.map((id, i) => ({ start: v.faceStarts[i], count: g.groups[i].count, faceId: ids.faces.get(id) ?? id })),
      },
      edges: {
        lines: map(v.edgePos, true),
        edgeGroups: v.edgeIds.map((id, i) => ({ start: v.edgeStarts[i], count: v.edgeCounts[i], edgeId: ids.edges.get(id) ?? id })),
      },
    };
  }

  /** How long each shape took to mesh for display (ms), to tell ahead if drawing some again will take a while. */
  private meshMs = new WeakMap<Geom, number>();

  /**
   * About how long (ms) drawing `shapes` would take: those on screen or kept (or moved copies of them) cost
   * nothing; ones meshed before, what they took; others a guess from their faces.
   */
  drawCost(shapes: readonly Geom[]): number {
    const shown = new Set<Geom>([...this.views.values()].map((v) => v.body.shape).concat([...this.kept.keys()]));
    let ms = 0;
    for (const s of shapes) {
      if (shown.has(s) || rigidSource(s, (x) => shown.has(x))) continue;
      // (a native body: from its facts — its display mesh is the doc kernel's, made already unless a stand-in)
      const nat = isNShape(s) ? twinView(s) : null;
      if (nat) {
        ms += nat.mesh && !nat.mesh.standIn ? 0 : nat.info.heavy && this.meshLater ? 200 : nat.info.counts.faces * 2;
        continue;
      }
      if (this.meshLater && needsBackgroundMesh(s)) {
        ms += 200; // (a stand-in now: see sync)
        continue;
      }
      ms += this.meshMs.get(s) ?? (isMesh(s) ? s.triangleCount / 2e4 : s.faces.length * 2);
    }
    return ms;
  }

  /**
   * A body's edge lines split: the soft ones (Body.soft, by place in its shape's edges — and, on their own, curved faces
   * meeting at under 2°: nearSmoothEdgeIds) apart from the rest; Shell2's cavity's (Body.inside) not drawn at all.
   */
  private softSplit(body: Body, edgePos: Float32Array, groups: readonly { start: number; count: number; edgeId: number }[]): { drawPos: Float32Array; softPos: Float32Array | null } {
    if (body.kind !== "solid" || isMesh(body.shape)) return { drawPos: edgePos, softPos: null };
    const nat = nativeOf(body);
    const all: { hashCode: number }[] = nat ? nat.edges : (body.shape as Shape).edges;
    const ids = new Set(nat ? nat.nearSmoothEdgeIds : nearSmoothEdgeIds(body.shape as Shape));
    for (const i of body.soft ?? []) if (i >= 0 && i < all.length) ids.add(all[i].hashCode);
    // (Shell2's cavity: its steps' edges not drawn — hundreds of hair-thin ledges round a loft, even soft a spider's web
    // inside: user 2026-12-18)
    const hidden = new Set<number>();
    for (const i of body.inside?.edges ?? []) if (i >= 0 && i < all.length) hidden.add(all[i].hashCode);
    if (!ids.size && !hidden.size) return { drawPos: edgePos, softPos: null };
    const draw: number[] = [], soft: number[] = [];
    for (const g of groups) {
      if (hidden.has(g.edgeId)) continue;
      const to = ids.has(g.edgeId) ? soft : draw;
      for (let k = g.start * 3; k < (g.start + g.count) * 3; k++) to.push(edgePos[k]);
    }
    return { drawPos: Float32Array.from(draw), softPos: soft.length >= 6 ? Float32Array.from(soft) : null };
  }

  /**
   * Soft edges' line material: the body's colour as it looks shaded, a little lighter (one per colour) — lines aren't
   * shaded, so its own colour (#9aa5b1 for a solid) stood out nearly white against the surface.
   */
  private softEdgeMat(color: number): LineMaterial {
    let m = this.softMats.get(color);
    if (!m) {
      m = new LineMaterial({ color: new THREE.Color(color).multiplyScalar(0.72).getHex(), linewidth: 1 });
      m.resolution.copy(this.mats.edge.resolution);
      this.softMats.set(color, m);
    }
    return m;
  }
  private softMats = new Map<number, LineMaterial>();

  private buildView(body: Body, preview = false, given?: Tessellation): BodyView {
    const t0 = performance.now();
    // (a preview of a native solid / face: the doc kernel's mesh as it came — a heavy one's quick stand-in too, never
    // registered for drawing (mainNative giveMesh) — not meshed again in WASM: Mirror's preview of a 38-face solid did)
    const nat = !given && preview && (body.kind === "solid" || body.kind === "face") ? nativeOf(body) : null;
    const { faces, edges } = given ?? (nat?.mesh ? (nat.tessellation() as unknown as Tessellation) : body.kind === "mesh" ? meshTessellation(body.shape) : tessellate(body.shape, preview));
    if (!given && !preview) this.meshMs.set(body.shape, performance.now() - t0);
    const geom = new THREE.BufferGeometry();
    // (the native kernel's mesh comes as typed arrays already: used as they are)
    const f32 = (a: ArrayLike<number>) => (a instanceof Float32Array ? a : Float32Array.from(a));
    geom.setAttribute("position", new THREE.BufferAttribute(f32(faces.vertices), 3));
    geom.setAttribute("normal", new THREE.BufferAttribute(f32(faces.normals), 3));
    geom.setIndex(new THREE.BufferAttribute(faces.triangles instanceof Uint32Array ? faces.triangles : Uint32Array.from(faces.triangles), 1));
    const faceIds: number[] = [];
    const faceStarts: number[] = [];
    const faceIndex = new Map<number, number>();
    const faceAreas: number[] = [];
    const faceV: number[] = [];
    const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
    const P = faces.vertices, T = faces.triangles;
    const colorMat = new Map<string, number>(); // ("/" Colour: a material for each colour in use, after base / hover / selected)
    const faceMat: number[] = [];
    faces.faceGroups.forEach((g, i) => {
      const fc = body.faceColors?.[g.faceId];
      if (fc && !colorMat.has(fc)) colorMat.set(fc, 3 + colorMat.size);
      faceMat.push(fc ? colorMat.get(fc)! : 0);
      geom.addGroup(g.start, g.count, faceMat[i]);
      faceIds.push(g.faceId);
      faceStarts.push(g.start);
      faceIndex.set(g.faceId, i);
      let area = 0;
      let vMin = Infinity, vMax = -1;
      for (let k = g.start; k < g.start + g.count; k++) {
        if (T[k] < vMin) vMin = T[k];
        if (T[k] > vMax) vMax = T[k];
      }
      faceV.push(vMax < 0 ? 0 : vMin, vMax + 1);
      for (let k = g.start; k + 2 < g.start + g.count; k += 3) {
        va.fromArray(P, T[k] * 3);
        vb.fromArray(P, T[k + 1] * 3).sub(va);
        vc.fromArray(P, T[k + 2] * 3).sub(va);
        area += vb.cross(vc).length() / 2;
      }
      faceAreas.push(area);
    });
    const uv = this.pictureUVs(body, faces.vertices);
    if (uv) geom.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    const mesh = new THREE.Mesh(geom, uv && body.picture ? this.pictureMats(body.picture.img, this.opacityOf(body.id)) : this.viewMats(body));

    const edgePos = f32(edges.lines);
    const { drawPos, softPos } = this.softSplit(body, edgePos, edges.edgeGroups);
    let lines: LineSegments2 | null = null;
    if (drawPos.length >= 6) {
      const eg = new LineSegmentsGeometry();
      eg.setPositions(drawPos);
      lines = new LineSegments2(eg, body.kind === "path" ? this.mats.pathEdge : body.kind === "face" ? this.mats.regionEdge : this.mats.edge);
      lines.raycast = () => {};
    }
    let soft: LineSegments2 | null = null;
    if (softPos) {
      const sg = new LineSegmentsGeometry();
      sg.setPositions(softPos);
      soft = new LineSegments2(sg, this.softEdgeMat(this.baseColor(body)));
      soft.raycast = () => {};
    }
    const edgeIds: number[] = [];
    const edgeStarts: number[] = [];
    const edgeCounts: number[] = [];
    const edgeIndex = new Map<number, number>();
    const coils = new Set<number>();
    edges.edgeGroups.forEach((g, i) => {
      edgeIds.push(g.edgeId);
      edgeStarts.push(g.start);
      edgeCounts.push(g.count);
      edgeIndex.set(g.edgeId, i);
      if (body.kind === "solid" && coiled(edgePos, g.start, g.count)) coils.add(g.edgeId);
    });

    const group = new THREE.Group();
    group.add(mesh);
    if (lines) group.add(lines);
    if (soft) group.add(soft);
    group.visible = !this.hidden.has(body.id);
    return {
      body, group, mesh, edges: lines, faceIds, faceStarts, faceIndex, faceAreas, edgeIds, edgeStarts, edgeCounts, edgeIndex, coils, edgePos, drawPos, softPos,
      proj: null, projStamp: -1, faceV, faceMat, vertexCount: P.length / 3, chunk: null, slot: null, soupOrder: (faces as { soupOrder?: Uint32Array }).soupOrder,
    };
  }

  /**
   * A picture's (see PictureRecord) texture coordinates: each point's place across its bottom edge (u) and up
   * its left one (v) — the face may have been turned, scaled or slanted since. Null if it isn't one (or no
   * longer a 4-cornered face).
   */
  private pictureUVs(body: Body, P: ArrayLike<number>): Float32Array | null {
    const pic = body.picture;
    if (!pic || body.kind !== "face") return null;
    const nat = nativeOf(body);
    if ((nat ?? body.shape).faces.length !== 1) return null;
    // (native, its full facts not here yet: the doc kernel works them out — drawn as a picture when they come)
    if (nat && !nat.full) {
      this.pictureUVsLater(body, nat);
      return null;
    }
    const cs = nat ? nat.faces[0].pointCenter?.corners : pointCenter(body.shape, body.shape.faces[0].hashCode)?.corners;
    return cs ? uvsOf(cs, pic.corner, pic.dir, P) : null;
  }

  /** The doc kernel's pictureUVs by shape (asked once per shape and corner / dir). */
  private picUVs = new WeakMap<object, { key: string; job: Promise<{ corners: V3[]; uv: number[] } | null> }>();

  /**
   * A native picture body's texture coordinates from the doc kernel (kernelApi pictureUVs: kernel.ts pointCenter's
   * corners, the sums above — the same numbers); its view (drawn as a plain face meanwhile) becomes a picture then.
   */
  private pictureUVsLater(body: Body, nat: ShapeRef): void {
    const pic = body.picture!, key = `${pic.corner}:${pic.dir}`;
    let asked = this.picUVs.get(body.shape);
    if (!asked || asked.key !== key) {
      asked = { key, job: kernelPictureUVs(nat, pic.corner, pic.dir).catch(() => null) };
      this.picUVs.set(body.shape, asked);
    }
    void asked.job.then((r) => {
      const v = this.views.get(body.id);
      if (!r || !v || v.body !== body || this.isPicture(v)) return;
      const P = v.mesh.geometry.getAttribute("position").array;
      // (its uv are for the doc kernel's display mesh: another mesh — moved from a kept one — from the corners)
      const uv = r.uv.length === (P.length / 3) * 2 ? Float32Array.from(r.uv) : uvsOf(r.corners, pic.corner, pic.dir, P);
      if (!uv) return;
      v.mesh.geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      v.mesh.material = this.pictureMats(pic.img, this.opacityOf(body.id));
      this.placeView(v);
      this.markDirty(body.id);
      this.stamp++;
      this.requestRender();
    });
  }

  /** A picture's materials (normal, hover, selected: tinted), by image id and opacity; the texture drawn once it has loaded. */
  private picMats = new Map<string, THREE.Material[]>();
  private picTex = new Map<string, THREE.Texture | null>();
  private pictureMats(img: string, op = 1): THREE.Material[] {
    let m = this.picMats.get(`${img}:${op}`);
    if (!m) {
      let tex = this.picTex.get(img);
      if (tex === undefined) {
        const url = imageUrl(img);
        tex = url ? new THREE.TextureLoader().load(url, () => this.requestRender()) : null;
        if (tex) tex.colorSpace = THREE.SRGBColorSpace;
        this.picTex.set(img, tex);
      }
      // (see-through: what's behind it shows — it doesn't hide it in the depth buffer)
      m = [0xffffff, 0xcfe0ff, 0xffd98a].map((color) => new THREE.MeshBasicMaterial({ map: tex, color, side: THREE.DoubleSide, transparent: true, opacity: op, depthWrite: op >= 1 }));
      this.picMats.set(`${img}:${op}`, m);
    }
    return m;
  }

  /** A picture body: drawn on its own (its image), not in the batched meshes. */
  private isPicture = (v: BodyView): boolean => !!v.mesh.geometry.getAttribute("uv");

  /**
   * Views replaced or removed lately, by shape (oldest first), kept for their triangles — Undo / Redo bring a shape
   * back, or one moved from it: drawn from these (as from one on screen) instead of meshed again (a thread cutter:
   * ~5 s a step). At most KEEP_TRIANGLES in all, the oldest dropped first.
   */
  private kept = new Map<Geom, { view: BodyView; tris: number }>();
  private keptTris = 0;

  private keep(v: BodyView): void {
    if ((v.body.kind !== "solid" && v.body.kind !== "face") || v.standIn) return;
    const tris = (v.mesh.geometry.index?.count ?? 0) / 3;
    if (!tris || tris > KEEP_TRIANGLES) return;
    const old = this.kept.get(v.body.shape);
    if (old) {
      this.kept.delete(v.body.shape);
      this.keptTris -= old.tris;
    }
    this.kept.set(v.body.shape, { view: v, tris });
    this.keptTris += tris;
    for (const [shape, k] of this.kept) {
      if (this.keptTris <= KEEP_TRIANGLES) break;
      this.kept.delete(shape);
      this.keptTris -= k.tris;
    }
  }

  private disposeView(v: BodyView): void {
    v.group.removeFromParent();
    v.mesh.geometry.dispose();
    v.edges?.geometry.dispose();
    if (v.chunk) {
      v.chunk.ids.delete(v.body.id);
      v.chunk.dirty = true;
    }
  }

  /**
   * Makes `shape`'s display mesh in the background kernel (and gives it to the shape: tessellate then has it); null if
   * it can't. Set by the app; without it heavy shapes are meshed here as they come.
   */
  meshLater: ((shape: Shape) => Promise<Tessellation | null>) | null = null;

  /** Shapes whose mesh is being made in the background (see meshLater): asked once each. */
  private meshing = new Map<Geom, Promise<Tessellation | null>>();

  /** The real mesh of body `id`'s `shape` made in the background, then drawn instead of its stand-in (if it's still that shape). */
  private meshInBackground(id: number, shape: Shape): void {
    let job = this.meshing.get(shape);
    if (!job) {
      job = this.meshLater!(shape).catch(() => null);
      this.meshing.set(shape, job);
      void job.finally(() => this.meshing.delete(shape));
    }
    void job.then((made) => {
      const v = this.views.get(id);
      if (!v || !v.standIn || v.body.shape !== shape) return;
      const body = v.body, chunk = v.chunk;
      this.disposeView(v);
      // (no mesh: meshed here after all)
      const view = this.buildView(body, false, made ?? undefined);
      this.views.set(id, view);
      if (chunk) {
        view.chunk = chunk;
        chunk.ids.add(id);
        chunk.dirty = true;
      }
      this.placeView(view);
      this.stamp++;
      this.requestRender();
    });
  }

  /** Bodies still drawn from a stand-in (their real mesh being made). */
  get standIns(): number[] {
    return [...this.views.values()].filter((v) => v.standIn).map((v) => v.body.id);
  }

  /** Path bodies (picked by their lines: they have no faces). */
  private pathIds = new Set<number>();

  /** Bring the scene in line with the document snapshot (rebuilds only changed bodies). */
  sync(bodies: readonly Body[]): void {
    const live = new Set<number>();
    this.pathIds = new Set(bodies.filter((b) => b.kind === "path").map((b) => b.id));
    /** What's on screen, by shape: a body moved / copied from one of them reuses its triangles. */
    const shown = new Map<Geom, BodyView>();
    for (const [shape, k] of this.kept) shown.set(shape, k.view);
    for (const v of this.views.values()) if (!v.standIn) shown.set(v.body.shape, v);
    // Copies of a shape also (re)built here (e.g. linked copies following a filleted one) wait for it,
    // then reuse its triangles instead of meshing again.
    const pending: Body[] = [];
    for (const body of bodies) {
      live.add(body.id);
      const existing = this.views.get(body.id);
      if (!(existing && existing.body === body)) pending.push(body);
    }
    const building = new Set(pending.map((b) => b.shape));
    const waits = (b: Body) => b.kind !== "mesh" && !rigidSource(b.shape, (s) => shown.has(s)) && !!rigidSource(b.shape, (s) => building.has(s));
    const later = pending.filter(waits);
    const first = later.length ? pending.filter((b) => !later.includes(b)) : pending;
    for (const body of [...first, ...later]) {
      const existing = this.views.get(body.id);
      const chunk = existing?.chunk ?? this.chunkWithRoom();
      const moved = this.movedTessellation(body, shown);
      // The native kernel's mesh, if it made one (heavy: its quick stand-in — used only if the real one can be made
      // in the background, see meshLater)
      const nat = moved ? null : nativeOf(body);
      const natMesh = nat?.mesh && (!nat.mesh.standIn || this.meshLater) ? (nat.tessellation() as unknown as Tessellation) : null;
      // A native body read without a mesh (the undo history's, brought back — web/display-mesh.ts): nothing drawn till
      // the doc kernel's comes (meshLater) — not meshed here, which needs WASM OpenCascade (loaded only on demand)
      const bare = !moved && !!nat && !nat.mesh && !!this.meshLater;
      // Heavy to mesh (a thread: ~5 s): a quick stand-in now, the real mesh made in the background, swapped in after
      const later = bare || (!moved && !!this.meshLater && (natMesh ? !!nat!.mesh!.standIn : nat ? nat.info.heavy : needsBackgroundMesh(body.shape)));
      if (existing) {
        this.disposeView(existing);
        this.keep(existing);
      }
      const view = this.buildView(body, false, moved ?? natMesh ?? (bare ? NO_MESH : later ? standInTessellation(body.shape as Shape) : undefined));
      this.views.set(body.id, view);
      view.chunk = chunk;
      chunk.ids.add(body.id);
      chunk.dirty = true;
      this.placeView(view);
      if (later) {
        view.standIn = true;
        this.meshInBackground(body.id, body.shape as Shape);
      } else shown.set(body.shape, view);
    }
    for (const [id, v] of this.views) {
      if (!live.has(id)) {
        this.disposeView(v);
        this.keep(v);
        this.views.delete(id);
        this.hl.painted.delete(id);
      }
    }
    this.stamp++;
    this.requestRender();
  }

  // ------------------------------------------------------------ batching

  private chunkWithRoom(): Chunk {
    let c = this.chunks.find((k) => k.ids.size < CHUNK_SIZE);
    if (!c) {
      c = { ids: new Set(), root: new THREE.Group(), dirty: true };
      this.chunks.push(c);
      this.batchRoot.add(c.root);
    }
    return c;
  }

  /** Bodies being dragged by the gizmo render on their own (so they can move); all others render batched. */
  private placeView(v: BodyView): void {
    // (drawn after the batches: a copy just made by Shift+D lies on its original — the same depth — and the batch drawn
    // later won, hiding the copy's selected colour)
    v.mesh.renderOrder = this.xfSet.has(v.body.id) ? 1 : 0;
    // (moved / turned by G, Shift+G, R, Shift+R: see-through, so what's behind / under it — and the snap points there — shows while placing it)
    if (!this.isPicture(v)) {
      const mats = this.viewMats(v.body);
      v.mesh.material = this.xfSet.has(v.body.id) ? mats.map((m) => this.seeThrough(m)) : mats;
    }
    if (this.xfSet.has(v.body.id) || this.solo.has(v.body.id) || this.isPicture(v)) this.bodyRoot.add(v.group);
    else v.group.removeFromParent();
  }

  private markDirty(id: number): void {
    const c = this.views.get(id)?.chunk;
    if (c) c.dirty = true;
  }

  private flushBatches(): void {
    let rebuilt = false;
    for (const c of this.chunks) {
      if (!c.dirty) continue;
      this.buildChunk(c);
      rebuilt = true;
    }
    if (rebuilt) {
      this.chunks = this.chunks.filter((c) => {
        if (c.ids.size) return true;
        c.root.removeFromParent();
        return false;
      });
      this.paintHighlight();
    }
  }

  private buildChunk(c: Chunk): void {
    c.dirty = false;
    for (const o of [...c.root.children]) {
      o.removeFromParent();
      (o as THREE.Mesh).geometry.dispose();
    }
    const members: BodyView[] = [];
    for (const id of c.ids) {
      const v = this.views.get(id);
      if (!v) continue;
      v.slot = null;
      if (v.group.visible && !this.xfSet.has(id) && !this.solo.has(id) && !this.isPicture(v)) members.push(v);
    }
    // One merged mesh per kind and opacity (see-through bodies share a material of their own).
    const batches: { kind: "solid" | "face"; op: number; list: BodyView[] }[] = [];
    for (const kind of ["solid", "face"] as const) {
      const ofKind = members.filter((v) => (v.body.kind === "mesh" ? "solid" : v.body.kind) === kind);
      for (const op of new Set(ofKind.map((v) => this.opacityOf(v.body.id)))) batches.push({ kind, op, list: ofKind.filter((v) => this.opacityOf(v.body.id) === op) });
    }
    for (const { kind, op, list } of batches) {
      if (!list.length) continue;
      let nv = 0, ni = 0;
      for (const v of list) {
        nv += v.vertexCount;
        ni += v.mesh.geometry.index!.count;
      }
      const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), col = new Float32Array(nv * 3), glow = new Float32Array(nv);
      const idx = new Uint32Array(ni);
      const geom = new THREE.BufferGeometry();
      const mesh = new THREE.Mesh(geom, op < 1 ? this.lookMat(kind, null, op, true) : kind === "face" ? this.batchMats.region : this.batchMats.solid);
      mesh.raycast = () => {}; // picking uses the per-body meshes
      let vo = 0, io = 0;
      for (const v of list) {
        const g = v.mesh.geometry;
        pos.set(g.attributes.position.array as Float32Array, vo * 3);
        nor.set(g.attributes.normal.array as Float32Array, vo * 3);
        const src = g.index!.array;
        for (let k = 0; k < src.length; k++) idx[io + k] = src[k] + vo;
        v.slot = { mesh, vOffset: vo };
        this.fillBaseColors(v, col);
        vo += v.vertexCount;
        io += src.length;
      }
      geom.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geom.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
      geom.setAttribute("color", new THREE.BufferAttribute(col, 3));
      geom.setAttribute("glow", new THREE.BufferAttribute(glow, 1)); // (1: selected, see unshadedWhenSelected)
      geom.setIndex(new THREE.BufferAttribute(idx, 1));
      geom.computeBoundingSphere();
      c.root.add(mesh);
    }
    // Edges: solids', flat faces' (blue) and paths' (drawn brighter), a batch each.
    for (const kind of ["solid", "face", "path"] as const) {
      const list = members.filter((v) => (v.body.kind === "path" || v.body.kind === "face" ? v.body.kind : "solid") === kind);
      let ne = 0;
      for (const v of list) ne += v.drawPos.length;
      if (ne < 6) continue;
      const ep = new Float32Array(ne);
      let o = 0;
      for (const v of list) {
        ep.set(v.drawPos, o);
        o += v.drawPos.length;
      }
      const eg = new LineSegmentsGeometry();
      eg.setPositions(ep);
      const lines = new LineSegments2(eg, kind === "path" ? this.mats.pathEdge : kind === "face" ? this.mats.regionEdge : this.mats.edge);
      lines.raycast = () => {};
      c.root.add(lines);
    }
    // Soft edges: a batch per body colour
    const byColor = new Map<number, Float32Array[]>();
    for (const v of members) if (v.softPos) byColor.set(this.baseColor(v.body), [...(byColor.get(this.baseColor(v.body)) ?? []), v.softPos]);
    for (const [color, parts] of byColor) {
      const ep = new Float32Array(parts.reduce((a, x) => a + x.length, 0));
      let o = 0;
      for (const x of parts) {
        ep.set(x, o);
        o += x.length;
      }
      const eg = new LineSegmentsGeometry();
      eg.setPositions(ep);
      const lines = new LineSegments2(eg, this.softEdgeMat(color));
      lines.raycast = () => {};
      c.root.add(lines);
    }
  }

  /** Bodies' colours / opacities (see Look): only bodies with one are in here. */
  private looks = new Map<number, { color: number | null; op: number }>();
  /** Materials for looks, by "kind:colour:opacity:batched" (a handful: one per colour / opacity in use). */
  private lookMats = new Map<string, { mat: THREE.MeshStandardMaterial; kind: "solid" | "face"; op: number }>();

  /** Set every body's look (unchanged ones cost nothing; a changed one rebuilds its batch). */
  setLooks(looks: Map<number, Look>): void {
    const next = new Map<number, { color: number | null; op: number }>();
    for (const [id, l] of looks) {
      const color = l.color ? new THREE.Color(l.color).getHex() : null, op = Math.min(1, Math.max(0.1, l.opacity ?? 1));
      if (color !== null || op < 1) next.set(id, { color, op });
    }
    let changed = false;
    for (const id of new Set([...this.looks.keys(), ...next.keys()])) {
      const a = this.looks.get(id), b = next.get(id);
      if (a?.color === b?.color && a?.op === b?.op) continue;
      changed = true;
      this.looks.set(id, b!);
      if (!b) this.looks.delete(id);
      const v = this.views.get(id);
      if (!v) continue;
      this.markDirty(id);
      // (a picture: its image, just its opacity — no colour)
      v.mesh.material = this.isPicture(v) && v.body.picture ? this.pictureMats(v.body.picture.img, this.opacityOf(id)) : this.viewMats(v.body);
      // (its soft edges: in the new colour, lighter)
      for (const o of v.group.children) if (o !== v.mesh && o !== v.edges && o instanceof LineSegments2) o.material = this.softEdgeMat(this.baseColor(v.body));
    }
    if (changed) this.requestRender();
  }

  private opacityOf(id: number): number {
    return this.looks.get(id)?.op ?? 1;
  }

  /**
   * A batched body's vertex colours when not hovered / selected (all its faces, or face group `fi`): its colour, and the
   * faces coloured by "/" Colour (Body.faceColors) in theirs.
   */
  private fillBaseColors(v: BodyView, col: Float32Array, fi: number | null = null): void {
    const tmp = new THREE.Color(), o = v.slot!.vOffset, fc = v.body.faceColors;
    const fill = (a: number, b: number, hex: number) => {
      tmp.setHex(hex);
      for (let k = (o + a) * 3; k < (o + b) * 3; k += 3) {
        col[k] = tmp.r;
        col[k + 1] = tmp.g;
        col[k + 2] = tmp.b;
      }
    };
    const base = this.baseColor(v.body), of = (i: number) => (fc?.[v.faceIds[i]] ? new THREE.Color(fc[v.faceIds[i]]).getHex() : base);
    if (fi !== null) return fill(v.faceV[fi * 2], v.faceV[fi * 2 + 1], of(fi));
    fill(0, v.vertexCount, base);
    if (fc) for (let i = 0; i < v.faceIds.length; i++) if (fc[v.faceIds[i]]) fill(v.faceV[i * 2], v.faceV[i * 2 + 1], of(i));
  }

  /** A body's colour when not hovered / selected. */
  private baseColor(b: Body): number {
    return (this.looks.get(b.id) ?? this.ghostLooks.get(b.id))?.color ?? (b.kind === "face" ? COLORS.region : b.kind === "mesh" ? COLORS.mesh : COLORS.solid);
  }
  /** A preview's look, by its id (showGhost): the look of the body it stands in for — drawn in its colour, not the default. */
  private ghostLooks = new Map<number, NonNullable<ReturnType<Viewport["looks"]["get"]>>>();

  private seeThroughMats = new WeakMap<THREE.Material, THREE.Material>();

  /** `m` see-through, for a body being moved (its opacity as it is now, at most MOVING_OPACITY). */
  private seeThrough(m: THREE.Material): THREE.Material {
    let c = this.seeThroughMats.get(m);
    if (!c) {
      this.seeThroughMats.set(m, (c = m.clone()));
      c.transparent = true;
      c.depthWrite = false;
      c.needsUpdate = true; // (once: its shader made the first time; the opacity is only a value after that)
    }
    c.opacity = Math.min(m.opacity, MOVING_OPACITY);
    return c;
  }

  /** A body's own mesh's materials (normal, hover, selected), used while it is moved on its own. */
  private viewMats(b: Body): THREE.Material[] {
    const [base, hover, sel] = b.kind === "face" ? this.mats.regionFaces : this.mats.faces;
    // (a preview: the look of the body it stands in for — showGhost)
    const look = this.looks.get(b.id) ?? this.ghostLooks.get(b.id);
    // (faces coloured by "/" Colour: a material each colour, in the order buildView numbers them)
    const colors = b.faceColors ? [...new Set(Object.values(b.faceColors))].map((c) => this.lookMat("solid", new THREE.Color(c).getHex(), look?.op ?? 1, false)) : [];
    if (look) return [this.lookMat(b.kind === "face" ? "face" : "solid", look.color ?? (b.kind === "mesh" ? COLORS.mesh : null), look.op, false), hover, sel, ...colors];
    return [b.kind === "mesh" ? this.lookMat("solid", COLORS.mesh, 1, false) : base, hover, sel, ...colors];
  }

  /** A material for a look: batched ones take their colours from the vertices (`color` null). */
  private lookMat(kind: "solid" | "face", color: number | null, op: number, batched: boolean): THREE.MeshStandardMaterial {
    const key = `${kind}:${color}:${op}:${batched}`;
    let m = this.lookMats.get(key);
    if (!m) {
      const from = batched ? (kind === "face" ? this.batchMats.region : this.batchMats.solid) : kind === "face" ? this.mats.regionFaces[0] : this.mats.faces[0];
      const mat = batched ? unshadedWhenSelected(from.clone()) : from.clone(); // (clone() leaves the shader change behind)
      if (color !== null) mat.color.setHex(color);
      m = { mat, kind, op };
      this.lookMats.set(key, m);
      this.applyLookOpacity(m);
    }
    return m.mat;
  }

  /** A look's material's opacity: its own times the Settings' (flat faces: times their usual see-through). */
  private applyLookOpacity({ mat, kind, op }: { mat: THREE.MeshStandardMaterial; kind: "solid" | "face"; op: number }): void {
    const opacity = (kind === "face" ? REGION_OPACITY : this.xray ? this.xrayOpacity : this.solidOpacity) * op * (this.dimmed ? DIM : 1);
    mat.transparent = kind === "face" || this.xray || opacity < 1;
    mat.opacity = opacity;
    mat.depthWrite = kind === "solid" && !this.xray;
    mat.needsUpdate = true;
  }

  /** Locked bodies (see Body.locked): clicks go through them (snapping still finds them), a lock icon on each. */
  private locked = new Set<number>();
  private lockBox: HTMLElement | null = null;
  private lockIcons: { el: HTMLElement; id: number; at?: { geo: unknown; p: THREE.Vector3 | null } }[] = [];

  setLocked(ids: ReadonlySet<number>): void {
    const same = ids.size === this.locked.size && [...ids].every((id) => this.locked.has(id));
    this.locked = new Set(ids);
    if (!this.lockBox) {
      this.lockBox = document.createElement("div");
      this.lockBox.id = "lock-icons";
      this.canvas.parentElement!.appendChild(this.lockBox);
    }
    if (!same) {
      this.lockBox.innerHTML = "";
      this.lockIcons = [...ids].map((id) => {
        const el = document.createElement("div");
        el.className = "lock-icon";
        el.innerHTML = ICONS.lock;
        this.lockBox!.appendChild(el);
        return { el, id };
      });
    }
    this.requestRender();
  }

  isLocked(id: number): boolean {
    return this.locked.has(id);
  }

  /** Keep the lock icons on their bodies' middles (after every render), none on a hidden body. */
  private placeLockIcons(): void {
    const p = new THREE.Vector3();
    for (const icon of this.lockIcons) {
      const { el, id } = icon, v = this.views.get(id);
      // (its drawn box's middle, worked out again only when its mesh changes)
      if (v && icon.at?.geo !== v.mesh.geometry) icon.at = { geo: v.mesh.geometry, p: this.drawnBox(id)?.getCenter(new THREE.Vector3()) ?? null };
      const at = v?.group.visible ? icon.at?.p : null;
      if (at) p.copy(at).project(this.camera);
      const off = !at || p.z < -1 || p.z > 1;
      el.style.display = off ? "none" : "";
      if (!off) el.style.transform = `translate(${((p.x + 1) / 2) * this.width}px, ${((1 - p.y) / 2) * this.height}px) translate(-50%, -50%)`;
    }
  }

  /** Selected mesh bodies: a "Mesh" tag over the top of each. */
  private meshTagBox: HTMLElement | null = null;
  private meshTags: { el: HTMLElement; id: number }[] = [];

  setMeshTags(ids: readonly number[]): void {
    if (ids.length === this.meshTags.length && ids.every((id, i) => this.meshTags[i].id === id)) return;
    if (!this.meshTagBox) {
      this.meshTagBox = document.createElement("div");
      this.meshTagBox.id = "mesh-tags";
      this.canvas.parentElement!.appendChild(this.meshTagBox);
    }
    this.meshTagBox.innerHTML = "";
    this.meshTags = ids.map((id) => {
      const el = document.createElement("div");
      el.className = "mesh-tag";
      el.textContent = "Mesh";
      el.style.background = `#${COLORS.mesh.toString(16).padStart(6, "0")}`; // (the mesh bodies' own colour)
      this.meshTagBox!.appendChild(el);
      return { el, id };
    });
    this.requestRender();
  }

  /** Keep the mesh tags above their bodies (after every render): across, the box's middle; up, its highest corner on screen. */
  private placeMeshTags(): void {
    const p = new THREE.Vector3();
    for (const { el, id } of this.meshTags) {
      const v = this.views.get(id);
      // (the drawn box follows a body being moved: it's the geometry's own box times the body's matrix)
      const box = v?.group.visible ? this.drawnBox(id) : null;
      if (box) box.getCenter(p).project(this.camera);
      const off = !box || p.z < -1 || p.z > 1;
      el.style.display = off ? "none" : "";
      if (off) continue;
      const x = ((p.x + 1) / 2) * this.width;
      let top = Infinity;
      for (let k = 0; k < 8; k++) {
        p.set(k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z).project(this.camera);
        top = Math.min(top, ((1 - p.y) / 2) * this.height);
      }
      el.style.transform = `translate(${x}px, ${top}px) translate(-50%, calc(-100% - 6px))`;
    }
  }

  /**
   * Bodies the preview on screen stands in for (hidden under it — see showGhost…): kept hidden when the eyes change
   * meanwhile (Scrape's cut solid came back whole under its preview when another solid was hidden / shown).
   */
  private ghostHides = new Set<number>();

  setHidden(ids: Set<number>): void {
    this.hidden = new Set(ids);
    for (const [id, v] of this.views) {
      const vis = !this.hidden.has(id) && !this.ghostHides.has(id);
      if (v.group.visible !== vis) this.markDirty(id);
      v.group.visible = vis;
    }
    this.stamp++;
    // A selected path's lines are drawn again on top (selEdges): taken off when it's hidden
    this.setHighlight(this.hl.sel, this.hlHoverArg);
  }

  /** Whether a selection item still refers to existing geometry. */
  isValid(it: SelItem): boolean {
    const v = this.views.get(it.body);
    if (!v) return false;
    if (it.kind === "face") return v.faceIndex.has(it.id);
    if (it.kind === "edge") return v.edgeIndex.has(it.id);
    return true;
  }

  // ------------------------------------------------------------ picking

  private setRay(cx: number, cy: number): void {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
  }

  ray(cx: number, cy: number): THREE.Ray {
    this.setRay(cx, cy);
    return this.raycaster.ray.clone();
  }

  private raycastFaces(cx: number, cy: number, only?: number, skip?: Set<number>, underGhost = false): { view: BodyView; faceId: number; point: THREE.Vector3; distance: number } | null {
    this.setRay(cx, cy);
    const meshes: THREE.Object3D[] = [];
    for (const v of this.views.values()) if ((underGhost ? this.snappable(v) : v.group.visible) && (only === undefined || v.body.id === only) && !skip?.has(v.body.id)) meshes.push(v.mesh);
    const hits = this.raycaster.intersectObjects(meshes, false);
    if (!hits.length || hits[0].faceIndex == null) return null;
    const groupOf = (view: BodyView, faceIndex: number): number => {
      // Binary search the face group containing this triangle.
      const idx = faceIndex * 3;
      let lo = 0;
      let hi = view.faceStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (view.faceStarts[mid] <= idx) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    };
    const viewOf = (o: THREE.Object3D) => [...this.views.values()].find((v) => v.mesh === o)!;
    // Hits at (nearly) the same depth as the nearest one are overlapping faces;
    // prefer the smallest so small faces win over big ones underneath them — and on a tie a flat face
    // (a face body, drawn on top) over the solid's face it lies on (a copy of it: the same size).
    const tol = Math.max(0.05, (hits[0].distance * 2e-3) / this.depthScale);
    let best: { view: BodyView; gi: number; hit: THREE.Intersection; area: number } | null = null;
    for (const hit of hits) {
      if (hit.distance - hits[0].distance > tol) break;
      if (hit.faceIndex == null) continue;
      const view = viewOf(hit.object);
      const gi = groupOf(view, hit.faceIndex);
      const area = view.faceAreas[gi];
      const tie = best && Math.abs(area - best.area) <= 1e-6 * Math.max(1, area);
      if (!best || (tie ? view.body.kind === "face" && best.view.body.kind !== "face" : area < best.area)) best = { view, gi, hit, area };
    }
    const { view, gi, hit } = best!;
    return { view, faceId: view.faceIds[gi], point: hit.point.clone(), distance: hit.distance };
  }

  /** Screen-space projection of a body's edge polyline points, cached per camera state. */
  /**
   * Where a body's box falls on the canvas (px), worked out once per view (its 8 corners): "behind" — all behind the
   * camera; null — partly behind it (can't tell: never skipped). Lets the snapping / edge picking skip
   * bodies away from the cursor or off screen instead of collecting and projecting all their points (a city: hundreds).
   */
  private screenRect(v: BodyView): [number, number, number, number] | "behind" | null {
    const c = this.rects.get(v), m = v.mesh.matrixWorld.elements;
    // (the same view, mesh and placement: a body moved or rebuilt without the camera moving is worked out again)
    if (c && c.stamp === this.stamp && c.geo === v.mesh.geometry && c.m.every((x, i) => x === m[i])) return c.r;
    const box = new THREE.Box3().setFromObject(v.mesh);
    if (box.isEmpty() && v.edgePos.length) box.setFromArray(v.edgePos); // (a path: no surface, only its lines)
    let r: [number, number, number, number] | "behind" | null = null;
    if (!box.isEmpty()) {
      const p = new THREE.Vector3();
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, behind = 0;
      for (let k = 0; k < 8; k++) {
        p.set(k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z).project(this.camera);
        if (p.z > 1) behind++;
        if (p.z < -1 || p.z > 1) continue;
        const x = ((p.x + 1) / 2) * this.width, y = ((1 - p.y) / 2) * this.height;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      r = behind === 8 ? "behind" : behind ? null : [x0, y0, x1, y1];
    }
    this.rects.set(v, { stamp: this.stamp, r, geo: v.mesh.geometry, m: [...m] });
    return r;
  }
  private rects = new WeakMap<BodyView, { stamp: number; r: [number, number, number, number] | "behind" | null; geo: THREE.BufferGeometry; m: number[] }>();

  /** The body's box on screen is more than `pad` px from (px, py) (canvas px) — nothing of it can be under the cursor. */
  private awayFrom(v: BodyView, px: number, py: number, pad: number): boolean {
    const r = this.screenRect(v);
    return r === "behind" || (!!r && (px < r[0] - pad || px > r[2] + pad || py < r[1] - pad || py > r[3] + pad));
  }

  /**
   * Box selection: the shown, unlocked bodies (paths too) whose box on screen is wholly inside the rectangle (canvas px) —
   * or, with `crossing`, touches it. (Their boxes: instant with thousands; a body partly behind the camera is left out.)
   */
  bodiesInRect(x0: number, y0: number, x1: number, y1: number, crossing: boolean): number[] {
    const out: number[] = [];
    for (const v of this.views.values()) {
      if (!v.group.visible || this.locked.has(v.body.id)) continue;
      const r = this.screenRect(v);
      if (!r || r === "behind") continue;
      const inside = r[0] >= x0 && r[2] <= x1 && r[1] >= y0 && r[3] <= y1;
      const touches = r[2] >= x0 && r[0] <= x1 && r[3] >= y0 && r[1] <= y1;
      if (crossing ? touches : inside) out.push(v.body.id);
    }
    return out;
  }

  /**
   * Box selection in Face mode: the faces of shown, unlocked bodies whose mesh on screen is wholly inside the rectangle
   * (canvas px) — or, with `crossing`, has a triangle touching it. Faces facing away / behind others count too (all
   * inside the box); a face partly behind the camera is left out.
   */
  facesInRect(x0: number, y0: number, x1: number, y1: number, crossing: boolean): SelItem[] {
    const out: SelItem[] = [];
    const p = new THREE.Vector3();
    for (const v of this.views.values()) {
      if (!v.group.visible || this.locked.has(v.body.id) || !v.faceIds.length) continue;
      const r = this.screenRect(v);
      if (r === "behind" || (r && (r[2] < x0 || r[0] > x1 || r[3] < y0 || r[1] > y1))) continue;
      const g = v.mesh.geometry;
      const P = g.attributes.position.array as Float32Array, T = g.index!.array;
      const m = v.mesh.matrixWorld;
      // Its points on screen (NaN: behind the camera).
      const xy = new Float32Array(v.vertexCount * 2);
      for (let i = 0; i < v.vertexCount; i++) {
        p.fromArray(P, i * 3).applyMatrix4(m).project(this.camera);
        const ok = p.z >= -1 && p.z <= 1;
        xy[i * 2] = ok ? ((p.x + 1) / 2) * this.width : NaN;
        xy[i * 2 + 1] = ok ? ((1 - p.y) / 2) * this.height : NaN;
      }
      for (let f = 0; f < v.faceIds.length; f++) {
        const start = v.faceStarts[f], end = f + 1 < v.faceStarts.length ? v.faceStarts[f + 1] : T.length;
        if (end <= start) continue;
        let hit = !crossing;
        for (let k = start; k + 2 < end; k += 3) {
          const ax = xy[T[k] * 2], ay = xy[T[k] * 2 + 1], bx = xy[T[k + 1] * 2], by = xy[T[k + 1] * 2 + 1], cx = xy[T[k + 2] * 2], cy = xy[T[k + 2] * 2 + 1];
          if (Number.isNaN(ax + bx + cx)) {
            hit = false;
            break;
          }
          if (!crossing) {
            if (Math.min(ax, bx, cx) < x0 || Math.max(ax, bx, cx) > x1 || Math.min(ay, by, cy) < y0 || Math.max(ay, by, cy) > y1) {
              hit = false;
              break;
            }
          } else if (triTouchesRect(ax, ay, bx, by, cx, cy, x0, y0, x1, y1)) {
            hit = true;
            break;
          }
        }
        if (hit) out.push({ kind: "face", body: v.body.id, id: v.faceIds[f] });
      }
    }
    return out;
  }

  /**
   * Box selection in Edge mode: the edges of shown, unlocked solids and flat faces (paths: see bodiesInRect) whose line on
   * screen is wholly inside the rectangle (canvas px) — or, with `crossing`, touches it. Edges behind others count too; a
   * thread's helixes are left out (as a click leaves them, see coiled), so is an edge partly behind the camera.
   */
  edgesInRect(x0: number, y0: number, x1: number, y1: number, crossing: boolean): SelItem[] {
    const out: SelItem[] = [];
    for (const v of this.views.values()) {
      if (!v.group.visible || this.locked.has(v.body.id) || v.body.kind === "path" || !v.edgeIds.length) continue;
      const r = this.screenRect(v);
      if (r === "behind" || (r && (r[2] < x0 || r[0] > x1 || r[3] < y0 || r[1] > y1))) continue;
      const proj = this.projected(v);
      for (let e = 0; e < v.edgeIds.length; e++) {
        if (v.coils.has(v.edgeIds[e])) continue;
        const start = v.edgeStarts[e], end = start + v.edgeCounts[e];
        let hit = !crossing;
        for (let k = start; k < end; k++) {
          const x = proj[k * 3], y = proj[k * 3 + 1], z = proj[k * 3 + 2];
          if (z < -1 || z > 1) {
            hit = false;
            break;
          }
          if (!crossing) {
            if (x < x0 || x > x1 || y < y0 || y > y1) {
              hit = false;
              break;
            }
          } else if (k + 1 < end && (k - start) % 2 === 0 && segTouchesRect(x, y, proj[k * 3 + 3], proj[k * 3 + 4], x0, y0, x1, y1)) {
            hit = true;
            break;
          }
        }
        if (hit) out.push({ kind: "edge", body: v.body.id, id: v.edgeIds[e] });
      }
    }
    return out;
  }

  private projected(v: BodyView): Float32Array {
    if (v.proj && v.projStamp === this.stamp) return v.proj;
    const n = v.edgePos.length / 3;
    const out = v.proj && v.proj.length === n * 3 ? v.proj : new Float32Array(n * 3);
    const p = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      p.set(v.edgePos[i * 3], v.edgePos[i * 3 + 1], v.edgePos[i * 3 + 2]).project(this.camera);
      out[i * 3] = ((p.x + 1) / 2) * this.width;
      out[i * 3 + 1] = ((1 - p.y) / 2) * this.height;
      out[i * 3 + 2] = p.z;
    }
    v.proj = out;
    v.projStamp = this.stamp;
    return out;
  }

  private pickEdge(
    cx: number,
    cy: number,
    faceDist: number | null,
    tol = EDGE_PICK_PX,
    only?: (body: number, edgeId: number) => boolean,
    /** Bodies to look at (others are skipped before their edges are projected). */
    bodies?: Set<number>,
    /** Also the bodies hidden under an op's preview (see snappable). */
    underGhost = false,
    /** Only edges whose nearest point lies at this screen offset (px) from the cursor. */
    toward?: (ox: number, oy: number) => boolean,
  ): { view: BodyView; edgeId: number; point: THREE.Vector3; d: number; ox: number; oy: number } | null {
    const r = this.canvas.getBoundingClientRect();
    const px = cx - r.left;
    const py = cy - r.top;
    let best: { view: BodyView; edgeId: number; point: THREE.Vector3; d: number; ox: number; oy: number } | null = null;
    let bestD = tol;
    const pickRay = this.ray(cx, cy);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    for (const v of this.views.values()) {
      if (!(underGhost ? this.snappable(v) : v.group.visible) || (bodies && !bodies.has(v.body.id))) continue;
      if (!underGhost && this.locked.has(v.body.id)) continue; // (not picked; snapped to, see snapAt)
      if (this.awayFrom(v, px, py, tol)) continue;
      const proj = this.projected(v);
      const inside = this.insideOf(v).edges;
      for (let e = 0; e < v.edgeIds.length; e++) {
        if (inside.has(v.edgeIds[e]) || (only && !only(v.body.id, v.edgeIds[e]))) continue;
        const end = v.edgeStarts[e] + v.edgeCounts[e];
        for (let k = v.edgeStarts[e]; k + 1 < end; k += 2) {
          const ax = proj[k * 3], ay = proj[k * 3 + 1], az = proj[k * 3 + 2];
          const bx = proj[k * 3 + 3], by = proj[k * 3 + 4], bz = proj[k * 3 + 5];
          if (az > 1 || bz > 1 || az < -1 || bz < -1) continue;
          const dx = bx - ax, dy = by - ay;
          const len2 = dx * dx + dy * dy;
          const t = len2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
          const ox = ax + dx * t - px, oy = ay + dy * t - py;
          const d = Math.hypot(ox, oy);
          if (d >= bestD || (toward && !toward(ox, oy))) continue;
          a.fromArray(v.edgePos, k * 3);
          b.fromArray(v.edgePos, k * 3 + 3);
          // Closest point of the 3D segment to the pick ray (lerping by the screen-space t is off under perspective).
          const world = new THREE.Vector3();
          pickRay.distanceSqToSegment(a, b, undefined, world);
          if (faceDist !== null) {
            const depth = this.camera.position.distanceTo(world);
            if (this.behind(depth, faceDist)) continue; // hidden behind a face
          }
          bestD = d;
          best = { view: v, edgeId: v.edgeIds[e], point: world, d, ox, oy };
        }
      }
    }
    return best;
  }

  /** Nearest visible edge accepted by `only`, within `tol` pixels. */
  pickEdgeAmong(cx: number, cy: number, tol: number, only: (body: number, edgeId: number) => boolean): Pick | null {
    const hit = this.raycastFaces(cx, cy, undefined, this.locked);
    const e = this.pickEdge(cx, cy, hit ? hit.distance : null, tol, (b, id) => !this.isCoil(b, id) && only(b, id));
    return e ? { kind: "edge", body: e.view.body.id, id: e.edgeId, point: e.point } : null;
  }

  /** Second click on the selected solid `body`: its edge near the cursor, else its face under the cursor — but in the
   *  middle of a face narrow on screen (another edge across from the cursor, about as near), the face. */
  drillPick(cx: number, cy: number, body: number): Pick | null {
    const hit = this.raycastFaces(cx, cy, body, this.locked);
    if (hit?.view.body.kind === "mesh" && !meshHasFaces(hit.view.body.shape)) return null; // (a mesh with no faces: always whole)
    const ok = (b: number, id: number) => b === body && !this.isCoil(b, id);
    const e = this.pickEdge(cx, cy, hit ? hit.distance : null, undefined, ok);
    const across = e && hit
      ? this.pickEdge(cx, cy, hit.distance, 2 * e.d, (b, id) => id !== e.edgeId && ok(b, id), undefined, false,
          (ox, oy) => ox * e.ox + oy * e.oy < -0.5 * Math.hypot(ox, oy) * e.d)
      : null;
    if (e && !across) return { kind: "edge", body, id: e.edgeId, point: e.point };
    return hit && !this.insideOf(hit.view).faces.has(hit.faceId) ? { kind: "face", body, id: hit.faceId, point: hit.point } : null;
  }

  /** A thread's helix (see coiled): not hovered or picked in Edge mode. */
  private isCoil(body: number, edgeId: number): boolean {
    return !!this.views.get(body)?.coils.has(edgeId);
  }

  /** What is under the cursor in `mode`; with `only`, on that body alone (others are ignored, not in the way). */
  pick(cx: number, cy: number, mode: SelMode, only?: number): Pick | null {
    const hit = this.raycastFaces(cx, cy, only, this.locked); // (locked bodies: clicked through)
    if (mode === "edge") {
      const e = this.pickEdge(cx, cy, hit ? hit.distance : null, undefined, (b, id) => (only === undefined || b === only) && !this.isCoil(b, id));
      return e ? { kind: "edge", body: e.view.body.id, id: e.edgeId, point: e.point } : null;
    }
    // Paths have no faces: in front of any face hit, the nearest path line picks the path (with `only`: that one alone).
    const paths = only === undefined ? this.pathIds : this.pathIds.has(only) ? new Set([only]) : null;
    const path = paths?.size ? this.pickEdge(cx, cy, hit ? hit.distance : null, undefined, undefined, paths) : null;
    if (path) return { kind: "body", body: path.view.body.id, id: 0, point: path.point };
    if (!hit) return null;
    // A mesh with no faces (too big to work them out) is always picked whole.
    if (mode === "body" || (hit.view.body.kind === "mesh" && !meshHasFaces(hit.view.body.shape))) return { kind: "body", body: hit.view.body.id, id: 0, point: hit.point };
    // (a Shell2 cavity's step: not a face to pick — the solid)
    if (this.insideOf(hit.view).faces.has(hit.faceId)) return { kind: "body", body: hit.view.body.id, id: 0, point: hit.point };
    return { kind: "face", body: hit.view.body.id, id: hit.faceId, point: hit.point };
  }

  /** Face under the cursor regardless of selection mode (used by drawing tools). */
  faceUnder(cx: number, cy: number): { body: Body; faceId: number; point: THREE.Vector3 } | null {
    const hit = this.raycastFaces(cx, cy);
    return hit ? { body: hit.view.body, faceId: hit.faceId, point: hit.point } : null;
  }

  // ------------------------------------------------------------ object snapping

  /**
   * A body's exact geometry (see Exact): its native facts if it has them (`full`: with face centres and its box), else
   * its replicad shape; null for a mesh.
   */
  private exactOf(body: Body, full = false): Exact | null {
    if (body.kind === "mesh") return null;
    return (nativeOf(body, full) ?? body.shape) as unknown as Exact;
  }

  /** A circle edge's circle (kernel.ts circleOf): natively from its facts. */
  private circleOfEdge(body: Body, ed: ExactEdge): { center: V3; normal: V3; radius: number } | null {
    if (isEdgeRef(ed)) return ed.circle ?? null;
    return circleOf(body.shape as Shape, ed.hashCode);
  }

  /**
   * A Shell2 cavity's edges and faces (Body.inside, by place) as the ids the views use — not snapped to, hovered or
   * picked (thousands of steps inside: each pointer move looked at all their edges). Worked out once per body.
   */
  private insideOf(v: BodyView): { edges: Set<number>; faces: Set<number> } {
    const none = Viewport.NO_INSIDE;
    const ins = v.body.kind === "solid" ? v.body.inside : undefined;
    if (!ins) return none;
    const known = this.insideSets.get(v.body);
    if (known) return known;
    const ex = this.exactOf(v.body);
    if (!ex) return none;
    const got = {
      edges: new Set<number>(ins.edges.flatMap((i) => (ex.edges[i] ? [ex.edges[i].hashCode] : []))),
      faces: new Set<number>(ins.faces.flatMap((i) => (ex.faces[i] ? [ex.faces[i].hashCode] : []))),
    };
    this.insideSets.set(v.body, got);
    return got;
  }
  private insideSets = new WeakMap<Body, { edges: Set<number>; faces: Set<number> }>();
  private static readonly NO_INSIDE = { edges: new Set<number>(), faces: new Set<number>() };

  /**
   * Snap points of a body: edge end points (vertices), edge midpoints, centres
   * of closed (circular) edges and centres of planar faces. Built on first use.
   */
  private snapsOf(v: BodyView): NonNullable<BodyView["snaps"]> {
    if (v.snaps) return v.snaps;
    const pts: number[] = [];
    const kinds: number[] = [];
    const inner: number[] = [];
    const curved: number[] = [];
    const seen = new Set<string>();
    const add = (x: number, y: number, z: number, kind: number, isInner = 0, isCurved = 0) => {
      const key = `${kind}:${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
      if (seen.has(key)) return;
      seen.add(key);
      pts.push(x, y, z);
      kinds.push(kind);
      inner.push(isInner);
      curved.push(isCurved);
    };
    const E = v.edgePos;
    // Exact (double precision) B-rep geometry, so snapped values match the model exactly;
    // the float32 display mesh is only the fallback.
    if (v.body.kind === "mesh") return (v.snaps = { pts: new Float64Array(), kinds: new Uint8Array(), inner: new Uint8Array(), curved: new Uint8Array(), proj: null, projStamp: -1 }); // no edges / faces to snap to
    // (a native body whose full facts — face centres — aren't here yet: its edges' facts now, face centres from the mesh
    // meanwhile, not kept — worked out again once they come; no replicad shape read for it)
    const early = isNShape(v.body.shape) && !nativeOf(v.body, true) ? nativeOf(v.body) : null;
    const ex = (early as unknown as Exact | null) ?? this.exactOf(v.body, true)!;
    const exactEdges = new Map<number, ExactEdge>(ex.edges.map((ed) => [ed.hashCode, ed]));
    const exactFaces = new Map<number, ExactFace>(ex.faces.map((fc) => [fc.hashCode, fc]));
    // (Shell2's cavity — Body.inside, by place: no snaps on its faces, edges, corners — thousands of steps inside, Move /
    // Rotate stalled on them, user 2026-12-17)
    const { edges: quietEdges, faces: quietFaces } = this.insideOf(v);
    for (let e = 0; e < v.edgeIds.length; e++) {
      if (quietEdges.has(v.edgeIds[e])) continue;
      const s = v.edgeStarts[e], n = v.edgeCounts[e];
      if (n < 2) continue;
      const ed = exactEdges.get(v.edgeIds[e]);
      if (ed) {
        try {
          const p0 = ed.startPoint.toTuple(), p1 = ed.endPoint.toTuple();
          if (Math.hypot(p0[0] - p1[0], p0[1] - p1[1], p0[2] - p1[2]) < 1e-9) {
            // Circle / closed curve: centre = mean of evenly spaced points (exact for circles; natively: worked out there).
            const lc = isEdgeRef(ed) ? ed.loopCenter : null;
            if (lc) add(lc[0], lc[1], lc[2], 1);
            else {
              let cx = 0, cy = 0, cz = 0;
              for (let k = 0; k < 16; k++) {
                const q = ed.pointAt(k / 16).toTuple();
                cx += q[0];
                cy += q[1];
                cz += q[2];
              }
              add(cx / 16, cy / 16, cz / 16, 1);
            }
            // A circle: its 4 quarter points too, square to the world's X / Y / Z as far as its plane allows (a circular
            // face's edge, a half sphere's rim) — like an arc's middle
            const ci = ed.geomType === "CIRCLE" ? this.circleOfEdge(v.body, ed) : null;
            if (ci) {
              const n = new THREE.Vector3(...ci.normal).normalize();
              const u = new THREE.Vector3(1, 0, 0).projectOnPlane(n);
              if (u.lengthSq() < 1e-6) u.set(0, 1, 0).projectOnPlane(n);
              u.normalize().multiplyScalar(ci.radius);
              const w = n.clone().cross(u);
              for (const [a, b] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) add(ci.center[0] + a * u.x + b * w.x, ci.center[1] + a * u.y + b * w.y, ci.center[2] + a * u.z + b * w.z, 2, 0, 1);
            }
          } else {
            add(p0[0], p0[1], p0[2], 0);
            add(p1[0], p1[1], p1[2], 0);
            const m = ed.pointAt(0.5).toTuple();
            add(m[0], m[1], m[2], 2, 0, ed.geomType === "LINE" ? 0 : 1);
            // An arc: its circle's centre too (a capsule / belt's ends, a rounded corner) — once for arcs sharing it
            if (ed.geomType === "CIRCLE") {
              const ci = this.circleOfEdge(v.body, ed);
              if (ci) add(ci.center[0], ci.center[1], ci.center[2], 1);
            }
          }
          continue;
        } catch {
          // fall back to the display mesh below
        }
      }
      const a = s * 3, b = (s + n - 1) * 3;
      const closed = Math.hypot(E[a] - E[b], E[a + 1] - E[b + 1], E[a + 2] - E[b + 2]) < 1e-6;
      if (closed) {
        // Circle / closed curve: centre = mean of its points.
        let cx = 0, cy = 0, cz = 0;
        for (let k = s; k < s + n; k++) {
          cx += E[k * 3];
          cy += E[k * 3 + 1];
          cz += E[k * 3 + 2];
        }
        add(cx / n, cy / n, cz / n, 1);
        continue;
      }
      add(E[a], E[a + 1], E[a + 2], 0);
      add(E[b], E[b + 1], E[b + 2], 0);
      // Midpoint by arc length along the segment pairs.
      let total = 0;
      for (let k = s; k + 1 < s + n; k += 2) total += Math.hypot(E[k * 3 + 3] - E[k * 3], E[k * 3 + 4] - E[k * 3 + 1], E[k * 3 + 5] - E[k * 3 + 2]);
      let acc = 0;
      for (let k = s; k + 1 < s + n; k += 2) {
        const len = Math.hypot(E[k * 3 + 3] - E[k * 3], E[k * 3 + 4] - E[k * 3 + 1], E[k * 3 + 5] - E[k * 3 + 2]);
        if (acc + len >= total / 2) {
          const t = len > 0 ? (total / 2 - acc) / len : 0;
          add(E[k * 3] + (E[k * 3 + 3] - E[k * 3]) * t, E[k * 3 + 1] + (E[k * 3 + 4] - E[k * 3 + 1]) * t, E[k * 3 + 2] + (E[k * 3 + 5] - E[k * 3 + 2]) * t, 2, 0, n > 2 ? 1 : 0);
          break;
        }
        acc += len;
      }
    }
    // A cone's tip: a circle of radius 0 (not drawn, so not among the edges above) — a corner.
    const drawn = new Set(v.edgeIds);
    for (const ed of ex.edges) {
      if (drawn.has(ed.hashCode) || quietEdges.has(ed.hashCode)) continue;
      try {
        const a = ed.pointAt(0).toTuple(), b = ed.pointAt(0.5).toTuple();
        if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-7) add(a[0], a[1], a[2], 0);
      } catch {
        // (a broken edge: left out)
      }
    }
    // Planar face centres (area-weighted centroid; skipped for curved faces).
    const g = v.mesh.geometry;
    const P = g.attributes.position.array as Float32Array, N = g.attributes.normal.array as Float32Array, T = g.index!.array;
    const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
    for (let f = 0; f < v.faceIds.length; f++) {
      if (quietFaces.has(v.faceIds[f])) continue;
      const [v0, v1] = [v.faceV[f * 2], v.faceV[f * 2 + 1]];
      let planar = true;
      for (let k = v0 + 1; k < v1 && planar; k++) {
        if (N[k * 3] * N[v0 * 3] + N[k * 3 + 1] * N[v0 * 3 + 1] + N[k * 3 + 2] * N[v0 * 3 + 2] < 0.9999) planar = false;
      }
      if (!planar) {
        // Sphere / torus: its centre; a whole cylinder (a rod, a round hole): the middle of its axis (inside the body).
        const fc = exactFaces.get(v.faceIds[f]);
        const rf = fc as unknown as Parameters<typeof curvedFaceCenter>[0];
        const c = fc && (isFaceRef(fc) ? fc.curvedCenter : (curvedFaceCenter(rf) ?? cylinderCenter(rf)));
        if (c) add(c[0], c[1], c[2], 1, 1);
        continue;
      }
      const start = v.faceStarts[f], end = f + 1 < v.faceStarts.length ? v.faceStarts[f + 1] : T.length;
      let A = 0, cx = 0, cy = 0, cz = 0;
      for (let k = start; k + 2 < end + 0 && k + 2 < T.length; k += 3) {
        va.fromArray(P, T[k] * 3);
        vb.fromArray(P, T[k + 1] * 3);
        vc.fromArray(P, T[k + 2] * 3);
        const area = vb.clone().sub(va).cross(vc.clone().sub(va)).length() / 2;
        A += area;
        cx += ((va.x + vb.x + vc.x) / 3) * area;
        cy += ((va.y + vb.y + vc.y) / 3) * area;
        cz += ((va.z + vb.z + vc.z) / 3) * area;
      }
      const fc = exactFaces.get(v.faceIds[f]);
      if (fc) {
        try {
          const c = fc.center.toTuple();
          add(c[0], c[1], c[2], 1);
          continue;
        } catch {
          // fall back to the mesh centroid
        }
      }
      if (A > 0) add(cx / A, cy / A, cz / A, 1);
    }
    const snaps = { pts: Float64Array.from(pts), kinds: Uint8Array.from(kinds), inner: Uint8Array.from(inner), curved: Uint8Array.from(curved), proj: null, projStamp: -1 };
    if (!early) v.snaps = snaps;
    return snaps;
  }

  /** A body's straight edges, start and end (exact B-rep), worked out once (see BodyView.lines). */
  private linesOf(v: BodyView): Float64Array {
    if (v.lines) return v.lines;
    const out: number[] = [];
    if (v.body.kind !== "mesh")
      for (const ed of this.exactOf(v.body)!.edges) {
        if (ed.geomType !== "LINE") continue;
        try {
          out.push(...ed.startPoint.toTuple(), ...ed.endPoint.toTuple());
        } catch {
          // (a broken edge: left out)
        }
      }
    return (v.lines = Float64Array.from(out));
  }

  /** A body's circles and arcs, worked out once (see BodyView.arcs). */
  private arcsOf(v: BodyView): Arc[] {
    if (v.arcs) return v.arcs;
    const out: Arc[] = [];
    if (v.body.kind !== "mesh")
      for (const ed of this.exactOf(v.body)!.edges) {
        if (ed.geomType !== "CIRCLE") continue;
        try {
          const ci = this.circleOfEdge(v.body, ed);
          if (!ci) continue;
          const c = new THREE.Vector3(...ci.center), n = new THREE.Vector3(...ci.normal).normalize();
          const S = new THREE.Vector3(...ed.startPoint.toTuple()), E = new THREE.Vector3(...ed.endPoint.toTuple()), M = new THREE.Vector3(...ed.pointAt(0.5).toTuple());
          const u = S.clone().sub(c).normalize(), w = n.clone().cross(u);
          const ang = (p: THREE.Vector3) => {
            const q = p.clone().sub(c), a = Math.atan2(q.dot(w), q.dot(u));
            return a < 0 ? a + 2 * Math.PI : a;
          };
          const whole = S.distanceTo(E) < 1e-7 * Math.max(1, ci.radius);
          // (it runs from its start through its middle to its end: toward w if the middle comes before the end that way)
          const aE = ang(E), aM = ang(M);
          out.push({ c, n, r: ci.radius, u, w, sweep: whole ? 2 * Math.PI : aM < aE ? aE : aE - 2 * Math.PI });
        } catch {
          // (a broken edge: left out)
        }
      }
    return (v.arcs = out);
  }

  /**
   * Where guide lines cross each other, a world X / Y / Z axis line or one of `views`' straight edges, circles or arcs
   * (snap points, like corners — e.g. to divide a face exactly where a guide meets its edge).
   */
  private guideCrossings(views: BodyView[] = []): THREE.Vector3[] {
    const lines = this.guides
      .filter((_, i) => i !== this.snapSkipGuide && !this.hiddenGuides.has(i))
      .map((g) => ({ o: g.a, dir: g.b.clone().sub(g.a).normalize(), len: g.a.distanceTo(g.b) }));
    const axes = [0, 1, 2].map((k) => ({ o: new THREE.Vector3(), dir: new THREE.Vector3().setComponent(k, 1), len: Infinity, axis: true }));
    const edges: { o: THREE.Vector3; dir: THREE.Vector3; len: number }[] = [];
    if (lines.length)
      for (const v of views) {
        const L = this.linesOf(v);
        for (let k = 0; k < L.length; k += 6) {
          const a = new THREE.Vector3(L[k], L[k + 1], L[k + 2]), b = new THREE.Vector3(L[k + 3], L[k + 4], L[k + 5]), len = a.distanceTo(b);
          if (len > 1e-9) edges.push({ o: a, dir: b.sub(a).divideScalar(len), len });
        }
      }
    const out: THREE.Vector3[] = [];
    const all = [...lines, ...axes, ...edges];
    for (let i = 0; i < lines.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const A = all[i], B = all[j];
        // Closest points of the two lines: o_A + s·dir_A and o_B + t·dir_B.
        const b = A.dir.dot(B.dir), den = 1 - b * b;
        if (den < 1e-9) continue; // parallel
        const w = A.o.clone().sub(B.o), d = A.dir.dot(w), e = B.dir.dot(w);
        const sA = (b * e - d) / den, tB = (e - b * d) / den;
        const tol = 1e-6 * Math.max(1, A.len === Infinity ? 0 : A.len, B.len === Infinity ? 0 : B.len);
        const within = (t: number, len: number) => len === Infinity || (t >= -tol && t <= len + tol);
        if (!within(sA, A.len) || !within(tB, B.len)) continue;
        const pA = A.o.clone().addScaledVector(A.dir, sA), pB = B.o.clone().addScaledVector(B.dir, tB);
        if (pA.distanceTo(pB) <= tol) out.push(pA);
      }
    }
    // Guides across circles / arcs: in the circle's plane, where the line meets it (two points, one touching); through
    // the plane, the one point there if it's on the circle
    if (lines.length)
      for (const v of views)
        for (const a of this.arcsOf(v))
          for (const L of lines) {
            const tol = 1e-6 * Math.max(1, L.len, a.r);
            const f = L.o.clone().sub(a.c), dn = L.dir.dot(a.n), ss: number[] = [];
            if (Math.abs(dn) < 1e-9) {
              if (Math.abs(f.dot(a.n)) > tol) continue;
              const bq = f.dot(L.dir), disc = bq * bq - (f.lengthSq() - a.r * a.r);
              if (disc < -tol * a.r) continue;
              const root = Math.sqrt(Math.max(0, disc));
              ss.push(-bq - root);
              if (root > 1e-12) ss.push(-bq + root);
            } else {
              const t = -f.dot(a.n) / dn;
              if (Math.abs(f.clone().addScaledVector(L.dir, t).length() - a.r) <= tol) ss.push(t);
            }
            for (const t of ss) {
              if (t < -tol || t > L.len + tol) continue;
              const p = L.o.clone().addScaledVector(L.dir, t);
              if (Math.abs(a.sweep) < 2 * Math.PI - 1e-9) {
                const q = p.clone().sub(a.c);
                let ang = Math.atan2(q.dot(a.w), q.dot(a.u));
                if (a.sweep > 0 ? ang < -1e-9 : ang > 1e-9) ang += a.sweep > 0 ? 2 * Math.PI : -2 * Math.PI;
                const eps = 1e-7;
                if (a.sweep > 0 ? ang > a.sweep + eps : ang < a.sweep - eps) continue;
              }
              out.push(p);
            }
          }
    return out;
  }

  /** Is `point` behind a visible solid (not counting `skip`), seen from the eye? Points on a face are not; in X-ray none are. */
  /**
   * Whether a body's points snap: shown, or hidden only under an op's preview (Push/Pull, Fillet… hide the body while
   * its preview shows) — so e.g. a face pulled out snaps level with the solid's own corners and edges.
   */
  private snappable(v: BodyView): boolean {
    return !this.hidden.has(v.body.id);
  }

  private hiddenFrom(point: THREE.Vector3, skip?: Set<number>): boolean {
    if (this.xray) return false;
    const meshes: THREE.Object3D[] = [];
    for (const v of this.views.values()) if (this.snappable(v) && !skip?.has(v.body.id)) meshes.push(v.mesh);
    if (!meshes.length) return false;
    const eye = this.camera.position;
    const dir = point.clone().sub(eye);
    const dist = dir.length();
    const tol = Math.max(0.05, (eye.distanceTo(this.controls.target) * 2e-3) / this.depthScale);
    if (dist <= tol) return false;
    this.raycaster.set(eye, dir.divideScalar(dist));
    this.raycaster.far = dist - tol;
    const hit = this.raycaster.intersectObjects(meshes, false).length > 0;
    this.raycaster.far = Infinity;
    return hit;
  }

  /**
   * Nearest visible object snap point within SNAP_PX of the cursor (vertex > centre > midpoint).
   * `axes: false` leaves out the world X / Y / Z lines (guide lines and the origin still snap).
   */
  snapPoint(cx: number, cy: number, exclude?: Set<number>, opts?: { axes?: boolean }): { point: THREE.Vector3; kind: SnapKind; dir?: THREE.Vector3 } | null {
    const r = this.canvas.getBoundingClientRect();
    const px = cx - r.left, py = cy - r.top;
    // (what's in front, leaving out the excluded bodies — e.g. the one being moved — so points hidden
    // behind the rest still don't count; in X-ray nothing is hidden: points behind show, so they snap)
    const faceHit = this.xray ? null : this.raycastFaces(cx, cy, undefined, exclude, true);
    // (each with its snaps: snapsOf doesn't keep them on the view while the body's exact edges are still coming —
    // `early` — so v.snaps can be undefined here: thousands of uncaught errors on a Move drag's pointer moves)
    const cands: { score: number; view: BodyView; s: NonNullable<BodyView["snaps"]>; i: number }[] = [];
    const p = new THREE.Vector3();
    for (const [id, v] of this.views) {
      if (!this.snappable(v) || exclude?.has(id) || this.awayFrom(v, px, py, SNAP_PX)) continue;
      const s = this.snapsOf(v);
      if (s.projStamp !== this.stamp || !s.proj) {
        const n = s.kinds.length;
        s.proj = s.proj && s.proj.length === n * 3 ? s.proj : new Float32Array(n * 3);
        for (let i = 0; i < n; i++) {
          p.fromArray(s.pts, i * 3).project(this.camera);
          s.proj[i * 3] = ((p.x + 1) / 2) * this.width;
          s.proj[i * 3 + 1] = ((1 - p.y) / 2) * this.height;
          s.proj[i * 3 + 2] = p.z;
        }
        s.projStamp = this.stamp;
      }
      for (let i = 0; i < s.kinds.length; i++) {
        const z = s.proj[i * 3 + 2];
        if (z < -1 || z > 1) continue;
        const d = Math.hypot(s.proj[i * 3] - px, s.proj[i * 3 + 1] - py);
        if (d > SNAP_PX) continue;
        const score = d + s.kinds[i] * 4; // prefer vertices, then centres, then midpoints
        if (faceHit && !(s.inner[i] && faceHit.view === v)) {
          // Hidden behind a face? (allow points on the hit face itself, and the hovered body's inner centres)
          p.fromArray(s.pts, i * 3);
          if (this.behind(this.camera.position.distanceTo(p), faceHit.distance)) continue;
        }
        cands.push({ score, view: v, s, i });
      }
    }
    // The best one the eye can see: also behind a solid that isn't under the cursor (the cursor just off
    // its outline) — the hovered body's inner centres excepted, as above.
    cands.sort((a, b) => a.score - b.score);
    const best = cands.find((c) => {
      if (faceHit && c.s.inner[c.i] && faceHit.view === c.view) return true;
      return !this.hiddenFrom(p.fromArray(c.s.pts, c.i * 3), exclude);
    }) ?? null;
    // Where guides cross (each other or an axis): like a corner. The middle of a short guide (drawn between two points or
    // beside an edge — not one along an axis, see AXIS_GUIDE_HALF): like an edge's middle.
    let cross: { d: number; p: THREE.Vector3; kind: SnapKind } | null = null;
    const near: BodyView[] = [];
    for (const [id, v] of this.views) if (this.snappable(v) && !exclude?.has(id) && !this.awayFrom(v, px, py, SNAP_PX)) near.push(v);
    const mids = this.guides
      .filter((g, i) => i !== this.snapSkipGuide && !this.hiddenGuides.has(i) && g.a.distanceTo(g.b) < 2 * AXIS_GUIDE_HALF - 1e-6)
      .map((g) => ({ c: g.a.clone().add(g.b).multiplyScalar(0.5), kind: "midpoint" as const, rank: 2 }));
    for (const { c, kind, rank } of [...this.guideCrossings(near).map((c) => ({ c, kind: "vertex" as const, rank: 0 })), ...mids]) {
      p.copy(c).project(this.camera);
      if (p.z < -1 || p.z > 1) continue;
      const d = Math.hypot(((p.x + 1) / 2) * this.width - px, ((1 - p.y) / 2) * this.height - py), score = d + rank * 4;
      if (d > SNAP_PX || (cross && score >= cross.d) || (best && score >= best.score)) continue;
      if (faceHit && this.behind(this.camera.position.distanceTo(c), faceHit.distance)) continue;
      if (this.hiddenFrom(c, exclude)) continue;
      cross = { d: score, p: c, kind };
    }
    if (cross) return { point: cross.p.clone(), kind: cross.kind };
    // World origin (0,0,0) is always a vertex-type snap point.
    p.set(0, 0, 0).project(this.camera);
    if (p.z >= -1 && p.z <= 1) {
      const d = Math.hypot(((p.x + 1) / 2) * this.width - px, ((1 - p.y) / 2) * this.height - py);
      if (d <= SNAP_PX && (!best || d < best.score)) {
        const hidden = (faceHit && this.behind(this.camera.position.length(), faceHit.distance)) || this.hiddenFrom(p.set(0, 0, 0), exclude);
        if (!hidden) return { point: new THREE.Vector3(), kind: "vertex" };
      }
    }
    if (!best) {
      // No point nearby: the closer of an axis / guide line and anywhere along a visible edge.
      let ax = this.axisSnap(px, py, cx, cy, faceHit?.distance, opts?.axes ?? true);
      let ed = this.pickEdge(cx, cy, faceHit?.distance ?? null, SNAP_LINE_PX, exclude?.size ? (b) => !exclude.has(b) : undefined, undefined, true);
      // (not one behind a solid the cursor is just off)
      if (ax && this.hiddenFrom(ax.point, exclude)) ax = null;
      if (ed && this.hiddenFrom(ed.point, exclude)) ed = null;
      if (ed && (!ax || ed.d < ax.d)) {
        // Redo the point on the exact B-rep edge (the display mesh is float32: a push/pull snapped to
        // a circle's mesh would end ~1e-6 mm off — e.g. not level with another cylinder's top).
        const body = ed.view.body;
        const exact = body.kind === "mesh" ? undefined : this.exactOf(body)?.edges.find((x) => x.hashCode === ed.edgeId);
        if (exact?.geomType === "LINE") {
          const a = new THREE.Vector3(...(exact.startPoint.toTuple() as V3)), b = new THREE.Vector3(...(exact.endPoint.toTuple() as V3));
          this.ray(cx, cy).distanceSqToSegment(a, b, undefined, ed.point);
        } else if (exact && isEdgeRef(exact) && isNShape(body.shape)) {
          // (native facts: a circle's nearest point worked out here — kernel.ts nearestOnEdge would read the body's
          // replicad shape; another curve keeps the display mesh's point, as a ShapeRef body does)
          const ci = exact.circle;
          if (ci) {
            const c = new THREE.Vector3(...ci.center), n = new THREE.Vector3(...ci.normal).normalize();
            const d = ed.point.clone().sub(c);
            d.addScaledVector(n, -d.dot(n));
            if (d.lengthSq() > 1e-18) ed.point.copy(c).addScaledVector(d.normalize(), ci.radius);
          }
        } else if (exact && !isShapeRef(body.shape)) {
          // (a body that is only a ShapeRef keeps the display mesh's point — the exact one is an async call)
          const q = body.kind === "mesh" ? null : nearestOnEdge(body.shape, ed.edgeId, ed.point.toArray() as V3);
          if (q) ed.point.set(...q);
        }
        return { point: ed.point, kind: "edge" };
      }
      return ax && { point: ax.point, kind: ax.kind, dir: ax.dir };
    }
    const s = best.s;
    return { point: new THREE.Vector3().fromArray(s.pts, best.i * 3), kind: SNAP_KINDS[s.kinds[best.i]] };
  }

  /**
   * Show the dimensions (and `preview`, one being placed): a line parallel to a–b shifted by o, with
   * arrowheads, extension lines from a and b, and the length as text in the middle. `preview`: also several (a panel's
   * measurements of its preview), each with its own text if it has one.
   */
  setDimensions(list: readonly Dimension[], selected = -1, preview: ShownDimension | readonly ShownDimension[] | null = null): void {
    for (const c of [...this.dimRoot.children]) {
      c.removeFromParent();
      (c as THREE.LineSegments).geometry.dispose();
      ((c as THREE.LineSegments).material as THREE.Material).dispose();
    }
    if (!this.dimLabelBox) {
      this.dimLabelBox = document.createElement("div");
      this.dimLabelBox.id = "dim-labels";
      this.canvas.parentElement!.appendChild(this.dimLabelBox);
      this.dimLabelBox.addEventListener("pointerdown", (e) => {
        const el = (e.target as HTMLElement).closest<HTMLElement>(".dim-label");
        if (!el || el.tagName === "INPUT" || !this.onDimensionClick) return;
        e.stopPropagation();
        const i = Number(el.dataset.i), again = this.lastDimDown.i === i && e.timeStamp - this.lastDimDown.at < 450;
        this.lastDimDown = again ? { i: -1, at: 0 } : { i, at: e.timeStamp };
        this.onDimensionClick(i);
        if (again && el.classList.contains("note")) {
          e.preventDefault(); // (the text field gets the focus, not the page)
          this.onLabelDoubleClick?.(i);
        }
      });
    }
    this.dimLabelBox.innerHTML = "";
    this.dimLabels = [];
    this.dimBehind = { key: "", at: 0, hidden: [] };
    this.labelArrows = [];
    const all: [ShownDimension, number][] = list.map((d, i) => [d, i]);
    for (const p of preview ? (Array.isArray(preview) ? preview : [preview as ShownDimension]) : []) all.push([p, -1]);
    for (const [d, i] of all) {
      const a = new THREE.Vector3(...d.a), b = new THREE.Vector3(...d.b), o = new THREE.Vector3(...d.o);
      const len = a.distanceTo(b);
      if (len < 1e-9 && d.kind !== "label") continue;
      const u = b.clone().sub(a).normalize();
      const color = i === selected ? 0xffd166 : d.kind === "label" ? 0x7ee787 : i < 0 ? 0x8fd3ff : 0xe6e9ee;
      // (its lines and arrowhead: hidden with its text)
      const parts: THREE.Object3D[] = [];
      const draw = (pts: THREE.Vector3[]) => {
        const lines = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true }));
        lines.renderOrder = 16;
        this.dimRoot.add(lines);
        parts.push(lines);
      };
      const label = (text: string, at: THREE.Vector3, tip?: THREE.Vector3) => {
        const el = document.createElement("div");
        el.className = `dim-label${d.kind === "label" ? " note" : ""}${i === selected ? " sel" : ""}${i < 0 ? " preview" : ""}`;
        el.dataset.i = String(i);
        el.textContent = text;
        this.dimLabelBox!.appendChild(el);
        this.dimLabels.push({ el, at, parts, tip });
      };
      if (d.kind === "angle") {
        const g = angleDimLines(a, b, new THREE.Vector3(...d.c!), d.r ?? 1);
        if (g) {
          draw(g.pts);
          label(g.text, g.at);
        }
        continue;
      }
      if (d.kind === "label") {
        // A leader from the text to the point, a filled arrowhead there (a cone: an arrow from any side).
        if (len > 1e-9) {
          draw([a, b]);
          const geo = new THREE.ConeGeometry(0.35, 1, 20).translate(0, -0.5, 0); // (tip at the origin, along −Y)
          const head = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true }));
          head.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), u);
          head.position.copy(a);
          head.renderOrder = 16;
          this.dimRoot.add(head);
          parts.push(head);
          this.labelArrows.push({ mesh: head, at: a });
        }
        label(d.text || "Label", b, a);
        continue;
      }
      if (d.kind === "radius") {
        // Centre mark, a line out to the circle, an arrowhead on it pointing out; "R 10" halfway.
        const n = new THREE.Vector3(...(d.n ?? [0, 0, 1])), side = n.clone().cross(u).normalize();
        const arrow = Math.min(len * 0.25, Math.max(1, len * 0.08)), mark = arrow * 0.6;
        const pts = [a, b, a.clone().addScaledVector(u, -mark), a.clone().addScaledVector(u, mark), a.clone().addScaledVector(side, -mark), a.clone().addScaledVector(side, mark)];
        for (const w of [1, -1]) pts.push(b, b.clone().addScaledVector(u, -arrow).addScaledVector(side, w * arrow * 0.35));
        draw(pts);
        label(`R ${num(len)}`, a.clone().add(b).multiplyScalar(0.5));
        continue;
      }
      const off = o.length(), on = off > 1e-9 ? o.clone().divideScalar(off) : new THREE.Vector3();
      const a2 = a.clone().add(o), b2 = b.clone().add(o);
      const arrow = Math.min(len * 0.2, Math.max(1, len * 0.05)), over = Math.max(1, off * 0.1);
      const pts: THREE.Vector3[] = [a2, b2];
      if (off > 1e-9) {
        // Extension lines from just off the geometry to a little past the dimension line.
        const gap = Math.min(off * 0.15, 2);
        pts.push(a.clone().addScaledVector(on, gap), a2.clone().addScaledVector(on, over), b.clone().addScaledVector(on, gap), b2.clone().addScaledVector(on, over));
      }
      // Arrowheads at both ends, pointing outwards.
      const side = off > 1e-9 ? on : new THREE.Vector3(0, 0, 1).cross(u).lengthSq() > 1e-9 ? new THREE.Vector3(0, 0, 1).cross(u).normalize() : new THREE.Vector3(1, 0, 0);
      for (const [p, s] of [[a2, 1], [b2, -1]] as const) {
        for (const w of [1, -1]) pts.push(p, p.clone().addScaledVector(u, s * arrow).addScaledVector(side, w * arrow * 0.35));
      }
      draw(pts);
      label(d.text ?? num(len), a2.clone().add(b2).multiplyScalar(0.5));
    }
    // (new texts on their points — those behind a solid hidden — before the page is painted)
    this.placeDimLabels();
    this.requestRender();
  }

  /**
   * Type a label's text in place of its text on screen (all of it selected); `done` gets the new text (Enter, or
   * clicking away), or null (Esc). False if that label isn't shown.
   */
  editLabel(i: number, done: (text: string | null) => void): boolean {
    const el = this.dimLabelBox?.querySelector<HTMLElement>(`.dim-label.note[data-i="${i}"]`);
    if (!el) return false;
    const input = document.createElement("input");
    input.type = "text";
    input.className = `${el.className} editing`;
    input.dataset.i = el.dataset.i;
    input.value = el.textContent ?? "";
    // (as wide as its text, growing as it's typed — CSS field-sizing; a size in characters left long text a long tail)
    input.style.transform = el.style.transform;
    el.replaceWith(input);
    const entry = this.dimLabels.find((x) => x.el === el);
    if (entry) entry.el = input;
    let over = false;
    const finish = (text: string | null) => {
      if (over) return;
      over = true;
      done(text);
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") finish(input.value);
      else if (e.key === "Escape") finish(null);
    });
    input.addEventListener("blur", () => finish(input.value));
    setTimeout(() => (input.focus(), input.select()));
    return true;
  }

  /** Labels' arrowheads ~20 px long whatever the zoom (before every render). */
  private sizeLabelArrows(): void {
    for (const { mesh, at } of this.labelArrows) mesh.scale.setScalar(this.worldPerPixel(at) * 20);
  }

  /** Which dimension texts are behind a solid, for the view / scene in `key` (worked out at most every 60 ms while orbiting). */
  private dimBehind: { key: string; at: number; hidden: boolean[] } = { key: "", at: 0, hidden: [] };
  private dimBehindTimer = 0;

  /** Keep the dimension texts on their points (before every render: the camera may have moved); a text behind a solid hidden. */
  private placeDimLabels(): void {
    if (!this.dimLabels.length) return;
    const key = this.camera.matrixWorld.elements.join() + this.camera.projectionMatrix.elements.join() + this.stamp + "/" + this.xray;
    const c = this.dimBehind;
    if (key !== c.key || c.hidden.length !== this.dimLabels.length) {
      const now = performance.now();
      if (c.hidden.length === this.dimLabels.length && now - c.at < 60) {
        // (orbiting: the last answer for now, worked out again shortly)
        if (!this.dimBehindTimer) this.dimBehindTimer = window.setTimeout(() => ((this.dimBehindTimer = 0), this.requestRender()), 60);
      } else {
        const n = this.dimLabels.length, tips = this.dimLabels.map((x) => x.tip ?? x.at);
        const h = this.hiddenPoints([...this.dimLabels.map((x) => x.at), ...tips]);
        this.dimBehind = { key, at: now, hidden: h.slice(0, n).map((x, i) => x || h[n + i]) };
      }
    }
    const behind = this.dimBehind.hidden;
    const p = new THREE.Vector3();
    for (const [i, { el, at, parts }] of this.dimLabels.entries()) {
      p.copy(at).project(this.camera);
      // (the one being typed in stays)
      const hide = behind[i] && el.tagName !== "INPUT", off = p.z < -1 || p.z > 1 || hide;
      for (const o of parts) o.visible = !hide;
      el.style.display = off ? "none" : "";
      if (!off) el.style.transform = `translate(${((p.x + 1) / 2) * this.width}px, ${((1 - p.y) / 2) * this.height}px) translate(-50%, -50%)`;
    }
  }

  /** Guide not offered as a snap target (the one being moved), -1 = none. */
  snapSkipGuide = -1;
  /** Guides hidden via the Bodies panel eye button. */
  private hiddenGuides = new Set<number>();

  /** Show guide lines (dashed); `selected` is drawn highlighted, with a glow round it. */
  setGuides(list: readonly { a: V3; b: V3 }[], selected: number | ReadonlySet<number> = -1, hover = -1, hidden: ReadonlySet<number> = this.hiddenGuides): void {
    this.hiddenGuides = new Set(hidden);
    const isSel = (i: number) => (typeof selected === "number" ? i === selected : selected.has(i));
    for (const c of [...this.guideRoot.children]) {
      c.removeFromParent();
      c.traverse((o) => (o as THREE.Line).geometry?.dispose());
      if (c instanceof THREE.Line) (c.material as THREE.Material).dispose();
    }
    this.guides = list.map((g) => ({ a: new THREE.Vector3(...g.a), b: new THREE.Vector3(...g.b) }));
    this.guides.forEach((g, i) => {
      if (this.hiddenGuides.has(i)) return;
      // (dashes sized on screen each frame: see sizeGuideDashes)
      const mat = new THREE.LineDashedMaterial({ color: isSel(i) ? 0xffd166 : i === hover ? 0xffffff : 0xff6fb5, dashSize: 1.5, gapSize: 1, depthTest: false, transparent: true });
      const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([g.a, g.b]), mat);
      l.computeLineDistances();
      // (lit / selected over the rest: a copy of a guide in the same place, drawn later, would hide it)
      l.renderOrder = isSel(i) || i === hover ? 16 : 15;
      if (isSel(i)) {
        // Soft halos under the dashed line (no solid core, so it still reads as a guide).
        const glow = this.glowLine(g.a, g.b, 0xffd166, 2, 0.5);
        glow.renderOrder = 14;
        this.guideRoot.add(glow);
      }
      this.guideRoot.add(l);
    });
    this.requestRender();
  }

  /** Index of the guide line within a few pixels of the cursor, or -1. */
  guideAt(cx: number, cy: number): number {
    let best = -1, bd = 6;
    this.guides.forEach((g, i) => {
      if (this.hiddenGuides.has(i)) return;
      const seg = this.segmentToScreen(g.a, g.b);
      if (!seg) return;
      const [a, b] = seg;
      const dx = b.x - a.x, dy = b.y - a.y;
      const k = Math.max(0, Math.min(1, ((cx - a.x) * dx + (cy - a.y) * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(cx - a.x - k * dx, cy - a.y - k * dy);
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }

  /** Guide line i's ends (copies), or null. */
  guideLine(i: number): { a: THREE.Vector3; b: THREE.Vector3 } | null {
    const g = this.guides[i];
    return g ? { a: g.a.clone(), b: g.b.clone() } : null;
  }

  /** Grid step used to round points snapped onto the world axis lines. */
  axisSnapStep = 1;

  /** Auto snap (the default): tools snap to points / grid without a key, Ctrl places freely. Off: snap only while Ctrl is held. */
  get autoSnap(): boolean {
    return this.autoSnapOn;
  }
  set autoSnap(on: boolean) {
    this.autoSnapOn = on;
    this.showOriginMark();
  }
  private autoSnapOn = true;
  /** Ctrl held now (keys / pointer events say so; let go when the window loses focus). */
  private ctrlDown = false;
  /** A centre mark at the world origin (0, 0, 0), shown while snapping is on — Auto snap, or Ctrl held with it off. */
  private originMark: THREE.Points | null = null;

  private showOriginMark(): void {
    const on = this.ctrlDown !== this.autoSnapOn;
    if (on && !this.originMark) {
      const m = new THREE.PointsMaterial({ color: 0x1e88ff, size: 14, map: this.ringTexture(), sizeAttenuation: false, depthTest: false, transparent: true, alphaTest: 0.1 });
      this.originMark = new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]), m);
      this.originMark.renderOrder = 28;
      this.originMark.raycast = () => {};
      this.scene.add(this.originMark);
    }
    if (this.originMark && this.originMark.visible !== on) {
      this.originMark.visible = on;
      this.requestRender();
    }
  }

  private setCtrl(down: boolean): void {
    if (down === this.ctrlDown) return;
    this.ctrlDown = down;
    this.showOriginMark();
  }

  /** Should this pointer event snap? Auto snap flips what Ctrl does. */
  snapping(e: { ctrlKey: boolean } | null | undefined): boolean {
    return !!e?.ctrlKey !== this.autoSnap;
  }

  /** Hint text for snapping to `what` ("grid / points"), worded for the current Auto snap setting. */
  snapTip(what: string): string {
    return this.autoSnap ? `snaps to ${what}, Ctrl: free` : `hold Ctrl to snap to ${what}`;
  }

  /** Hint text for rounding to `what` ("grid steps"), worded for the current Auto snap setting. */
  stepTip(what: string): string {
    return this.autoSnap ? `${what}, Ctrl: free` : `Ctrl: ${what}`;
  }

  /** Nearest point on the world X / Y / Z axis lines under the cursor (rounded to axisSnapStep). */
  /** (`dir`: the axis / guide line's direction) */
  private axisSnap(px: number, py: number, cx: number, cy: number, hitDist?: number, axes = true): { point: THREE.Vector3; kind: SnapKind; d: number; dir: THREE.Vector3 } | null {
    const ray = this.ray(cx, cy);
    let best: { d: number; p: THREE.Vector3; dir: THREE.Vector3 } | null = null;
    const q = new THREE.Vector3();
    const lines: { o: THREE.Vector3; dir: THREE.Vector3; len: number }[] = [
      ...(axes ? [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)] : []).map((dir) => ({ o: new THREE.Vector3(), dir, len: Infinity })),
      ...this.guides.filter((_, i) => i !== this.snapSkipGuide && !this.hiddenGuides.has(i)).map((g) => ({ o: g.a, dir: g.b.clone().sub(g.a).normalize(), len: g.a.distanceTo(g.b) })),
    ];
    for (const { o, dir, len } of lines) {
      // Closest point on the axis / guide line to the cursor ray.
      const w0 = ray.origin.clone().sub(o);
      const b = ray.direction.dot(dir), d = ray.direction.dot(w0), e = dir.dot(w0);
      const den = 1 - b * b;
      if (den < 1e-6) continue; // looking straight down this axis
      let t = (e - b * d) / den;
      const step = this.axisSnapStep;
      if (step > 0) t = Math.round(t / step) * step;
      if (len !== Infinity) {
        if (t < -1e-9 || t > len + 1e-9) continue;
        if (len - t < step / 2) t = len; // land on the far end
      }
      const p = o.clone().addScaledVector(dir, t);
      if (hitDist !== undefined && this.behind(this.camera.position.distanceTo(p), hitDist)) continue;
      q.copy(p).project(this.camera);
      if (q.z < -1 || q.z > 1) continue;
      const dist = Math.hypot(((q.x + 1) / 2) * this.width - px, ((1 - q.y) / 2) * this.height - py);
      if (dist <= SNAP_LINE_PX && (!best || dist < best.d)) best = { d: dist, p, dir };
    }
    return best ? { point: best.p, kind: best.p.lengthSq() < 1e-12 ? "vertex" : "axis", d: best.d, dir: best.dir } : null;
  }

  /** The world axis line (0 = X, 1 = Y, 2 = Z) under the cursor, or -1 (e.g. to draw a guide parallel to it). */
  axisUnder(cx: number, cy: number): number {
    const r = this.canvas.getBoundingClientRect();
    const px = cx - r.left, py = cy - r.top;
    const ray = this.ray(cx, cy);
    const q = new THREE.Vector3();
    let best = { k: -1, d: SNAP_PX };
    for (let k = 0; k < 3; k++) {
      const dir = new THREE.Vector3().setComponent(k, 1);
      const b = ray.direction.dot(dir), d = ray.direction.dot(ray.origin), e = dir.dot(ray.origin);
      const den = 1 - b * b;
      if (den < 1e-6) continue; // looking straight down this axis
      q.copy(dir).multiplyScalar((e - b * d) / den).project(this.camera);
      if (q.z < -1 || q.z > 1) continue;
      const dist = Math.hypot(((q.x + 1) / 2) * this.width - px, ((1 - q.y) / 2) * this.height - py);
      if (dist < best.d) best = { k, d: dist };
    }
    return best.k;
  }

  /**
   * Pivot candidates of bodies: their snap points (not curved edges' midpoints) plus each body's bounding-box centre;
   * `inside`: a point inside the solid (its box centre, a sphere's centre), so never in sight. `box: false` — without the
   * box centre (only the points that snap).
   */
  pivotCandidates(ids: number[], box = true): { point: THREE.Vector3; kind: SnapKind; inside?: boolean }[] {
    const out: { point: THREE.Vector3; kind: SnapKind; inside?: boolean }[] = [];
    for (const id of ids) {
      const v = this.views.get(id);
      if (!v) continue;
      const s = this.snapsOf(v);
      for (let i = 0; i < s.kinds.length; i++) if (!s.curved[i]) out.push({ point: new THREE.Vector3().fromArray(s.pts, i * 3), kind: SNAP_KINDS[s.kinds[i]], inside: !!s.inner[i] });
      if (!box) continue;
      const bb = new THREE.Box3().setFromBufferAttribute(v.mesh.geometry.attributes.position as THREE.BufferAttribute);
      out.push({ point: bb.getCenter(new THREE.Vector3()), kind: "center", inside: true });
    }
    return out;
  }

  /**
   * The shown body under the cursor (client px), else the one whose box on screen is nearest within `pad` px —
   * leaving out `exclude` (the ones being moved): whose marks to show while dragging onto it.
   */
  bodyNear(cx: number, cy: number, exclude: Set<number>, pad = 24): number | null {
    const hit = this.raycastFaces(cx, cy, undefined, exclude, true);
    if (hit) return hit.view.body.id;
    const r = this.canvas.getBoundingClientRect(), px = cx - r.left, py = cy - r.top;
    let best: { id: number; d: number } | null = null;
    for (const v of this.views.values()) {
      if (!this.snappable(v) || exclude.has(v.body.id)) continue;
      const b = this.screenRect(v);
      if (!b || b === "behind") continue;
      const d = Math.hypot(Math.max(b[0] - px, 0, px - b[2]), Math.max(b[1] - py, 0, py - b[3]));
      if (d <= pad && (!best || d < best.d)) best = { id: v.body.id, d };
    }
    return best?.id ?? null;
  }

  /** showHoverMarks drew marks (cleared with them). */
  private hoverKey = "";
  /** The view hoverCache is for: each solid's marks, where they fall on the canvas, and which were tested hidden. */
  private hoverView = "";
  private hoverCache = new Map<number, { all: { point: THREE.Vector3; kind: SnapKind; inside?: boolean }[]; xy: Float32Array; seen: Int8Array }>();
  private hoverRaf = 0;

  /**
   * While a move is dragged with snapping on (`on`): the corners / edge midpoints / centres in sight of the solid under or
   * near the cursor (client px), within HOVER_PX of it. Only those near it are tested for being hidden (a ray through
   * every solid each: a 3800-mark library took 1 s for all), nearest first, a few ms a time — the rest on the next
   * frames; each remembered for that solid and view. Off, or over nothing: none.
   */
  showHoverMarks(cx: number, cy: number, exclude: Set<number>, on: boolean): void {
    cancelAnimationFrame(this.hoverRaf);
    const id = on ? this.bodyNear(cx, cy, exclude) : null;
    if (id === null) {
      if (this.hoverKey) this.showPivotDots(null);
      return;
    }
    const c = this.camera, view = c.matrixWorld.elements.concat(c.projectionMatrix.elements).map((n) => n.toFixed(5)).join();
    if (view !== this.hoverView) {
      this.hoverView = view;
      this.hoverCache.clear();
    }
    let h = this.hoverCache.get(id);
    if (!h) {
      const all = this.pivotCandidates([id], false), xy = new Float32Array(all.length * 2), q = new THREE.Vector3();
      all.forEach((p, i) => {
        q.copy(p.point).project(c);
        const ok = q.z >= -1 && q.z <= 1;
        xy[i * 2] = ok ? ((q.x + 1) / 2) * this.width : NaN;
        xy[i * 2 + 1] = ok ? ((1 - q.y) / 2) * this.height : NaN;
      });
      this.hoverCache.set(id, (h = { all, xy, seen: new Int8Array(all.length) })); // (seen: 0 not yet, 1 in sight, 2 hidden)
    }
    const r = this.canvas.getBoundingClientRect(), px = cx - r.left, py = cy - r.top;
    const near: { i: number; d: number }[] = [];
    for (let i = 0; i < h.all.length; i++) {
      const d = Math.hypot(h.xy[i * 2] - px, h.xy[i * 2 + 1] - py);
      if (d <= HOVER_PX) near.push({ i, d });
    }
    near.sort((x, y) => x.d - y.d);
    const t0 = performance.now();
    let more = false;
    for (const { i } of near) {
      if (h.seen[i]) continue;
      if (performance.now() - t0 > 6) {
        more = true;
        break;
      }
      h.seen[i] = h.all[i].inside || !this.hiddenFrom(h.all[i].point, exclude) ? 1 : 2;
    }
    this.showPivotDots(this.spreadOnScreen(near.filter((n) => h.seen[n.i] === 1).map((n) => h.all[n.i])));
    this.hoverKey = "on";
    if (more) this.hoverRaf = requestAnimationFrame(() => this.showHoverMarks(cx, cy, exclude, on));
  }

  /**
   * The bounding box marks of these bodies together: its 8 corners, its 12 edges' midpoints, the bottom and top centres
   * and its middle (inside) — Move from point's marks on a solid with too many of its own (a building's windows).
   */
  boxMarks(ids: number[]): { point: THREE.Vector3; kind: SnapKind; inside?: boolean }[] {
    const box = new THREE.Box3();
    for (const id of ids) {
      const v = this.views.get(id);
      if (v) box.union(new THREE.Box3().setFromBufferAttribute(v.mesh.geometry.attributes.position as THREE.BufferAttribute));
    }
    if (box.isEmpty()) return [];
    const { min: a, max: b } = box, mid = box.getCenter(new THREE.Vector3());
    const xs = [a.x, mid.x, b.x], ys = [a.y, mid.y, b.y], zs = [a.z, mid.z, b.z];
    const out: { point: THREE.Vector3; kind: SnapKind; inside?: boolean }[] = [];
    // (each of x / y / z at its low, middle or high: two "middle"s — a face's centre — only for the bottom and top)
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) {
      const mids = +(i === 1) + +(j === 1) + +(k === 1);
      if (mids === 3) out.push({ point: mid.clone(), kind: "center", inside: true });
      else if (mids === 2 && k !== 1) out.push({ point: new THREE.Vector3(xs[i], ys[j], zs[k]), kind: "center" });
      else if (mids < 2) out.push({ point: new THREE.Vector3(xs[i], ys[j], zs[k]), kind: mids ? "midpoint" : "vertex" });
    }
    return out;
  }

  /**
   * Keep only points not hidden behind any body (as seen from the camera), not counting the bodies in `skip` — nor
   * hidden ones or see-through ones (a picture under the model, seen from below, hid every mark); in X-ray none are hidden.
   */
  visiblePoints<T extends { point: THREE.Vector3 }>(pts: T[], skip?: Set<number>): T[] {
    if (this.xray) return pts;
    const meshes = [...this.views.values()].filter((v) => this.snappable(v) && this.opacityOf(v.body.id) >= 1 && !skip?.has(v.body.id)).map((v) => v.mesh);
    const eye = this.camera.position;
    const tol = Math.max(0.05, (eye.distanceTo(this.controls.target) * 2e-3) / this.depthScale);
    return pts.filter((p) => {
      const dir = p.point.clone().sub(eye);
      const dist = dir.length();
      this.raycaster.set(eye, dir.normalize());
      this.raycaster.far = dist - tol;
      const hit = this.raycaster.intersectObjects(meshes, false).length > 0;
      this.raycaster.far = Infinity;
      return !hit;
    });
  }

  /**
   * Which of `pts` are hidden behind a solid as drawn now — a transformed preview (showGhostTransformed) where it is,
   * not the body it stands for; points on a face are not hidden; in X-ray none are.
   */
  hiddenPoints(pts: THREE.Vector3[]): boolean[] {
    if (this.xray || !pts.length) return pts.map(() => false);
    const meshes: THREE.Object3D[] = [];
    for (const v of this.views.values()) if (v.group.visible) meshes.push(v.mesh);
    this.ghostRoot.updateMatrixWorld(true);
    // (its fat edge lines are meshes too — not solid)
    this.ghostRoot.traverse((o) => (o as THREE.Mesh).isMesh && !(o as LineSegments2).isLineSegments2 && o.visible && meshes.push(o));
    if (!meshes.length) return pts.map(() => false);
    const eye = this.camera.position;
    const tol = Math.max(0.05, (eye.distanceTo(this.controls.target) * 2e-3) / this.depthScale);
    const out = pts.map((p) => {
      const dir = p.clone().sub(eye), dist = dir.length();
      if (dist <= tol) return false;
      this.raycaster.set(eye, dir.divideScalar(dist));
      this.raycaster.far = dist - tol;
      return this.raycaster.intersectObjects(meshes, false).length > 0;
    });
    this.raycaster.far = Infinity;
    return out;
  }

  /** Marks at least `px` screen pixels apart: of marks closer than that only one is kept (corners, then centres, then midpoints, then points inside a solid). */
  spreadOnScreen<T extends { point: THREE.Vector3; kind: SnapKind; inside?: boolean }>(pts: T[], px = 14): T[] {
    const rank = (p: T) => (p.inside ? 3 : p.kind === "vertex" ? 0 : p.kind === "center" ? 1 : 2);
    const kept: { p: T; x: number; y: number }[] = [];
    for (const p of [...pts].sort((a, b) => rank(a) - rank(b))) {
      const s = this.toScreen(p.point);
      if (!kept.some((k) => Math.hypot(k.x - s.x, k.y - s.y) < px)) kept.push({ p, x: s.x, y: s.y });
    }
    return kept.map((k) => k.p);
  }

  /** Nearest of `pts` to the cursor within `maxPx` screen pixels. */
  nearestOnScreen<T extends { point: THREE.Vector3 }>(cx: number, cy: number, pts: T[], maxPx = 12): T | null {
    let best: T | null = null, bd = maxPx;
    for (const p of pts) {
      const s = this.toScreen(p.point);
      const d = Math.hypot(s.x - cx, s.y - cy);
      if (d <= bd) {
        bd = d;
        best = p;
      }
    }
    return best;
  }

  /** Show fixed-size marks at `pts` (drawn on top): centres as small rings, other points as squares; null hides them. */
  showPivotDots(pts: { point: THREE.Vector3; kind: SnapKind }[] | null): void {
    this.hoverKey = "";
    cancelAnimationFrame(this.hoverRaf);
    if (!pts) this.hoverView = ""; // (a drag ended: the solids may change — worked out again next time)
    for (const d of this.pivotDots) {
      this.scene.remove(d);
      d.geometry.dispose();
      (d.material as THREE.Material).dispose();
    }
    this.pivotDots = [];
    for (const centre of [false, true]) {
      const at = (pts ?? []).filter((p) => (p.kind === "center") === centre).map((p) => p.point);
      if (!at.length) continue;
      const m = centre
        ? new THREE.PointsMaterial({ color: 0x1e88ff, size: 10, map: this.ringTexture(), sizeAttenuation: false, depthTest: false, transparent: true, alphaTest: 0.1 })
        : new THREE.PointsMaterial({ color: 0x1e88ff, size: 9, sizeAttenuation: false, depthTest: false, transparent: true });
      const obj = new THREE.Points(new THREE.BufferGeometry().setFromPoints(at), m);
      obj.renderOrder = 29;
      this.scene.add(obj);
      this.pivotDots.push(obj);
    }
    this.requestRender();
  }
  private pivotDots: THREE.Points[] = [];

  /** A white ring (tinted by the material's colour): the look of a centre mark. */
  private ringTexture(): THREE.Texture {
    if (this.ringTex) return this.ringTex;
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d")!;
    g.strokeStyle = "#fff";
    g.lineWidth = 13;
    g.beginPath();
    g.arc(32, 32, 25, 0, Math.PI * 2);
    g.stroke();
    return (this.ringTex = new THREE.CanvasTexture(c));
  }
  private ringTex: THREE.Texture | null = null;

  /** A white filled circle (tinted by the material's colour): the look of the dots (see showDots). */
  private discTexture(): THREE.Texture {
    if (this.discTex) return this.discTex;
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d")!;
    g.fillStyle = "#fff";
    g.beginPath();
    g.arc(32, 32, 30, 0, Math.PI * 2);
    g.fill();
    return (this.discTex = new THREE.CanvasTexture(c));
  }
  private discTex: THREE.Texture | null = null;

  /**
   * Dots on the selection to click (a flat face's centre: G pulls it to a point; a solid's tips: F rounds them),
   * drawn on top as filled circles; brighter hovered / selected. An empty list hides them.
   */
  showDots(dots: { p: THREE.Vector3; look: "shown" | "hover" | "selected" }[]): void {
    for (const d of this.dots) {
      this.scene.remove(d);
      d.geometry.dispose();
      (d.material as THREE.Material).dispose();
    }
    this.dots = [];
    const looks = { shown: { color: 0xffffff, size: 10 }, hover: { color: 0x7fd0ff, size: 14 }, selected: { color: 0xffcc33, size: 14 } };
    for (const look of ["shown", "hover", "selected"] as const) {
      const pts = dots.filter((d) => d.look === look).map((d) => d.p);
      if (!pts.length) continue;
      const m = new THREE.PointsMaterial({ ...looks[look], map: this.discTexture(), sizeAttenuation: false, depthTest: false, transparent: true, alphaTest: 0.1 });
      const obj = new THREE.Points(new THREE.BufferGeometry().setFromPoints(pts), m);
      obj.renderOrder = 29;
      this.scene.add(obj);
      this.dots.push(obj);
    }
    this.requestRender();
  }
  private dots: THREE.Points[] = [];

  /** Show (or hide with null) the object-snap marker. */
  showSnapMarker(snap: { point: THREE.Vector3; kind: SnapKind } | null): void {
    if (!this.snapMarker) {
      const mk = (geo: LineSegmentsGeometry) => {
        const l = new LineSegments2(geo, this.mats.snapMarker);
        l.renderOrder = 30;
        return l;
      };
      const sq = [-1, -1, 0, 1, -1, 0, 1, -1, 0, 1, 1, 0, 1, 1, 0, -1, 1, 0, -1, 1, 0, -1, -1, 0];
      const tri = [-1, -0.8, 0, 1, -0.8, 0, 1, -0.8, 0, 0, 1, 0, 0, 1, 0, -1, -0.8, 0];
      const circ: number[] = [];
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2, b = ((i + 1) / 16) * Math.PI * 2;
        circ.push(Math.cos(a), Math.sin(a), 0, Math.cos(b), Math.sin(b), 0);
      }
      const geo = (arr: number[]) => new LineSegmentsGeometry().setPositions(arr);
      const cross = [-1, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0];
      const diamond = [0, -1, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, -1, 0, 0, -1, 0, 0, 0, -1, 0];
      // (tangent: a circle with a line along its top — where a line just touches a circle)
      const tan = [...circ.map((v, i) => (i % 3 === 1 ? v * 0.8 - 0.2 : v * 0.8)), -1, 0.6, 0, 1, 0.6, 0];
      this.snapMarker = { vertex: mk(geo(sq)), center: mk(geo(circ)), midpoint: mk(geo(tri)), axis: mk(geo(cross)), edge: mk(geo(diamond)), tangent: mk(geo(tan)) };
      for (const m of Object.values(this.snapMarker)) {
        m.visible = false;
        this.overlayScene.add(m);
      }
    }
    for (const [k, m] of Object.entries(this.snapMarker)) {
      m.visible = !!snap && snap.kind === k;
      if (m.visible && snap) {
        m.position.copy(snap.point);
        m.quaternion.copy(this.camera.quaternion); // face the camera
        m.scale.setScalar(this.worldPerPixel(snap.point) * 7);
      }
    }
    this.requestRender();
  }
  private snapMarker: Record<SnapKind, LineSegments2> | null = null;
  /** Drawn after everything else: the move gizmo (renderOrder Infinity) sits right under the
   *  cursor while dragging and would otherwise hide the snap marker. */
  private overlayScene = new THREE.Scene();

  private renderOverlay(): void {
    if (!this.overlayScene.children.some((o) => o.visible)) return;
    const auto = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.renderer.render(this.overlayScene, this.camera);
    this.renderer.autoClear = auto;
  }

  // ------------------------------------------------------------ highlighting

  setHighlight(selection: SelItem[], hover: SelItem | null): void {
    // Reset only what was painted last time.
    for (const id of this.hl.painted) this.paintBody(id, null, 0);
    this.hl.painted.clear();
    this.hl.sel = selection;
    this.hlHoverArg = hover;
    // Object mode: a hovered (unselected) body gets a glow round its outline, nothing on the body.
    // A path has no outline to glow: its lines are drawn in the selection / hover colour instead.
    const isPath = (it: SelItem) => it.kind === "body" && this.views.get(it.body)?.body.kind === "path";
    const bodyHover = hover?.kind === "body" && !isPath(hover) && !selection.some((s) => sameItem(s, hover)) ? hover.body : null;
    this.glowBody = bodyHover;
    this.glowSel = selection.filter((s) => s.kind === "body" && !isPath(s)).map((s) => s.body);
    this.hl.hover = bodyHover === null ? hover : null;
    this.paintHighlight();

    const edgePoints = (items: SelItem[], bodies = false) => {
      const out: number[] = [];
      for (const it of items) {
        if (this.hidden.has(it.body)) continue;
        if (it.kind !== "edge" && it.kind !== "face") {
          if (!bodies) continue;
          // Whole body: outline all of its edges.
          const v = this.views.get(it.body);
          if (v) for (let k = 0; k < v.edgePos.length; k++) out.push(v.edgePos[k]);
          continue;
        }
        if (it.kind !== "edge" || bodies) continue;
        const v = this.views.get(it.body);
        const i = v?.edgeIndex.get(it.id);
        if (!v || i === undefined) continue;
        const s = v.edgeStarts[i] * 3;
        const e = (v.edgeStarts[i] + v.edgeCounts[i]) * 3;
        for (let k = s; k < e; k++) out.push(v.edgePos[k]);
      }
      return out;
    };
    const isSelected = hover && selection.some((s) => sameItem(s, hover));
    this.setOverlayLines(this.selEdges, [...edgePoints(selection), ...edgePoints(selection.filter(isPath), true)]);
    this.setOverlayLines(this.hoverEdges, hover && !isSelected ? edgePoints([hover], isPath(hover)) : []);
    // Selected bodies: gold fill + a blue glow round the outline (renderGlow), no edge lines.
    this.setOverlayLines(this.selOutline, []);
    this.setOverlayLines(this.hoverOutline, hover && !isSelected && bodyHover === null ? edgePoints([hover], true) : []);
    this.requestRender();
  }

  private paintHighlight(): void {
    const h = this.hl;
    if (h.hover && h.hover.kind !== "edge") this.paintBody(h.hover.body, h.hover.kind === "face" ? h.hover.id : null, 1);
    for (const it of h.sel) if (it.kind !== "edge") this.paintBody(it.body, it.kind === "face" ? it.id : null, 2);
  }

  /** Colour a whole body (faceId null) or one face: 0 = base, 1 = hover, 2 = selected. */
  private paintBody(bodyId: number, faceId: number | null, level: 0 | 1 | 2): void {
    const v = this.views.get(bodyId);
    if (!v) return;
    if (level) this.hl.painted.add(bodyId);
    const fi = faceId === null ? -1 : v.faceIndex.get(faceId) ?? -2;
    if (fi === -2) return;
    // Standalone mesh (used while transforming): material groups.
    const groups = v.mesh.geometry.groups;
    if (fi < 0) groups.forEach((g, i) => (g.materialIndex = level || v.faceMat[i]));
    else groups[fi].materialIndex = level || v.faceMat[fi];
    // Batched mesh: vertex colours.
    if (!v.slot) return;
    const attr = v.slot.mesh.geometry.getAttribute("color") as THREE.BufferAttribute;
    const [a, b] = fi < 0 ? [0, v.vertexCount] : [v.faceV[fi * 2], v.faceV[fi * 2 + 1]];
    const arr = attr.array as Float32Array;
    if (level === 0) this.fillBaseColors(v, arr, fi < 0 ? null : fi);
    else {
      const c = new THREE.Color(level === 1 ? COLORS.hover : COLORS.selected);
      for (let k = (v.slot.vOffset + a) * 3; k < (v.slot.vOffset + b) * 3; k += 3) {
        arr[k] = c.r;
        arr[k + 1] = c.g;
        arr[k + 2] = c.b;
      }
    }
    attr.needsUpdate = true;
    const glow = v.slot.mesh.geometry.getAttribute("glow") as THREE.BufferAttribute | undefined;
    if (glow) {
      (glow.array as Float32Array).fill(level === 2 && fi >= 0 ? 1 : 0, v.slot.vOffset + a, v.slot.vOffset + b); // (a selected face; a whole solid keeps its shading)
      glow.needsUpdate = true;
    }
  }

  private setOverlayLines(lines: LineSegments2, pts: number[]): void {
    // (nothing: emptied, not just hidden — a ghost preview ending shows the selection lines again,
    // which would bring back old ones, e.g. an edge selected before the solid was moved)
    lines.geometry.dispose();
    const g = new LineSegmentsGeometry();
    if (pts.length >= 6) g.setPositions(pts);
    lines.geometry = g;
    lines.visible = pts.length >= 6;
  }

  // ------------------------------------------------------------ tool overlays & ghosts

  /** Glow line materials, one per colour and width (made once). */
  private glowMats = new Map<string, LineMaterial>();

  /**
   * A glowing line a–b (for setOverlay), e.g. the edge / axis under the cursor: wide faint halos under a thick core, on top of everything.
   * `layers` = 2 gives just the halos (e.g. round a dashed guide line); `scale` scales the line widths.
   */
  glowLine(a: THREE.Vector3, b: THREE.Vector3, color: number, layers = 3, scale = 1): THREE.Object3D {
    const group = new THREE.Group();
    ([[14, 0.18], [8, 0.35], [3.5, 1]] as const).slice(0, layers).forEach(([w, opacity], i) => {
      const width = w * scale;
      const key = `${color}:${width}`;
      let m = this.glowMats.get(key);
      if (!m) {
        m = new LineMaterial({ color, linewidth: width, transparent: true, opacity, depthTest: false, depthWrite: false });
        m.resolution.set(this.width, this.height);
        this.glowMats.set(key, m);
      }
      const g = new LineSegmentsGeometry();
      g.setPositions([a.x, a.y, a.z, b.x, b.y, b.z]);
      const line = new LineSegments2(g, m);
      line.renderOrder = i; // (halos first, the core over them)
      line.frustumCulled = false;
      group.add(line);
    });
    return group;
  }

  /** A thick line through `pts` (for setOverlay; `width` in px, on top of everything), e.g. a sketch's paths. */
  thickLine(pts: THREE.Vector3[], color: number, width: number, opacity = 1): THREE.Object3D {
    const key = `${color}:${width}:${opacity}`;
    let m = this.glowMats.get(key);
    if (!m) {
      m = new LineMaterial({ color, linewidth: width, transparent: true, opacity, depthTest: false, depthWrite: false });
      m.resolution.set(this.width, this.height);
      this.glowMats.set(key, m); // (kept the window's size with the glow lines')
    }
    const g = new LineSegmentsGeometry();
    g.setPositions(pts.slice(1).flatMap((b, i) => [pts[i].x, pts[i].y, pts[i].z, b.x, b.y, b.z]));
    const line = new LineSegments2(g, m);
    line.frustumCulled = false;
    return line;
  }

  /** Replace tool overlay objects (previous overlay geometries are disposed). */
  setOverlay(objects: THREE.Object3D[]): void {
    for (const child of [...this.overlayRoot.children]) {
      child.removeFromParent();
      child.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    }
    for (const o of objects) {
      // (e.g. a sketch's picture: below its lines; its move gizmo: `order` — above them and the selected fill)
      o.renderOrder = o.userData.order ?? (o.userData.under ? 19 : 20);
      this.overlayRoot.add(o);
    }
    this.requestRender();
  }

  /**
   * Preview operation results in place of the given bodies. Keys that are not
   * existing body ids (e.g. negative numbers) add a preview without hiding anything.
   */
  showGhost(shapes: Map<number, Shape | TriMesh>, hide: readonly number[] = [], hideSelection = false): void {
    this.clearGhost();
    this.selEdges.visible = !hideSelection;
    for (const id of hide) {
      const v = this.views.get(id);
      if (!v) continue;
      this.ghostHides.add(id);
      v.group.visible = false;
      this.markDirty(id);
    }
    let k = -1;
    this.ghostLooks.clear();
    for (const [id, shape] of shapes) {
      // (the body it stands in for: its look — a Push/Pull preview in the solid's colour, as the instant one is)
      const look = this.looks.get(id);
      if (look) this.ghostLooks.set(k, look);
      // (a path's shape too: drawn as a path, lines only)
      const view = this.buildView((isWire(shape) ? { id: k--, name: "", kind: "path", shape } : isMesh(shape) ? { id: k--, name: "", kind: "mesh", shape } : { id: k--, name: "", kind: kindOf(shape), shape }) as Body, true);
      this.ghostRoot.add(view.group);
      const orig = this.views.get(id);
      if (orig) {
        this.ghostHides.add(id);
        orig.group.visible = false;
        this.markDirty(id);
      }
    }
    this.requestRender();
  }

  /** Quick preview objects (e.g. Offset's ring while dragging) in place of the preview: cleared with it. */
  showGhostObjects(objects: THREE.Object3D[]): void {
    this.clearGhost();
    for (const o of objects) this.ghostRoot.add(o);
    this.requestRender();
  }

  /**
   * Preview bodies moved / stretched by `matrix` without re-tessellating: their display meshes
   * drawn through the matrix (instant even for heavy curved bodies; exact for affine maps).
   */
  showGhostTransformed(ids: number[], matrix: THREE.Matrix4): void {
    this.clearGhost();
    for (const id of ids) {
      const orig = this.views.get(id);
      if (!orig) continue;
      const g = orig.group.clone(); // shares geometry and materials with the body's view
      g.userData.sharedGeometry = true;
      g.matrixAutoUpdate = false;
      g.matrix.copy(matrix);
      g.visible = true;
      this.ghostRoot.add(g);
      this.ghostHides.add(id);
      orig.group.visible = false;
      this.markDirty(id);
    }
    // The selection outline / glow follows the preview (it outlines these bodies).
    this.glowXf = { ids: new Set(ids), matrix: matrix.clone() };
    for (const l of [this.selEdges, this.selOutline]) {
      l.matrixAutoUpdate = false;
      l.matrix.copy(matrix);
      l.matrixWorldNeedsUpdate = true;
    }
    this.requestRender();
  }

  /**
   * Preview copies of bodies on screen without building them: each `id`'s display mesh drawn through its own
   * `matrix` (an id may come several times — e.g. an array's copies); `replaces`: the body itself is shown there
   * instead (moved). `hide`: bodies hidden meanwhile. Instant: nothing is meshed.
   */
  showGhostPlaced(items: { id: number; matrix: THREE.Matrix4; replaces?: boolean }[], hide: readonly number[] = []): void {
    this.clearGhost();
    for (const id of hide) {
      const v = this.views.get(id);
      if (!v) continue;
      this.ghostHides.add(id);
      v.group.visible = false;
      this.markDirty(id);
    }
    for (const { id, matrix, replaces } of items) {
      const orig = this.views.get(id);
      if (!orig) continue;
      const g = orig.group.clone(); // shares geometry and materials with the body's view
      g.userData.sharedGeometry = true;
      g.matrixAutoUpdate = false;
      g.matrix.copy(matrix);
      g.visible = true;
      this.ghostRoot.add(g);
      if (replaces) {
        this.ghostHides.add(id);
        orig.group.visible = false;
        this.markDirty(id);
      }
    }
    this.requestRender();
  }

  /**
   * Instant push/pull drag preview: each body's display mesh with the given faces shifted (by
   * face id → offset) and the matching vertices of their neighbours shifted along, so side faces
   * stretch to follow. Approximate (no boolean): the exact preview follows once the drag pauses.
   * `extrude`: flat face objects shown pushed out by that offset (see addGhostPrism).
   */
  showGhostDeformed(moves: Map<number, Map<number, V3>>, extrude: Map<number, V3> = new Map()): void {
    this.clearGhost();
    const key = (a: ArrayLike<number>, i: number) => `${Math.round(a[i] * 1e3)},${Math.round(a[i + 1] * 1e3)},${Math.round(a[i + 2] * 1e3)}`;
    for (const [id, faces] of moves) {
      const v = this.views.get(id);
      if (!v) continue;
      const g0 = v.mesh.geometry;
      const P = g0.attributes.position.array as Float32Array;
      // Offset per vertex position (first moved face wins where two meet).
      const shift = new Map<string, V3>();
      const planes: { n: V3; c: number; tol: number; d: V3 }[] = [];
      for (const [faceId, d] of faces) {
        const gi = v.faceIndex.get(faceId);
        if (gi === undefined) continue;
        const k0 = v.faceV[gi * 2], k1 = v.faceV[gi * 2 + 1];
        for (let k = k0; k < k1; k++) {
          const kk = key(P, k * 3);
          if (!shift.has(kk)) shift.set(kk, d);
        }
        // A flat face moved along its normal: its plane, for the walls round it (below)
        const l = Math.hypot(...d);
        if (!l) continue;
        const n: V3 = [d[0] / l, d[1] / l, d[2] / l];
        let lo = Infinity, hi = -Infinity, span = 0;
        for (let k = k0; k < k1; k++) {
          const h = n[0] * P[k * 3] + n[1] * P[k * 3 + 1] + n[2] * P[k * 3 + 2];
          lo = Math.min(lo, h);
          hi = Math.max(hi, h);
          span = Math.max(span, Math.abs(P[k * 3]), Math.abs(P[k * 3 + 1]), Math.abs(P[k * 3 + 2]));
        }
        const tol = 1e-5 * Math.max(1, span);
        if (hi - lo < tol) planes.push({ n, c: (lo + hi) / 2, tol, d });
      }
      // Walls round a flat moved face (straight along its normal: pockets, a figure's sides) are stretched: each
      // point by its share of the wall's height, the far end staying — moving only the points on the face's plane
      // left a free-form wall's inner points behind, folded into spikes (dark streaks) as soon as the face passed them.
      const stretch = new Map<number, V3>(); // (point index → its move)
      const wallOf = (pts: ArrayLike<number>, k0: number, k1: number) => {
        let touches = false;
        for (let k = k0; k < k1 && !touches; k++) touches = shift.has(key(pts, k * 3));
        if (!touches) return null;
        const at = (k: number, pl: (typeof planes)[number]) => pl.n[0] * pts[k * 3] + pl.n[1] * pts[k * 3 + 1] + pl.n[2] * pts[k * 3 + 2];
        for (const pl of planes) {
          let lo = Infinity, hi = -Infinity;
          for (let k = k0; k < k1; k++) {
            const h = at(k, pl);
            lo = Math.min(lo, h);
            hi = Math.max(hi, h);
          }
          // on one side of the plane, reaching it
          const far = Math.abs(hi - pl.c) < pl.tol ? lo : Math.abs(lo - pl.c) < pl.tol ? hi : NaN;
          if (Number.isNaN(far)) continue;
          // Pulled away from the wall: only its points on the plane go with the face, the rest stay (stretched by its
          // depth, a wall's openings ran off what's under them — user 2026-12-20, a honeycomb top seen through, its
          // cells drawn twice, the front face pulled); pushed into it: the points it passes flattened onto it (a
          // free-form wall's inner points left behind folded into spikes)
          const L = Math.hypot(...pl.d), into = far > pl.c;
          return { pl, share: (k: number) => (into ? Math.max(0, (pl.c + L - at(k, pl)) / L) : Math.abs(at(k, pl) - pl.c) < pl.tol ? 1 : 0) };
        }
        return null;
      };
      if (planes.length) {
        for (let gi = 0; gi < v.faceV.length / 2; gi++) {
          const k0 = v.faceV[gi * 2], k1 = v.faceV[gi * 2 + 1];
          if (faces.has(v.faceIds[gi])) continue;
          const w = wallOf(P, k0, k1);
          if (w) for (let k = k0; k < k1; k++) if (!shift.has(key(P, k * 3))) { const t = w.share(k); stretch.set(k, [w.pl.d[0] * t, w.pl.d[1] * t, w.pl.d[2] * t]); }
        }
      }
      const moved = (src: ArrayLike<number>) => {
        const out = Float32Array.from(src);
        for (let i = 0; i < out.length; i += 3) {
          const d = shift.get(key(src, i));
          if (d) {
            out[i] += d[0];
            out[i + 1] += d[1];
            out[i + 2] += d[2];
          }
        }
        return out;
      };
      const geom = new THREE.BufferGeometry();
      const MP = moved(P);
      for (const [k, m] of stretch) for (let j = 0; j < 3; j++) MP[k * 3 + j] += m[j];
      geom.setAttribute("position", new THREE.BufferAttribute(MP, 3));
      geom.setAttribute("normal", new THREE.BufferAttribute(Float32Array.from(g0.attributes.normal.array as Float32Array), 3));
      geom.setIndex(new THREE.BufferAttribute(Uint32Array.from(g0.index!.array as Uint32Array), 1));
      for (const g of g0.groups) geom.addGroup(g.start, g.count, g.materialIndex); // per-face materials
      const group = new THREE.Group();
      group.add(new THREE.Mesh(geom, v.mesh.material));
      if (v.edges) {
        const eg = new LineSegmentsGeometry();
        const E = moved(v.edgePos);
        // (the walls' edges stretched the same way)
        if (planes.length) {
          for (let i = 0; i < v.edgeStarts.length; i++) {
            const k0 = v.edgeStarts[i], k1 = k0 + v.edgeCounts[i];
            const w = wallOf(v.edgePos, k0, k1);
            if (w) for (let k = k0; k < k1; k++) if (!shift.has(key(v.edgePos, k * 3))) for (let j = 0; j < 3; j++) E[k * 3 + j] += w.pl.d[j] * w.share(k);
          }
        }
        eg.setPositions(E);
        const lines = new LineSegments2(eg, this.mats.edge);
        lines.raycast = () => {};
        group.add(lines);
      }
      this.ghostRoot.add(group);
      this.ghostHides.add(id);
      v.group.visible = false;
      this.markDirty(id);
    }
    for (const [id, d] of extrude) this.addGhostPrism(id, d);
    this.requestRender();
  }

  /**
   * Instant rough Shell (while the exact one is worked out): the solid's display mesh without the open faces, a copy
   * moved in by `t` along the surface (each point along the mean of its faces' normals there — thinner at sharp
   * corners, crossing itself where the surface curves tighter than `t`), and walls joining the two round the opening.
   * False if the solid isn't on screen or nothing is left open.
   */
  showGhostShell(id: number, open: ReadonlySet<number>, t: number): boolean {
    const d = this.draftShell(id, open, t);
    if (!d) return false;
    const { v, kept, pos, nrm, tris, n } = d;
    const g0 = v.mesh.geometry;
    const P = g0.attributes.position.array as ArrayLike<number>, N = g0.attributes.normal.array as ArrayLike<number>;
    const T = g0.index!.array as ArrayLike<number>;
    // Outside as drawn (its own points and normals), inside turned over, walls round the opening (border: triangle
    // sides used once) flat
    const out: number[] = [], on: number[] = [], idx: number[] = [], sides = new Map<string, [number, number]>();
    const add = (x: number, y: number, z: number, nx: number, ny: number, nz: number) => (out.push(x, y, z), on.push(nx, ny, nz), out.length / 3 - 1);
    const own = new Map<number, number>();
    for (const g of kept)
      for (let k = g.start; k < g.start + g.count; k++) {
        let i = own.get(T[k]);
        if (i === undefined) own.set(T[k], (i = add(P[T[k] * 3], P[T[k] * 3 + 1], P[T[k] * 3 + 2], N[T[k] * 3], N[T[k] * 3 + 1], N[T[k] * 3 + 2])));
        idx.push(i);
      }
    const inner = out.length / 3;
    for (let i = 0; i < n; i++) {
      const l = Math.hypot(nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]) || 1;
      add(pos[(n + i) * 3], pos[(n + i) * 3 + 1], pos[(n + i) * 3 + 2], -nrm[i * 3] / l, -nrm[i * 3 + 1] / l, -nrm[i * 3 + 2] / l);
    }
    for (let k = 0; k + 2 < tris.length; k += 3) {
      const [a, b, c] = [tris[k], tris[k + 1], tris[k + 2]];
      idx.push(inner + a, inner + c, inner + b);
      for (const [p, q] of [[a, b], [b, c], [c, a]]) {
        const kk = p < q ? `${p},${q}` : `${q},${p}`;
        if (sides.has(kk)) sides.delete(kk);
        else sides.set(kk, [p, q]);
      }
    }
    const lines: number[] = [];
    const pt = (k: number) => new THREE.Vector3(pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]);
    for (const [a, b] of sides.values()) {
      // (the quad b, a, a', b' — facing out of the opening)
      const [A, B, A2, B2] = [pt(a), pt(b), pt(a + n), pt(b + n)];
      const f = new THREE.Vector3().subVectors(A, B).cross(new THREE.Vector3().subVectors(A2, B)).normalize();
      const q = [B, A, A2, B2].map((p) => add(p.x, p.y, p.z, f.x, f.y, f.z));
      idx.push(q[0], q[1], q[2], q[0], q[2], q[3]);
      lines.push(A.x, A.y, A.z, B.x, B.y, B.z, A2.x, A2.y, A2.z, B2.x, B2.y, B2.z);
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(out), 3));
    geom.setAttribute("normal", new THREE.BufferAttribute(Float32Array.from(on), 3));
    geom.setIndex(idx);
    this.clearGhost();
    const mat = Array.isArray(v.mesh.material) ? v.mesh.material[0] : v.mesh.material;
    const group = new THREE.Group();
    group.add(new THREE.Mesh(geom, mat));
    if (lines.length) {
      const eg = new LineSegmentsGeometry();
      eg.setPositions(lines);
      const l = new LineSegments2(eg, this.mats.edge);
      l.raycast = () => {};
      group.add(l);
    }
    this.ghostRoot.add(group);
    this.ghostHides.add(id);
    v.group.visible = false;
    this.markDirty(id);
    this.requestRender();
    return true;
  }
  /**
   * The draft shell's points (see showGhostShell): the outside's points welded (one per place) — `pos` holds them, then
   * their copies moved in by `t` (point i's at n + i) — `nrm` their mean normals, `tris` the kept faces' triangles.
   */
  private draftShell(id: number, open: ReadonlySet<number>, t: number) {
    const v = this.views.get(id);
    if (!v || !open.size) return null;
    const g0 = v.mesh.geometry;
    const P = g0.attributes.position.array as ArrayLike<number>, N = g0.attributes.normal.array as ArrayLike<number>;
    const T = g0.index!.array as ArrayLike<number>;
    const kept = g0.groups.filter((_, gi) => !open.has(v.faceIds[gi]));
    if (kept.length === g0.groups.length) return null;
    // One point per place (faces meeting at an edge each have their own copy): its normal the mean of theirs
    const key = (k: number) => `${Math.round(P[k * 3] * 1e4)},${Math.round(P[k * 3 + 1] * 1e4)},${Math.round(P[k * 3 + 2] * 1e4)}`;
    const place = new Map<string, number>(), pos: number[] = [], nrm: number[] = [];
    const placeOf = new Map<number, number>();
    const at = (k: number) => {
      let i = placeOf.get(k);
      if (i !== undefined) return i;
      const kk = key(k);
      i = place.get(kk);
      if (i === undefined) {
        place.set(kk, (i = pos.length / 3));
        pos.push(P[k * 3], P[k * 3 + 1], P[k * 3 + 2]);
        nrm.push(0, 0, 0);
      }
      placeOf.set(k, i);
      return i;
    };
    const tris: number[] = [];
    const seen = new Set<string>(); // (each face's normal counted once a point, however many of its corners meet there)
    for (const g of kept) {
      for (let k = g.start; k + 2 < g.start + g.count; k += 3) {
        const tri = [at(T[k]), at(T[k + 1]), at(T[k + 2])];
        tris.push(...tri);
        for (let j = 0; j < 3; j++) {
          const s = T[k + j], f = `${g.start}:${tri[j]}`;
          if (seen.has(f)) continue;
          seen.add(f);
          for (let c = 0; c < 3; c++) nrm[tri[j] * 3 + c] += N[s * 3 + c];
        }
      }
    }
    const n = pos.length / 3;
    // Points round the opening (on an open face too): its normal there — they move in its plane only, so the rim stays
    // flat in the opening (sloping walls moved straight in would pull it down out of the opening: a slanted rim)
    const rim = new Map<number, [number, number, number]>();
    // (a flat opening: its plane — nothing inside goes past it, where a wall bends out next to the rim)
    const planes: { o: number[]; m: number[] }[] = [];
    for (const [gi, g] of g0.groups.entries()) {
      if (!open.has(v.faceIds[gi])) continue;
      const k0 = T[g.start], m = [N[k0 * 3], N[k0 * 3 + 1], N[k0 * 3 + 2]];
      let flat = true;
      for (let k = g.start; k < g.start + g.count && flat; k++) flat = N[T[k] * 3] * m[0] + N[T[k] * 3 + 1] * m[1] + N[T[k] * 3 + 2] * m[2] > 0.9999;
      // (only when the whole solid is on the inside of it — an opening on a step: no)
      const o = [P[k0 * 3], P[k0 * 3 + 1], P[k0 * 3 + 2]];
      for (let i = 0; i < P.length && flat; i += 3) flat = (P[i] - o[0]) * m[0] + (P[i + 1] - o[1]) * m[1] + (P[i + 2] - o[2]) * m[2] < 1e-3;
      if (flat) planes.push({ o, m });
      for (let k = g.start; k < g.start + g.count; k++) {
        const i = place.get(key(T[k]));
        if (i === undefined) continue;
        const m = rim.get(i) ?? [0, 0, 0];
        for (let c = 0; c < 3; c++) m[c] += N[T[k] * 3 + c];
        rim.set(i, m);
      }
    }
    for (let i = 0; i < n; i++) {
      const l = Math.hypot(nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]) || 1;
      const d = [nrm[i * 3] / l, nrm[i * 3 + 1] / l, nrm[i * 3 + 2] / l], m = rim.get(i);
      let s = t;
      if (m) {
        // (the wall's normal less its part along the opening's: in the plane; that far, the wall t thick there)
        const ml = Math.hypot(...m) || 1, dm = (d[0] * m[0] + d[1] * m[1] + d[2] * m[2]) / ml;
        const u = [0, 1, 2].map((c) => d[c] - (dm * m[c]) / ml), ul = Math.hypot(...u);
        if (ul > 0.2) {
          for (let c = 0; c < 3; c++) d[c] = u[c] / ul;
          s = t / ul;
        }
      }
      const q = [0, 1, 2].map((c) => pos[i * 3 + c] - s * d[c]);
      for (const { o, m } of planes) {
        const out = (q[0] - o[0]) * m[0] + (q[1] - o[1]) * m[1] + (q[2] - o[2]) * m[2];
        if (out > 0) for (let c = 0; c < 3; c++) q[c] -= out * m[c];
      }
      pos.push(...q);
    }
    return { v, kept, pos, nrm, tris, n };
  }

  /**
   * The draft shell (see showGhostShell) as a closed triangle mesh — for when the exact shell fails: outside, inside
   * turned over, walls round the opening, on the welded points. Null if the solid isn't on screen or nothing is open.
   */
  shellMesh(id: number, open: ReadonlySet<number>, t: number): TriMesh | null {
    const d = this.draftShell(id, open, t);
    if (!d) return null;
    const { pos, tris, n } = d, out: number[] = [], sides = new Map<string, [number, number]>();
    const tri = (...k: number[]) => { for (const i of k) out.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]); };
    for (let k = 0; k + 2 < tris.length; k += 3) {
      const [a, b, c] = [tris[k], tris[k + 1], tris[k + 2]];
      tri(a, b, c);
      tri(n + a, n + c, n + b);
      for (const [p, q] of [[a, b], [b, c], [c, a]]) {
        const kk = p < q ? `${p},${q}` : `${q},${p}`;
        if (sides.has(kk)) sides.delete(kk);
        else sides.set(kk, [p, q]);
      }
    }
    // (an outside triangle goes a → b along the opening: its wall b → a, a', b')
    for (const [a, b] of sides.values()) {
      tri(b, a, n + a);
      tri(b, n + a, n + b);
    }
    return new TriMesh(Float32Array.from(out));
  }


  /**
   * Instant push/pull drag preview where the faces round the moved ones aren't walls (see pushPullMoves): the solids
   * as they are, each moved face's prism drawn from its own triangles — the face, a copy moved by its offset, walls
   * along its border between them. Pulled out (`cut` false): looks like the solid; pushed in: what goes, seen through it.
   * `extrude`: flat face objects shown pushed out by that offset (see addGhostPrism).
   */
  showGhostPrisms(moves: Map<number, Map<number, V3>>, cut: boolean, extrude: Map<number, V3> = new Map()): void {
    this.clearGhost();
    for (const [id, faces] of moves) {
      const v = this.views.get(id);
      if (!v) continue;
      const P = v.mesh.geometry.attributes.position.array as ArrayLike<number>;
      const T = v.mesh.geometry.index!.array as ArrayLike<number>;
      const groups = v.mesh.geometry.groups;
      const pos: number[] = [], idx: number[] = [], lines: number[] = [];
      for (const [faceId, d] of faces) {
        const gi = v.faceIndex.get(faceId);
        if (gi === undefined || !groups[gi]) continue;
        const { start, count } = groups[gi];
        // (the face's points, then the same moved)
        const local = new Map<number, number>();
        const at = (k: number) => {
          let i = local.get(k);
          if (i === undefined) {
            local.set(k, (i = pos.length / 3));
            pos.push(P[k * 3], P[k * 3 + 1], P[k * 3 + 2], P[k * 3] + d[0], P[k * 3 + 1] + d[1], P[k * 3 + 2] + d[2]);
          }
          return i;
        };
        // Its border: triangle sides used once (inside the face each is shared by two)
        const sides = new Map<string, [number, number]>();
        for (let t = start; t + 2 < start + count; t += 3) {
          const tri = [at(T[t]), at(T[t + 1]), at(T[t + 2])];
          idx.push(tri[0], tri[2], tri[1], tri[0] + 1, tri[1] + 1, tri[2] + 1); // (the start face turned over)
          for (let s = 0; s < 3; s++) {
            const a = tri[s], b = tri[(s + 1) % 3], key = a < b ? `${a},${b}` : `${b},${a}`;
            if (sides.has(key)) sides.delete(key);
            else sides.set(key, [a, b]);
          }
        }
        // (a quad per side, corners its own: flat shaded, not smoothed into the face)
        for (const [a, b] of sides.values()) {
          const q = pos.length / 3;
          for (const c of [a, b, b + 1, a + 1]) pos.push(pos[c * 3], pos[c * 3 + 1], pos[c * 3 + 2]);
          idx.push(q, q + 1, q + 2, q, q + 2, q + 3);
          lines.push(...pos.slice(a * 3, a * 3 + 3), ...pos.slice(b * 3, b * 3 + 3), ...pos.slice(a * 3 + 3, a * 3 + 6), ...pos.slice(b * 3 + 3, b * 3 + 6));
        }
      }
      if (!idx.length) continue;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(pos), 3));
      geom.setIndex(idx);
      geom.computeVertexNormals();
      const group = new THREE.Group();
      const mesh = new THREE.Mesh(geom, cut ? this.mats.previewCut : this.mats.faces[0]);
      mesh.raycast = () => {};
      group.add(mesh);
      if (lines.length) {
        const eg = new LineSegmentsGeometry();
        eg.setPositions(lines);
        const l = new LineSegments2(eg, this.mats.edge);
        l.raycast = () => {};
        group.add(l);
      }
      this.ghostRoot.add(group);
    }
    for (const [id, d] of extrude) this.addGhostPrism(id, d);
    this.requestRender();
  }

  /**
   * A flat face object's display mesh drawn as the solid Push/Pull would make (instant: no kernel): the face, a copy
   * moved by `d`, and walls along its outline between them.
   */
  private addGhostPrism(id: number, d: V3): void {
    const v = this.views.get(id);
    if (!v) return;
    const P = v.mesh.geometry.attributes.position.array as Float32Array;
    const I = v.mesh.geometry.index!.array as ArrayLike<number>;
    const E = v.edgePos, nv = P.length / 3, ne = E.length / 6;
    const pos = new Float32Array(P.length * 2 + ne * 12);
    pos.set(P, 0);
    for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) pos[P.length + i + k] = P[i + k] + d[k];
    const idx: number[] = [];
    for (let i = 0; i < I.length; i += 3) idx.push(I[i], I[i + 2], I[i + 1], I[i] + nv, I[i + 1] + nv, I[i + 2] + nv); // (the start face turned over)
    // Walls: a quad per outline segment (corners not shared: flat shaded; double-sided, so any winding will do)
    let o = P.length * 2;
    for (let s = 0; s < ne; s++) {
      const a = s * 6, b = a + 3, base = o / 3;
      for (const [src, up] of [[a, 0], [b, 0], [b, 1], [a, 1]] as const) for (let k = 0; k < 3; k++) pos[o++] = E[src + k] + (up ? d[k] : 0);
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geom.setIndex(idx);
    geom.computeVertexNormals();
    const mat = this.mats.faces[0]; // (looks like the solid it will be)
    const group = new THREE.Group();
    group.add(new THREE.Mesh(geom, mat));
    if (E.length >= 6) {
      const lines = new Float32Array(E.length * 2);
      lines.set(E, 0);
      for (let i = 0; i < E.length; i += 3) for (let k = 0; k < 3; k++) lines[E.length + i + k] = E[i + k] + d[k];
      const eg = new LineSegmentsGeometry();
      eg.setPositions(lines);
      const l = new LineSegments2(eg, this.mats.edge);
      l.raycast = () => {};
      group.add(l);
    }
    this.ghostRoot.add(group);
    this.ghostHides.add(id);
    v.group.visible = false;
    this.markDirty(id);
  }

  // ------------------------------------------------------------ Sand brush

  /** The mesh under the cursor (meshes alone — what else is in front doesn't count): its point and outward direction. */
  meshUnder(cx: number, cy: number): { body: number; point: V3; normal: V3 } | null {
    this.setRay(cx, cy);
    const objs: THREE.Object3D[] = [], bodyOf = new Map<THREE.Object3D, number>();
    for (const v of this.views.values()) {
      if (v.body.kind !== "mesh" || this.hidden.has(v.body.id)) continue;
      objs.push(v.mesh);
      bodyOf.set(v.mesh, v.body.id);
      // (during a stroke: its sanded triangles too — the body's there are blanked)
      if (this.quick?.id === v.body.id) {
        objs.push(this.quick.mesh);
        bodyOf.set(this.quick.mesh, v.body.id);
      }
    }
    const hit = this.raycaster.intersectObjects(objs, false).find((h) => h.face);
    if (!hit) return null;
    const n = hit.face!.normal.clone().transformDirection(hit.object.matrixWorld);
    return { body: bodyOf.get(hit.object)!, point: hit.point.toArray() as V3, normal: n.toArray() as V3 };
  }

  /** The Sand brush's circle on the surface (point, outward direction, radius), or none. */
  showBrush(at: { point: V3; normal: V3; r: number } | null): void {
    if (!at) {
      if (this.brush) this.brush.visible = false;
      return this.requestRender();
    }
    if (!this.brush) {
      const ring: number[] = [];
      for (let i = 0; i < 64; i++) {
        const a = (i / 64) * Math.PI * 2, b = ((i + 1) / 64) * Math.PI * 2;
        ring.push(Math.cos(a), Math.sin(a), 0, Math.cos(b), Math.sin(b), 0);
      }
      ring.push(-0.06, 0, 0, 0.06, 0, 0, 0, -0.06, 0, 0, 0.06, 0); // (a small cross in the middle)
      const mat = new LineMaterial({ color: 0xf59e0b, linewidth: 2, depthTest: false, transparent: true, opacity: 0.9 });
      mat.resolution.copy(this.mats.edge.resolution);
      this.brush = new LineSegments2(new LineSegmentsGeometry().setPositions(ring), mat);
      this.brush.renderOrder = 31;
      this.brush.matrixAutoUpdate = false;
      this.overlayScene.add(this.brush);
    }
    const n = new THREE.Vector3(...at.normal).normalize();
    const u = new THREE.Vector3(Math.abs(n.x) < 0.9 ? 1 : 0, Math.abs(n.x) < 0.9 ? 0 : 1, 0).cross(n).normalize(), v = n.clone().cross(u);
    this.brush.matrix.makeBasis(u.multiplyScalar(at.r), v.multiplyScalar(at.r), n).setPosition(...at.point);
    this.brush.matrixWorldNeedsUpdate = true;
    this.brush.visible = true;
    this.requestRender();
  }
  private brush: LineSegments2 | null = null;

  /**
   * A Sand stroke on mesh `id`: the body drawn on its own, so its triangles the brush takes can be blanked in place
   * (strokeRemove — a few numbers sent to the graphics card, not the whole mesh again), and the stroke's sanded
   * triangles drawn beside it (strokePatch — just those). strokeEnd: back to normal.
   */
  strokeBegin(id: number): void {
    const v = this.views.get(id);
    if (!v) return;
    this.strokeEnd();
    const mat = v.mesh.material, patch = new THREE.Mesh(new THREE.BufferGeometry(), Array.isArray(mat) ? mat[0] : mat);
    this.scene.add(patch);
    const n = v.soupOrder ? v.soupOrder.length : (v.mesh.geometry.index?.count ?? 0) / 3, slot = new Int32Array(n);
    if (v.soupOrder) v.soupOrder.forEach((t, k) => (slot[t] = k));
    else for (let t = 0; t < n; t++) slot[t] = t;
    this.quick = { id, mesh: patch, slot };
    this.solo.add(id);
    this.placeView(v);
    this.markDirty(id);
    this.requestRender();
  }

  /** The body's triangles (by their place in the mesh) taken by the brush: blanked. */
  strokeRemove(tris: number[]): void {
    const v = this.quick && this.views.get(this.quick.id), idx = v?.mesh.geometry.index;
    if (!v || !idx || !tris.length) return;
    const a = idx.array as Uint32Array;
    for (const t of tris) {
      const k = this.quick!.slot[t] * 3;
      a[k + 1] = a[k + 2] = a[k];
      idx.addUpdateRange(k, 3);
    }
    idx.needsUpdate = true;
    this.requestRender();
  }

  /** The stroke's sanded triangles (9 numbers each), drawn flat. */
  strokePatch(positions: ArrayLike<number>): void {
    if (!this.quick) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(positions), 3));
    geo.computeVertexNormals(); // (unindexed: each triangle's own — flat)
    this.quick.mesh.geometry.dispose();
    this.quick.mesh.geometry = geo;
    this.requestRender();
  }

  /** The stroke's mesh as drawn before it (blanked triangles left blank — they're dropped): see strokeTessellation. */
  strokeSource(): MeshTessellation | null {
    const v = this.quick && this.views.get(this.quick.id);
    if (!v) return null;
    const g = v.mesh.geometry, n = (g.index?.count ?? 0) / 3;
    const faceGroups = v.faceIds.map((faceId, i) => ({ start: v.faceStarts[i], count: (i + 1 < v.faceStarts.length ? v.faceStarts[i + 1] : n * 3) - v.faceStarts[i], faceId }));
    const soupOrder = v.soupOrder ?? Uint32Array.from({ length: n }, (_, i) => i);
    return {
      faces: { vertices: g.getAttribute("position").array as Float32Array, normals: g.getAttribute("normal").array as Float32Array, triangles: g.index!.array as Uint32Array, faceGroups, soupOrder },
      edges: { lines: v.edgePos, edgeGroups: v.edgeIds.map((edgeId, i) => ({ start: v.edgeStarts[i], count: v.edgeCounts[i], edgeId })) },
    };
  }

  strokeEnd(): void {
    if (!this.quick) return;
    const { id, mesh } = this.quick;
    this.quick = null;
    this.scene.remove(mesh);
    mesh.geometry.dispose();
    this.solo.delete(id);
    const v = this.views.get(id);
    if (v) {
      this.placeView(v);
      this.markDirty(id);
    }
    this.requestRender();
  }
  private quick: { id: number; mesh: THREE.Mesh; slot: Int32Array } | null = null;

  clearGhost(): void {
    this.glowXf = null;
    this.selEdges.visible = true;
    for (const l of [this.selEdges, this.selOutline]) {
      l.matrix.identity();
      l.matrixWorldNeedsUpdate = true;
    }
    for (const child of [...this.ghostRoot.children]) {
      child.removeFromParent();
      if (!child.userData.sharedGeometry) child.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    }
    this.ghostHides.clear();
    for (const [id, v] of this.views) {
      const vis = !this.hidden.has(id);
      if (v.group.visible !== vis) this.markDirty(id);
      v.group.visible = vis;
    }
    this.requestRender();
  }

  /** World-space size of one screen pixel at the given point. */
  worldPerPixel(point: THREE.Vector3): number {
    const d = this.camera.position.distanceTo(point);
    return (2 * d * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / this.height;
  }

  /**
   * A 3D segment on screen, cut at the camera's near plane first: a point behind the camera
   * projects to the wrong side of the screen, so a long guide running past the camera (e.g. one
   * from an axis) would be picked along a line that isn't where it's drawn. Null if all behind.
   */
  segmentToScreen(a: THREE.Vector3, b: THREE.Vector3): [{ x: number; y: number }, { x: number; y: number }] | null {
    this.camera.updateMatrixWorld();
    const va = a.clone().applyMatrix4(this.camera.matrixWorldInverse), vb = b.clone().applyMatrix4(this.camera.matrixWorldInverse);
    // View space looks down -z; keep the part in front of the near plane (orthographic: all of it).
    const near = (this.camera as THREE.PerspectiveCamera).isPerspectiveCamera ? -(this.camera as THREE.PerspectiveCamera).near * 1.01 : Infinity;
    if (va.z > near && vb.z > near) return null;
    if (va.z > near) va.lerp(vb, (va.z - near) / (va.z - vb.z));
    else if (vb.z > near) vb.lerp(va, (vb.z - near) / (vb.z - va.z));
    const toWorld = (v: THREE.Vector3) => v.applyMatrix4(this.camera.matrixWorld);
    return [this.toScreen(toWorld(va)), this.toScreen(toWorld(vb))];
  }

  toScreen(point: THREE.Vector3): { x: number; y: number } {
    const p = point.clone().project(this.camera);
    const r = this.canvas.getBoundingClientRect();
    return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
  }

  /** Is a 3D point inside the viewport (with `margin` px inset from the edges so the gizmo fits)? */
  inView(point: THREE.Vector3, margin = 48): boolean {
    this.camera.updateMatrixWorld();
    const p = point.clone().project(this.camera);
    if (p.z < -1 || p.z > 1) return false;
    const mx = this.width > 2 * margin ? (2 * margin) / this.width : 0.1;
    const my = this.height > 2 * margin ? (2 * margin) / this.height : 0.1;
    return Math.abs(p.x) <= 1 - mx && Math.abs(p.y) <= 1 - my;
  }

  /**
   * The part of segment `a`–`b` inside the viewport (cut at the near/far planes and inset by `margin`
   * px from the screen edges), or null if the segment misses the viewport altogether.
   */
  private clipSegmentToView(a: THREE.Vector3, b: THREE.Vector3, margin = 48): [THREE.Vector3, THREE.Vector3] | null {
    this.camera.updateMatrixWorld();
    const va = a.clone().applyMatrix4(this.camera.matrixWorldInverse);
    const vb = b.clone().applyMatrix4(this.camera.matrixWorldInverse);
    const near = (this.camera as THREE.PerspectiveCamera).isPerspectiveCamera ? -(this.camera as THREE.PerspectiveCamera).near * 1.01 : Infinity;
    if (va.z > near && vb.z > near) return null;
    if (va.z > near) va.lerp(vb, (va.z - near) / (va.z - vb.z));
    else if (vb.z > near) vb.lerp(va, (vb.z - near) / (vb.z - va.z));
    const wa = va.applyMatrix4(this.camera.matrixWorld);
    const wb = vb.applyMatrix4(this.camera.matrixWorld);
    const pa = wa.clone().project(this.camera), pb = wb.clone().project(this.camera);
    const mx = this.width > 2 * margin ? 1 - (2 * margin) / this.width : 0.9;
    const my = this.height > 2 * margin ? 1 - (2 * margin) / this.height : 0.9;
    let t0 = 0, t1 = 1;
    const clip = (p: number, q: number): boolean => {
      if (Math.abs(p) < 1e-12) return q >= 0;
      const r = q / p;
      if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
      return true;
    };
    const dx = pb.x - pa.x, dy = pb.y - pa.y;
    if (!clip(-dx, pa.x + mx) || !clip(dx, mx - pa.x) || !clip(-dy, pa.y + my) || !clip(dy, my - pa.y)) return null;
    const rayAt = (t: number): THREE.Vector3 => {
      const x = pa.x + dx * t, y = pa.y + dy * t;
      this.raycaster.setFromCamera(new THREE.Vector2(x, y), this.camera);
      const out = new THREE.Vector3();
      this.raycaster.ray.distanceSqToSegment(wa, wb, undefined, out);
      return out;
    };
    return [rayAt(t0), rayAt(t1)];
  }

  /**
   * A pivot for a guide line `a`–`b`: its midpoint when that's inside the viewport, otherwise the
   * middle of the part of the guide visible in the viewport (so a long / axis guide's gizmo isn't off-screen).
   */
  guidePivot(a: V3, b: V3): V3 {
    const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b);
    const mid = va.clone().add(vb).multiplyScalar(0.5);
    if (this.inView(mid)) return mid.toArray() as V3;
    const seg = this.clipSegmentToView(va, vb) ?? this.clipSegmentToView(va, vb, 0);
    if (!seg) return mid.toArray() as V3;
    return this.screenMidpointOnSegment(seg[0], seg[1]).toArray() as V3;
  }

  /** Point on segment `a`–`b` whose screen projection is the midpoint of `a` and `b` on screen. */
  private screenMidpointOnSegment(a: THREE.Vector3, b: THREE.Vector3): THREE.Vector3 {
    const pa = a.clone().project(this.camera), pb = b.clone().project(this.camera);
    this.raycaster.setFromCamera(new THREE.Vector2((pa.x + pb.x) / 2, (pa.y + pb.y) / 2), this.camera);
    const out = new THREE.Vector3();
    this.raycaster.ray.distanceSqToSegment(a, b, undefined, out);
    return out;
  }

  /**
   * When a long path / body has its bounding-box centre off-screen, pick a pivot on the part of its
   * edges visible in the viewport (closest to the screen centre), or null if no edge is on-screen.
   */
  private visibleEdgePivot(ids: number[]): THREE.Vector3 | null {
    const a = new THREE.Vector3(), b = new THREE.Vector3(), p = new THREE.Vector3();
    for (const margin of [48, 0]) {
      let best: { pt: THREE.Vector3; d2: number } | null = null;
      for (const id of ids) {
        const v = this.views.get(id);
        if (!v) continue;
        const E = v.edgePos;
        for (let k = 0; k + 5 < E.length; k += 6) {
          a.fromArray(E, k);
          b.fromArray(E, k + 3);
          const seg = this.clipSegmentToView(a, b, margin);
          if (!seg) continue;
          const m = this.screenMidpointOnSegment(seg[0], seg[1]);
          p.copy(m).project(this.camera);
          const d2 = p.x * p.x + p.y * p.y;
          if (!best || d2 < best.d2) best = { pt: m, d2 };
        }
      }
      if (best) return best.pt;
    }
    return null;
  }

  // ------------------------------------------------------------ camera

  /** Frame the bodies (or `ids`); `rightInset` px on the right are covered (e.g. by a panel), so centre in the rest. */
  fit(ids?: number[], rightInset = 0): void {
    const box = new THREE.Box3();
    for (const [id, v] of this.views) {
      if (!v.group.visible) continue;
      if (ids && ids.length && !ids.includes(id)) continue;
      box.expandByObject(v.mesh);
    }
    if (box.isEmpty() && !(ids && ids.length)) {
      // An empty model: the start view (its own place and angle, the Iso one)
      this.camera.fov = FOV;
      this.camera.updateProjectionMatrix();
      this.orthoDir = null;
      this.controls.target.set(...START_VIEW.target);
      this.camera.position.set(...START_VIEW.position);
      this.controls.update();
      return;
    }
    if (box.isEmpty()) box.set(new THREE.Vector3(-60, -60, 0), new THREE.Vector3(60, 60, 40));
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    const free = Math.max(1, this.width - rightInset);
    const dist = (Math.max(sphere.radius, 1) / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2))) * 1.15 * Math.max(1, this.height / free);
    this.controls.target.copy(sphere.center);
    this.camera.position.copy(sphere.center).addScaledVector(dir, dist);
    if (rightInset > 0) {
      // Pan so the centre lands in the middle of the uncovered part.
      this.camera.updateMatrixWorld();
      const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
      const shift = right.multiplyScalar((rightInset / 2) * this.worldPerPixel(sphere.center));
      this.controls.target.add(shift);
      this.camera.position.add(shift);
    }
    this.controls.update();
  }

  /** What an orbit turns about, asked as it starts (null: the view's centre, as OrbitControls does). */
  orbitPivot: (() => THREE.Vector3 | null) | null = null;
  /** The point this orbit turns about (null: none / not orbiting), and the camera's turn as last seen. */
  private orbitAbout: THREE.Vector3 | null = null;
  private orbitTurn = new THREE.Quaternion();

  /** The middle of these bodies' box together (as drawn), or null. */
  boundsCenter(ids: number[]): THREE.Vector3 | null {
    const box = new THREE.Box3();
    for (const id of ids) {
      const v = this.views.get(id);
      if (v?.group.visible) box.union(new THREE.Box3().setFromObject(v.mesh));
    }
    return box.isEmpty() ? null : box.getCenter(new THREE.Vector3());
  }

  /** The view's mouse gestures: what drags orbit / pan / zoom (see the pointerdown handler). */
  nav: NavGestures = { orbit: [...DEFAULT_KEYS["nav.orbit"]], pan: [...DEFAULT_KEYS["nav.pan"]], zoom: [...DEFAULT_KEYS["nav.zoom"]] };

  /** Semi-transparent (x-ray) solids: hidden faces and edges show through. */
  xray = false;
  /** Settings: how solid the solids look (1 = opaque) — normally, and in x-ray. */
  solidOpacity = 1;
  xrayOpacity = 0.8;
  setXray(on: boolean): void {
    this.xray = on;
    this.applyOpacity();
  }
  /** While sketching: the model's bodies and edges faded right back (only the sketch can be worked on there). */
  dimmed = false;
  setDimmed(on: boolean): void {
    this.dimmed = on;
    this.applyOpacity();
  }
  setOpacity(solid: number, xray: number): void {
    this.solidOpacity = solid;
    this.xrayOpacity = xray;
    this.applyOpacity();
  }
  private applyOpacity(): void {
    const k = this.dimmed ? DIM : 1, opacity = (this.xray ? this.xrayOpacity : this.solidOpacity) * k;
    for (const m of [this.batchMats.solid, ...this.mats.faces]) {
      m.transparent = this.xray || opacity < 1;
      m.opacity = opacity;
      m.depthWrite = !this.xray; // out of x-ray, hidden faces stay hidden however see-through the solids are
      m.needsUpdate = true;
    }
    // (flat face objects and the edges: faded with them while sketching)
    for (const m of [this.batchMats.region, this.mats.regionFaces[0]]) {
      m.opacity = REGION_OPACITY * k;
      m.needsUpdate = true;
    }
    for (const m of [this.mats.edge, this.mats.regionEdge, this.mats.pathEdge]) {
      m.transparent = k < 1;
      m.opacity = k;
      m.needsUpdate = true;
    }
    for (const m of this.lookMats.values()) this.applyLookOpacity(m);
    this.requestRender();
  }

  /** Top / Front / Right look nearly orthographic (see ORTHO_FOV) until an orbit; Iso is perspective. */
  /**
   * The camera has just turned about the target from facing `before`: shifted (camera and target together) as if it
   * had turned about `about` instead — that point stays where it was on screen. (P − T) − R(P − T), R the turn.
   */
  private turnedAbout(about: THREE.Vector3, before: THREE.Quaternion): void {
    const R = this.camera.quaternion.clone().multiply(before.clone().invert());
    const pt = about.clone().sub(this.controls.target), shift = pt.clone().sub(pt.clone().applyQuaternion(R));
    this.camera.position.add(shift);
    this.controls.target.add(shift);
    this.camera.updateMatrixWorld();
  }

  /**
   * The view's centre moved along the line of sight to the depth of `p` — the picture doesn't change. A change between
   * perspective (Iso) and the nearly flat Top / Front / Right keeps the size at the centre's depth: at `p`'s then, not
   * at a centre left near the camera (zoomed in to the cursor, orbited about the selection) — that zoomed far in.
   */
  private targetToDepthOf(p: THREE.Vector3): void {
    const dir = this.camera.getWorldDirection(new THREE.Vector3()), depth = p.clone().sub(this.camera.position).dot(dir);
    if (!(depth > 1e-6)) return;
    this.controls.target.copy(this.camera.position).addScaledVector(dir, depth);
    this.controls.update();
  }

  /** `about`: turn to it about this point (the selection's middle: it keeps its place on screen and its size), else about the view's centre. */
  setView(name: "top" | "front" | "right" | "iso", about: THREE.Vector3 | null = null): void {
    if (about) this.targetToDepthOf(about);
    const before = this.camera.quaternion.clone(), was = about?.clone().project(this.camera);
    const dirs: Record<string, V3> = { top: [0, -1e-4, 1], front: [0, -1, 0], right: [1, 0, 0], iso: ISO_DIR };
    const dist = this.camera.position.distanceTo(this.controls.target) / this.depthScale;
    const dir = new THREE.Vector3(...dirs[name]).normalize();
    this.camera.fov = name === "iso" ? FOV : ORTHO_FOV;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.controls.target).addScaledVector(dir, dist * this.depthScale);
    this.orthoDir = name === "iso" ? null : dir.negate();
    this.controls.update();
    if (about) this.afterTurn(about, before, was);
  }

  /**
   * Pictures of the model from these views, each fitted (to `ids` if given) — for an AI agent to see its work (agent.ts):
   * PNG data URLs of the canvas as drawn; the view put back after. `extra`: an object drawn in that one view only.
   */
  snapshots(shots: { dir: V3; ortho: boolean; extra?: THREE.Object3D; box?: boolean }[], ids?: number[]): { url: string; box?: [number, number, number, number] }[] {
    const pos = this.camera.position.clone(), target = this.controls.target.clone(), fov = this.camera.fov, ortho = this.orthoDir?.clone() ?? null;
    const out: { url: string; box?: [number, number, number, number] }[] = [];
    try {
      for (const s of shots) {
        // (from `dir` — towards the camera; nearly orthographic for the straight-on views, perspective else)
        const dir = new THREE.Vector3(...s.dir).normalize();
        this.camera.fov = s.ortho ? ORTHO_FOV : FOV;
        this.camera.updateProjectionMatrix();
        this.camera.position.copy(this.controls.target).add(dir);
        this.orthoDir = s.ortho ? dir.clone().negate() : null;
        this.controls.update();
        this.fit(ids);
        this.updateClipPlanes();
        // (an extra object — a reference picture over the model — in its own view only)
        if (s.extra) this.scene.add(s.extra);
        try {
          this.render();
        } finally {
          if (s.extra) this.scene.remove(s.extra);
        }
        out.push({ url: this.canvas.toDataURL("image/png"), ...(s.box ? { box: this.screenBox(ids) } : {}) });
      }
    } finally {
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
      this.orthoDir = ortho;
      this.controls.update();
      this.updateClipPlanes();
      this.requestRender();
    }
    return out;
  }

  /** The shown bodies' (or `ids`') extent on the canvas as now seen, [x0, y0, x1, y1] px (y down) — their mesh points projected. */
  private screenBox(ids?: number[]): [number, number, number, number] {
    this.camera.updateMatrixWorld();
    const p = new THREE.Vector3(), b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [id, v] of this.views) {
      if (!v.group.visible || (ids && ids.length && !ids.includes(id))) continue;
      v.mesh.updateMatrixWorld();
      const pos = v.mesh.geometry.getAttribute("position");
      for (let i = 0; i < pos.count; i++) {
        p.fromBufferAttribute(pos, i).applyMatrix4(v.mesh.matrixWorld).project(this.camera);
        const x = ((p.x + 1) / 2) * this.canvas.width, y = ((1 - p.y) / 2) * this.canvas.height;
        b[0] = Math.min(b[0], x), b[1] = Math.min(b[1], y), b[2] = Math.max(b[2], x), b[3] = Math.max(b[3], y);
      }
    }
    return b as [number, number, number, number];
  }

  /** Look from the opposite side (top ↔ bottom, front ↔ back, right ↔ left...); `about`: as setView's. */
  flipView(about: THREE.Vector3 | null = null): void {
    if (about) this.targetToDepthOf(about);
    const before = this.camera.quaternion.clone();
    const off = this.camera.position.clone().sub(this.controls.target);
    this.camera.position.copy(this.controls.target).sub(off);
    if (this.orthoDir) this.orthoDir.negate();
    this.controls.update();
    if (about) this.afterTurn(about, before);
  }

  /**
   * A view key's turn, moved to be about `about` (the view redrawn). `was`: where it was on screen (-1…1) — after a
   * change between perspective (Iso) and the nearly flat Top / Front / Right it would be off a little: slid back there.
   */
  private afterTurn(about: THREE.Vector3, before: THREE.Quaternion, was?: THREE.Vector3): void {
    this.turnedAbout(about, before);
    if (was) {
      const now = about.clone().project(this.camera), depth = about.clone().applyMatrix4(this.camera.matrixWorldInverse).z;
      const h = -depth * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)), w = h * this.camera.aspect;
      const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
      const shift = right.multiplyScalar((now.x - was.x) * w).add(up.multiplyScalar((now.y - was.y) * h));
      this.camera.position.add(shift);
      this.controls.target.add(shift);
      this.camera.updateMatrixWorld();
    }
    this.controls.update();
    this.updateClipPlanes();
    this.stamp++;
    this.requestRender();
  }

  /** The view direction of a Top / Front / Right view while it's nearly orthographic (null: perspective). */
  private orthoDir: THREE.Vector3 | null = null;

  /** The way the camera looks in a Top / Front / Right view (or one flipped: bottom / back / left) — null once turned. */
  get axisView(): THREE.Vector3 | null {
    return this.orthoDir?.clone() ?? null;
  }

  /** How much further back the camera is than in perspective, for the same picture (1: perspective). */
  get depthScale(): number {
    return Math.tan(THREE.MathUtils.degToRad(FOV / 2)) / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
  }

  /** Change the field of view, moving the camera so the picture stays the same size at the target. */
  private setFov(fov: number): void {
    if (fov === FOV) this.orthoDir = null;
    if (this.camera.fov === fov) return;
    const off = this.camera.position.clone().sub(this.controls.target);
    const k = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) / Math.tan(THREE.MathUtils.degToRad(fov / 2));
    this.camera.position.copy(this.controls.target).addScaledVector(off, k);
    this.camera.fov = fov;
    this.camera.updateProjectionMatrix();
    this.updateClipPlanes();
  }

  /** A point `depth` from the eye is behind a face hit `faceDist` away (with some slack, the same on screen in every view). */
  private behind(depth: number, faceDist: number): boolean {
    return depth > faceDist + (faceDist * 0.01) / this.depthScale + 0.05;
  }

  // ------------------------------------------------------------ transform gizmo

  get gizmoHot(): boolean {
    return (this.tc.object !== undefined && this.tc.axis !== null) || this.turnGizmos.some((t) => t.tc.axis !== null);
  }

  /** Rotate-only gizmos besides the move / rotate one (Scrape: one on the blade, one on the route) — see setTurnGizmos. */
  private turnGizmos: { tc: TransformControls; obj: THREE.Object3D }[] = [];

  /**
   * Rotate-only gizmos, each at its point: `onTurn` while one is dragged, with its whole turn so far (axis, degrees — from
   * when it was put up); 5° steps while snapping (Ctrl: the other way, as the rotate gizmo); `onDrag` when a drag starts /
   * ends. [] takes them away.
   */
  setTurnGizmos(list: { at: V3; onTurn: (axis: V3, deg: number) => void; onDrag?: (dragging: boolean) => void }[]): void {
    for (const t of this.turnGizmos) {
      t.tc.detach();
      this.scene.remove(t.tc.getHelper(), t.obj);
      t.tc.dispose();
    }
    this.turnGizmos = list.map(({ at, onTurn, onDrag }) => {
      const obj = new THREE.Object3D();
      obj.position.set(...at);
      this.scene.add(obj);
      const tc = new TransformControls(this.camera, this.canvas);
      tc.setMode("rotate");
      tc.setSpace("world");
      tc.setSize(0.5);
      tc.setRotationSnap(this.autoSnap ? THREE.MathUtils.degToRad(5) : null);
      tc.addEventListener("change", () => this.requestRender());
      tc.addEventListener("dragging-changed", (e) => {
        const dragging = (e as unknown as { value: boolean }).value;
        this.controls.enabled = !dragging;
        onDrag?.(dragging);
      });
      tc.addEventListener("objectChange", () => {
        const q = obj.quaternion, a = 2 * Math.acos(Math.min(1, Math.max(-1, q.w))), sn = Math.sin(a / 2);
        onTurn(sn > 1e-9 ? [q.x / sn, q.y / sn, q.z / sn] : [0, 0, 1], sn > 1e-9 ? THREE.MathUtils.radToDeg(a) : 0);
      });
      tc.attach(obj);
      this.scene.add(tc.getHelper());
      return { tc, obj };
    });
    this.requestRender();
  }

  get transforming(): boolean {
    return this.tc.object !== undefined;
  }

  /**
   * A body's box from its drawn triangles — instant, unlike the exact `boundingBox` (tens of ms on
   * a curved solid, every time); null if it isn't drawn (yet) or has no surface (a path).
   */
  drawnBox(id: number): THREE.Box3 | null {
    const v = this.views.get(id);
    if (!v) return null;
    const box = new THREE.Box3().setFromObject(v.mesh);
    return box.isEmpty() ? null : box;
  }

  /**
   * Attach the move/rotate gizmo to `ids` (or, with no ids, just to `pivotAt`).
   * `onChange` reports the live offset while a move is dragged.
   */
  startTransform(
    mode: "translate" | "rotate",
    ids: number[],
    snapStep: number,
    onEnd: (r: TransformResult) => void,
    pivotAt?: V3,
    onChange?: (d: V3) => void,
    frame?: GizmoFrame,
  ): void {
    const box = new THREE.Box3();
    for (const id of ids) {
      const v = this.views.get(id);
      if (!v) continue;
      // (the exact box, not the display mesh's: a cylinder lying along X is drawn as a polygon round its axis, its mesh's
      // box a little lopsided — the gizmo 0.0045 mm off the axis, snapped onto a sphere's centre it stayed that far off
      // and the union then lost the sphere; a mesh body: its triangles' box; a path has no surface: its own bounds)
      const one = new THREE.Box3();
      // (a native body: its box from the doc kernel — full facts', or asked for before by main.ts startTransform; not
      // there yet — never so from main.ts — its triangles', rather than its replicad shape made)
      const nbox = v.body.kind !== "mesh" && isNShape(v.body.shape) ? knownBox(v.body.shape) : null;
      if (v.body.kind === "mesh" || (isNShape(v.body.shape) && !nbox)) one.setFromObject(v.mesh);
      else {
        const [lo, hi] = nbox ?? this.exactOf(v.body, true)!.boundingBox.bounds;
        one.set(new THREE.Vector3(...lo), new THREE.Vector3(...hi));
      }
      box.union(one);
    }
    if (box.isEmpty() && !pivotAt) return;
    const c = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
    // (the pivot at the true centre, grid or not: grid snapping moves in whole steps from there — see gridSteps)
    if (pivotAt) c.set(...pivotAt);
    else if (!this.inView(c)) {
      const vis = this.visibleEdgePivot(ids);
      if (vis) c.copy(vis);
    }
    this.pivot.position.copy(c);
    // A turned frame (moves only): the gizmo's arrows along its axes, snapping in steps along them.
    const turned = mode === "translate" && frame ? frame : null;
    this.xfFrame = turned ? new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(...turned.x), new THREE.Vector3(...turned.y), new THREE.Vector3(...turned.z))) : null;
    this.pivot.quaternion.copy(this.xfFrame ?? new THREE.Quaternion());
    this.tc.setSpace(this.xfFrame ? "local" : "world");
    this.pivot.updateMatrixWorld();
    // The line it slides along: dashed, through the circle's centre, seen through the solids.
    const x = turned ? new THREE.Vector3(...turned.x) : null;
    this.showXfAxis(turned && x ? c.clone().addScaledVector(x, turned.toAxis ?? 0) : null, turned ? new THREE.Vector3(...turned.z) : undefined,
      Math.max(30, 1.5 * (box.isEmpty() ? 0 : box.getSize(new THREE.Vector3()).length())));
    this.xfStart.copy(c);
    this.xfIds = ids;
    this.setXfSet(ids);
    this.xfMode = mode;
    this.xfEnd = onEnd;
    this.xfChange = onChange ?? null;
    this.tc.setMode(mode);
    this.xfSnapStep = snapStep;
    this.updateXfSnap(false);
    this.tc.attach(this.pivot);
    this.requestRender();
  }

  stopTransform(): void {
    this.tc.detach();
    this.xfFrame = null;
    this.showXfAxis(null);
    this.tc.setSpace("world");
    this.resetBodyMatrices();
    this.xfIds = [];
    this.setXfSet([]);
    this.xfEnd = null;
    this.xfChange = null;
    this.requestRender();
  }

  private setXfSet(ids: number[]): void {
    const changed = new Set([...this.xfSet, ...ids]);
    this.xfSet = new Set(ids);
    for (const id of changed) {
      const v = this.views.get(id);
      if (!v) continue;
      this.placeView(v);
      this.markDirty(id);
    }
  }

  /** Bodies drawn moved by the gizmo / a base-point move (`m` the move; null: back in place), e.g. for their dimensions. */
  onBodiesMoved: ((ids: number[], m: THREE.Matrix4 | null) => void) | null = null;

  private resetBodyMatrices(): void {
    this.onBodiesMoved?.([], null);
    for (const v of this.views.values()) {
      v.group.matrixAutoUpdate = true;
      v.group.position.set(0, 0, 0);
      v.group.quaternion.identity();
      v.group.updateMatrix();
    }
  }

  private xfPointer: { x: number; y: number; ctrl: boolean } | null = null;
  /** A turned move's axis line (see startTransform). */
  private xfAxis: THREE.Line | null = null;

  private showXfAxis(at: THREE.Vector3 | null, dir?: THREE.Vector3, half = 0): void {
    if (this.xfAxis) {
      this.xfAxis.removeFromParent();
      this.xfAxis.geometry.dispose();
      (this.xfAxis.material as THREE.Material).dispose();
      this.xfAxis = null;
    }
    if (at && dir) {
      const g = new THREE.BufferGeometry().setFromPoints([at.clone().addScaledVector(dir, -half), at.clone().addScaledVector(dir, half)]);
      const m = new THREE.LineDashedMaterial({ color: 0x3e8bff, dashSize: half / 25, gapSize: half / 50, depthTest: false, transparent: true, opacity: 0.9 });
      this.xfAxis = new THREE.Line(g, m);
      this.xfAxis.computeLineDistances();
      this.xfAxis.renderOrder = 25;
      this.xfAxis.raycast = () => {};
      this.scene.add(this.xfAxis);
    }
    this.requestRender();
  }
  /** The move gizmo's turned axes (see startTransform), or null: world X / Y / Z. */
  private xfFrame: THREE.Quaternion | null = null;

  /** An offset in the gizmo's turned axes (or world ones) — e.g. for a readout. */
  toGizmoAxes(d: V3): V3 {
    const v = new THREE.Vector3(...d);
    if (this.xfFrame) v.applyQuaternion(this.xfFrame.clone().invert());
    return [v.x, v.y, v.z];
  }
  private xfSnapStep = 0;

  /** Gizmo snapping (grid / 5° / object points) is active only while Ctrl is held. */
  private updateXfSnap(ctrl: boolean): void {
    const on = ctrl !== this.autoSnap && this.xfSnapStep > 0;
    this.tc.setTranslationSnap(on ? this.xfSnapStep : null);
    this.tc.setRotationSnap(on ? THREE.MathUtils.degToRad(5) : null);
  }

  /** A rotate drag with Shift held turns 1/10 as fast (a little turn); pressed / let go mid-drag it carries on from where it is. */
  private xfFine = { on: false, base: 0, ref: 0, last: 0, lastRaw: 0, q0: new THREE.Quaternion() };
  private setFineTurn(on: boolean): void {
    const f = this.xfFine;
    if (f.on === on) return;
    f.base = f.last;
    f.ref = f.lastRaw;
    f.on = on;
  }
  private fineTurn(): void {
    const f = this.xfFine, axis = this.tc.axis;
    if (this.xfMode !== "rotate" || !this.tc.dragging || !(axis === "X" || axis === "Y" || axis === "Z" || axis === "E")) return;
    const tc = this.tc as unknown as { rotationAngle: number; rotationAxis: THREE.Vector3 };
    const raw = tc.rotationAngle;
    f.lastRaw = raw;
    f.last = f.base + (raw - f.ref) * (f.on ? 0.1 : 1);
    if (f.last !== raw) this.pivot.quaternion.setFromAxisAngle(tc.rotationAxis, f.last).multiply(f.q0);
  }

  /**
   * The gizmo's grid snapping rounds the pivot to grid lines; a pivot that started off the grid (a
   * face drawn at a guide crossing) would jump onto them: moved in whole grid steps from its start instead.
   */
  private gridSteps(): void {
    const step = this.tc.translationSnap;
    if (this.xfMode !== "translate" || !this.tc.dragging || !step) return;
    const p = this.pivot.position, s = this.xfStart;
    // (in the turned axes, if any: whole steps along them)
    const d = p.clone().sub(s);
    if (this.xfFrame) d.applyQuaternion(this.xfFrame.clone().invert());
    d.set(Math.round(d.x / step) * step, Math.round(d.y / step) * step, Math.round(d.z / step) * step);
    if (this.xfFrame) d.applyQuaternion(this.xfFrame);
    p.copy(s).add(d);
  }

  /** During a move drag, pull the pivot onto a nearby object snap point (only along the dragged axes). */
  private snapPivot(): void {
    if (this.xfMode !== "translate" || !this.tc.dragging || !this.xfPointer) return;
    const ptr = this.xfPointer;
    const axis = this.tc.axis ?? "";
    const sp = ptr.ctrl !== this.autoSnap ? this.snapPoint(ptr.x, ptr.y, this.xfSet) : null;
    this.showHoverMarks(ptr.x, ptr.y, this.xfSet, ptr.ctrl !== this.autoSnap);
    if (sp) {
      // Along the dragged axes only (the turned ones, if any): the snap point's offset from the start in them.
      const inv = this.xfFrame?.clone().invert();
      const cur = this.pivot.position.clone().sub(this.xfStart), want = sp.point.clone().sub(this.xfStart);
      if (inv) {
        cur.applyQuaternion(inv);
        want.applyQuaternion(inv);
      }
      if (axis.includes("X")) cur.x = want.x;
      if (axis.includes("Y")) cur.y = want.y;
      if (axis.includes("Z")) cur.z = want.z;
      if (this.xfFrame) cur.applyQuaternion(this.xfFrame);
      this.pivot.position.copy(this.xfStart).add(cur);
    }
    this.showSnapMarker(sp);
  }

  /** Show `ids` displaced by `d` (null clears). Used by the base-point Move tool. */
  previewOffset(ids: number[], d: THREE.Vector3 | null): void {
    if (!d) {
      this.resetBodyMatrices();
      if (this.xfSet.size) this.setXfSet([]);
      this.requestRender();
      return;
    }
    if (this.xfSet.size !== ids.length || ids.some((id) => !this.xfSet.has(id))) this.setXfSet(ids);
    this.onBodiesMoved?.(ids, new THREE.Matrix4().makeTranslation(d.x, d.y, d.z));
    for (const id of ids) {
      const v = this.views.get(id);
      if (!v) continue;
      v.group.matrixAutoUpdate = false;
      v.group.matrix.makeTranslation(d.x, d.y, d.z);
      v.group.matrixWorldNeedsUpdate = true;
    }
    this.requestRender();
  }

  private applyPivotToBodies(): void {
    this.pivot.updateMatrixWorld();
    const start = new THREE.Matrix4().makeTranslation(this.xfStart.x, this.xfStart.y, this.xfStart.z);
    // (a move: just the offset — a turned gizmo's own turn isn't a rotation of the bodies)
    const d = this.pivot.position.clone().sub(this.xfStart);
    const m = this.xfMode === "translate" ? new THREE.Matrix4().makeTranslation(d.x, d.y, d.z) : this.pivot.matrixWorld.clone().multiply(start.invert());
    this.onBodiesMoved?.(this.xfIds, m);
    for (const id of this.xfIds) {
      const v = this.views.get(id);
      if (!v) continue;
      v.group.matrixAutoUpdate = false;
      v.group.matrix.copy(m);
      v.group.matrixWorldNeedsUpdate = true;
    }
    this.requestRender();
  }

  private finishTransformDrag(): void {
    const end = this.xfEnd;
    if (!end) return;
    let result: TransformResult | null = null;
    if (this.xfMode === "translate") {
      const d = this.pivot.position.clone().sub(this.xfStart);
      if (d.lengthSq() > 1e-12) result = { type: "translate", vector: [d.x, d.y, d.z] };
    } else {
      const q = this.pivot.quaternion;
      const angle = 2 * Math.acos(Math.min(1, Math.max(-1, q.w)));
      const s = Math.sin(angle / 2);
      if (angle > 1e-6 && s > 1e-9) {
        result = {
          type: "rotate",
          angleDeg: THREE.MathUtils.radToDeg(angle),
          axis: [q.x / s, q.y / s, q.z / s],
          center: [this.xfStart.x, this.xfStart.y, this.xfStart.z],
        };
      }
    }
    this.resetBodyMatrices();
    if (result) end(result);
    else this.requestRender();
  }
}

/**
 * Glow round bodies' silhouettes: the bodies drawn as a white mask into an offscreen buffer, then
 * a full-screen pass colours pixels just outside the mask, fading over RADIUS px. Pixels on the
 * bodies themselves are left alone, so only the outside boundary glows.
 */
class SilhouetteGlow {
  static readonly HOVER = 0xe2e5e8;
  static readonly SELECTED = 0x1e88ff;
  static readonly RADIUS = 6; // CSS px
  private target = new THREE.WebGLRenderTarget(1, 1, { samples: 4 });
  private maskScene = new THREE.Scene();
  private maskMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  private masks: THREE.Mesh[] = [];
  private quadScene = new THREE.Scene();
  private quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private mat = new THREE.ShaderMaterial({
    uniforms: { mask: { value: null }, texel: { value: new THREE.Vector2() }, radius: { value: 1 }, color: { value: new THREE.Color() } },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: `
      uniform sampler2D mask; uniform vec2 texel; uniform float radius; uniform vec3 color;
      varying vec2 vUv;
      void main() {
        if (texture2D(mask, vUv).r > 0.5) discard; // on the body: no glow
        float g = 0.0;
        for (int i = 0; i < 16; i++) {
          float a = float(i) * 0.39269908; // 2π / 16
          vec2 d = vec2(cos(a), sin(a)) * texel;
          for (int j = 1; j <= 4; j++) {
            float r = radius * float(j) / 4.0;
            if (texture2D(mask, vUv + d * r).r > 0.5) g = max(g, 1.0 - (r - radius / 4.0) / radius);
          }
        }
        if (g <= 0.0) discard;
        gl_FragColor = vec4(color, g * g * 0.9);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });

  constructor() {
    this.quadScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat));
  }

  /** Glow of `color` round the given bodies (their display meshes, placed by `matrix`). */
  draw(renderer: THREE.WebGLRenderer, camera: THREE.Camera, bodies: { mesh: THREE.Mesh; matrix: THREE.Matrix4 }[], size: THREE.Vector2, color: number): void {
    if (this.target.width !== size.x || this.target.height !== size.y) this.target.setSize(size.x, size.y);
    while (this.masks.length < bodies.length) {
      const m = new THREE.Mesh(undefined, this.maskMat);
      m.matrixAutoUpdate = false;
      this.masks.push(m);
      this.maskScene.add(m);
    }
    this.masks.forEach((m, i) => {
      m.visible = i < bodies.length;
      if (!m.visible) return;
      m.geometry = bodies[i].mesh.geometry;
      m.matrix.copy(bodies[i].matrix);
      m.matrixWorld.copy(bodies[i].matrix); // no auto-update: place it here (the mask scene has no transform)
    });
    this.mat.uniforms.color.value.set(color);
    const clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 1);
    renderer.clear();
    renderer.render(this.maskScene, camera);
    renderer.setRenderTarget(null);
    renderer.setClearColor(clear, alpha);
    this.mat.uniforms.mask.value = this.target.texture;
    this.mat.uniforms.texel.value.set(1 / size.x, 1 / size.y);
    this.mat.uniforms.radius.value = SilhouetteGlow.RADIUS * renderer.getPixelRatio();
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(this.quadScene, this.quadCam);
    renderer.autoClear = auto;
  }
}

/**
 * A mesh body in the same form as a B-rep tessellation: its faces (see meshops.ts — kept from the solid it was, or grown
 * across an STL's gentle bends) as face groups, and edges where they meet. A mesh too big to work out faces for: one face
 * group (id 0), flat-shaded, no edges (drawing every triangle edge would turn a fine mesh black).
 */
function meshTessellation(m: TriMesh): ReturnType<typeof tessellate> {
  if (meshHasFaces(m)) return faceTessellation(m) as unknown as ReturnType<typeof tessellate>;
  const P = m.positions, N = new Float32Array(P.length), n = P.length / 3;
  for (let i = 0; i < P.length; i += 9) {
    const ux = P[i + 3] - P[i], uy = P[i + 4] - P[i + 1], uz = P[i + 5] - P[i + 2];
    const vx = P[i + 6] - P[i], vy = P[i + 7] - P[i + 1], vz = P[i + 8] - P[i + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (let k = 0; k < 9; k += 3) {
      N[i + k] = nx;
      N[i + k + 1] = ny;
      N[i + k + 2] = nz;
    }
  }
  const T = new Uint32Array(n);
  for (let i = 0; i < n; i++) T[i] = i;
  return {
    faces: { vertices: P, normals: N, triangles: T, faceGroups: [{ start: 0, count: n, faceId: 0 }] },
    edges: { lines: [], edgeGroups: [] },
  } as unknown as ReturnType<typeof tessellate>;
}

/**
 * Whether an edge's display line (segment pairs from `start`, `count` points) coils: open, winding about nine tenths
 * of a turn or more round one axis while rising along it — a thread's helix, a Twist sweep's edges. Not a circle
 * (flat), a closed outline, or a letter's outline wrapped round a cup (it doesn't wind round its own middle).
 */
function coiled(pos: ArrayLike<number>, start: number, count: number): boolean {
  if (count < 16) return false;
  const pts: THREE.Vector3[] = [];
  for (let k = start; k < start + count; k += 2) pts.push(new THREE.Vector3(pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]));
  pts.push(new THREE.Vector3(pos[(start + count - 1) * 3], pos[(start + count - 1) * 3 + 1], pos[(start + count - 1) * 3 + 2]));
  const box = new THREE.Box3().setFromPoints(pts), size = box.getSize(new THREE.Vector3()).length();
  if (!(size > 0) || pts[0].distanceTo(pts[pts.length - 1]) < 1e-3 * size) return false; // (closed)
  const mid = box.getCenter(new THREE.Vector3());
  // The axis: Newell's normal of the line taken as a loop (a helix: along its axis)
  const axis = new THREE.Vector3();
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i].clone().sub(mid), b = pts[(i + 1) % pts.length].clone().sub(mid);
    axis.add(a.cross(b));
  }
  if (axis.lengthSq() < 1e-18) return false;
  axis.normalize();
  // Rising along it: not flat
  let lo = Infinity, hi = -Infinity;
  for (const p of pts) {
    const h = p.clone().sub(mid).dot(axis);
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
  }
  if (hi - lo < 0.02 * size) return false;
  // Winding round it: the angle swept round the middle, seen along the axis
  const u = new THREE.Vector3(1, 0, 0);
  if (Math.abs(u.dot(axis)) > 0.9) u.set(0, 1, 0);
  u.sub(axis.clone().multiplyScalar(u.dot(axis))).normalize();
  const w = axis.clone().cross(u);
  let turned = 0, prev: number | null = null;
  for (const p of pts) {
    const d = p.clone().sub(mid), ang = Math.atan2(d.dot(w), d.dot(u));
    if (prev !== null) {
      let step = ang - prev;
      if (step > Math.PI) step -= 2 * Math.PI;
      if (step < -Math.PI) step += 2 * Math.PI;
      turned += step;
    }
    prev = ang;
  }
  return Math.abs(turned) >= 0.9 * 2 * Math.PI;
}

/** A screen triangle overlaps the rectangle [x0, x1] × [y0, y1] (separating axes: the rectangle's two, the triangle's three). */
function triTouchesRect(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, x0: number, y0: number, x1: number, y1: number): boolean {
  if (Math.max(ax, bx, cx) < x0 || Math.min(ax, bx, cx) > x1 || Math.max(ay, by, cy) < y0 || Math.min(ay, by, cy) > y1) return false;
  const tri = [ax, ay, bx, by, cx, cy];
  for (let i = 0; i < 3; i++) {
    const px = tri[i * 2], py = tri[i * 2 + 1], qx = tri[((i + 1) % 3) * 2], qy = tri[((i + 1) % 3) * 2 + 1];
    const nx = qy - py, ny = px - qx; // (the edge's normal)
    const o = tri[((i + 2) % 3) * 2] * nx + tri[((i + 2) % 3) * 2 + 1] * ny - (px * nx + py * ny); // the third point's side
    const d0 = x0 * nx + y0 * ny, d1 = x1 * nx + y0 * ny, d2 = x1 * nx + y1 * ny, d3 = x0 * nx + y1 * ny, e = px * nx + py * ny;
    if (o >= 0 ? Math.max(d0, d1, d2, d3) < e : Math.min(d0, d1, d2, d3) > e) return false;
  }
  return true;
}

/** A screen segment touches the rectangle [x0, x1] × [y0, y1] (an end inside, or it crosses one of its sides). */
function segTouchesRect(ax: number, ay: number, bx: number, by: number, x0: number, y0: number, x1: number, y1: number): boolean {
  if (Math.max(ax, bx) < x0 || Math.min(ax, bx) > x1 || Math.max(ay, by) < y0 || Math.min(ay, by) > y1) return false;
  if ((ax >= x0 && ax <= x1 && ay >= y0 && ay <= y1) || (bx >= x0 && bx <= x1 && by >= y0 && by <= y1)) return true;
  // (the rectangle's corners on both sides of the segment's line: it crosses; the boxes overlap — checked above)
  const side = (x: number, y: number) => (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  const s = [side(x0, y0), side(x1, y0), side(x1, y1), side(x0, y1)];
  return Math.min(...s) <= 0 && Math.max(...s) >= 0;
}
