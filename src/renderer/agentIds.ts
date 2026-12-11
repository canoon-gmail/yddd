/**
 * The ids agent.ts hands MCP clients for faces and edges (scene with detail: faceList[].id / edgeList[].id) and takes
 * back (edit … edges: [ids], face: id) — docs/phase3-tauri.md §4 "The hashCode id problem".
 *
 * They used to be replicad hashCodes. In the native kernel a face / edge is a place (its index in the shape's list):
 * small numbers the next version of the shape reuses, so a stale place would quietly pick another face. So agent ids
 * are opaque numbers from this per-session table, the same in both kernels (kernel = native | wasm):
 *  - an id names {body, shape version, face | edge, place} and the sub-shape's print (type, centre / middle, area /
 *    length, normal: kernel.ts facePrint / edgePrint) — `1 + hash32(shape serial, kind, print rounded) % (2^31 − 1)`,
 *    collisions bumped; one id per sub-shape per shape version, given again on the next scene. From the print, not
 *    the place: the kernels list a shape's faces / edges in their own order after a boolean (native vs WASM), and the
 *    same face must get the same id in both (a recipe's ids work in either build).
 *  - resolved against the body's current shape: the same version → its place; a later version (an edit since) → the
 *    one sub-shape there with the same print (it didn't change: a far edge after a fillet, as hashCodes of untouched
 *    sub-shapes stayed), else "from an earlier version of … — call scene with detail again"; another body's id, or one
 *    never given → said so. Never silently another face.
 * Mesh face ids (coloredFaces, smooth, tip, grow, shell open) are TriMesh numbers, not these.
 */
import type { Kind, Print, ShapeReader } from "./agentNative";
import type { V3 } from "./kernel";

interface Entry {
  body: number;
  /** the shape version's key (the body's shape object) */
  shape: WeakRef<object>;
  serial: number;
  kind: Kind;
  place: number;
  print: Print;
}

const MOD = 2 ** 31 - 1;

/** FNV-1a over the numbers (32 bit). */
function hash32(...xs: number[]): number {
  let h = 0x811c9dc5;
  for (const x of xs) {
    for (let k = 0; k < 4; k++) {
      h ^= (x >>> (8 * k)) & 0xff;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  }
  return h;
}

/** A print as whole numbers for the id's hash: type, centre to 0.001 mm, size to 0.001, normal to 1e-4 (a face in the
 * other kernel, a last bit off, gets the same id; edges: their ends' order doesn't enter — the middle and length). */
function printKey(p: Print): number[] {
  const t = [...p.type].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0, 0x811c9dc5);
  const q = (x: number, k: number) => Math.round(x * k) | 0;
  return [t, ...p.at.map((x) => q(x, 1e3)), q(p.size, 1e3), ...(p.dir ? p.dir.map((x) => q(x, 1e4)) : [])];
}

/** kernel.ts fitsPrint: same type, centre and size to a hair (1e-5 of the size), flat faces' normals parallel. */
function fits(p: Print, want: Print): boolean {
  if (p.type !== want.type) return false;
  const tol = 1e-5 * Math.max(1, want.size, Math.hypot(...want.at));
  const d = Math.hypot(p.at[0] - want.at[0], p.at[1] - want.at[1], p.at[2] - want.at[2]);
  if (!(d < tol) || !(Math.abs(p.size - want.size) < tol)) return false;
  if (!want.dir) return true;
  return !!p.dir && p.dir[0] * want.dir[0] + p.dir[1] * want.dir[1] + p.dir[2] * want.dir[2] > 1 - 1e-9;
}

export class AgentIds {
  private byId = new Map<number, Entry>();
  /** per shape version: "f12" / "e3" → id */
  private given = new WeakMap<object, Map<string, number>>();
  private serials = new WeakMap<object, number>();
  private nextSerial = 1;

  private serialOf(shape: object): number {
    let s = this.serials.get(shape);
    if (s === undefined) this.serials.set(shape, (s = this.nextSerial++));
    return s;
  }

  /** The id of a body's face / edge at `place` in `shape` (its current shape), made the first time. */
  idOf(body: number, shape: object, kind: Kind, place: number, print: () => Print): number {
    let m = this.given.get(shape);
    if (!m) this.given.set(shape, (m = new Map()));
    const key = (kind === "face" ? "f" : "e") + place;
    const have = m.get(key);
    if (have !== undefined) return have;
    const serial = this.serialOf(shape), pr = print();
    let id = 1 + (hash32(serial, kind === "face" ? 1 : 2, ...printKey(pr)) % MOD);
    while (this.byId.has(id)) id = id === MOD ? 1 : id + 1;
    this.byId.set(id, { body, shape: new WeakRef(shape), serial, kind, place, print: pr });
    m.set(key, id);
    return id;
  }

  /**
   * The place in `shape` (body `body`'s current shape) of an id given out for it, or an error that says why not.
   * `names(bodyId)` names a body for the messages.
   */
  placeOf(body: { id: number; name: string }, shape: object, read: ShapeReader, kind: Kind, id: number, names: (bodyId: number) => string | undefined): number {
    const e = this.byId.get(id);
    const what = `${kind} id ${id}`;
    if (!e) throw new Error(`no ${what} — ids come from scene with detail ("${body.name}")`);
    if (e.kind !== kind) throw new Error(`${what} is a${kind === "edge" ? " face" : "n edge"}'s, not an ${kind === "edge" ? "edge" : "face"}'s — ids come from scene with detail`);
    if (e.body !== body.id) {
      const other = names(e.body);
      throw new Error(`${what} is ${other ? `of "${other}"` : "of an object that's gone"}, not of "${body.name}"`);
    }
    if (e.shape.deref() === shape) return e.place;
    // (a later version: the same sub-shape if it's there unchanged — by its print, the only one that fits)
    const n = kind === "face" ? read.faceCount : read.edgeCount;
    const near = (p: number) => {
      // (cheap first: the same type, and the middle within the print's box — then the full print)
      if ((kind === "face" ? read.faceType(p) : read.edgeType(p)) !== e.print.type) return false;
      return fits(read.print(kind, p), e.print);
    };
    const hits: number[] = [];
    if (e.place < n && near(e.place)) hits.push(e.place);
    else for (let p = 0; p < n && hits.length < 2; p++) if (near(p)) hits.push(p);
    if (hits.length === 1) {
      // (given again under the same id for this version, so a scene now lists it with it)
      const m = this.given.get(shape) ?? new Map<string, number>();
      this.given.set(shape, m);
      const key = (kind === "face" ? "f" : "e") + hits[0];
      if (!m.has(key)) {
        m.set(key, id);
        this.byId.set(id, { ...e, shape: new WeakRef(shape), serial: this.serialOf(shape), place: hits[0] });
      }
      return hits[0];
    }
    throw new Error(`${what} is from an earlier version of "${body.name}" — that ${kind} (at ${at(e.print.at)}) changed since: call scene with detail again`);
  }
}

const at = (p: V3) => `${e3(p[0])}, ${e3(p[1])}, ${e3(p[2])}`;
const e3 = (v: number) => String(Math.round(v * 1000) / 1000);
