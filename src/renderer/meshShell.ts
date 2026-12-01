/**
 * Shell as a mesh (prototype, see docs/parked/section-shell-thick-walls.md for the exact way it replaces): the solid
 * meshed, sliced in thin layers square to the opening; each layer's inside is where every layer within the thickness of
 * it, shrunk by √(t² − Δz²) — a ball of radius t reaching that far at that height — overlaps (a 3D erosion out of 2D
 * offsets: leaning / curved walls, creases, tight bends all come out the thickness square to the wall; no layer below the
 * bottom: the floor comes out the thickness by itself; layers above the opening don't count: open there). The inside —
 * each layer's outlines as a slab, the top one on past the opening — taken from the outer mesh with Manifold (a mesh
 * boolean: watertight; built by hand, slivers where two layers nearly matched left ~0.4 % of the edges open).
 */
import ClipperLib from "clipper-lib";
import Module, { type ManifoldToplevel } from "manifold-3d";
import manifoldWasm from "manifold-3d/manifold.wasm?url";
import { distToFace, meshForExport, TriMesh, type Solid, type V3 } from "./kernel";

type IP = { X: number; Y: number };
type Path = IP[];
/** Clipper works in whole numbers: mm × S (0.0001 mm steps). */
const S = 1e4;

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};

let manifold: Promise<ManifoldToplevel> | null = null;
/** Manifold's WebAssembly, loaded once. */
export function loadManifold(): Promise<ManifoldToplevel> {
  return (manifold ??= Module({ locateFile: () => manifoldWasm }).then((m) => (m.setup(), m)));
}

export interface MeshShellInfo {
  layers: number;
  layer: number;
  slabs: number;
  triangles: number;
  openEdges: number;
  ms: { mesh: number; slice: number; erode: number; build: number };
}

/**
 * `open`: the opening's plane — a point on it and its normal pointing out of the solid; the solid lies on its inner side.
 * `layer`: the slices' spacing (mm; default 0.2). `openBottom`: open at the far end too (Tube — its far end flat, the other
 * way: the inside runs out through it).
 */
export async function meshShell(shape: Solid, open: { origin: V3; normal: V3 }, thickness: number, layer?: number, openBottom = false): Promise<{ mesh: TriMesh; info: MeshShellInfo }> {
  const M = await loadManifold();
  const t0 = performance.now();
  const n = unit(open.normal), o = open.origin;
  // (a right-handed frame: u × v = n — Clipper's counter-clockwise is then counter-clockwise seen from outside the opening)
  const u = unit(Math.abs(n[2]) < 0.9 ? cross([0, 0, 1], n) : cross([1, 0, 0], n)), v = cross(n, u);
  const m = meshForExport(shape, { tolerance: 0.01, angle: 4 });
  const P = m.positions, T = m.triangles, nv = P.length / 3;
  const L3 = new Float64Array(nv * 3); // (each point in the frame: x, y across, z up out of the opening)
  let zmin = Infinity;
  for (let i = 0; i < nv; i++) {
    const p: V3 = [P[i * 3] - o[0], P[i * 3 + 1] - o[1], P[i * 3 + 2] - o[2]];
    L3[i * 3] = dot(p, u);
    L3[i * 3 + 1] = dot(p, v);
    L3[i * 3 + 2] = dot(p, n);
    zmin = Math.min(zmin, L3[i * 3 + 2]);
  }
  const tMesh = performance.now();

  // Layers: slab k from z0 + k·h to z0 + (k + 1)·h, the last one's top on the opening (z = 0); sliced at their middles
  const want = layer ?? 0.2;
  const L = Math.max(1, Math.ceil(-zmin / want)), h = -zmin / L;
  const zAt = (k: number) => zmin + (k + 0.5) * h;
  const sections: Path[][] = [];
  for (let k = 0; k < L; k++) sections.push(slice(L3, T, zAt(k)));
  const tSlice = performance.now();

  // The inside of each layer: the layers within the thickness, shrunk by √(t² − Δz²), overlapping. Heights sampled evenly
  // round the ball's quarter circle (dense where its radius changes fast), each on the nearest layer
  const J = Math.floor(thickness / h + 1e-9), N = 10, js = new Set<number>([0]);
  for (let i = 1; i <= N; i++) js.add(Math.min(J, Math.round((thickness * Math.sin((i * Math.PI) / (2 * N))) / h)));
  const steps = [...js].sort((a, b) => a - b);
  const shrunk = new Map<string, Path[]>(); // (layer, step) → that layer shrunk by that step's radius
  const shrink = (k: number, j: number): Path[] => {
    const key = `${k}:${j}`;
    let r = shrunk.get(key);
    if (!r) {
      const dz = j * h, rad = Math.sqrt(Math.max(0, thickness * thickness - dz * dz));
      r = offset(sections[k], -rad);
      shrunk.set(key, r);
    }
    return r;
  };
  const inside: Path[][] = [];
  for (let k = 0; k < L; k++) {
    let cur: Path[] | null = null;
    for (const j of steps) {
      for (const s of j ? [-1, 1] : [1]) {
        const at = k + s * j;
        if (at >= L) continue; // (above the opening: open)
        if (at < 0 && openBottom) continue; // (below a Tube's far end: open too)
        const p = at < 0 ? [] : shrink(at, j); // (below the bottom: nothing — the floor)
        cur = cur === null ? p : intersect(cur, p);
        if (!cur.length) break;
      }
      if (cur && !cur.length) break;
    }
    inside.push(clean(cur ?? []));
  }
  const tErode = performance.now();

  // The outer mesh as a Manifold (counter-clockwise seen from outside — the mesher's may come the other way round)
  let vol = 0;
  for (let i = 0; i < T.length; i += 3) {
    const a = T[i] * 3, b = T[i + 1] * 3, c = T[i + 2] * 3;
    vol += L3[a] * (L3[b + 1] * L3[c + 2] - L3[b + 2] * L3[c + 1]) - L3[a + 1] * (L3[b] * L3[c + 2] - L3[b + 2] * L3[c]) + L3[a + 2] * (L3[b] * L3[c + 1] - L3[b + 1] * L3[c]);
  }
  const tv = Uint32Array.from(T);
  if (vol < 0) for (let i = 0; i < tv.length; i += 3) [tv[i + 1], tv[i + 2]] = [tv[i + 2], tv[i + 1]];
  const mesh0 = new M.Mesh({ numProp: 3, vertProperties: Float32Array.from(P), triVerts: tv });
  mesh0.merge();
  const outer = new M.Manifold(mesh0);
  // The inside: each layer's outlines a slab up its height (the top one 1 mm on past the opening: cut through cleanly, no
  // face lying on the opening's), joined, put in the world
  // (layers with the same inside — within 0.001 mm on average: the area between them over their outline's length — one
  // tall slab: a straight wall's ~570 layers, each a hair off the last by the rounding; joining 815 slabs took 30 s)
  const perimeter = (paths: Path[]) => paths.reduce((a, p) => a + p.reduce((b, q, i) => b + Math.hypot(q.X - p[(i + 1) % p.length].X, q.Y - p[(i + 1) % p.length].Y), 0), 0) / S;
  const area = (paths: Path[]) => paths.reduce((a, p) => a + Math.abs(ClipperLib.Clipper.Area(p)), 0) / (S * S);
  const same = (a: Path[], b: Path[]) => {
    if (!a.length || !b.length) return a.length === b.length;
    const off = area(boolean(a, b, ClipperLib.ClipType.ctDifference)) + area(boolean(b, a, ClipperLib.ClipType.ctDifference));
    return off < 0.001 * perimeter(a);
  };
  const slabs = [];
  for (let k = 0; k < L; ) {
    let e = k;
    while (e + 1 < L && same(inside[k], inside[e + 1])) e++;
    if (inside[k].length) {
      const z0 = k === 0 && openBottom ? zmin - 1 : zmin + k * h, z1 = e === L - 1 ? 1 : zmin + (e + 1) * h;
      const cs = new M.CrossSection(inside[k].map((path) => path.map((q) => [q.X / S, q.Y / S] as [number, number])), "Positive");
      slabs.push(cs.extrude(z1 - z0).translate([0, 0, z0]));
      cs.delete();
    }
    k = e + 1;
  }
  const frame: [number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number] = [u[0], u[1], u[2], 0, v[0], v[1], v[2], 0, n[0], n[1], n[2], 0, o[0], o[1], o[2], 1];
  const slabCount = slabs.length, joined = M.Manifold.union(slabs), cavity = joined.transform(frame);
  const result = outer.subtract(cavity);
  const rm = result.getMesh(), np = rm.numProp, out = new Float32Array(rm.triVerts.length * 3);
  for (let i = 0; i < rm.triVerts.length; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = rm.vertProperties[rm.triVerts[i] * np + c];
  for (const x of [...slabs, joined, cavity, result, outer]) x.delete();
  const tBuild = performance.now();
  const mesh = new TriMesh(out);
  const welded = meshForExport(mesh, { tolerance: 0.01, angle: 4 });
  return {
    mesh,
    info: {
      layers: L,
      layer: h,
      slabs: slabCount,
      triangles: out.length / 9,
      openEdges: openEdges(welded.triangles),
      ms: { mesh: Math.round(tMesh - t0), slice: Math.round(tSlice - tMesh), erode: Math.round(tErode - tSlice), build: Math.round(tBuild - tErode) },
    },
  };
}

/** The mesh's section at height z (in the frame): closed outlines, as Clipper paths with what they enclose on their left. */
function slice(L3: Float64Array, T: Uint32Array, z: number): Path[] {
  // Each triangle crossing z: a segment between the points where two of its edges cross (a point on z counts as above)
  const at = new Map<string, IP>(), links = new Map<string, string[]>();
  const edgeKey = (a: number, b: number) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  const point = (a: number, b: number): string => {
    const k = edgeKey(a, b);
    if (!at.has(k)) {
      const za = L3[a * 3 + 2], zb = L3[b * 3 + 2], s = (z - za) / (zb - za);
      at.set(k, { X: Math.round((L3[a * 3] + (L3[b * 3] - L3[a * 3]) * s) * S), Y: Math.round((L3[a * 3 + 1] + (L3[b * 3 + 1] - L3[a * 3 + 1]) * s) * S) });
    }
    return k;
  };
  for (let i = 0; i < T.length; i += 3) {
    const vs = [T[i], T[i + 1], T[i + 2]], up = vs.map((x) => L3[x * 3 + 2] >= z);
    if (up[0] === up[1] && up[1] === up[2]) continue;
    const ks: string[] = [];
    for (let e = 0; e < 3; e++) if (up[e] !== up[(e + 1) % 3]) ks.push(point(vs[e], vs[(e + 1) % 3]));
    if (ks.length !== 2) continue;
    for (const [p, q] of [[ks[0], ks[1]], [ks[1], ks[0]]]) (links.get(p) ?? links.set(p, []).get(p)!).push(q);
  }
  // Chained into loops (each point has two neighbours on a closed mesh)
  const loops: Path[] = [], seen = new Set<string>();
  for (const start of links.keys()) {
    if (seen.has(start)) continue;
    const loop: Path = [];
    let prev = "", cur = start;
    while (!seen.has(cur)) {
      seen.add(cur);
      loop.push(at.get(cur)!);
      const next = (links.get(cur) ?? []).find((x) => x !== prev && !seen.has(x)) ?? (links.get(cur) ?? []).find((x) => x !== prev);
      if (!next) break;
      prev = cur;
      cur = next;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  // (even-odd: outlines and holes, whichever way they were walked — out the way Clipper keeps them)
  return ClipperLib.Clipper.SimplifyPolygons(loops, ClipperLib.PolyFillType.pftEvenOdd) as Path[];
}

/** Grown (d > 0) / shrunk (d < 0) by d mm, round at the corners (a disc swept round). */
function offset(paths: Path[], d: number): Path[] {
  if (!paths.length) return [];
  const co = new ClipperLib.ClipperOffset(2, 0.005 * S), sol: Path[] = [];
  co.AddPaths(paths, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  co.Execute(sol, d * S);
  return sol;
}

function boolean(a: Path[], b: Path[], type: number): Path[] {
  const c = new ClipperLib.Clipper(), sol: Path[] = [];
  c.AddPaths(a, ClipperLib.PolyType.ptSubject, true);
  c.AddPaths(b, ClipperLib.PolyType.ptClip, true);
  c.Execute(type, sol, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return sol;
}
const intersect = (a: Path[], b: Path[]) => (a.length && b.length ? boolean(a, b, ClipperLib.ClipType.ctIntersection) : []);

/** Specks dropped (under 0.001 mm²), points closer than 0.001 mm merged. */
function clean(paths: Path[]): Path[] {
  return (ClipperLib.Clipper.CleanPolygons(paths, 0.001 * S) as Path[]).filter((p) => p.length >= 3 && Math.abs(ClipperLib.Clipper.Area(p)) > 0.001 * S * S);
}

/** Edges of a welded mesh not shared by exactly two triangles. */
function openEdges(T: Uint32Array): number {
  const uses = new Map<string, number>();
  for (let i = 0; i < T.length; i += 3)
    for (let e = 0; e < 3; e++) {
      const a = T[i + e], b = T[i + ((e + 1) % 3)], k = a < b ? `${a}_${b}` : `${b}_${a}`;
      uses.set(k, (uses.get(k) ?? 0) + 1);
    }
  let n = 0;
  for (const c of uses.values()) if (c !== 2) n++;
  return n;
}

/**
 * (For checking) the walls of a mesh shell: points on its inside (every so many triangles' corners, off the solid's own
 * faces) and their distance to the solid's faces other than the openings — min / max / mean, and its volume.
 */
export function meshShellWalls(shape: Solid, mesh: TriMesh, openIds: Set<number>, most = 400): { min: number; max: number; mean: number; n: number; volume: number } {
  const outer = shape.faces.filter((f) => !openIds.has(f.hashCode)), open = shape.faces.filter((f) => openIds.has(f.hashCode)), P = mesh.positions, nt = P.length / 9;
  const ds: number[] = [];
  const every = Math.max(1, Math.floor(nt / (most * 3)));
  for (let t = 0; t < nt && ds.length < most; t += every) {
    const p: V3 = [(P[t * 9] + P[t * 9 + 3] + P[t * 9 + 6]) / 3, (P[t * 9 + 1] + P[t * 9 + 4] + P[t * 9 + 7]) / 3, (P[t * 9 + 2] + P[t * 9 + 5] + P[t * 9 + 8]) / 3];
    if (open.some((f) => distToFace(f, p) < 0.05)) continue; // (the rim round the opening: not the inside)
    const d = Math.min(...outer.map((f) => distToFace(f, p)));
    if (d > 0.05) ds.push(d); // (on the outside — the mesh within ~0.01 of it: skipped)
  }
  let vol = 0;
  for (let t = 0; t < nt; t++) {
    const i = t * 9;
    vol += P[i] * (P[i + 4] * P[i + 8] - P[i + 5] * P[i + 7]) - P[i + 1] * (P[i + 3] * P[i + 8] - P[i + 5] * P[i + 6]) + P[i + 2] * (P[i + 3] * P[i + 7] - P[i + 4] * P[i + 6]);
  }
  return { min: Math.min(...ds), max: Math.max(...ds), mean: ds.reduce((a, b) => a + b, 0) / ds.length, n: ds.length, volume: vol / 6 };
}

/** (For checking) a mesh's section area at height z above the world's XY plane (mm²): material only, holes taken out. */
export function meshSectionArea(mesh: TriMesh, z: number): number {
  const w = meshForExport(mesh, { tolerance: 0.01, angle: 4 }), P = w.positions, L3 = new Float64Array(P.length);
  for (let i = 0; i < P.length; i++) L3[i] = P[i];
  return slice(L3, w.triangles, z).reduce((a, p) => a + ClipperLib.Clipper.Area(p), 0) / (S * S);
}

/** (For checking) the mesh with what's beyond the plane (normal · p > offset) cut away — to look inside. */
export async function meshCut(mesh: TriMesh, normal: V3, offset: number): Promise<TriMesh> {
  const M = await loadManifold(), w = meshForExport(mesh, { tolerance: 0.01, angle: 4 });
  const m = new M.Manifold(new M.Mesh({ numProp: 3, vertProperties: w.positions, triVerts: w.triangles }));
  const cut = m.trimByPlane([-normal[0], -normal[1], -normal[2]], -offset), rm = cut.getMesh(), out = new Float32Array(rm.triVerts.length * 3);
  for (let i = 0; i < rm.triVerts.length; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = rm.vertProperties[rm.triVerts[i] * rm.numProp + c];
  m.delete();
  cut.delete();
  return new TriMesh(out);
}
