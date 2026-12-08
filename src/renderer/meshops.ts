/**
 * Mesh tools (Manifold): a mesh body's faces and edges, Cut by a plane, Fillet / Chamfer of its edges, and booleans.
 *
 * A mesh may carry a face number per triangle (`faceIds`): Convert to mesh keeps the solid's faces that way, and Manifold
 * carries them through its booleans (new faces — a cut's cap, a fillet's round — get new numbers). Edges are never
 * stored: an edge is wherever two faces meet (not smoothly), worked out again whenever the mesh changes. A mesh without
 * them (an imported STL) gets faces grown across its gentle bends, parted at creases.
 *
 * Plain arrays in and out (no OpenCascade here): the caller wraps the result in a TriMesh.
 */
import type { ManifoldToplevel, Manifold, Vec3 } from "manifold-3d";

type V3 = [number, number, number];

/** A triangle soup: 9 floats per triangle (counter-clockwise seen from outside), and a face number each (or none). */
export interface RawMesh {
  readonly positions: Float32Array;
  readonly faceIds?: Uint32Array | null;
}

/** Edge ids: the two faces' numbers (each under 65536) — `lo * 65536 + hi`. */
export const MAX_FACES = 65535;
export const edgeId = (a: number, b: number) => Math.min(a, b) * 65536 + Math.max(a, b);
export const edgeFaces = (id: number): [number, number] => [Math.floor(id / 65536), id % 65536];

let wasm: ManifoldToplevel | null = null;

/** Manifold's module, set up once loaded (see main.ts). */
export function useManifold(w: ManifoldToplevel): void {
  w.setup();
  wasm = w;
}

export const manifoldReady = () => wasm !== null;

function M(): ManifoldToplevel {
  if (!wasm) throw new Error("The mesh tools are still loading — try again in a moment");
  return wasm;
}

// ---------------------------------------------------------------- welding, faces

/** Corners at the same point (to 1e-5 mm) made one vertex: positions, and 3 vertex indices per triangle. */
export function weld(P: Float32Array): { verts: Float32Array; corners: Uint32Array } {
  const index = new Map<string, number>(), verts: number[] = [], corners = new Uint32Array(P.length / 3);
  for (let c = 0; c < corners.length; c++) {
    const x = P[c * 3], y = P[c * 3 + 1], z = P[c * 3 + 2];
    const k = `${Math.round(x * 1e5)},${Math.round(y * 1e5)},${Math.round(z * 1e5)}`;
    let n = index.get(k);
    if (n === undefined) {
      index.set(k, (n = verts.length / 3));
      verts.push(x, y, z);
    }
    corners[c] = n;
  }
  return { verts: Float32Array.from(verts), corners };
}

function triNormal(P: ArrayLike<number>, t: number): V3 {
  const i = t * 9;
  const ux = P[i + 3] - P[i], uy = P[i + 4] - P[i + 1], uz = P[i + 5] - P[i + 2];
  const vx = P[i + 6] - P[i], vy = P[i + 7] - P[i + 1], vz = P[i + 8] - P[i + 2];
  const n: V3 = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const l = Math.hypot(...n);
  // (a triangle squashed to a line — an STL sphere's poles: no direction, [0, 0, 0] — it bends nowhere)
  return l > 1e-12 ? [n[0] / l, n[1] / l, n[2] / l] : [0, 0, 0];
}

/** Whether two triangle normals bend less than the angle whose cosine is `cos` (a squashed triangle's: always). */
const gentle = (p: V3, q: V3, cos: number) => (p[0] === 0 && p[1] === 0 && p[2] === 0) || (q[0] === 0 && q[1] === 0 && q[2] === 0) || p[0] * q[0] + p[1] * q[1] + p[2] * q[2] >= cos;

/** Each undirected edge (two vertex indices, lo · count + hi) → the triangles on it. */
function edgeTris(corners: Uint32Array, nVerts: number): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (let t = 0; t < corners.length / 3; t++)
    for (let k = 0; k < 3; k++) {
      const a = corners[t * 3 + k], b = corners[t * 3 + ((k + 1) % 3)];
      if (a === b) continue;
      const key = Math.min(a, b) * nVerts + Math.max(a, b);
      const l = out.get(key);
      if (l) l.push(t);
      else out.set(key, [t]);
    }
  return out;
}

/** Above this many triangles a mesh without faces stays one face (growing them would take a while). */
const GROW_MAX = 150_000;
const grown = new WeakMap<Float32Array, Uint32Array>();

/** Whether the mesh has faces (and edges) to pick: its own, or small enough to grow them. */
export const meshHasFaces = (m: RawMesh) => !!m.faceIds || m.positions.length / 9 <= GROW_MAX;

/**
 * The mesh's face numbers: its own, or (an imported STL) grown — neighbouring triangles bending less than 25° one face,
 * parted at creases. 1, 2, 3… either way.
 */
export function facesOf(m: RawMesh): Uint32Array {
  if (m.faceIds && m.faceIds.length === m.positions.length / 9) return m.faceIds;
  let f = grown.get(m.positions);
  if (f) return f;
  const n = m.positions.length / 9;
  f = new Uint32Array(n).fill(1);
  if (n <= GROW_MAX) {
    const { verts, corners } = weld(m.positions), nv = verts.length / 3, around = edgeTris(corners, nv);
    const normals = Array.from({ length: n }, (_, t) => triNormal(m.positions, t));
    const cos = Math.cos((25 * Math.PI) / 180);
    f.fill(0);
    let next = 0;
    const flat = (t: number) => normals[t][0] === 0 && normals[t][1] === 0 && normals[t][2] === 0;
    for (let s = 0; s < n; s++) {
      if (f[s] || flat(s)) continue; // (squashed triangles: given a neighbour's face below)
      if (next >= MAX_FACES) {
        f[s] = next; // (very many faces: the rest join the last)
        continue;
      }
      f[s] = ++next;
      const stack = [s];
      while (stack.length) {
        const t = stack.pop()!;
        for (let k = 0; k < 3; k++) {
          const a = corners[t * 3 + k], b = corners[t * 3 + ((k + 1) % 3)];
          const tris = around.get(Math.min(a, b) * nv + Math.max(a, b));
          if (!tris || tris.length !== 2) continue;
          const o = tris[0] === t ? tris[1] : tris[0];
          if (f[o]) continue;
          if (flat(o) || !gentle(normals[t], normals[o], cos)) continue;
          f[o] = next;
          stack.push(o);
        }
      }
    }
    // Squashed triangles (no direction — an STL sphere's poles, on edges shared by three): a neighbour's face
    for (let pass = 0; pass < 3; pass++)
      for (let t = 0; t < n; t++) {
        if (f[t]) continue;
        for (let k = 0; k < 3 && !f[t]; k++) {
          const a = corners[t * 3 + k], b = corners[t * 3 + ((k + 1) % 3)];
          for (const o of around.get(Math.min(a, b) * nv + Math.max(a, b)) ?? []) if (f[o]) f[t] = f[o];
        }
      }
    for (let t = 0; t < n; t++) if (!f[t]) f[t] = Math.max(1, next);
  }
  grown.set(m.positions, f);
  return f;
}

// ---------------------------------------------------------------- edges

/** Where two faces meet at less than this bend, it isn't an edge (a seam, a fillet's tangent rim). */
const SMOOTH_DEG = 12;

/** One stretch of an edge: its points in order (closed: the first again at the end), and what lies either side. */
interface Chain {
  id: number;
  pts: V3[];
  closed: boolean;
  /** Per segment: face A's (the lower number's) and face B's triangle normals, and a point inside each triangle. */
  segs: { nA: V3; nB: V3; inA: V3; inB: V3 }[];
}

/** The mesh's edges: segments between faces, by edge id (smooth ones left out). */
export function meshEdges(m: RawMesh): Map<number, { a: V3; b: V3; tA: number; tB: number; sharp: boolean }[]> {
  const P = m.positions, faces = facesOf(m);
  const { verts, corners } = weld(P), nv = verts.length / 3;
  const cos = Math.cos((SMOOTH_DEG * Math.PI) / 180);
  const out = new Map<number, { a: V3; b: V3; tA: number; tB: number; sharp: boolean }[]>();
  const sharp = new Set<number>();
  const vp = (i: number): V3 => [verts[i * 3], verts[i * 3 + 1], verts[i * 3 + 2]];
  for (const [key, tris] of edgeTris(corners, nv)) {
    if (tris.length !== 2) continue;
    const [t1, t2] = tris, f1 = faces[t1], f2 = faces[t2];
    if (f1 === f2) continue;
    const id = edgeId(f1, f2), [tA, tB] = f1 < f2 ? [t1, t2] : [t2, t1];
    const a = Math.floor(key / nv), b = key % nv;
    const n1 = triNormal(P, t1), n2 = triNormal(P, t2);
    const isSharp = !gentle(n1, n2, cos);
    if (isSharp) sharp.add(id);
    const l = out.get(id);
    const seg = { a: vp(a), b: vp(b), tA, tB, sharp: isSharp };
    if (l) l.push(seg);
    else out.set(id, [seg]);
  }
  for (const id of [...out.keys()]) if (!sharp.has(id)) out.delete(id);
  return out;
}

/**
 * Display lines for the edges (segment pairs) and their groups, as a tessellation's `edges` — only where the surface
 * really bends: a boundary between faces running on over smooth surface (a sanded patch's rim, a face meeting another
 * where Sand rounded the crease) drew wandering lines along the triangles there.
 */
export function edgeLines(m: RawMesh): { lines: number[]; edgeGroups: { start: number; count: number; edgeId: number }[] } {
  const lines: number[] = [], edgeGroups: { start: number; count: number; edgeId: number }[] = [];
  for (const [id, segs] of meshEdges(m)) {
    const start = lines.length / 3;
    for (const s of segs) if (s.sharp) lines.push(...s.a, ...s.b);
    if (lines.length / 3 > start) edgeGroups.push({ start, count: lines.length / 3 - start, edgeId: id });
  }
  return { lines, edgeGroups };
}

/**
 * The edge and the edges running on from it smoothly, end to end (as kernel's edgeChain for a B-rep): at each loose end
 * of the edge's line, the other edge whose segment there carries on in the same direction (within 30° — a coarse
 * mesh's curve turns at its corners), and on from that one's far ends. Stops at a corner, a branch with nothing
 * running on, or back at the start. Ids, the picked edge first.
 */
export function meshEdgeChain(m: RawMesh, id: number): number[] {
  const edges = meshEdges(m);
  if (!edges.has(id)) return [];
  const key = (p: V3) => `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)},${Math.round(p[2] * 1e5)}`;
  // Per point: the sharp segments ending there (edge, the point at its other end)
  const at = new Map<string, { id: number; other: V3 }[]>();
  for (const [e, segs] of edges)
    for (const s of segs) {
      if (!s.sharp) continue;
      for (const [p, q] of [[s.a, s.b], [s.b, s.a]] as const) (at.get(key(p)) ?? at.set(key(p), []).get(key(p))!).push({ id: e, other: q });
    }
  const dir = (from: V3, to: V3): V3 => {
    const d: V3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]], l = Math.hypot(...d) || 1;
    return [d[0] / l, d[1] / l, d[2] / l];
  };
  // An edge's loose ends: points where only one of its own segments ends, and the direction leaving it there
  const endsOf = (e: number): { p: V3; out: V3 }[] => {
    const out: { p: V3; out: V3 }[] = [];
    for (const s of edges.get(e)!) {
      if (!s.sharp) continue;
      for (const [p, q] of [[s.a, s.b], [s.b, s.a]] as const)
        if ((at.get(key(p)) ?? []).filter((x) => x.id === e).length === 1) out.push({ p, out: dir(q, p) });
    }
    return out;
  };
  const COS = Math.cos((30 * Math.PI) / 180);
  const chain = [id], used = new Set(chain), queue = endsOf(id);
  while (queue.length) {
    const { p, out } = queue.shift()!;
    let best: number | null = null, bestDot = COS;
    for (const x of at.get(key(p)) ?? []) {
      if (used.has(x.id)) continue;
      const d = dir(p, x.other);
      const c = out[0] * d[0] + out[1] * d[1] + out[2] * d[2];
      if (c > bestDot) (bestDot = c), (best = x.id);
    }
    if (best === null) continue;
    used.add(best);
    chain.push(best);
    const k = key(p);
    for (const e of endsOf(best)) if (key(e.p) !== k) queue.push(e);
  }
  return chain;
}

/**
 * A tessellation of the mesh as a B-rep's: triangles in face groups, each face smooth-shaded within itself (a converted
 * cylinder looks round), sharp at its rim.
 */
export interface MeshTessellation {
  /** `soupOrder[k]`: the mesh's triangle (by its place in `positions`) drawn as the k-th of `triangles`. */
  faces: { vertices: Float32Array; normals: Float32Array; triangles: Uint32Array; faceGroups: { start: number; count: number; faceId: number }[]; soupOrder: Uint32Array };
  edges: { lines: ArrayLike<number>; edgeGroups: { start: number; count: number; edgeId: number }[] };
}

/** Tessellations made ahead for a mesh (a Sand stroke's, built from the drawing before it): used once, then dropped. */
const preset = new WeakMap<object, MeshTessellation>();
export const presetTessellation = (m: RawMesh, t: MeshTessellation) => void preset.set(m, t);

export function faceTessellation(m: RawMesh): MeshTessellation {
  const given = preset.get(m);
  if (given) {
    preset.delete(m);
    return given;
  }
  const P = m.positions, n = P.length / 9, faces = facesOf(m);
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => faces[a] - faces[b] || a - b);
  const index = new Map<string, number>(), V: number[] = [], N: number[] = [], T = new Uint32Array(n * 3);
  const faceGroups: { start: number; count: number; faceId: number }[] = [];
  for (let k = 0; k < n; k++) {
    const t = order[k], f = faces[t], nt = triNormal(P, t);
    if (!faceGroups.length || faceGroups[faceGroups.length - 1].faceId !== f) faceGroups.push({ start: k * 3, count: 0, faceId: f });
    faceGroups[faceGroups.length - 1].count += 3;
    // (area-weighted: the cross product's length is twice the area)
    const i = t * 9;
    const area = Math.hypot(
      (P[i + 4] - P[i + 1]) * (P[i + 8] - P[i + 2]) - (P[i + 5] - P[i + 2]) * (P[i + 7] - P[i + 1]),
      (P[i + 5] - P[i + 2]) * (P[i + 6] - P[i]) - (P[i + 3] - P[i]) * (P[i + 8] - P[i + 2]),
      (P[i + 3] - P[i]) * (P[i + 7] - P[i + 1]) - (P[i + 4] - P[i + 1]) * (P[i + 6] - P[i]),
    );
    for (let c = 0; c < 3; c++) {
      const x = P[i + c * 3], y = P[i + c * 3 + 1], z = P[i + c * 3 + 2];
      const key = `${f}:${Math.round(x * 1e5)},${Math.round(y * 1e5)},${Math.round(z * 1e5)}`;
      let v = index.get(key);
      if (v === undefined) {
        index.set(key, (v = V.length / 3));
        V.push(x, y, z);
        N.push(0, 0, 0);
      }
      N[v * 3] += nt[0] * area;
      N[v * 3 + 1] += nt[1] * area;
      N[v * 3 + 2] += nt[2] * area;
      T[k * 3 + c] = v;
    }
  }
  // A corner where a face folds sharply on itself (a cone's tip): its normal the triangle's own would be better, but
  // the average is fine for drawing.
  for (let v = 0; v < N.length; v += 3) {
    const l = Math.hypot(N[v], N[v + 1], N[v + 2]) || 1;
    N[v] /= l;
    N[v + 1] /= l;
    N[v + 2] /= l;
  }
  return { faces: { vertices: Float32Array.from(V), normals: Float32Array.from(N), triangles: T, faceGroups, soupOrder: Uint32Array.from(order) }, edges: edgeLines(m) };
}

/** A face's direction and middle near a point: from its triangles round there (see faceLook). */
type FaceLook = (t: number, at: V3) => { n: V3; c: V3 };

/**
 * How a face lies near a point on its rim: the area-weighted normal and centre of its triangles within `R` of there,
 * found from triangle `t` outwards (up to 200). Thin slivers — a filled gap's, a noisy STL's — hardly count, so one
 * odd triangle beside an edge doesn't tilt the round.
 */
function faceLook(m: RawMesh, R: number): FaceLook {
  const P = m.positions, faces = facesOf(m), n = P.length / 9, { corners } = weld(P);
  const around = new Map<number, number[]>();
  for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) (around.get(corners[t * 3 + k]) ?? around.set(corners[t * 3 + k], []).get(corners[t * 3 + k])!).push(t);
  const centre = (t: number): V3 => [(P[t * 9] + P[t * 9 + 3] + P[t * 9 + 6]) / 3, (P[t * 9 + 1] + P[t * 9 + 4] + P[t * 9 + 7]) / 3, (P[t * 9 + 2] + P[t * 9 + 5] + P[t * 9 + 8]) / 3];
  return (t0, at) => {
    const f = faces[t0], seen = new Set([t0]), queue = [t0];
    let N: V3 = [0, 0, 0], C: V3 = [0, 0, 0], W = 0;
    while (queue.length && seen.size <= 200) {
      const t = queue.shift()!, i = t * 9;
      const u: V3 = [P[i + 3] - P[i], P[i + 4] - P[i + 1], P[i + 5] - P[i + 2]], v: V3 = [P[i + 6] - P[i], P[i + 7] - P[i + 1], P[i + 8] - P[i + 2]];
      const nn = cross(u, v), area = Math.hypot(...nn) / 2;
      N = add(N, mul(nn, 0.5)); // (|cross| / 2 = the area: an area-weighted normal)
      C = add(C, mul(centre(t), area));
      W += area;
      for (let k = 0; k < 3; k++)
        for (const o of around.get(corners[t * 3 + k]) ?? []) {
          if (seen.has(o) || faces[o] !== f) continue;
          seen.add(o);
          if (Math.hypot(...sub(centre(o), at)) <= R) queue.push(o);
        }
    }
    return W > 0 && Math.hypot(...N) > 0 ? { n: unit(N), c: mul(C, 1 / W) } : { n: triNormal(P, t0), c: centre(t0) };
  };
}

/**
 * Edge segments joined into chains where they meet end to end (two and no more at a point) — several edges in one
 * chain if they run on from each other: an arm's top rim along its round side, its end, a chamfer's strip — so one
 * cutter is swept round it all, not one per edge with steps where they meet. Faces A / B: whichever face lies on the
 * same side as the segment before (the top face stays A, the face below changes along the chain).
 */
function chainsOf(m: RawMesh, id: number, segs: { a: V3; b: V3; tA: number; tB: number }[], look?: FaceLook): Chain[] {
  const P = m.positions;
  const key = (p: V3) => `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)},${Math.round(p[2] * 1e5)}`;
  const at = new Map<string, number[]>();
  segs.forEach((s, i) => {
    for (const p of [s.a, s.b]) {
      const k = key(p), l = at.get(k);
      if (l) l.push(i);
      else at.set(k, [i]);
    }
  });
  const centre = (t: number): V3 => [(P[t * 9] + P[t * 9 + 3] + P[t * 9 + 6]) / 3, (P[t * 9 + 1] + P[t * 9 + 4] + P[t * 9 + 7]) / 3, (P[t * 9 + 2] + P[t * 9 + 5] + P[t * 9 + 8]) / 3];
  const used = new Uint8Array(segs.length), out: Chain[] = [];
  const info = (i: number, prev?: Chain["segs"][number]) => {
    const s = segs[i], mid = mul(add(s.a, s.b), 0.5);
    const a = look ? look(s.tA, mid) : { n: triNormal(P, s.tA), c: centre(s.tA) }, b = look ? look(s.tB, mid) : { n: triNormal(P, s.tB), c: centre(s.tB) };
    const x = { nA: a.n, nB: b.n, inA: a.c, inB: b.c };
    // (A on the side the previous segment's A was: its normal the nearer)
    if (prev && dot(prev.nA, x.nB) + dot(prev.nB, x.nA) > dot(prev.nA, x.nA) + dot(prev.nB, x.nB)) return { nA: x.nB, nB: x.nA, inA: x.inB, inB: x.inA };
    return x;
  };
  for (let s0 = 0; s0 < segs.length; s0++) {
    if (used[s0]) continue;
    // Walk back to an end first (or round to the start: closed)
    let start = s0, from = key(segs[s0].a);
    for (let guard = 0; guard < segs.length; guard++) {
      const all = at.get(from) ?? [], nb = all.filter((i) => i !== start && !used[i]);
      if (all.length !== 2 || nb.length !== 1 || nb[0] === s0) break; // (an end, or three or more meeting: a corner)
      start = nb[0];
      from = key(segs[start].a) === from ? key(segs[start].b) : key(segs[start].a);
    }
    // Then forward from `from`
    const pts: V3[] = [], segInfo: Chain["segs"] = [];
    let cur = start, p = from;
    const first = segs[start];
    pts.push(key(first.a) === from ? first.a : first.b);
    while (cur >= 0 && !used[cur]) {
      used[cur] = 1;
      const s = segs[cur], other = key(s.a) === p ? s.b : s.a;
      pts.push(other);
      segInfo.push(info(cur, segInfo[segInfo.length - 1]));
      p = key(other);
      const all = at.get(p) ?? [], nb = all.filter((i) => !used[i]);
      cur = all.length === 2 && nb.length === 1 ? nb[0] : -1;
    }
    const closed = pts.length > 2 && key(pts[0]) === key(pts[pts.length - 1]);
    out.push({ id, pts, closed, segs: segInfo });
  }
  return out;
}

// ---------------------------------------------------------------- vector bits

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => mul(a, 1 / (Math.hypot(...a) || 1));
/** `a` with its part along unit `t` taken out, made length 1. */
const across = (a: V3, t: V3): V3 => unit(sub(a, mul(t, dot(a, t))));

// ---------------------------------------------------------------- Manifold in / out

/** Face numbers given to the tools' faces (cutters, the cut box): above any mesh's own. */
const TOOL_FACE = 1 << 20;

function toManifold(m: RawMesh, faces: Uint32Array, what: string): Manifold {
  const w = M(), { verts, corners } = weld(m.positions);
  // (triangles squashed to a line or point by the weld: left out)
  const keep: number[] = [];
  for (let t = 0; t < corners.length / 3; t++) {
    const a = corners[t * 3], b = corners[t * 3 + 1], c = corners[t * 3 + 2];
    if (a !== b && b !== c && a !== c) keep.push(t);
  }
  const triVerts = new Uint32Array(keep.length * 3), faceID = new Uint32Array(keep.length);
  keep.forEach((t, k) => {
    triVerts.set(corners.subarray(t * 3, t * 3 + 3), k * 3);
    faceID[k] = faces[t];
  });
  const mesh = new w.Mesh({ numProp: 3, vertProperties: verts, triVerts, faceID });
  mesh.merge();
  try {
    return new w.Manifold(mesh);
  } catch (e) {
    const status = (e as { code?: string }).code ?? String(e);
    throw new Error(status === "NotManifold" ? `${what} isn't closed (gaps or loose triangles in the mesh) — the mesh tools need a closed mesh` : `${what}: Manifold can't read this mesh (${status})`);
  }
}

/**
 * Manifold's result as a mesh: its own faces' numbers kept (those it was given, up to `keepBelow`), new faces (the tools')
 * numbered on from the highest. Null if it came out empty.
 */
function fromManifold(man: Manifold, keepBelow: number): { positions: Float32Array; faceIds: Uint32Array } | null {
  const mesh = man.getMesh(), T = mesh.triVerts, V = mesh.vertProperties, np = mesh.numProp, n = T.length / 3;
  if (!n) return null;
  const positions = new Float32Array(n * 9), faceIds = new Uint32Array(n);
  const src = mesh.faceID && mesh.faceID.length === n ? mesh.faceID : new Uint32Array(n);
  let top = 0;
  for (let t = 0; t < n; t++) if (src[t] < keepBelow && src[t] > top) top = src[t];
  const fresh = new Map<number, number>();
  for (let t = 0; t < n; t++) {
    for (let c = 0; c < 3; c++) {
      const v = T[t * 3 + c];
      positions[t * 9 + c * 3] = V[v * np];
      positions[t * 9 + c * 3 + 1] = V[v * np + 1];
      positions[t * 9 + c * 3 + 2] = V[v * np + 2];
    }
    const f = src[t];
    if (f > 0 && f < keepBelow) faceIds[t] = f;
    else {
      let g = fresh.get(f);
      if (g === undefined) fresh.set(f, (g = ++top));
      faceIds[t] = g;
    }
  }
  if (top > MAX_FACES) {
    // (numbered past what edge ids hold: all numbered again, 1, 2, 3…)
    const again = new Map<number, number>();
    for (let t = 0; t < n; t++) {
      let g = again.get(faceIds[t]);
      if (g === undefined) again.set(faceIds[t], (g = Math.min(again.size + 1, MAX_FACES)));
      faceIds[t] = g;
    }
  }
  return { positions, faceIds };
}

/** An indexed tool mesh (cutter, box) as a Manifold: its triangles turned outwards if they came inside out. */
function toolManifold(verts: number[], tris: number[], faces: number[]): Manifold {
  const w = M();
  // (signed volume: negative = inside out)
  let vol = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t] * 3, b = tris[t + 1] * 3, c = tris[t + 2] * 3;
    vol += dot([verts[a], verts[a + 1], verts[a + 2]], cross([verts[b], verts[b + 1], verts[b + 2]], [verts[c], verts[c + 1], verts[c + 2]]));
  }
  if (vol < 0) for (let t = 0; t < tris.length; t += 3) [tris[t + 1], tris[t + 2]] = [tris[t + 2], tris[t + 1]];
  const mesh = new w.Mesh({ numProp: 3, vertProperties: Float32Array.from(verts), triVerts: Uint32Array.from(tris), faceID: Uint32Array.from(faces) });
  mesh.merge();
  try {
    return new w.Manifold(mesh);
  } catch (e) {
    throw new Error(`the cutter came out broken (${(e as { code?: string }).code ?? e}) — try a smaller size`);
  }
}

function bounds(P: Float32Array): [V3, V3] {
  const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], P[i + k]);
      hi[k] = Math.max(hi[k], P[i + k]);
    }
  return [lo, hi];
}

const keepOf = (faces: Uint32Array) => {
  let top = 0;
  for (const f of faces) if (f > top) top = f;
  return top + 1;
};

// ---------------------------------------------------------------- closing gaps

/**
 * The mesh with its holes filled: each loop of open edges zipped shut, shortest way across first — the thin gaps
 * along a tolerant solid's B-spline faces (faces meeting up to ~0.5 mm apart, each meshed from its own surface), a
 * face OpenCascade couldn't mesh. A fill takes the face of the triangle beside its first edge. Null if nothing's open.
 */
export function closeGaps(m: RawMesh): { positions: Float32Array; faceIds: Uint32Array; filled: number; loops: number } | null {
  const P = m.positions, faces = facesOf(m), n = P.length / 9;
  const { verts, corners } = weld(P), nv = verts.length / 3;
  // Directed edges a → b of the triangles; an open one has no b → a
  const half = new Map<number, number>(); // a · nv + b → triangle
  for (let t = 0; t < n; t++)
    for (let k = 0; k < 3; k++) {
      const a = corners[t * 3 + k], b = corners[t * 3 + ((k + 1) % 3)];
      if (a !== b) half.set(a * nv + b, t);
    }
  const next = new Map<number, number[]>(), faceAt = new Map<number, number>(); // (open edges: a → [b…], its triangle's face)
  for (const [key, t] of half) {
    const a = Math.floor(key / nv), b = key % nv;
    if (half.has(b * nv + a)) continue;
    (next.get(a) ?? next.set(a, []).get(a)!).push(b);
    faceAt.set(key, faces[t]);
  }
  if (!next.size) return null;
  const V = (i: number): V3 => [verts[i * 3], verts[i * 3 + 1], verts[i * 3 + 2]];
  const dist = (a: number, b: number) => Math.hypot(...sub(V(a), V(b)));
  const out: number[] = Array.from(P), outF: number[] = Array.from(faces);
  let filled = 0, loops = 0;
  const used = new Set<number>();
  for (const start of next.keys()) {
    for (const b0 of next.get(start)!) {
      if (used.has(start * nv + b0)) continue;
      // Walk the loop along open edges (at a point several leave: the one turning least is fine — any closes it)
      const loop = [start];
      let a = start, b = b0, guard = 0;
      used.add(a * nv + b);
      while (b !== start && guard++ < 1e6) {
        loop.push(b);
        const cand = (next.get(b) ?? []).filter((c) => !used.has(b * nv + c));
        if (!cand.length) break;
        const c = cand.length === 1 ? cand[0] : cand.reduce((x, y) => (dist(a, x) > dist(a, y) ? x : y));
        used.add(b * nv + c);
        [a, b] = [b, c];
      }
      if (b !== start || loop.length < 3) continue;
      loops++;
      const face = faceAt.get(loop[0] * nv + loop[1]) ?? 1;
      // Zip: cut off the ear with the shortest way across, again and again (a thin gap closes like a zip)
      const L = loop.slice();
      while (L.length > 3) {
        let best = 0, bd = Infinity;
        for (let i = 0; i < L.length; i++) {
          const d = dist(L[(i - 1 + L.length) % L.length], L[(i + 1) % L.length]);
          if (d < bd) [best, bd] = [i, d];
        }
        const pa = L[(best - 1 + L.length) % L.length], pb = L[best], pc = L[(best + 1) % L.length];
        out.push(...V(pc), ...V(pb), ...V(pa)); // (wound against the loop: the open edges a → b get their b → a)
        outF.push(face);
        filled++;
        L.splice(best, 1);
      }
      out.push(...V(L[2]), ...V(L[1]), ...V(L[0]));
      outF.push(face);
      filled++;
    }
  }
  return { positions: Float32Array.from(out), faceIds: Uint32Array.from(outF), filled, loops };
}

// ---------------------------------------------------------------- Sand

/**
 * Sandpaper: the mesh smoothed inside a ball (centre, radius R) — full strength in its middle, fading to nothing at its
 * rim. The triangles there are first split finer (edges down to about R / 30, so a big flat triangle can bend), then
 * smoothed (Taubin: a step in, a slightly bigger one out — shrinks nothing): notches and jagged bits go, gentle shape
 * stays. Points only move (and triangles split, shared edges alike), so the mesh stays closed; faces kept.
 */
export function sandMesh(m: RawMesh, centre: V3, R: number, strength: number, opts: { rounds?: number; sanded?: number; edge?: number } = {}): { positions: Float32Array; faceIds: Uint32Array } {
  if (!(R > 0)) throw new Error("Sand: the area has no size");
  const faces = facesOf(m), { verts, corners } = weld(m.positions);
  const V: number[] = Array.from(verts);
  let T: number[] = Array.from(corners), F: number[] = Array.from(faces);
  const pos = (i: number): V3 => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
  const within = (p: V3, k = 1) => Math.hypot(p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]) < R * k;
  // Split: edges longer than L near the ball at their middle (both triangles on an edge split alike: still closed)
  const L = opts.edge ?? Math.max(R / 30, 0.02);
  for (let round = 0; round < 8; round++) {
    const mids = new Map<string, number>();
    const mid = (a: number, b: number): number | undefined => mids.get(a < b ? `${a},${b}` : `${b},${a}`);
    for (let t = 0; t < T.length; t += 3)
      for (let k = 0; k < 3; k++) {
        const a = T[t + k], b = T[t + ((k + 1) % 3)], pa = pos(a), pb = pos(b), c = mul(add(pa, pb), 0.5);
        // (an edge passing through the ball, not just one with its middle in it: a big flat triangle's long edges)
        const ab = sub(pb, pa), l2 = dot(ab, ab), f = l2 > 0 ? Math.max(0, Math.min(1, dot(sub(centre, pa), ab) / l2)) : 0;
        if (l2 <= L * L || !within(add(pa, mul(ab, f)), 1.15)) continue;
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        if (!mids.has(key)) {
          mids.set(key, V.length / 3);
          V.push(...c);
        }
      }
    if (!mids.size) break;
    const NT: number[] = [], NF: number[] = [];
    const tri = (a: number, b: number, c: number, f: number) => {
      NT.push(a, b, c);
      NF.push(f);
    };
    for (let t = 0; t < T.length; t += 3) {
      const v = [T[t], T[t + 1], T[t + 2]], f = F[t / 3];
      const m3 = [mid(v[0], v[1]), mid(v[1], v[2]), mid(v[2], v[0])], n = m3.filter((x) => x !== undefined).length;
      if (n === 0) tri(v[0], v[1], v[2], f);
      else if (n === 3) {
        const [ab, bc, ca] = m3 as number[];
        tri(v[0], ab, ca, f), tri(ab, v[1], bc, f), tri(ca, bc, v[2], f), tri(ab, bc, ca, f);
      } else {
        // (turned so the first split edge is a → b)
        const k = n === 1 ? m3.findIndex((x) => x !== undefined) : m3.findIndex((x, i) => x !== undefined && m3[(i + 1) % 3] !== undefined);
        const a = v[k], b = v[(k + 1) % 3], c = v[(k + 2) % 3], ab = m3[k]!;
        if (n === 1) tri(a, ab, c, f), tri(ab, b, c, f);
        else {
          const bc = m3[(k + 1) % 3]!;
          tri(ab, b, bc, f);
          // (the quad a, ab, bc, c: cut along its shorter diagonal)
          if (Math.hypot(...sub(pos(a), pos(bc))) < Math.hypot(...sub(pos(ab), pos(c)))) tri(a, ab, bc, f), tri(a, bc, c, f);
          else tri(a, ab, c, f), tri(ab, bc, c, f);
        }
      }
    }
    T = NT;
    F = NF;
  }
  // Then: edges flipped towards well-shaped triangles, and rounds of smoothing — each point slid along the surface to
  // even its triangles out, and moved along its normal only to sand (Taubin: in, then a little further out — no
  // shrinking); plain smoothing on thin triangles slid points sideways into ripples and folds
  const P = Float64Array.from(V), nv = V.length / 3;
  // (points move inside 85 % of the radius — full strength inside 55 %, fading out — while collapsing and flipping
  // reach the whole ball: a sliver next to a moved point can always be cleared; moved right up to the rim, a sliver
  // with a corner just outside folded)
  const weight = new Float64Array(nv), edit = new Uint8Array(nv);
  for (let i = 0; i < nv; i++) {
    const d = Math.hypot(P[i * 3] - centre[0], P[i * 3 + 1] - centre[1], P[i * 3 + 2] - centre[2]) / R;
    if (d >= 1) continue;
    edit[i] = 1;
    if (d >= 0.85) continue;
    const x = Math.min(1, (0.85 - d) / 0.3);
    weight[i] = x * x * (3 - 2 * x);
  }
  const pt = (i: number): V3 => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
  const flips = () => {
    // Directed edge a → b → its triangle and corner; flip a shared edge when the two angles across it add up to more
    // than 180° (Delaunay), both triangles in the ball, the new edge not there already
    for (let pass = 0; pass < 4; pass++) {
      const half = new Map<string, number>();
      for (let t = 0; t < T.length; t += 3) for (let k = 0; k < 3; k++) half.set(`${T[t + k]},${T[t + ((k + 1) % 3)]}`, t + k);
      let flipped = 0;
      const angle = (o: number, a: number, b: number) => {
        const u = sub(pt(a), pt(o)), v = sub(pt(b), pt(o)), l = Math.hypot(...u) * Math.hypot(...v);
        return l > 0 ? Math.acos(Math.max(-1, Math.min(1, dot(u, v) / l))) : 0;
      };
      const done = new Set<number>();
      for (let t = 0; t < T.length; t += 3) {
        if (done.has(t)) continue;
        for (let k = 0; k < 3; k++) {
          const a = T[t + k], b = T[t + ((k + 1) % 3)], c = T[t + ((k + 2) % 3)];
          if (!edit[a] && !edit[b]) continue;
          const h = half.get(`${b},${a}`);
          if (h === undefined) continue;
          const t2 = h - (h % 3);
          if (done.has(t2) || t2 === t) continue;
          const d = T[t2 + ((h % 3) + 2) % 3];
          if (d === c || half.has(`${c},${d}`) || half.has(`${d},${c}`)) continue;
          if (angle(c, a, b) + angle(d, b, a) <= Math.PI + 1e-6) continue;
          // (the new pair must face the same way as the old: no fold)
          const n1 = cross(sub(pt(b), pt(a)), sub(pt(c), pt(a))), n2 = cross(sub(pt(a), pt(b)), sub(pt(d), pt(b)));
          const m1 = cross(sub(pt(d), pt(c)), sub(pt(a), pt(c))), m2 = cross(sub(pt(c), pt(d)), sub(pt(b), pt(d)));
          const nOld = add(n1, n2);
          if (dot(m1, nOld) <= 0 || dot(m2, nOld) <= 0) continue;
          // (a b c + b a d → c a d + d b c: the same winding)
          const f1 = F[t / 3], f2 = F[t2 / 3];
          T[t] = c, T[t + 1] = a, T[t + 2] = d;
          T[t2] = d, T[t2 + 1] = b, T[t2 + 2] = c;
          F[t2 / 3] = f1 === f2 ? f2 : f1;
          done.add(t), done.add(t2);
          flipped++;
          break;
        }
      }
      if (!flipped) break;
    }
  };
  const smoothRounds = (rounds: number) => {
    const nbr: number[][] = Array.from({ length: nv }, () => []), tris: number[][] = Array.from({ length: nv }, () => []);
    for (let t = 0; t < T.length; t += 3)
      for (let k = 0; k < 3; k++) {
        const a = T[t + k], b = T[t + ((k + 1) % 3)];
        tris[a].push(t);
        if (!nbr[a].includes(b)) nbr[a].push(b);
        if (!nbr[b].includes(a)) nbr[b].push(a);
      }
    const moving = [...Array(nv).keys()].filter((i) => weight[i] > 0 && nbr[i].length);
    const normalAt = (i: number): V3 => {
      let n: V3 = [0, 0, 0];
      for (const t of tris[i]) n = add(n, cross(sub(pt(T[t + 1]), pt(T[t])), sub(pt(T[t + 2]), pt(T[t]))));
      return unit(n);
    };
    const step = (f: number, slide: number) => {
      const next = moving.map((i) => {
        let c: V3 = [0, 0, 0];
        for (const o of nbr[i]) c = add(c, pt(o));
        const d = sub(mul(c, 1 / nbr[i].length), pt(i)), n = normalAt(i), dn = dot(d, n);
        const along = sub(d, mul(n, dn)), w = weight[i];
        return add(pt(i), add(mul(along, slide * w), mul(n, f * dn * w)));
      });
      moving.forEach((i, j) => P.set(next[j], i * 3));
    };
    for (let r = 0; r < rounds; r++) {
      step(0.5, 0.5);
      step(-0.53, 0);
    }
  };
  // Collapse: edges much shorter than L (and the shortest edge of a sliver) in the ball merged to their middle — a jagged
  // spike (a thin wedge) disappears instead of being squashed into a fold; only where the mesh stays closed (the two
  // ends share just the two points across the edge) and no triangle round it turns over. Gone triangles: removed.
  const collapse = () => {
    for (let pass = 0; pass < 6; pass++) {
      const nbr = new Map<number, Set<number>>(), tris = new Map<number, number[]>();
      for (let t = 0; t < T.length; t += 3) {
        if (T[t] < 0) continue;
        for (let k = 0; k < 3; k++) {
          const a = T[t + k], b = T[t + ((k + 1) % 3)];
          (nbr.get(a) ?? nbr.set(a, new Set()).get(a)!).add(b);
          (nbr.get(b) ?? nbr.set(b, new Set()).get(b)!).add(a);
          (tris.get(a) ?? tris.set(a, []).get(a)!).push(t);
        }
      }
      const touched = new Set<number>();
      let merged = 0;
      for (let t = 0; t < T.length; t += 3) {
        if (T[t] < 0) continue;
        const v = [T[t], T[t + 1], T[t + 2]];
        if (v.some((x) => touched.has(x) || !edit[x])) continue;
        const len = [0, 1, 2].map((k) => Math.hypot(...sub(pt(v[k]), pt(v[(k + 1) % 3]))));
        const k = len.indexOf(Math.min(...len)), area = Math.hypot(...cross(sub(pt(v[1]), pt(v[0])), sub(pt(v[2]), pt(v[0])))) / 2;
        const quality = (4 * Math.sqrt(3) * area) / (len[0] ** 2 + len[1] ** 2 + len[2] ** 2 || 1); // (1: equilateral)
        if (len[k] > 0.4 * L && quality > 0.15) continue;
        const a = v[k], b = v[(k + 1) % 3];
        const common = [...nbr.get(a)!].filter((x) => nbr.get(b)!.has(x));
        if (common.length !== 2) continue;
        const m = mul(add(pt(a), pt(b)), 0.5);
        // (no triangle round a or b, kept, turning over with the new point)
        const ok = [...tris.get(a)!, ...tris.get(b)!].every((s) => {
          const w = [T[s], T[s + 1], T[s + 2]];
          if (w.includes(a) && w.includes(b)) return true;
          const before = cross(sub(pt(w[1]), pt(w[0])), sub(pt(w[2]), pt(w[0])));
          const q = w.map((x) => (x === a || x === b ? m : pt(x)));
          return dot(cross(sub(q[1], q[0]), sub(q[2], q[0])), before) > 0;
        });
        if (!ok) continue;
        P.set(m, a * 3);
        for (const s of tris.get(b)!) for (let j = 0; j < 3; j++) if (T[s + j] === b) T[s + j] = a;
        for (const s of [...tris.get(a)!, ...tris.get(b)!]) if (T[s] >= 0 && (T[s] === T[s + 1] || T[s + 1] === T[s + 2] || T[s] === T[s + 2])) T[s] = T[s + 1] = T[s + 2] = -1;
        for (const x of [a, b, ...nbr.get(a)!, ...nbr.get(b)!]) touched.add(x);
        merged++;
      }
      // (removed triangles dropped)
      const NT: number[] = [], NF: number[] = [];
      for (let t = 0; t < T.length; t += 3) if (T[t] >= 0) NT.push(T[t], T[t + 1], T[t + 2]), NF.push(F[t / 3]);
      T = NT;
      F = NF;
      if (!merged) break;
    }
  };
  // (the weakest still enough rounds to clear what collapsing leaves: below ~24, folds stayed at a notch)
  const total = opts.rounds ?? 20 + Math.round(Math.max(1, Math.min(10, strength))) * 6;
  collapse();
  flips();
  for (let done = 0; done < total; done += 4) {
    smoothRounds(Math.min(4, total - done));
    collapse();
    flips();
  }
  // The sanded middle (full strength) one new face: bits of the old faces left inside it drew little edge outlines
  const sanded = opts.sanded ?? F.reduce((x, f) => Math.max(x, f), 0) + 1;
  if (sanded <= MAX_FACES) for (let t = 0; t < T.length; t += 3) if (weight[T[t]] > 0.999 && weight[T[t + 1]] > 0.999 && weight[T[t + 2]] > 0.999) F[t / 3] = sanded;
  // …and in the fade round it, little islands of a face (under 16 triangles) given the face round them
  {
    const edgeTri = new Map<string, number[]>();
    for (let t = 0; t < T.length; t += 3)
      for (let k = 0; k < 3; k++) {
        const a = T[t + k], b = T[t + ((k + 1) % 3)], key = a < b ? `${a},${b}` : `${b},${a}`;
        (edgeTri.get(key) ?? edgeTri.set(key, []).get(key)!).push(t / 3);
      }
    const across = (t: number) => {
      const out: number[] = [];
      for (let k = 0; k < 3; k++) {
        const a = T[t * 3 + k], b = T[t * 3 + ((k + 1) % 3)];
        for (const o of edgeTri.get(a < b ? `${a},${b}` : `${b},${a}`) ?? []) if (o !== t) out.push(o);
      }
      return out;
    };
    const seen = new Uint8Array(T.length / 3);
    for (let t0 = 0; t0 < T.length / 3; t0++) {
      if (seen[t0] || !(edit[T[t0 * 3]] || edit[T[t0 * 3 + 1]] || edit[T[t0 * 3 + 2]])) continue;
      const island = [t0], f = F[t0];
      seen[t0] = 1;
      for (let i = 0; i < island.length && island.length < 16; i++)
        for (const o of across(island[i])) if (!seen[o] && F[o] === f) (seen[o] = 1), island.push(o);
      if (island.length >= 16) continue;
      const round = new Map<number, number>();
      for (const t of island) for (const o of across(t)) if (F[o] !== f) round.set(F[o], (round.get(F[o]) ?? 0) + 1);
      if (!round.size) continue;
      const to = [...round].reduce((x, y) => (y[1] > x[1] ? y : x))[0];
      for (const t of island) F[t] = to;
    }
  }
  const n = T.length / 3, positions = new Float32Array(n * 9);
  for (let c = 0; c < T.length; c++) for (let k = 0; k < 3; k++) positions[c * 3 + k] = P[T[c] * 3 + k];
  return { positions, faceIds: Uint32Array.from(F) };
}

// ---------------------------------------------------------------- Sand strokes (the brush)

/**
 * One Sand brush stroke on a mesh, dab by dab, at a cost set by the brush, not the mesh: its triangles in a grid once
 * (cells about the brush's reach), each dab taking just those near it out (marked removed — nothing copied) together with
 * the stroke's own sanded triangles there, sanding them (sandMesh) and keeping the result in the stroke's patch.
 */
export class SandStroke {
  readonly faces: Uint32Array;
  readonly removed: Uint8Array;
  /** The stroke's sanded triangles (9 numbers each) and their faces. */
  patchP: number[] = [];
  patchF: number[] = [];
  /** Where the dabs were (and their reach): the end of the stroke redraws edges only there. */
  readonly dabs: { c: V3; reach: number }[] = [];
  private readonly grid = new Map<number, number[]>();
  private readonly big: number[] = [];
  private readonly seen: Int32Array;
  private stamp = 0;
  private readonly cell: number;

  constructor(readonly mesh: RawMesh, R: number, readonly sanded: number) {
    const P = mesh.positions, n = P.length / 9;
    this.faces = facesOf(mesh);
    this.removed = new Uint8Array(n);
    this.seen = new Int32Array(n);
    this.cell = Math.max(2.6 * R, 0.05);
    const c = this.cell;
    for (let t = 0; t < n; t++) {
      const i = t * 9;
      const x0 = Math.floor(Math.min(P[i], P[i + 3], P[i + 6]) / c), x1 = Math.floor(Math.max(P[i], P[i + 3], P[i + 6]) / c);
      const y0 = Math.floor(Math.min(P[i + 1], P[i + 4], P[i + 7]) / c), y1 = Math.floor(Math.max(P[i + 1], P[i + 4], P[i + 7]) / c);
      const z0 = Math.floor(Math.min(P[i + 2], P[i + 5], P[i + 8]) / c), z1 = Math.floor(Math.max(P[i + 2], P[i + 5], P[i + 8]) / c);
      // (a triangle over many cells — a long one across a flat face: looked at every dab instead)
      if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > 27) {
        this.big.push(t);
        continue;
      }
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
        const k = SandStroke.key(x, y, z), l = this.grid.get(k);
        if (l) l.push(t);
        else this.grid.set(k, [t]);
      }
    }
  }

  private static key(x: number, y: number, z: number): number {
    return ((x + 1e6) * 2e6 + (y + 1e6)) * 2e6 + (z + 1e6);
  }

  /** Whether the segment p–q passes within `reach` of `c`. */
  private static near(P: ArrayLike<number>, i: number, j: number, c: V3, r2: number): boolean {
    const ax = P[i] - c[0], ay = P[i + 1] - c[1], az = P[i + 2] - c[2];
    const ex = P[j] - P[i], ey = P[j + 1] - P[i + 1], ez = P[j + 2] - P[i + 2], l2 = ex * ex + ey * ey + ez * ez;
    const f = l2 > 0 ? Math.max(0, Math.min(1, -(ax * ex + ay * ey + az * ez) / l2)) : 0;
    const x = ax + f * ex, y = ay + f * ey, z = az + f * ez;
    return x * x + y * y + z * z <= r2;
  }

  private static touches(P: ArrayLike<number>, i: number, c: V3, r2: number): boolean {
    return SandStroke.near(P, i, i + 3, c, r2) || SandStroke.near(P, i + 3, i + 6, c, r2) || SandStroke.near(P, i + 6, i, c, r2);
  }

  /** The mesh's own triangles (not removed) with an edge within `reach` of `c`. */
  nearby(c: V3, reach: number): number[] {
    const P = this.mesh.positions, r2 = reach * reach, k = this.cell, out: number[] = [];
    const s = ++this.stamp;
    const take = (t: number) => {
      if (this.seen[t] === s || this.removed[t]) return;
      this.seen[t] = s;
      if (SandStroke.touches(P, t * 9, c, r2)) out.push(t);
    };
    for (let x = Math.floor((c[0] - reach) / k); x <= Math.floor((c[0] + reach) / k); x++)
      for (let y = Math.floor((c[1] - reach) / k); y <= Math.floor((c[1] + reach) / k); y++)
        for (let z = Math.floor((c[2] - reach) / k); z <= Math.floor((c[2] + reach) / k); z++) for (const t of this.grid.get(SandStroke.key(x, y, z)) ?? []) take(t);
    for (const t of this.big) take(t);
    return out;
  }

  /** One dab: returns the mesh's triangles it took out (to blank on screen). */
  dab(c: V3, R: number, rounds: number): number[] {
    const reach = 1.3 * R, r2 = reach * reach, P = this.mesh.positions;
    const own = this.nearby(c, reach);
    for (const t of own) this.removed[t] = 1;
    // (the stroke's own triangles there too)
    const keepP: number[] = [], keepF: number[] = [], takeP: number[] = [], takeF: number[] = [];
    for (let t = 0; t < this.patchF.length; t++) {
      const near = SandStroke.touches(this.patchP, t * 9, c, r2);
      const [dp, df] = near ? [takeP, takeF] : [keepP, keepF];
      for (let k = 0; k < 9; k++) dp.push(this.patchP[t * 9 + k]);
      df.push(this.patchF[t]);
    }
    for (const t of own) {
      for (let k = 0; k < 9; k++) takeP.push(P[t * 9 + k]);
      takeF.push(this.faces[t]);
    }
    this.dabs.push({ c, reach });
    if (!takeF.length) return own;
    const done = sandMesh({ positions: Float32Array.from(takeP), faceIds: Uint32Array.from(takeF) }, c, R, 1, { rounds, sanded: this.sanded, edge: Math.max(R / 8, 0.03) });
    for (let i = 0; i < done.positions.length; i++) keepP.push(done.positions[i]);
    for (let i = 0; i < done.faceIds.length; i++) keepF.push(done.faceIds[i]);
    this.patchP = keepP;
    this.patchF = keepF;
    return own;
  }

  /** The mesh after the stroke: its own triangles not removed (in their order), then the stroke's. */
  result(): { positions: Float32Array; faceIds: Uint32Array } {
    const P = this.mesh.positions, n = P.length / 9;
    let kept = 0;
    for (let t = 0; t < n; t++) if (!this.removed[t]) kept++;
    const positions = new Float32Array(kept * 9 + this.patchP.length), faceIds = new Uint32Array(kept + this.patchF.length);
    let k = 0;
    for (let t = 0; t < n; t++) {
      if (this.removed[t]) continue;
      positions.set(P.subarray(t * 9, t * 9 + 9), k * 9);
      faceIds[k++] = this.faces[t];
    }
    positions.set(this.patchP, kept * 9);
    faceIds.set(this.patchF, kept);
    return { positions, faceIds };
  }
}

/**
 * The drawing of a mesh after a Sand stroke, made from its drawing before (`old`, as on screen — removed triangles may be
 * blanked in it): the kept triangles' points and normals as they were, the stroke's triangles added (smooth within a face;
 * where they meet the kept ones, the old points reused — no shading seam), all sorted into face groups; edge lines kept
 * away from the stroke, worked out again near it. `result` is stroke.result() — its triangle order.
 */
export function strokeTessellation(old: MeshTessellation, stroke: SandStroke, result: { positions: Float32Array; faceIds: Uint32Array }): MeshTessellation {
  const oldT = old.faces.triangles, nOld = stroke.removed.length, faces = stroke.faces;
  const slot = new Int32Array(nOld);
  old.faces.soupOrder.forEach((t, k) => (slot[t] = k));
  // (the old points as they are — typed arrays, not copied into JS arrays; the stroke's new ones gathered apart)
  const OV = old.faces.vertices, nOldV = OV.length / 3, NV: number[] = [], NN: number[] = [];
  const vx = (v: number, k: number) => (v < nOldV ? OV[v * 3 + k] : NV[(v - nOldV) * 3 + k]);
  const key = (f: number, x: number, y: number, z: number) => `${f}:${Math.round(x * 1e5)},${Math.round(y * 1e5)},${Math.round(z * 1e5)}`;
  // Old points round the stroke (corners of removed triangles), by face and place: the patch's rim reuses them
  const oldAt = new Map<string, number>();
  for (let t = 0; t < nOld; t++) {
    if (!stroke.removed[t]) continue;
    for (let c = 0; c < 3; c++) {
      const v = oldT[slot[t] * 3 + c];
      oldAt.set(key(faces[t], vx(v, 0), vx(v, 1), vx(v, 2)), v);
    }
  }
  const kept = result.faceIds.length - stroke.patchF.length;
  const tri = new Uint32Array(result.faceIds.length * 3);
  // Kept triangles: their old corners
  let s = 0;
  for (let t = 0; t < nOld; t++) {
    if (stroke.removed[t]) continue;
    tri.set(oldT.subarray(slot[t] * 3, slot[t] * 3 + 3), s * 3);
    s++;
  }
  // The stroke's: new points (a face's corners at one place shared — smooth within it), old ones on the rim
  const P = stroke.patchP, fresh = new Map<string, number>();
  for (let t = 0; t < stroke.patchF.length; t++, s++) {
    const f = stroke.patchF[t], i = t * 9;
    const ux = P[i + 3] - P[i], uy = P[i + 4] - P[i + 1], uz = P[i + 5] - P[i + 2], vx = P[i + 6] - P[i], vy = P[i + 7] - P[i + 1], vz = P[i + 8] - P[i + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; // (area-weighted)
    for (let c = 0; c < 3; c++) {
      const x = P[i + c * 3], y = P[i + c * 3 + 1], z = P[i + c * 3 + 2], k = key(f, x, y, z);
      let v = oldAt.get(k);
      if (v === undefined) {
        v = fresh.get(k);
        if (v === undefined) {
          fresh.set(k, (v = nOldV + NV.length / 3));
          NV.push(x, y, z);
          NN.push(0, 0, 0);
        }
        const j = (v - nOldV) * 3;
        NN[j] += nx;
        NN[j + 1] += ny;
        NN[j + 2] += nz;
      }
      tri[s * 3 + c] = v;
    }
  }
  for (let j = 0; j < NN.length; j += 3) {
    const l = Math.hypot(NN[j], NN[j + 1], NN[j + 2]) || 1;
    NN[j] /= l;
    NN[j + 1] /= l;
    NN[j + 2] /= l;
  }
  const vertices = new Float32Array(OV.length + NV.length), normals = new Float32Array(OV.length + NN.length);
  vertices.set(OV);
  vertices.set(NV, OV.length);
  normals.set(old.faces.normals);
  normals.set(NN, OV.length);
  // Into face groups (counting sort by face)
  const F = result.faceIds, n = F.length;
  const count = new Map<number, number>();
  for (let t = 0; t < n; t++) count.set(F[t], (count.get(F[t]) ?? 0) + 1);
  const ids = [...count.keys()].sort((a, b) => a - b), at = new Map<number, number>(), faceGroups: MeshTessellation["faces"]["faceGroups"] = [];
  let pos = 0;
  for (const f of ids) {
    at.set(f, pos);
    faceGroups.push({ start: pos * 3, count: count.get(f)! * 3, faceId: f });
    pos += count.get(f)!;
  }
  const triangles = new Uint32Array(n * 3), soupOrder = new Uint32Array(n);
  for (let t = 0; t < n; t++) {
    const k = at.get(F[t])!;
    at.set(F[t], k + 1);
    triangles.set(tri.subarray(t * 3, t * 3 + 3), k * 3);
    soupOrder[k] = t;
  }
  void kept;
  // Edges: the old ones away from the stroke kept; near it, worked out again from the triangles there
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const d of stroke.dabs) for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], d.c[k] - d.reach)), (hi[k] = Math.max(hi[k], d.c[k] + d.reach));
  const inStroke = (x: number, y: number, z: number) =>
    x >= lo[0] && x <= hi[0] && y >= lo[1] && y <= hi[1] && z >= lo[2] && z <= hi[2] && stroke.dabs.some((d) => (x - d.c[0]) ** 2 + (y - d.c[1]) ** 2 + (z - d.c[2]) ** 2 <= d.reach * d.reach);
  const L = old.edges.lines, segs = new Map<number, number[]>();
  for (const g of old.edges.edgeGroups)
    for (let p = g.start; p + 1 < g.start + g.count; p += 2) {
      const a = p * 3, b = (p + 1) * 3;
      if (inStroke(L[a], L[a + 1], L[a + 2]) || inStroke(L[b], L[b + 1], L[b + 2])) continue;
      const l = segs.get(g.edgeId) ?? segs.set(g.edgeId, []).get(g.edgeId)!;
      for (let k = 0; k < 3; k++) l.push(L[a + k]);
      for (let k = 0; k < 3; k++) l.push(L[b + k]);
    }
  // (the triangles near the stroke: its own and the kept ones within a little more than its reach)
  const localP: number[] = Array.from(stroke.patchP), localF: number[] = Array.from(stroke.patchF), seen = new Set<number>();
  for (const d of stroke.dabs) for (const t of stroke.nearby(d.c, d.reach * 1.25)) {
    if (seen.has(t)) continue;
    seen.add(t);
    for (let k = 0; k < 9; k++) localP.push(stroke.mesh.positions[t * 9 + k]);
    localF.push(faces[t]);
  }
  for (const [id, list] of meshEdges({ positions: Float32Array.from(localP), faceIds: Uint32Array.from(localF) }))
    for (const g of list) {
      if (!g.sharp || !(inStroke(...g.a) || inStroke(...g.b))) continue;
      const l = segs.get(id) ?? segs.set(id, []).get(id)!;
      l.push(...g.a, ...g.b);
    }
  const lines: number[] = [], edgeGroups: MeshTessellation["edges"]["edgeGroups"] = [];
  for (const [id, l] of segs) {
    edgeGroups.push({ start: lines.length / 3, count: l.length / 3, edgeId: id });
    for (const x of l) lines.push(x);
  }
  return { faces: { vertices, normals, triangles, faceGroups, soupOrder }, edges: { lines, edgeGroups } };
}

// ---------------------------------------------------------------- Cut

/**
 * The mesh cut by the plane through `point` square to `normal`: its pieces on each side (normal's side: `above`), each
 * closed by a flat cap (a new face), largest first. Empty on a side the plane doesn't reach.
 */
export function cutMesh(m: RawMesh, point: V3, normal: V3, what: string): { above: RawMesh[]; below: RawMesh[] } {
  const faces = facesOf(m), keep = keepOf(faces);
  const man = toManifold(m, faces, what);
  // A box on the normal's side, its bottom on the plane (that face: the caps' number)
  const [lo, hi] = bounds(m.positions), L = 2 * Math.hypot(...sub(hi, lo)) + Math.hypot(...sub(point, mul(add(lo, hi), 0.5))) + 1;
  const n = unit(normal), u = across(Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], n), v = cross(n, u);
  const verts: number[] = [];
  for (const h of [0, L]) for (const [a, b] of [[-L, -L], [L, -L], [L, L], [-L, L]]) verts.push(...add(add(point, mul(u, a)), add(mul(v, b), mul(n, h))));
  // (bottom 0-3 seen from below clockwise… toolManifold turns it outwards if not)
  const tris = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
  const box = toolManifold(verts, tris, [TOOL_FACE, TOOL_FACE, ...new Array(10).fill(TOOL_FACE + 1)]);
  // (a plane along one of its faces leaves a sliver of nothing on that side: not a piece)
  const tiny = 1e-7 * Math.abs(man.volume());
  const pieces = (r: Manifold): RawMesh[] => {
    const parts = r.decompose().map((p) => ({ p, v: p.volume() })).sort((a, b) => b.v - a.v);
    const out = parts.filter(({ v }) => v > tiny).map(({ p }) => fromManifold(p, keep)).filter((x): x is { positions: Float32Array; faceIds: Uint32Array } => !!x);
    for (const { p } of parts) p.delete();
    r.delete();
    return out;
  };
  try {
    return { above: pieces(man.intersect(box)), below: pieces(man.subtract(box)) };
  } finally {
    man.delete();
    box.delete();
  }
}

/** The mesh's separate pieces (not touching), largest first — itself alone if it's one. */
export function meshPieces(m: RawMesh, what: string): RawMesh[] {
  const faces = facesOf(m), man = toManifold(m, faces, what), parts = man.decompose();
  man.delete();
  if (parts.length < 2) {
    for (const p of parts) p.delete();
    return [m];
  }
  // (specks of no volume — a few degenerate triangles an imported mesh carries: ~/test7.yddd's car had one, 0 mm³, and
  // its union with the bottle was refused as two pieces apart — dropped, as Cut drops them)
  const all = parts.map((p) => ({ p, v: p.volume() })).sort((a, b) => b.v - a.v), tiny = SPECK * all.reduce((t, x) => t + Math.abs(x.v), 0);
  const kept = all.filter(({ v }) => v > tiny);
  const out = kept.map(({ p }) => fromManifold(p, keepOf(faces))!);
  for (const p of parts) p.delete();
  return out.length ? out : [m];
}

/** A piece this small a part of the whole volume (or less) is a speck, not a piece. */
const SPECK = 1e-7;

// ---------------------------------------------------------------- Fillet / Chamfer

/**
 * The edges rounded (fillet, size = radius) or bevelled (chamfer, size = distance along each face): a cutter swept along
 * each — the strip between the faces and the round / bevel — taken away at an outside edge, added at an inside one.
 */
export function roundMeshEdges(kind: "fillet" | "chamfer", m: RawMesh, ids: Iterable<number>, size: number, what: string): RawMesh {
  if (!(size > 0)) throw new Error("the size must be greater than 0");
  const all = meshEdges(m), faces = facesOf(m), keep = keepOf(faces);
  const cut: Manifold[] = [], fill: Manifold[] = [];
  let toolFace = TOOL_FACE;
  try {
    // (all the edges' segments together: edges running on from each other make one chain)
    const segs = [...new Set(ids)].flatMap((id) => all.get(id) ?? []);
    {
      for (const ch of chainsOf(m, 0, segs, faceLook(m, Math.max(size, 0.3)))) {
        const t = cutter(kind, ch, size, toolFace);
        toolFace += 4;
        if (t) (t.outside ? cut : fill).push(t.man);
      }
    }
    if (!cut.length && !fill.length) throw new Error(`${what}: none of these edges can be ${kind === "fillet" ? "rounded" : "chamfered"} (the faces meet almost flat or fold back)`);
    let man = toManifold(m, faces, what);
    const w = M();
    if (cut.length) {
      const tool = w.Manifold.union(cut), next = man.subtract(tool);
      tool.delete();
      man.delete();
      man = next;
    }
    if (fill.length) {
      const next = w.Manifold.union([man, ...fill]);
      man.delete();
      man = next;
    }
    const out = fromManifold(man, keep);
    man.delete();
    if (!out) throw new Error(`${what}: nothing left — the ${kind === "fillet" ? "radius" : "distance"} is far too big`);
    return out;
  } finally {
    for (const x of [...cut, ...fill]) x.delete();
  }
}

/** One chain's cutter (or filler, at an inside edge), or null if its faces meet almost flat / fold back on themselves. */
function cutter(kind: "fillet" | "chamfer", ch: Chain, r: number, face: number): { man: Manifold; outside: boolean } | null {
  const nSeg = ch.segs.length;
  if (nSeg < 1) return null;
  const pts = ch.closed ? ch.pts.slice(0, -1) : ch.pts;
  // Each segment's own frame: its direction, its two faces' normals square to it, and directions into the faces
  const frames = ch.segs.map((x, k) => {
    const d = unit(sub(ch.pts[k + 1], ch.pts[k])), mid = mul(add(ch.pts[k], ch.pts[k + 1]), 0.5);
    return { d, nA: across(x.nA, d), nB: across(x.nB, d), dA: across(sub(x.inA, mid), d), dB: across(sub(x.inB, mid), d) };
  });
  // Outside edge (material between the faces less than half round): face A runs away behind face B
  let vote = 0;
  for (const f of frames) vote += dot(f.dA, f.nB) < 0 ? 1 : -1;
  const outside = vote >= 0, sg = outside ? 1 : -1;
  // Segments where the faces seem to meet almost flat or fold back (a sliver beside it): the nearest good segment's
  // faces, turned to this one; most of the chain like that — not an edge to round
  const bad = frames.map((f) => { const c = dot(f.nA, f.nB); return c < -0.985 || c > Math.cos((SMOOTH_DEG * Math.PI) / 180); });
  const good = bad.map((b, k) => (b ? -1 : k)).filter((k) => k >= 0);
  if (good.length < frames.length / 2) return null;
  frames.forEach((f, k) => {
    if (!bad[k]) return;
    const g = frames[good.reduce((x, y) => (Math.abs(y - k) < Math.abs(x - k) ? y : x))];
    Object.assign(f, { nA: across(g.nA, f.d), nB: across(g.nB, f.d), dA: across(g.dA, f.d), dB: across(g.dB, f.d) });
  });
  // The bend between the faces (largest along the chain) — the round's steps
  let maxTurn = 0;
  for (const f of frames) maxTurn = Math.max(maxTurn, Math.acos(Math.max(-1, Math.min(1, dot(f.nA, f.nB)))));
  const steps = kind === "fillet" ? Math.max(2, Math.ceil(maxTurn / ((6 * Math.PI) / 180))) : 1;
  type Frame = (typeof frames)[number];
  // A profile at point p in a segment's frame: qA, the round (or straight) to qB, then a point o past the edge — the
  // strip between the faces and the round, which the edge point lies inside
  const profile = (p: V3, f: Frame): V3[] => {
    const { nA, nB } = f, c = dot(nA, nB);
    const o = add(p, mul(unit(add(nA, nB)), sg * Math.max(0.25 * r, 0.02)));
    if (kind === "chamfer") {
      // (each face's direction away from the edge, in the face: square to its normal, towards the face's triangles)
      const tA = dot(cross(f.d, nA), f.dA) >= 0 ? cross(f.d, nA) : mul(cross(f.d, nA), -1);
      const tB = dot(cross(f.d, nB), f.dB) >= 0 ? cross(f.d, nB) : mul(cross(f.d, nB), -1);
      return [add(p, mul(tA, r)), add(p, mul(tB, r)), o];
    }
    const centre = sub(p, mul(add(nA, nB), (sg * r) / (1 + c)));
    const out: V3[] = [];
    const ang = Math.acos(Math.max(-1, Math.min(1, c))), sa = Math.sin(ang);
    for (let k = 0; k <= steps; k++) {
      // (slerp from nA to nB)
      const t = k / steps, u = add(mul(nA, Math.sin((1 - t) * ang) / sa), mul(nB, Math.sin(t * ang) / sa));
      out.push(add(centre, mul(u, sg * r)));
    }
    out.push(o);
    return out;
  };
  // Where two segments meet, each profile point mitred: where its line along the one segment meets its line along the
  // other (nearest approach) — a sharp turn's corner cut full size, as two cutters meeting at the bisector would
  const mitre = (a: V3, u: V3, b: V3, v: V3, p: V3): V3 => {
    const mid = mul(add(a, b), 0.5), uv = dot(u, v), den = 1 - uv * uv;
    if (den < 1e-3) return mid; // (running straight on)
    const w = sub(a, b), lam = (uv * dot(v, w) - dot(u, w)) / den, mu = dot(v, w) + lam * uv;
    const m = mul(add(add(a, mul(u, lam)), add(b, mul(v, mu))), 0.5);
    return Math.hypot(...sub(m, p)) > 6 * r ? mid : m; // (folding back on itself: not out to a spike)
  };
  const rings = pts.map((p, i) => {
    const before = ch.closed ? (i - 1 + nSeg) % nSeg : i - 1, after = i < nSeg ? i : -1;
    if (before < 0) return profile(p, frames[after]);
    if (after < 0) return profile(p, frames[before]);
    const P1 = profile(p, frames[before]), P2 = profile(p, frames[after]);
    return P1.map((q, j) => mitre(q, frames[before].d, P2[j], frames[after].d, p));
  });
  const K = rings[0].length;
  // Open ends: a cutter a little past each end, so it doesn't end flush with the faces there (a filler not: it would
  // stand out of the end face — flush, the union joins it cleanly)
  if (!ch.closed && outside) {
    const ext = 0.05 * r + 0.01;
    const d0 = frames[0].d, d1 = frames[nSeg - 1].d;
    rings.unshift(rings[0].map((q) => sub(q, mul(d0, ext))));
    rings.push(rings[rings.length - 1].map((q) => add(q, mul(d1, ext))));
  }
  const R = rings.length, verts: number[] = [], tris: number[] = [], faces: number[] = [];
  for (const ring of rings) for (const q of ring) verts.push(...q);
  const at = (i: number, j: number) => i * K + j;
  const segsAlong = ch.closed ? R : R - 1;
  for (let i = 0; i < segsAlong; i++) {
    const i2 = (i + 1) % R;
    for (let j = 0; j < K; j++) {
      const j2 = (j + 1) % K;
      tris.push(at(i, j), at(i2, j), at(i2, j2), at(i, j), at(i2, j2), at(i, j2));
      // (the round / bevel: between profile points 0 … K−2 — its own face; the rest the cutter's)
      const f = j < K - 2 ? face : face + 1;
      faces.push(f, f);
    }
  }
  if (!ch.closed) {
    // End caps: a fan from o (the profile is star-shaped from it)
    for (const [i, flip] of [[0, false], [R - 1, true]] as const)
      for (let j = 0; j < K - 2; j++) {
        if (flip) tris.push(at(i, K - 1), at(i, j + 1), at(i, j));
        else tris.push(at(i, K - 1), at(i, j), at(i, j + 1));
        faces.push(face + 2);
      }
  }
  return { man: toolManifold(verts, tris, faces), outside };
}

// ---------------------------------------------------------------- booleans

/**
 * A mesh with its near-duplicate points collapsed (edges under `tol` mm — Manifold's simplify): an exact boolean's
 * result (rustmesh) can keep two points 1e-6 mm apart where cuts cross, and the mesh tools weld at 1e-5 — Sand folded
 * there and left the spot rough (the Sand test's notch, cut by rustmesh: an edge of 9.5e-7 mm). Faces kept.
 */
export function tidyMesh(m: RawMesh, tol: number, what: string): { positions: Float32Array; faceIds: Uint32Array } {
  const faces = facesOf(m), man = toManifold(m, faces, what), lean = man.simplify(tol);
  man.delete();
  const out = fromManifold(lean, keepOf(faces));
  lean.delete();
  return out ?? { positions: m.positions, faceIds: faces };
}

// ---------------------------------------------------------------- Check / section (for the AI agents)

/**
 * A mesh's print report: edges used an odd number of times (gaps — an edge of 4 is surfaces touching, closed), its
 * volume, its pieces (Manifold's decompose — null if it isn't closed), and the area facing down past ~45° not lying on
 * the bed at `ground` (the same rule as the solids' check).
 */
export function meshReport(m: RawMesh, ground: number, what: string): { open: number; volume: number; pieces: { lo: V3; hi: V3; volume: number }[] | null; overhang: number } {
  const P = m.positions, { verts, corners } = weld(P), nv = verts.length / 3;
  let open = 0;
  for (const tris of edgeTris(corners, nv).values()) if (tris.length % 2) open++;
  let volume = 0, overhang = 0;
  for (let i = 0; i < P.length; i += 9) {
    volume += (P[i] * (P[i + 4] * P[i + 8] - P[i + 5] * P[i + 7]) - P[i + 1] * (P[i + 3] * P[i + 8] - P[i + 5] * P[i + 6]) + P[i + 2] * (P[i + 3] * P[i + 7] - P[i + 4] * P[i + 6])) / 6;
    const n = cross([P[i + 3] - P[i], P[i + 4] - P[i + 1], P[i + 5] - P[i + 2]], [P[i + 6] - P[i], P[i + 7] - P[i + 1], P[i + 8] - P[i + 2]]), len = Math.hypot(...n);
    // (45° itself prints: a little past it)
    if (!(len > 0) || n[2] / len > -0.72) continue;
    if (P[i + 2] < ground + 0.05 && P[i + 5] < ground + 0.05 && P[i + 8] < ground + 0.05) continue;
    overhang += len / 2;
  }
  let pieces: { lo: V3; hi: V3; volume: number }[] | null = null;
  if (!open) {
    try {
      const man = toManifold(m, facesOf(m), what), parts = man.decompose();
      man.delete();
      const all = parts.map((x) => {
        const b = x.boundingBox(), v = x.volume();
        x.delete();
        return { lo: [b.min[0], b.min[1], b.min[2]] as V3, hi: [b.max[0], b.max[1], b.max[2]] as V3, volume: v };
      }).sort((a, b) => b.volume - a.volume);
      // (specks of no volume not counted — see meshPieces)
      const tiny = SPECK * all.reduce((t, x) => t + Math.abs(x.volume), 0);
      pieces = all.filter((x) => x.volume > tiny);
    } catch {
      pieces = null;
    }
  }
  return { open, volume, pieces, overhang };
}

/**
 * The mesh cut by the plane square to axis `k` (0 x, 1 y, 2 z) at `at`: each triangle across it gives a line from point
 * to point, in the plane's (u, v) — u, v the other two axes in order — pointed round the cut by the triangle's normal,
 * so the area adds up from the lines alone (no joining them into outlines: a hole's lines run the other way).
 */
export function meshSection(m: RawMesh, k: number, at: number): { lines: [[number, number], [number, number]][]; area: number } {
  const P = m.positions, [ku, kv] = k === 0 ? [1, 2] : k === 1 ? [0, 2] : [0, 1], lines: [[number, number], [number, number]][] = [];
  let twice = 0;
  for (let i = 0; i < P.length; i += 9) {
    const pts: V3[] = [];
    for (let e = 0; e < 3; e++) {
      const a = i + e * 3, c = i + ((e + 1) % 3) * 3, da = P[a + k] - at, dc = P[c + k] - at;
      if ((da < 0 && dc >= 0) || (da >= 0 && dc < 0)) {
        const s2 = da / (da - dc);
        pts.push([P[a] + s2 * (P[c] - P[a]), P[a + 1] + s2 * (P[c + 1] - P[a + 1]), P[a + 2] + s2 * (P[c + 2] - P[a + 2])]);
      }
    }
    if (pts.length !== 2) continue;
    const n = cross([P[i + 3] - P[i], P[i + 4] - P[i + 1], P[i + 5] - P[i + 2]], [P[i + 6] - P[i], P[i + 7] - P[i + 1], P[i + 8] - P[i + 2]]);
    const ek: V3 = [0, 0, 0];
    ek[k] = 1;
    // (the line's way round: along the triangle's normal × the plane's)
    const d = cross(n, ek);
    let [p, q] = pts;
    if (dot(sub(q, p), d) < 0) [p, q] = [q, p];
    const pu: [number, number] = [p[ku], p[kv]], qu: [number, number] = [q[ku], q[kv]];
    lines.push([pu, qu]);
    twice += pu[0] * qu[1] - qu[0] * pu[1];
  }
  return { lines, area: Math.abs(twice) / 2 };
}

// ---------------------------------------------------------------- Shell

/**
 * Tube's other end on a mesh: the flat face `faceId` (an end) — the outermost flat face facing the other way (see
 * meshFaceToward), or null if the face isn't flat or nothing faces back.
 */
export function meshTubeOtherEnd(m: RawMesh, faceId: number): number | null {
  const faces = facesOf(m), P = m.positions;
  let n: V3 = [0, 0, 0], first: V3 | null = null;
  for (let tr = 0; tr < faces.length; tr++) {
    if (faces[tr] !== faceId) continue;
    const u = triNormal(P, tr);
    if (!u[0] && !u[1] && !u[2]) continue;
    if (first && dot(first, u) < 0.9998) return null; // (not flat)
    first ??= u;
    n = add(n, u);
  }
  if (!first) return null;
  const other = meshFaceToward(m, mul(unit(n), -1));
  return other === faceId ? null : other;
}

/**
 * Shell the slicer's way: the mesh cut in layers `h` apart along Z; each layer's inside outline is where its
 * neighbours' outlines within ±t all overlap, each moved in by √(t² − dz²) (a ball t across rolled round the inside of
 * the walls — floors, ceilings and slopes as thick as upright walls); the layers stood up as slabs again and taken away.
 * In 2D an outline moved in can't fold over: a part narrower than 2t (a thread, a fin) just stays solid, and the inside
 * comes out clean (in steps h high, like the print's own layers). Open faces: the solid first carried on past them (the
 * faces pushed out 2t as a plug), so the hollow runs out through them; none: a sealed hollow.
 */
export function shellLayers(m: RawMesh, open: ReadonlySet<number>, t: number, what: string, h: number): RawMesh & { layers: number; slabs: number } {
  if (!(t > 0)) throw new Error("thickness must be greater than 0");
  if (!(h > 0)) throw new Error("layer height must be greater than 0");
  // (at most half the wall: taller, a layer has no neighbours within t — the floor / top went, a hole — and a slope's
  // outline moves more than the wall within one slab: thin or open steps)
  h = Math.min(h, t / 2);
  const faces = facesOf(m), keep = keepOf(faces);
  if ([...faces].every((f) => open.has(f))) throw new Error(`${what}: nothing would be left — leave some faces closed`);
  const w = M(), man = toManifold(m, faces, what);
  const toFree: { delete(): void }[] = [];
  try {
    // The plug: the open faces pushed out along their normal by 2t (+ a hair in, so it overlaps the solid)
    let sliced = man;
    if (open.size) {
      const P = m.positions, { verts, corners } = weld(P), idx = new Map<number, number>(), pv: number[] = [], tris: number[] = [];
      const nrm = new Map<number, V3>();
      for (let tr = 0; tr < faces.length; tr++) {
        if (!open.has(faces[tr])) continue;
        const n = triNormal(P, tr);
        for (let k = 0; k < 3; k++) {
          const v = corners[tr * 3 + k];
          nrm.set(v, add(nrm.get(v) ?? [0, 0, 0], n));
        }
      }
      const L = 2 * t + 1, vs = [...nrm];
      for (const [v, n] of vs) {
        idx.set(v, pv.length / 3);
        pv.push(...add([verts[v * 3], verts[v * 3 + 1], verts[v * 3 + 2]], mul(unit(n), -0.01)));
      }
      const nb = pv.length / 3;
      for (const [v, n] of vs) pv.push(...add([verts[v * 3], verts[v * 3 + 1], verts[v * 3 + 2]], mul(unit(n), L)));
      // (the face turned over, its moved copy, walls along its border — triangle sides used once)
      const sides = new Map<string, [number, number]>();
      for (let tr = 0; tr < faces.length; tr++) {
        if (!open.has(faces[tr])) continue;
        const [a, b, c] = [0, 1, 2].map((k) => idx.get(corners[tr * 3 + k])!);
        if (a === b || b === c || a === c) continue;
        tris.push(a, c, b, a + nb, b + nb, c + nb);
        for (const [x, y] of [[a, b], [b, c], [c, a]]) {
          const kk = x < y ? `${x},${y}` : `${y},${x}`;
          if (sides.has(kk)) sides.delete(kk);
          else sides.set(kk, [x, y]);
        }
      }
      for (const [x, y] of sides.values()) tris.push(x, y, y + nb, x, y + nb, x + nb);
      const plug = toolManifold(pv, tris, new Array(tris.length / 3).fill(TOOL_FACE));
      toFree.push(plug);
      sliced = man.add(plug);
      toFree.push(sliced);
    }
    // The layers: outlines at each layer's middle
    const box = sliced.boundingBox(), z0 = box.min[2], z1 = box.max[2];
    const n = Math.ceil((z1 - z0) / h);
    if (n > 4000) throw new Error(`${what}: ${n} layers — make the layer height bigger`);
    const cs = Array.from({ length: n }, (_, i) => sliced.slice(z0 + h * (i + 0.5) + 1e-5));
    toFree.push(...cs);
    type CS = (typeof cs)[number];
    // Each layer's inside: its neighbours within ±t (above / below) moved in by √(t² − dz²), where they all overlap;
    // nothing there (past the ends, or a layer gone) leaves nothing — the floor / top t thick
    const k = Math.floor(t / h);
    const moved = cs.map((c) => Array.from({ length: k + 1 }, (_, q) => {
      if (c.isEmpty()) return null;
      const o = c.offset(-Math.sqrt(Math.max(0, t * t - (q * h) ** 2)), "Miter", 2);
      toFree.push(o);
      return o;
    }));
    // Layers nearly the same one after another (a bottle's plain body: hundreds) made one slab: while a layer keeps
    // within 0.1 % of the slab's area both ways, the slab goes on up — as where they all overlap, so never a wall thinner
    // than t (the bottle: 489 one-layer slabs took 142 s and 2.5 million triangles)
    const slabs: Manifold[] = [];
    let run: { r: CS; from: number; count: number } | null = null;
    const flush = () => {
      if (run) slabs.push(run.r.extrude(h * run.count).translate(0, 0, z0 + h * run.from));
      run = null;
    };
    for (let i = 0; i < n; i++) {
      const list = [];
      for (let j = i - k; j <= i + k; j++) {
        const o = j < 0 || j >= n ? null : moved[j][Math.abs(j - i)];
        if (!o) break;
        list.push(o);
      }
      const inside = list.length < 2 * k + 1 ? null : w.CrossSection.intersection(list);
      if (inside) toFree.push(inside);
      if (!inside || inside.isEmpty()) {
        flush();
        continue;
      }
      // (fewer points: an outline 0.01 mm off them — the bottle's rings made outlines thousands of points long)
      const lean = inside.simplify(0.01);
      toFree.push(lean);
      if (run) {
        const both = (run as { r: CS }).r.intersect(lean), a = (run as { r: CS }).r.area(), b = lean.area(), ab = both.area();
        toFree.push(both);
        if (a - ab <= 1e-3 * a && b - ab <= 1e-3 * b) {
          (run as { r: CS; count: number }).r = both;
          (run as { count: number }).count++;
          continue;
        }
        flush();
      }
      run = { r: lean, from: i, count: 1 };
    }
    flush();
    if (!slabs.length) throw new Error(`${what}: ${fmt(t)} mm is too thick for this shape — nothing is left inside`);
    const inner = w.Manifold.union(slabs);
    for (const x of slabs) x.delete();
    toFree.push(inner);
    const r = man.subtract(inner), out = fromManifold(r, keep);
    r.delete();
    if (!out) throw new Error(`${what}: nothing left — try a thinner wall`);
    // (the inside one face: no edges drawn along its steps)
    for (let i = 0; i < out.faceIds.length; i++) if (out.faceIds[i] >= keep) out.faceIds[i] = keep;
    return { ...out, layers: n, slabs: slabs.length };
  } finally {
    man.delete();
    for (const x of toFree) x.delete();
  }
}

const fmt = (x: number) => String(+x.toFixed(3));

/** The outermost flat face facing `dir` (a mesh's "top": the flat face facing +Z highest up), or null if none faces it. */
export function meshFaceToward(m: RawMesh, dir: V3): number | null {
  const faces = facesOf(m), P = m.positions, d = unit(dir);
  const flat = new Map<number, boolean>(), far = new Map<number, number>();
  for (let tr = 0; tr < faces.length; tr++) {
    const f = faces[tr], n = triNormal(P, tr);
    if (!n[0] && !n[1] && !n[2]) continue;
    if (dot(n, d) < 0.9998) flat.set(f, false);
    else if (!flat.has(f)) flat.set(f, true);
    far.set(f, Math.max(far.get(f) ?? -Infinity, P[tr * 9] * d[0] + P[tr * 9 + 1] * d[1] + P[tr * 9 + 2] * d[2]));
  }
  let best: number | null = null;
  for (const [f, ok] of flat) if (ok && (best === null || far.get(f)! > far.get(best)!)) best = f;
  return best;
}

/**
 * A flat face's plane (Sketch on it, K): its middle (area-weighted), outward normal and reach (the farthest corner from
 * the middle) — or null if the face isn't there or isn't flat (a curved face's facets).
 */
export function meshFlatFace(m: RawMesh, faceId: number): { center: V3; normal: V3; radius: number } | null {
  const faces = facesOf(m), P = m.positions;
  let n: V3 = [0, 0, 0], c: V3 = [0, 0, 0], area = 0, first: V3 | null = null;
  const tris: number[] = [];
  for (let tr = 0; tr < faces.length; tr++) {
    if (faces[tr] !== faceId) continue;
    const u = triNormal(P, tr);
    if (!u[0] && !u[1] && !u[2]) continue;
    if (first && dot(first, u) < 0.9998) return null; // (not flat)
    first ??= u;
    const o = tr * 9, a: V3 = [P[o], P[o + 1], P[o + 2]];
    const e1: V3 = [P[o + 3] - a[0], P[o + 4] - a[1], P[o + 5] - a[2]], e2: V3 = [P[o + 6] - a[0], P[o + 7] - a[1], P[o + 8] - a[2]];
    const w = Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]) / 2;
    n = add(n, mul(u, w));
    for (let k = 0; k < 3; k++) c[k] += w * (P[o + k] + P[o + 3 + k] + P[o + 6 + k]) / 3;
    area += w;
    tris.push(tr);
  }
  if (!first || !(area > 0)) return null;
  const center: V3 = [c[0] / area, c[1] / area, c[2] / area];
  let radius = 0;
  for (const tr of tris) for (let j = 0; j < 9; j += 3) radius = Math.max(radius, Math.hypot(P[tr * 9 + j] - center[0], P[tr * 9 + j + 1] - center[1], P[tr * 9 + j + 2] - center[2]));
  return { center, normal: unit(n), radius };
}

/** Union / subtract / intersect of meshes (the first the target): its face numbers kept, the others' numbered on. */
export function meshBoolean(op: "union" | "subtract" | "intersect", target: RawMesh, tools: RawMesh[], names: string[]): RawMesh | null {
  const tf = facesOf(target), keep = keepOf(tf);
  const a = toManifold(target, tf, names[0]);
  const bs = tools.map((t, i) => toManifold(t, facesOf(t).map((f) => TOOL_FACE * (i + 1) + f), names[i + 1] ?? "a tool"));
  const w = M();
  try {
    const tool = w.Manifold.union(bs);
    const r = op === "union" ? a.add(tool) : op === "subtract" ? a.subtract(tool) : a.intersect(tool);
    tool.delete();
    const out = fromManifold(r, keep);
    r.delete();
    return out;
  } finally {
    a.delete();
    for (const b of bs) b.delete();
  }
}

// ---------------------------------------------------------------- smooth faces

/** A neighbouring face turned more than this (°) from the smoothed patch's own way is a wall: its edge kept sharp, not blended into. */
const SMOOTH_WALL = 60;
/** About this many triangles a patch is cut into (its long thin ones made small and even) before it's smoothed. */
const SMOOTH_TRIS = 1500;
/** No faces named to blend into: a neighbour meeting the patch at under this (°, on average) is blended into, a sharper one held. */
const SMOOTH_CREASE = 25;
/** How hard a held face's border points are pulled back to where they were (against the fairing along it). */
const SMOOTH_HOLD = 0.01;
/** The solve's most steps (each a pass over the patch's points). */
const SMOOTH_ITERATIONS = 6000;

/**
 * Smooth faces: the selected faces (any number, a patch or several) made one smooth surface running into the faces round
 * it — a row of flat facets, a wrinkle where parts were joined. Each patch is cut into small even triangles, then its
 * points moved so it bends as evenly as it can (least squares on the points' Laplacians — mesh fairing): where it meets a
 * gently turned neighbour its border stays put and it leaves at that face's slope; where it meets a wall (turned over
 * SMOOTH_WALL from the patch) the corner stays sharp, its points sliding on the wall to an even line that runs on into
 * the neighbours' edges with the wall. Each patch comes back one face (the lowest of its numbers); nothing else moves.
 */
export function smoothFaces(m: RawMesh, ids: Iterable<number>, what: string, blendInto?: Iterable<number> | "all"): { positions: Float32Array; faceIds: Uint32Array; patches: number } {
  // ("all": every face round it blended into, walls too — a tip's cap, see smoothTip)
  const all = blendInto === "all", sel = new Set(ids), blendSet = blendInto && !all ? new Set(blendInto as Iterable<number>) : null;
  const F0 = facesOf(m);
  const { verts, corners } = weld(m.positions);
  const V: number[] = Array.from(verts), T: number[] = Array.from(corners), fid: number[] = Array.from(F0);
  const reg: boolean[] = fid.map((f) => sel.has(f));
  if (!reg.some(Boolean)) throw new Error(`Smooth faces: ${what} has none of the selected faces`);
  const nt = () => fid.length;
  const ek = (a: number, b: number) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);
  const edges = () => {
    const E = new Map<number, number[]>();
    for (let t = 0; t < nt(); t++)
      for (let k = 0; k < 3; k++) {
        const key = ek(T[t * 3 + k], T[t * 3 + ((k + 1) % 3)]), l = E.get(key);
        if (l) l.push(t);
        else E.set(key, [t]);
      }
    return E;
  };
  const sub = (a: number, b: number): V3 => [V[a * 3] - V[b * 3], V[a * 3 + 1] - V[b * 3 + 1], V[a * 3 + 2] - V[b * 3 + 2]];
  const crs = (u: V3, v: V3): V3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const dot = (u: V3, v: V3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const len = (u: V3) => Math.hypot(u[0], u[1], u[2]);
  const areaN = (t: number): V3 => crs(sub(T[t * 3 + 1], T[t * 3]), sub(T[t * 3 + 2], T[t * 3])); // (twice the area, along the normal)
  // How sharply each face round the patches meets them (°, on average along their border — as it was)
  const crease = new Map<number, number>();
  {
    const sum = new Map<number, [number, number]>();
    for (const ts of edges().values()) {
      if (ts.length !== 2 || reg[ts[0]] === reg[ts[1]]) continue;
      const [p, o] = reg[ts[0]] ? ts : [ts[1], ts[0]], a = areaN(p), b = areaN(o);
      const deg = (Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (len(a) * len(b) || 1)))) * 180) / Math.PI;
      const s = sum.get(fid[o]) ?? [0, 0];
      sum.set(fid[o], [s[0] + deg, s[1] + 1]);
    }
    for (const [f, [d, n]] of sum) crease.set(f, d / n);
  }

  // 1. Small even triangles: the patch's edges longer than L split in two (longest first; a border edge splits the
  //    neighbour's triangle too — its new point lies on the old edge, so the neighbour's shape stays), then flipped
  //    where the pair's two far angles add up to over 180° (Delaunay).
  let area = 0;
  for (let t = 0; t < nt(); t++) if (reg[t]) area += len(areaN(t)) / 2;
  const L = Math.max(0.02, 1.6 * Math.sqrt(area / (0.433 * SMOOTH_TRIS))); // (split edges end up L/2..L)
  // (first: edges far shorter than that — slivers a few microns across, left from joining — merged: moved along
  // their points' normals, which differ, such specks turned over)
  collapseShort(L / 3);
  for (let pass = 0; pass < 60; pass++) {
    const E = edges(), long: [number, number, number][] = [];
    for (const [key, ts] of E) {
      if (ts.length !== 2 || !ts.some((t) => reg[t])) continue;
      const a = Math.floor(key / 4294967296), b = key % 4294967296, l = len(sub(a, b));
      if (l > L) long.push([l, a, b]);
    }
    if (!long.length) break;
    long.sort((x, y) => y[0] - x[0]);
    const touched = new Set<number>();
    for (const [, a, b] of long) {
      const ts = E.get(ek(a, b))!;
      if (ts.some((t) => touched.has(t))) continue;
      const mid = V.length / 3;
      V.push((V[a * 3] + V[b * 3]) / 2, (V[a * 3 + 1] + V[b * 3 + 1]) / 2, (V[a * 3 + 2] + V[b * 3 + 2]) / 2);
      for (const t of ts) {
        // (the triangle turned so its corners run x → y → z with x–y the edge split)
        let k = 0;
        while (!((T[t * 3 + k] === a || T[t * 3 + k] === b) && (T[t * 3 + ((k + 1) % 3)] === a || T[t * 3 + ((k + 1) % 3)] === b))) k++;
        const x = T[t * 3 + k], y = T[t * 3 + ((k + 1) % 3)], z = T[t * 3 + ((k + 2) % 3)];
        T[t * 3] = x; T[t * 3 + 1] = mid; T[t * 3 + 2] = z;
        T.push(mid, y, z);
        fid.push(fid[t]);
        reg.push(reg[t]);
        touched.add(t).add(nt() - 1);
      }
    }
  }
  function collapseShort(min: number): void {
    for (let pass = 0; pass < 20; pass++) {
      const vt = new Map<number, number[]>();
      for (let t = 0; t < nt(); t++) if (T[t * 3] >= 0) for (let k = 0; k < 3; k++) (vt.get(T[t * 3 + k]) ?? vt.set(T[t * 3 + k], []).get(T[t * 3 + k])!).push(t);
      const inside = (v: number) => vt.get(v)!.every((t) => reg[t]);
      const ring = (v: number) => {
        const s = new Set<number>();
        for (const t of vt.get(v)!) for (let k = 0; k < 3; k++) if (T[t * 3 + k] !== v) s.add(T[t * 3 + k]);
        return s;
      };
      const short: [number, number, number][] = [];
      for (const [key, ts] of edges()) {
        if (ts.length !== 2 || !reg[ts[0]] || !reg[ts[1]] || T[ts[0] * 3] < 0 || T[ts[1] * 3] < 0) continue;
        const a = Math.floor(key / 4294967296), b = key % 4294967296, l = len(sub(a, b));
        if (l < min) short.push([l, a, b]);
      }
      if (!short.length) return;
      short.sort((x, y) => x[0] - y[0]);
      const touched = new Set<number>();
      let n = 0;
      for (const [, a0, b0] of short) {
        if (touched.has(a0) || touched.has(b0)) continue;
        // (b goes into a: b inside the patch; both on its border — kept)
        const [a, b] = inside(b0) ? [a0, b0] : inside(a0) ? [b0, a0] : [-1, -1];
        if (a < 0) continue;
        const ra = ring(a), rb = ring(b);
        if ([...ra].filter((x) => rb.has(x)).length !== 2) continue; // (else the surface would pinch)
        const keep = vt.get(b)!.filter((t) => ![0, 1, 2].some((k) => T[t * 3 + k] === a));
        const ok = keep.every((t) => {
          const before = areaN(t);
          const c = [0, 1, 2].map((k) => (T[t * 3 + k] === b ? a : T[t * 3 + k]));
          const after = crs(sub(c[1], c[0]), sub(c[2], c[0]));
          return dot(before, after) > 0 && len(after) > 1e-14;
        });
        if (!ok) continue;
        for (const t of vt.get(b)!) {
          if ([0, 1, 2].some((k) => T[t * 3 + k] === a)) T[t * 3] = T[t * 3 + 1] = T[t * 3 + 2] = -1;
          else for (let k = 0; k < 3; k++) if (T[t * 3 + k] === b) T[t * 3 + k] = a;
        }
        for (const x of [a, b, ...ra, ...rb]) touched.add(x);
        n++;
      }
      // (the merged triangles dropped)
      let w = 0;
      for (let t = 0; t < nt(); t++) {
        if (T[t * 3] < 0) continue;
        for (let k = 0; k < 3; k++) T[w * 3 + k] = T[t * 3 + k];
        fid[w] = fid[t];
        reg[w] = reg[t];
        w++;
      }
      T.length = w * 3;
      fid.length = w;
      reg.length = w;
      if (!n) return;
    }
  }
  const angleAt = (c: number, a: number, b: number) => {
    const u = sub(a, c), v = sub(b, c);
    return Math.acos(Math.max(-1, Math.min(1, dot(u, v) / (len(u) * len(v) || 1))));
  };
  const flips = () => {
    for (let pass = 0; pass < 8; pass++) {
      const E = edges(), touched = new Set<number>();
      let n = 0;
      for (const [key, ts] of [...E]) {
        if (ts.length !== 2 || !reg[ts[0]] || !reg[ts[1]] || touched.has(ts[0]) || touched.has(ts[1])) continue;
        const a0 = Math.floor(key / 4294967296), b0 = key % 4294967296;
        // t1 = (a, b, c) running a → b, t2 = (b, a, d)
        const [t1, t2] = ts, rot = (t: number, from: number) => {
          let k = 0;
          while (T[t * 3 + k] !== from) k++;
          return [T[t * 3 + k], T[t * 3 + ((k + 1) % 3)], T[t * 3 + ((k + 2) % 3)]];
        };
        let [a, b, c] = rot(t1, a0);
        if (b !== b0) [a, b, c] = rot(t1, b0);
        const [, a2, d] = rot(t2, b);
        if (a2 !== a || c === d || E.has(ek(c, d))) continue;
        if (angleAt(c, a, b) + angleAt(d, b, a) <= Math.PI + 1e-6) continue;
        const n1 = areaN(t1), n2 = areaN(t2), nn: V3 = [n1[0] + n2[0], n1[1] + n2[1], n1[2] + n2[2]];
        const m1 = crs(sub(a, c), sub(d, c)), m2 = crs(sub(b, d), sub(c, d)); // (c, a, d) and (d, b, c)
        if (dot(m1, nn) <= 1e-12 || dot(m2, nn) <= 1e-12) continue;
        T[t1 * 3] = c; T[t1 * 3 + 1] = a; T[t1 * 3 + 2] = d;
        T[t2 * 3] = d; T[t2 * 3 + 1] = b; T[t2 * 3 + 2] = c;
        E.set(ek(c, d), [t1, t2]);
        touched.add(t1).add(t2);
        n++;
      }
      if (!n) break;
    }
  };

  /** A patch's average way (unit), and whether it faces that way all over (every triangle within ~70°). */
  const wayOf = (tris: number[]): { na: V3; level: boolean } => {
    const na: V3 = [0, 0, 0];
    for (const t of tris) {
      const n = areaN(t);
      for (let k = 0; k < 3; k++) na[k] += n[k];
    }
    const nl = len(na) || 1;
    for (let k = 0; k < 3; k++) na[k] /= nl;
    const level = tris.every((t) => {
      const n = areaN(t), l = len(n);
      return l < 1e-14 || dot(n, na) / l > 0.35;
    });
    return { na, level };
  };
  /**
   * Even triangles: in a patch facing one way, each point inside it moved to the middle of its neighbours — across
   * that way, its height along it kept (the fairing sets the heights after; on thin slivers a speck of height was a
   * steep tilt) — unless a triangle round it would turn over.
   */
  function relax(): void {
    const { patches } = patchesOf();
    const vt = new Map<number, number[]>();
    for (let t = 0; t < nt(); t++) for (let k = 0; k < 3; k++) (vt.get(T[t * 3 + k]) ?? vt.set(T[t * 3 + k], []).get(T[t * 3 + k])!).push(t);
    for (const tris of patches) {
      const { na, level } = wayOf(tris);
      if (!level) continue;
      const pv = new Set<number>();
      for (const t of tris) for (let k = 0; k < 3; k++) pv.add(T[t * 3 + k]);
      for (let round = 0; round < 3; round++)
        for (const v of pv) {
          const ts = vt.get(v)!;
          if (!ts.every((t) => reg[t])) continue;
          const ring = new Set<number>();
          for (const t of ts) for (let k = 0; k < 3; k++) if (T[t * 3 + k] !== v) ring.add(T[t * 3 + k]);
          const c: V3 = [0, 0, 0];
          for (const u of ring) for (let k = 0; k < 3; k++) c[k] += V[u * 3 + k] / ring.size;
          const d = sub(v, v);
          for (let k = 0; k < 3; k++) d[k] = c[k] - V[v * 3 + k];
          const h = dot(d, na);
          for (let k = 0; k < 3; k++) d[k] -= h * na[k];
          const old = [V[v * 3], V[v * 3 + 1], V[v * 3 + 2]];
          for (let k = 0; k < 3; k++) V[v * 3 + k] += d[k];
          if (!ts.every((t) => dot(areaN(t), na) > 1e-12)) for (let k = 0; k < 3; k++) V[v * 3 + k] = old[k];
        }
    }
  }

  // 2. Each patch (its triangles joined by edges) faired on its own.
  const patchesOf = () => {
    const E = edges(), up = new Int32Array(nt()).map((_, i) => i);
    const root = (i: number): number => (up[i] === i ? i : (up[i] = root(up[i])));
    for (const ts of E.values()) if (ts.length === 2 && reg[ts[0]] && reg[ts[1]]) up[root(ts[0])] = root(ts[1]);
    const by = new Map<number, number[]>();
    for (let t = 0; t < nt(); t++) if (reg[t]) (by.get(root(t)) ?? by.set(root(t), []).get(root(t))!).push(t);
    return { E, patches: [...by.values()] };
  };
  const fair = () => {
    const { E, patches } = patchesOf();
    const vt = new Map<number, number[]>();
    for (let t = 0; t < nt(); t++) for (let k = 0; k < 3; k++) (vt.get(T[t * 3 + k]) ?? vt.set(T[t * 3 + k], []).get(T[t * 3 + k])!).push(t);
    for (const tris of patches) fairPatch(tris, E, vt);
    return patches;
  };
  const fairPatch = (tris: number[], E: Map<number, number[]>, vt: Map<number, number[]>) => {
    const mine = new Set(tris);
    const { na, level } = wayOf(tris);
    const pv = new Set<number>();
    for (const t of tris) for (let k = 0; k < 3; k++) pv.add(T[t * 3 + k]);
    // The faces round it: walls (turned over SMOOTH_WALL from the patch) or blended into — by their triangles at its border
    const faceN = new Map<number, V3>();
    for (const v of pv)
      for (const t of vt.get(v)!) {
        if (mine.has(t) || reg[t]) continue;
        const n = areaN(t), s = faceN.get(fid[t]) ?? [0, 0, 0];
        faceN.set(fid[t], [s[0] + n[0], s[1] + n[1], s[2] + n[2]]);
      }
    // Walls (turned over SMOOTH_WALL): sharp corners, sliding. Blended into: the faces given (coloured), or — none
    // given — those meeting the patch gently (under SMOOTH_CREASE). The rest held: their border kept, not their slope.
    const wall = new Set<number>(), hold = new Set<number>();
    const cosWall = Math.cos((SMOOTH_WALL * Math.PI) / 180);
    for (const [f, n] of faceN) {
      // (a tip's cap: everything blended into but a face folding right back — a thin wall's other side)
      if (all) {
        if (dot(n, na) / (len(n) || 1) < Math.cos((100 * Math.PI) / 180)) wall.add(f);
        continue;
      }
      if (dot(n, na) / (len(n) || 1) < cosWall) wall.add(f);
      else if (blendSet ? !blendSet.has(f) : (crease.get(f) ?? 0) > SMOOTH_CREASE) hold.add(f);
    }
    // (a held face's border slides too — up / down its surface, faired along: its points carried the facets' kinks, and
    // a narrow patch held between them kept them)
    const realWalls = [...wall];
    for (const f of hold) wall.add(f);
    const isWallTri = (t: number) => !mine.has(t) && !reg[t] && wall.has(fid[t]);
    const isHoldTri = isWallTri;
    // Each point: free (inside), sliding on a wall (its corner with one wall), or fixed
    type Kind = { free: true } | { slide: number; n: V3 } | { fixed: true };
    const kind = new Map<number, Kind>();
    for (const v of pv) {
      const ts = vt.get(v)!, out = ts.filter((t) => !mine.has(t));
      if (!out.length) {
        kind.set(v, { free: true });
        continue;
      }
      const walls = new Set(out.filter(isWallTri).map((t) => fid[t]));
      if (walls.size === 1 && out.every(isWallTri)) {
        const w = [...walls][0], n: V3 = [0, 0, 0];
        for (const t of out) {
          const q = areaN(t);
          for (let k = 0; k < 3; k++) n[k] += q[k];
        }
        kind.set(v, { slide: w, n });
      } else kind.set(v, { fixed: true });
    }
    // A sliding point's neighbours along its corner (edges between the patch and the wall): two, else it's held
    const along = new Map<number, number[]>();
    const cornerEdge = (a: number, b: number) => {
      const ts = E.get(ek(a, b));
      return !!ts && ts.length === 2 && ts.some((t) => mine.has(t)) && ts.some(isWallTri);
    };
    const nbrs = (v: number) => {
      const s = new Set<number>();
      for (const t of vt.get(v)!) for (let k = 0; k < 3; k++) if (T[t * 3 + k] !== v) s.add(T[t * 3 + k]);
      return s;
    };
    for (const [v, k] of kind) {
      if (!("slide" in k)) continue;
      const a = [...nbrs(v)].filter((u) => cornerEdge(v, u));
      if (a.length === 2) along.set(v, a);
      else kind.set(v, { fixed: true });
    }
    // The unknowns: one each — how far a free point moves along its normal, a sliding one up / down its wall (across
    // its corner). Seen along those ways nothing moves, so no triangle can fold over (moved freely they did, 178°).
    const moving = [...kind].filter(([, k]) => !("fixed" in k)).map(([v]) => v);
    if (!moving.length) return;
    const bi = new Map(moving.map((v, i) => [v, i]));
    // (a patch facing one way: all its free points move along that, none can turn over; a strongly curved one, each
    // along its own normal)
    const dir = new Float64Array(moving.length * 3);
    moving.forEach((v, i) => {
      const k = kind.get(v)!;
      let d: V3;
      if ("slide" in k) {
        const [a, b] = along.get(v)!;
        if (level && !realWalls.includes(k.slide)) d = na; // (a held face: along the patch's way — seen from there its border stays put; laid on a steep face it went sideways, a saw-tooth)
        else if (level) {
          // (up / down the wall it slides on: the patch's way laid on it)
          const l = len(k.n) || 1, h = dot(na, k.n) / l;
          d = [na[0] - (h * k.n[0]) / l, na[1] - (h * k.n[1]) / l, na[2] - (h * k.n[2]) / l];
          if (len(d) < 0.2) d = [0, 0, 0]; // (the face lies along the patch: nowhere to slide — held)
        } else d = crs(k.n, sub(b, a));
      } else if (level) d = na;
      else {
        d = [0, 0, 0];
        for (const t of vt.get(v)!) {
          const n = areaN(t);
          for (let j = 0; j < 3; j++) d[j] += n[j];
        }
      }
      const l = len(d) || 1;
      for (let j = 0; j < 3; j++) dir[i * 3 + j] = d[j] / l;
    });
    // (a patch facing one way: its free points' ways eased from the patch's own into the sliding points' along a wall —
    // side by side a few microns apart, one moving along the wall and the next not, folded over its edge)
    if (level) {
      const ring = moving.map((v) => [...nbrs(v)].map((u) => bi.get(u) ?? -1).filter((j) => j >= 0));
      const free = moving.map((v) => "free" in kind.get(v)!);
      for (let it = 0; it < 200; it++)
        moving.forEach((_, i) => {
          if (!free[i] || !ring[i].length) return;
          const d: V3 = [0, 0, 0];
          for (const j of ring[i]) for (let k = 0; k < 3; k++) d[k] += dir[j * 3 + k];
          const l = len(d);
          if (l > 1e-9) for (let k = 0; k < 3; k++) dir[i * 3 + k] = d[k] / l;
        });
    }
    // The terms: a point minus its neighbours' weighted average (cotangent weights: an even surface scores 0 however
    // its triangles lie) — inside and at the blended border (over the patch and the blended faces: they hold the slope);
    // along a wall corner the point minus the line through its two neighbours there, and at the corner's ends with the
    // next point along the blended face's own edge with the wall (the corner runs on into it)
    const cot = (o: number, a: number, b: number) => {
      const u = sub(a, o), w = sub(b, o);
      return dot(u, w) / (len(crs(u, w)) || 1e-12);
    };
    const terms: { c: number; ns: number[]; ws: number[]; k?: number }[] = [];
    const surface = (v: number) => {
      const w = new Map<number, number>();
      for (const t of vt.get(v)!) {
        if (isWallTri(t) || isHoldTri(t)) continue;
        let k = 0;
        while (T[t * 3 + k] !== v) k++;
        const a = T[t * 3 + ((k + 1) % 3)], b = T[t * 3 + ((k + 2) % 3)];
        w.set(a, (w.get(a) ?? 0) + Math.max(0, cot(b, v, a)) / 2);
        w.set(b, (w.get(b) ?? 0) + Math.max(0, cot(a, v, b)) / 2);
      }
      const ns = [...w.keys()], ws = ns.map((n) => w.get(n)! + 1e-6);
      if (ns.length) terms.push({ c: v, ns, ws });
    };
    const line = (v: number, a: number, b: number) => {
      const ha = len(sub(v, a)), hb = len(sub(v, b));
      terms.push({ c: v, ns: [a, b], ws: [hb, ha] }); // (unevenly spaced: the straight line through a and b at v)
    };
    for (const [v, k] of kind) {
      if ("slide" in k) {
        const [a, b] = along.get(v)!;
        line(v, a, b);
        // (on a held face: pulled back to where it was — the border's line kept, only the facets' corners on it eased;
        // free, it rose 0.3 mm and tilted the face's big triangles next to it)
        if (!realWalls.includes(k.slide)) terms.push({ c: v, ns: [], ws: [], k: SMOOTH_HOLD });
        continue;
      }
      if ("free" in k) {
        surface(v);
        continue;
      }
      const ns = nbrs(v);
      if (![...ns].some((u) => bi.has(u))) continue;
      const ends = [...ns].filter((u) => along.has(u) && cornerEdge(v, u));
      if (!ends.length) {
        if (!vt.get(v)!.some((t) => isWallTri(t) || isHoldTri(t))) surface(v);
        continue;
      }
      for (const u of ends) {
        const w = (kind.get(u) as { slide: number }).slide;
        const next = [...ns].find((x) => {
          if (x === u) return false;
          const ts = E.get(ek(v, x));
          return !!ts && ts.length === 2 && ts.some((t) => isWallTri(t) && fid[t] === w) && ts.some((t) => !isWallTri(t) && !mine.has(t));
        });
        if (next !== undefined) line(v, u, next);
      }
    }
    // Least squares (CGLS) in flat arrays: residual_i = (x_c − Σ w x_n / Σ w)_i, x = x0 + q · dir — a patch facing one
    // way: only its part along that way (its heights faired; how it lies seen from there — an S-bend — is left be)
    const flatten = (a: Float64Array, i: number) => {
      if (!level) return;
      const h = a[i * 3] * na[0] + a[i * 3 + 1] * na[1] + a[i * 3 + 2] * na[2];
      a[i * 3] = h * na[0];
      a[i * 3 + 1] = h * na[1];
      a[i * 3 + 2] = h * na[2];
    };
    const solve = () => {
      const nT = terms.length, off = new Int32Array(nT + 1);
      for (let i = 0; i < nT; i++) off[i + 1] = off[i] + terms[i].ns.length;
      const cIdx = new Int32Array(nT), nIdx = new Int32Array(off[nT]), nW = new Float64Array(off[nT]);
      const r = new Float64Array(nT * 3);
      const rowK = new Float64Array(nT);
      terms.forEach(({ c, ns, ws, k: kk }, i) => {
        const sw = ws.reduce((a, x) => a + x, 0);
        cIdx[i] = bi.get(c) ?? -1;
        rowK[i] = kk ?? 1;
        if (!ns.length) return; // (a pull back to where it was: nothing to start with)
        for (let k = 0; k < 3; k++) r[i * 3 + k] = -V[c * 3 + k];
        ns.forEach((n, j) => {
          nIdx[off[i] + j] = bi.get(n) ?? -1;
          nW[off[i] + j] = ws[j] / sw;
          for (let k = 0; k < 3; k++) r[i * 3 + k] += (ws[j] / sw) * V[n * 3 + k];
        });
        flatten(r, i);
      });
      const nq = moving.length;
      const applyA = (q: Float64Array, out: Float64Array) => {
        applyA3(q, out);
        for (let i = 0; i < nT; i++) {
          if (rowK[i] !== 1) for (let k = 0; k < 3; k++) out[i * 3 + k] *= rowK[i];
          flatten(out, i);
        }
      };
      const applyA3 = (q: Float64Array, out: Float64Array) => {
        for (let i = 0; i < nT; i++) {
          let x = 0, y = 0, z = 0;
          const c = cIdx[i];
          if (c >= 0) {
            x = q[c] * dir[c * 3];
            y = q[c] * dir[c * 3 + 1];
            z = q[c] * dir[c * 3 + 2];
          }
          for (let j = off[i]; j < off[i + 1]; j++) {
            const n = nIdx[j];
            if (n < 0) continue;
            const s = q[n] * nW[j];
            x -= s * dir[n * 3];
            y -= s * dir[n * 3 + 1];
            z -= s * dir[n * 3 + 2];
          }
          out[i * 3] = x;
          out[i * 3 + 1] = y;
          out[i * 3 + 2] = z;
        }
      };
      const applyAT = (rr: Float64Array, out: Float64Array) => {
        out.fill(0);
        for (let i = 0; i < nT; i++) {
          const x = rr[i * 3] * rowK[i], y = rr[i * 3 + 1] * rowK[i], z = rr[i * 3 + 2] * rowK[i], c = cIdx[i];
          if (c >= 0) out[c] += x * dir[c * 3] + y * dir[c * 3 + 1] + z * dir[c * 3 + 2];
          for (let j = off[i]; j < off[i + 1]; j++) {
            const n = nIdx[j];
            if (n >= 0) out[n] -= nW[j] * (x * dir[n * 3] + y * dir[n * 3 + 1] + z * dir[n * 3 + 2]);
          }
        }
      };
      const q = new Float64Array(nq), sv = new Float64Array(nq), t = new Float64Array(nT * 3);
      applyAT(r, sv);
      const p = Float64Array.from(sv);
      let gamma = 0;
      for (let i = 0; i < nq; i++) gamma += sv[i] * sv[i];
      const g0 = gamma;
      for (let it = 0; it < SMOOTH_ITERATIONS && gamma > g0 * 1e-20 && gamma > 1e-30; it++) {
        applyA(p, t);
        let tt = 0;
        for (let i = 0; i < t.length; i++) tt += t[i] * t[i];
        if (!(tt > 0)) break;
        const alpha = gamma / tt;
        for (let i = 0; i < nq; i++) q[i] += alpha * p[i];
        for (let i = 0; i < t.length; i++) r[i] -= alpha * t[i];
        applyAT(r, sv);
        let gn = 0;
        for (let i = 0; i < nq; i++) gn += sv[i] * sv[i];
        const beta = gn / gamma;
        for (let i = 0; i < nq; i++) p[i] = sv[i] + beta * p[i];
        gamma = gn;
      }
      moving.forEach((v, i) => {
        for (let k = 0; k < 3; k++) V[v * 3 + k] += q[i] * dir[i * 3 + k];
      });
    };
    solve();
  };
  flips();
  for (let i = 0; i < 6; i++) {
    relax();
    flips();
  }
  collapseShort(L / 3); // (evening out bunched some points into specks a micron across)
  flips();
  fair();
  flips();
  const patches = fair();

  // 3. Each patch one face (its lowest number); a soup out again
  for (const tris of patches) {
    const f = Math.min(...tris.map((t) => fid[t]));
    for (const t of tris) fid[t] = f;
  }
  const positions = new Float32Array(nt() * 9);
  for (let t = 0; t < nt(); t++) for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) positions[t * 9 + k * 3 + c] = V[T[t * 3 + k] * 3 + c];
  return { positions, faceIds: Uint32Array.from(fid), patches: patches.length };
}

// ---------------------------------------------------------------- smooth tip

/**
 * The point a mesh's faces all meet at (a tip: three faces, a fillet's end…), or null if they share none — or several,
 * then the one nearest `near` if given.
 */
export function meshTipOf(m: RawMesh, faces: Iterable<number>, near?: V3): V3 | null {
  const want = new Set(faces), F = facesOf(m), P = m.positions, at = new Map<string, Set<number>>();
  for (let t = 0; t < F.length; t++) {
    if (!want.has(F[t])) continue;
    for (let k = 0; k < 3; k++) {
      const i = t * 9 + k * 3, key = `${Math.round(P[i] * 1e5)},${Math.round(P[i + 1] * 1e5)},${Math.round(P[i + 2] * 1e5)}`;
      (at.get(key) ?? at.set(key, new Set()).get(key)!).add(F[t]);
    }
  }
  const tips = [...at].filter(([, s]) => s.size === want.size).map(([k]) => k.split(",").map((x) => Number(x) / 1e5) as V3);
  if (!tips.length) return null;
  if (tips.length > 1 && !near) return null;
  return tips.reduce((a, b) => (near && Math.hypot(...sub3(b, near)) < Math.hypot(...sub3(a, near)) ? b : a));
}

/**
 * Smooth tip: a sharp point (where three faces meet, a fillet's pointed end) rounded — everything within `size` of
 * `tip` cut out along a clean round rim (the triangles across it split there), and the cap filled again smooth, running
 * into every face round it at its slope (smoothFaces, all blended into). The cap comes back one face; nothing further out moves.
 */
export function smoothTip(m: RawMesh, tip: V3, size: number, what: string): { positions: Float32Array; faceIds: Uint32Array; shorter: number } {
  if (!(size > 0)) throw new Error("Smooth tip: the size must be more than 0");
  const F0 = facesOf(m), { verts, corners } = weld(m.positions);
  const V: number[] = Array.from(verts), T: number[] = Array.from(corners), fid: number[] = Array.from(F0);
  const dist = (v: number) => Math.hypot(V[v * 3] - tip[0], V[v * 3 + 1] - tip[1], V[v * 3 + 2] - tip[2]);
  const eps = size * 1e-4;
  const side = (v: number) => (dist(v) < size - eps ? -1 : dist(v) > size + eps ? 1 : 0);
  // Edges running across the rim split where they cross it (both triangles on them), till none does
  for (let pass = 0; pass < 50; pass++) {
    const E = new Map<string, number[]>();
    for (let t = 0; t < fid.length; t++)
      for (let k = 0; k < 3; k++) {
        const a = T[t * 3 + k], b = T[t * 3 + ((k + 1) % 3)], key = a < b ? `${a}_${b}` : `${b}_${a}`;
        (E.get(key) ?? E.set(key, []).get(key)!).push(t);
      }
    const touched = new Set<number>();
    let n = 0;
    for (const [key, ts] of E) {
      const [a, b] = key.split("_").map(Number);
      if (side(a) * side(b) !== -1 || ts.some((t) => touched.has(t))) continue;
      // (where |a + s (b − a) − tip| = size)
      const d = [V[b * 3] - V[a * 3], V[b * 3 + 1] - V[a * 3 + 1], V[b * 3 + 2] - V[a * 3 + 2]];
      const o = [V[a * 3] - tip[0], V[a * 3 + 1] - tip[1], V[a * 3 + 2] - tip[2]];
      const A = d[0] ** 2 + d[1] ** 2 + d[2] ** 2, B = 2 * (o[0] * d[0] + o[1] * d[1] + o[2] * d[2]), C = o[0] ** 2 + o[1] ** 2 + o[2] ** 2 - size * size;
      const disc = Math.sqrt(Math.max(0, B * B - 4 * A * C)), s1 = (-B + disc) / (2 * A), s2 = (-B - disc) / (2 * A);
      const s = s1 >= 0 && s1 <= 1 ? s1 : s2;
      const mid = V.length / 3;
      V.push(V[a * 3] + s * d[0], V[a * 3 + 1] + s * d[1], V[a * 3 + 2] + s * d[2]);
      for (const t of ts) {
        let k = 0;
        while (!((T[t * 3 + k] === a || T[t * 3 + k] === b) && (T[t * 3 + ((k + 1) % 3)] === a || T[t * 3 + ((k + 1) % 3)] === b))) k++;
        const x = T[t * 3 + k], y = T[t * 3 + ((k + 1) % 3)], z = T[t * 3 + ((k + 2) % 3)];
        T[t * 3] = x; T[t * 3 + 1] = mid; T[t * 3 + 2] = z;
        T.push(mid, y, z);
        fid.push(fid[t]);
        touched.add(t).add(fid.length - 1);
      }
      n++;
    }
    if (!n) break;
  }
  // The cap: triangles inside the rim reached from the tip across the surface (not another surface the ball takes in
  // too — a thin wall's far side: filled in with it, it tangled), one new face
  const cap = Math.max(0, ...fid) + 1;
  const within = (t: number) => {
    const s = [0, 1, 2].map((k) => side(T[t * 3 + k]));
    return s.every((x) => x <= 0) && s.some((x) => x < 0);
  };
  const byEdge = new Map<string, number[]>();
  for (let t = 0; t < fid.length; t++)
    for (let k = 0; k < 3; k++) {
      const a = T[t * 3 + k], b = T[t * 3 + ((k + 1) % 3)], key = a < b ? `${a}_${b}` : `${b}_${a}`;
      (byEdge.get(key) ?? byEdge.set(key, []).get(key)!).push(t);
    }
  let start = -1, near = Infinity;
  for (let t = 0; t < fid.length; t++) for (let k = 0; k < 3; k++) if (dist(T[t * 3 + k]) < near) [near, start] = [dist(T[t * 3 + k]), t];
  // (nor round an edge folding back — a thin wall's rim, Thicken's: over it the far side; nor triangles facing away from
  // the tip's own way)
  const nrm = (t: number): V3 => {
    const p = (k: number): V3 => [V[T[t * 3 + k] * 3], V[T[t * 3 + k] * 3 + 1], V[T[t * 3 + k] * 3 + 2]];
    const n = cross3(sub3(p(1), p(0)), sub3(p(2), p(0))), l = Math.hypot(...n) || 1;
    return [n[0] / l, n[1] / l, n[2] / l];
  };
  const tipWay: V3 = [0, 0, 0];
  for (let t = 0; t < fid.length; t++)
    if ([0, 1, 2].some((k) => dist(T[t * 3 + k]) < size * 0.05 + eps)) {
      const n = nrm(t);
      for (let k = 0; k < 3; k++) tipWay[k] += n[k];
    }
  const twl = Math.hypot(...tipWay) || 1;
  for (let k = 0; k < 3; k++) tipWay[k] /= twl;
  const capTris = new Set<number>(within(start) ? [start] : []), todo = [...capTris];
  while (todo.length) {
    const t = todo.pop()!, nt0 = nrm(t);
    for (let k = 0; k < 3; k++) {
      const a = T[t * 3 + k], b = T[t * 3 + ((k + 1) % 3)];
      for (const o of byEdge.get(a < b ? `${a}_${b}` : `${b}_${a}`)!) {
        if (capTris.has(o) || !within(o)) continue;
        const no = nrm(o);
        if (dot3(no, nt0) < 0 || dot3(no, tipWay) < 0.1) continue;
        capTris.add(o);
        todo.push(o);
      }
    }
  }
  for (const t of capTris) fid[t] = cap;
  const inCap = capTris.size;
  if (!inCap) throw new Error(`Smooth tip: nothing of ${what} within ${size} mm of the tip`);
  const positions = new Float32Array(fid.length * 9);
  for (let t = 0; t < fid.length; t++) for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) positions[t * 9 + k * 3 + c] = V[T[t * 3 + k] * 3 + c];
  const r = smoothFaces({ positions, faceIds: Uint32Array.from(fid) }, [cap], what, "all");
  // (how far the point came in: the nearest of the new cap to where the tip was)
  let shorter = Infinity;
  for (let t = 0; t < r.faceIds.length; t++) {
    if (r.faceIds[t] !== cap) continue;
    for (let k = 0; k < 3; k++) {
      const i = t * 9 + k * 3;
      shorter = Math.min(shorter, Math.hypot(r.positions[i] - tip[0], r.positions[i + 1] - tip[1], r.positions[i + 2] - tip[2]));
    }
  }
  return { positions: r.positions, faceIds: r.faceIds, shorter };
}

// ---------------------------------------------------------------- grow to solid

/** How far (mm) a grown face reaches on into the solid it meets, so the two join cleanly. */
const GROW_INTO = 0.05;

/**
 * Grow to solid: the selected faces (the floor of a gap — a thin wedge under an overhang) pushed out until they meet
 * the solid's own surface, and the gap filled. Each point goes one way — straight up if that works, else whichever of
 * the faces' own way, ±X, ±Y, ±Z meets the solid from every point soonest — to where it meets the mesh, GROW_INTO on; a
 * point already against the solid that way (at the gap's closed end) stays. The piece between (its floor the faces,
 * walls up from their rim) is joined in (union); its walls left showing — across the gap's mouth — one new face.
 */
export function growToSolid(m: RawMesh, ids: Iterable<number>, what: string, way?: V3): { positions: Float32Array; faceIds: Uint32Array; dir: V3; gap: number } {
  const sel = new Set(ids), F = facesOf(m), { verts, corners } = weld(m.positions), nT = corners.length / 3;
  const tris: number[] = [];
  for (let t = 0; t < nT; t++) if (sel.has(F[t])) tris.push(t);
  if (!tris.length) throw new Error(`Grow to solid: ${what} has none of the selected faces`);
  const pt = (v: number): V3 => [verts[v * 3], verts[v * 3 + 1], verts[v * 3 + 2]];
  const normalOf = (t: number): V3 => {
    const a = pt(corners[t * 3]), b = pt(corners[t * 3 + 1]), c = pt(corners[t * 3 + 2]);
    const u: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w: V3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
  };
  const avg: V3 = [0, 0, 0];
  for (const t of tris) {
    const n = normalOf(t);
    for (let k = 0; k < 3; k++) avg[k] += n[k];
  }
  const al = Math.hypot(...avg) || 1;
  const pv = [...new Set(tris.flatMap((t) => [corners[t * 3], corners[t * 3 + 1], corners[t * 3 + 2]]))];
  const others: number[] = [];
  for (let t = 0; t < nT; t++) if (!sel.has(F[t])) others.push(t);
  /** The nearest hit (t > 1e-6) of the ray from o along d on the mesh's other triangles (not those at vertex `skip`). */
  const cast = (o: V3, d: V3, skip = -1): number => {
    let best = Infinity;
    for (const t of others) {
      const i0 = corners[t * 3], i1 = corners[t * 3 + 1], i2 = corners[t * 3 + 2];
      if (i0 === skip || i1 === skip || i2 === skip) continue;
      const a = pt(i0), e1 = sub3(pt(i1), a), e2 = sub3(pt(i2), a);
      const p = cross3(d, e2), det = dot3(e1, p);
      if (Math.abs(det) < 1e-14) continue;
      const s = sub3(o, a), u = dot3(s, p) / det;
      if (u < 0 || u > 1) continue;
      const q = cross3(s, e1), v = dot3(d, q) / det;
      if (v < 0 || u + v > 1) continue;
      const h = dot3(e2, q) / det;
      if (h > 1e-6 && h < best) best = h;
    }
    return best;
  };
  /** Whether p is inside the closed mesh (crossings of a slanted ray, odd). */
  const inside = (p: V3): boolean => {
    const d: V3 = [0.5773, 0.5774, 0.5775];
    let n = 0;
    for (let t = 0; t < nT; t++) {
      const a = pt(corners[t * 3]), e1 = sub3(pt(corners[t * 3 + 1]), a), e2 = sub3(pt(corners[t * 3 + 2]), a);
      const q0 = cross3(d, e2), det = dot3(e1, q0);
      if (Math.abs(det) < 1e-14) continue;
      const s = sub3(p, a), u = dot3(s, q0) / det;
      if (u < 0 || u > 1) continue;
      const q = cross3(s, e1), v = dot3(d, q) / det;
      if (v < 0 || u + v > 1) continue;
      if (dot3(e2, q) / det > 0) n++;
    }
    return n % 2 === 1;
  };
  // Each way tried: it must lead out of every face (not into the solid), and from every point meet the solid
  const ways: V3[] = way ? [way] : [[0, 0, 1], [avg[0] / al, avg[1] / al, avg[2] / al], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, -1]];
  let best: { dir: V3; reach: Map<number, number>; gap: number } | null = null, missed = 0;
  for (const w0 of ways) {
    const wl = Math.hypot(...w0) || 1, dir: V3 = [w0[0] / wl, w0[1] / wl, w0[2] / wl];
    if (!tris.every((t) => {
      const n = normalOf(t), l = Math.hypot(...n);
      return l < 1e-14 || dot3(n, dir) / l > 0.02;
    })) continue;
    const reach = new Map<number, number>();
    let miss = 0, gap = 0;
    for (const v of pv) {
      const p = pt(v);
      // (a point at the gap's closed end: the solid right there that way — it stays)
      if (inside([p[0] + dir[0] * 1e-3, p[1] + dir[1] * 1e-3, p[2] + dir[2] * 1e-3])) {
        reach.set(v, 0);
        continue;
      }
      const h = cast(p, dir, v);
      if (h === Infinity) miss++;
      else {
        reach.set(v, h);
        gap = Math.max(gap, h);
      }
    }
    if (miss) {
      if (!best && (!missed || miss < missed)) missed = miss;
      if (way) missed = miss;
      continue;
    }
    if (!best || gap < best.gap) best = { dir, reach, gap };
    if (!way && w0 === ways[0]) break; // (straight up works: that's what's meant)
  }
  if (!best) throw new Error(missed ? `Grow to solid: from ${missed} of the ${pv.length} points the faces don't meet the solid${way ? " that way" : " in any straight way"} — they face open air, not a gap (Smooth faces evens out a rough spot)` : "Grow to solid: the faces turn too many ways — no one way leads out of them all");
  // The piece: the faces as its floor (turned over), the same moved out as its top, walls up from the rim
  const { dir, reach } = best;
  const top = (v: number): V3 => {
    const p = pt(v), h = reach.get(v)! + GROW_INTO;
    return [p[0] + dir[0] * h, p[1] + dir[1] * h, p[2] + dir[2] * h];
  };
  const out: number[] = [];
  const tri = (a: V3, b: V3, c: V3) => out.push(...a, ...b, ...c);
  const mine = new Set(tris), twin = new Map<string, number>();
  for (let t = 0; t < nT; t++) for (let k = 0; k < 3; k++) twin.set(`${corners[t * 3 + k]}_${corners[t * 3 + ((k + 1) % 3)]}`, t);
  for (const t of tris) {
    const [a, b, c] = [corners[t * 3], corners[t * 3 + 1], corners[t * 3 + 2]];
    tri(pt(a), pt(c), pt(b));
    tri(top(a), top(b), top(c));
    for (const [x, y] of [[a, b], [b, c], [c, a]]) {
      const o = twin.get(`${y}_${x}`);
      if (o !== undefined && mine.has(o)) continue;
      tri(pt(x), pt(y), top(y));
      tri(pt(x), top(y), top(x));
    }
  }
  const piece: RawMesh = { positions: Float32Array.from(out), faceIds: new Uint32Array(out.length / 9).fill(1) };
  const r = meshBoolean("union", m, [piece], [what, "the grown piece"]);
  if (!r) throw new Error(`Grow to solid: ${what} came out empty`);
  return { positions: r.positions, faceIds: r.faceIds ?? facesOf(r), dir, gap: best.gap };
}
const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export type { Vec3 };
