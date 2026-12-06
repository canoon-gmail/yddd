/**
 * Mesh tools through rustmesh (main/rustmesh.ts — the user's Rust tools, on all cores): Shell, Tube and exact booleans,
 * the same results as ours (meshops.ts) but built straight, without Manifold's 3D boolean — the bottle's Shell in under
 * a second, not minutes. Each job a binary request ("raw-shell" / "raw-tube" / "raw-boolean", see ~/rustmesh/src/raw.rs);
 * the answer's triangles tagged with the input triangle each came from, so the faces keep their numbers.
 * Null when it doesn't apply or isn't there (not installed, an older rustmesh without that mode) — the caller goes on
 * with ours; a refusal of rustmesh's own ("the face is too small for that wall") is thrown, as ours would be.
 */
import { facesOf, tidyMesh, type RawMesh } from "./meshops";

type V3 = [number, number, number];
type Answer = { positions: Float32Array; tags: Uint32Array; report: Record<string, unknown> };
const NEW = 0xffffffff;

let available: Promise<boolean> | null = null;
const api = () => (window as unknown as { yddd?: Window["yddd"] }).yddd;

/** Little-endian request bytes. */
class Writer {
  private parts: Uint8Array[] = [];
  magic(s: string): this {
    this.parts.push(new TextEncoder().encode(s));
    return this;
  }
  u32(...v: number[]): this {
    this.parts.push(new Uint8Array(Uint32Array.from(v).buffer));
    return this;
  }
  f64(...v: number[]): this {
    this.parts.push(new Uint8Array(Float64Array.from(v).buffer));
    return this;
  }
  raw(a: Float32Array | Uint32Array): this {
    this.parts.push(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
    return this;
  }
  bytes(): Uint8Array {
    const out = new Uint8Array(this.parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of this.parts) out.set(p, (o += p.length) - p.length);
    return out;
  }
}

class RustRefused extends Error {}

/** One job: null if rustmesh isn't there or has no such mode (no proper answer); its refusal thrown. */
async function run(mode: string, magic: string, request: Uint8Array): Promise<Answer | null> {
  const y = api();
  if (!y?.rustmeshRun) return null;
  available ??= y.rustmeshAvailable().catch(() => false);
  if (!(await available)) return null;
  let b: Uint8Array;
  try {
    b = await y.rustmeshRun(mode, request);
  } catch (e) {
    console.warn(`rustmesh ${mode}:`, e);
    return null;
  }
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 12 || new TextDecoder().decode(b.subarray(0, 4)) !== magic) return null; // (an older rustmesh)
  let o = 12;
  if (dv.getUint32(8, true) !== 0) {
    const n = dv.getUint32(o, true);
    throw new RustRefused(new TextDecoder().decode(b.subarray(o + 4, o + 4 + n)));
  }
  const nTri = dv.getUint32(o, true);
  o += 4;
  const positions = new Float32Array(b.slice(o, o + nTri * 36).buffer);
  o += nTri * 36;
  const tags = new Uint32Array(b.slice(o, o + nTri * 4).buffer);
  o += nTri * 4;
  const n = o + 4 <= b.length ? dv.getUint32(o, true) : 0;
  let report: Record<string, unknown> = {};
  try {
    report = n ? (JSON.parse(new TextDecoder().decode(b.subarray(o + 4, o + 4 + n))) as Record<string, unknown>) : {};
  } catch { /* (no report: fine) */ }
  return { positions, tags, report };
}

const triCross = (P: ArrayLike<number>, i: number): V3 => {
  const u: V3 = [P[i + 3] - P[i], P[i + 4] - P[i + 1], P[i + 5] - P[i + 2]], v: V3 = [P[i + 6] - P[i], P[i + 7] - P[i + 1], P[i + 8] - P[i + 2]];
  return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
};

/** The face's unit normal if it's flat (all its triangles facing the same way), else null. */
function flatNormal(m: RawMesh, faces: Uint32Array, face: number): V3 | null {
  const P = m.positions;
  let n: V3 = [0, 0, 0], first: V3 | null = null;
  for (let t = 0; t < faces.length; t++) {
    if (faces[t] !== face) continue;
    const c = triCross(P, t * 9), l = Math.hypot(...c);
    if (!(l > 0)) continue;
    const d: V3 = [c[0] / l, c[1] / l, c[2] / l];
    if (first && first[0] * d[0] + first[1] * d[1] + first[2] * d[2] < 0.9998) return null;
    first ??= d;
    n = [n[0] + c[0], n[1] + c[1], n[2] + c[2]];
  }
  const l = Math.hypot(...n);
  return first && l > 0 ? [n[0] / l, n[1] / l, n[2] / l] : null;
}

const trianglesOf = (faces: Uint32Array, face: number) => {
  const out: number[] = [];
  for (let i = 0; i < faces.length; i++) if (faces[i] === face) out.push(i);
  return Uint32Array.from(out);
};

/**
 * Shell (one flat face opened) or Tube (two flat faces, facing opposite ways): rustmesh's raw-shell / raw-tube. Face
 * numbers back: a piece of an original triangle keeps its face; new ones are the inside (one new face) — but the rims
 * left of the opened faces (in their planes, facing their way) stay those faces.
 */
export async function rustShell(m: RawMesh, open: ReadonlySet<number>, t: number, h: number): Promise<{ positions: Float32Array; faceIds: Uint32Array; report: Record<string, unknown> } | null> {
  if (open.size !== 1 && open.size !== 2) return null;
  const faces = facesOf(m), ids = [...open], normals = ids.map((f) => flatNormal(m, faces, f));
  if (normals.some((n) => !n)) return null;
  const tris = ids.map((f) => trianglesOf(faces, f));
  let ans: Answer | null;
  try {
    if (ids.length === 1) {
      ans = await run("raw-shell", "YDSR", new Writer().magic("YDSH").u32(1, faces.length).f64(t, h).u32(tris[0].length).raw(m.positions).raw(tris[0]).bytes());
    } else {
      const [a, b] = normals as V3[];
      if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] > -0.9998) return null; // (Tube's ends: facing opposite ways)
      ans = await run("raw-tube", "YDTR", new Writer().magic("YDTU").u32(1, faces.length).f64(t, h).u32(tris[0].length, tris[1].length).raw(m.positions).raw(tris[0]).raw(tris[1]).bytes());
    }
  } catch (e) {
    if (e instanceof RustRefused) throw new Error(e.message);
    throw e;
  }
  if (!ans) return null;
  let top = 0;
  for (const f of faces) if (f > top) top = f;
  const inside = top + 1, P = ans.positions, P0 = m.positions;
  const planes = ids.map((f, k) => {
    const n = normals[k]!, i = tris[k][0] * 9;
    return { f, n, d: n[0] * P0[i] + n[1] * P0[i + 1] + n[2] * P0[i + 2] };
  });
  const out = new Uint32Array(ans.tags.length);
  for (let k = 0; k < out.length; k++) {
    const tag = ans.tags[k];
    if (tag !== NEW && tag < faces.length) {
      out[k] = faces[tag];
      continue;
    }
    const i = k * 9, c = triCross(P, i), l = Math.hypot(...c) || 1;
    const mid: V3 = [(P[i] + P[i + 3] + P[i + 6]) / 3, (P[i + 1] + P[i + 4] + P[i + 7]) / 3, (P[i + 2] + P[i + 5] + P[i + 8]) / 3];
    const rim = planes.find(({ n, d }) => (c[0] * n[0] + c[1] * n[1] + c[2] * n[2]) / l > 0.9998 && Math.abs(n[0] * mid[0] + n[1] * mid[1] + n[2] * mid[2] - d) < 1e-3);
    out[k] = rim ? rim.f : inside;
  }
  return { positions: P, faceIds: out, report: ans.report };
}

/**
 * Union / subtract / intersect: rustmesh's exact raw-boolean, tool by tool. Face numbers as meshBoolean's: the target's
 * kept, each tool's faces numbered on after the highest. Null if rustmesh can't (then meshBoolean); an empty result
 * comes back with no triangles.
 */
export async function rustBoolean(op: "union" | "subtract" | "intersect", target: RawMesh, tools: RawMesh[]): Promise<{ positions: Float32Array; faceIds: Uint32Array } | null> {
  const code = op === "union" ? 0 : op === "subtract" ? 1 : 2;
  let cur = { positions: target.positions, faceIds: facesOf(target) };
  let top = 0;
  for (const f of cur.faceIds) if (f > top) top = f;
  for (const tool of tools) {
    const tf = facesOf(tool), nA = cur.faceIds.length, nB = tf.length;
    let ans: Answer | null;
    try {
      ans = await run("raw-boolean", "YDBR", new Writer().magic("YDBO").u32(1, code, nA, nB).raw(cur.positions).raw(tool.positions).bytes());
    } catch (e) {
      if (e instanceof RustRefused) throw new Error(e.message);
      throw e;
    }
    if (!ans) return null;
    // (a result with gaps — open edges, next to needle-thin triangles — not taken: Manifold's instead; edges of 4,
    // surfaces only touching, are closed and fine)
    const res = ans.report.result as { boundary_edges?: number } | undefined;
    if (res && (res.boundary_edges ?? 0) > 0) return null;
    const fresh = new Map<number, number>(), ids = new Uint32Array(ans.tags.length);
    for (let k = 0; k < ids.length; k++) {
      const tag = ans.tags[k];
      if (tag < nA) ids[k] = cur.faceIds[tag];
      else {
        const f = tag !== NEW && tag - nA < nB ? tf[tag - nA] : -1;
        let g = fresh.get(f);
        if (g === undefined) fresh.set(f, (g = ++top));
        ids[k] = g;
      }
    }
    cur = { positions: ans.positions, faceIds: ids };
    if (!ids.length) break;
  }
  // (near-duplicate points where cuts crossed collapsed — see tidyMesh)
  if (!cur.faceIds.length) return cur;
  try {
    return tidyMesh(cur, 1e-5, "the boolean's result");
  } catch {
    return cur; // (Manifold couldn't read it: as rustmesh gave it)
  }
}
