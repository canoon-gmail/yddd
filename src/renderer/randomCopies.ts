/**
 * Random copies on a flat face (Macro → Random, and the AI agents' edit random): where each copy goes (scatter.ts)
 * and the copy itself — the source sized, spun about Z, stood on the face (Z turned to its normal) and lifted by
 * Align. No UI here: the macro's panel and the agent both call it.
 */
import * as THREE from "three";
import { boundsOf, cloneShape, rotateShape, scaleShape, translateShape, type Geom, type V3 } from "./kernel";
import { scatter, type ScatterSpot } from "./scatter";
import { isBrep, type Body } from "./document";

export interface RandomOptions {
  count: number;
  /** Sizes, 1 = as it is. */
  smallest: number;
  biggest: number;
  /** 0: on the face (bottom on it), 1: half in (middle on it), 2: sunk in (top on it). */
  align: number;
  spin: boolean;
  overlap: boolean;
  seed: number;
}

export interface RandomCopy {
  /** Index into the sources. */
  pick: number;
  /** The copy placed (built when asked: the preview only needs the matrices). */
  build: () => Geom;
  /** The source's shape → the copy (for a quick preview of the source's mesh). */
  matrix: THREE.Matrix4;
}

/**
 * Copies of `sources` (solids or meshes; each copy one of them at random) scattered on `face` (see faceSegments).
 * Fewer than `count` come back when the face is full.
 */
export function randomCopies(sources: Body[], face: { normal: V3; point: V3; segs: [V3, V3][] }, o: RandomOptions): RandomCopy[] {
  // Each object at 100 %: its box's middle, its half height, the footprint's radius round the middle (its edges' farthest
  // point across X–Y — a peg's own radius; a mesh: half its box's X–Y diagonal)
  const kits = sources.map((source) => {
    const [lo, hi] = boundsOf(source.shape);
    const c = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) as V3, hz = (hi[2] - lo[2]) / 2;
    let r0 = Math.hypot(hi[0] - lo[0], hi[1] - lo[1]) / 2;
    if (isBrep(source)) {
      const far = Math.max(...source.shape.edges.flatMap((e) => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((k) => {
        const p = e.pointAt(k / 15).toTuple();
        return Math.hypot(p[0] - c[0], p[1] - c[1]);
      })));
      if (far > 0 && far < r0) r0 = far;
    }
    return { source, c, hz, r0 };
  });
  const spots = scatter(face, kits.map((k) => k.r0), { count: o.count, smallest: o.smallest, biggest: o.biggest, spin: o.spin, overlap: o.overlap, seed: o.seed });
  const n = new THREE.Vector3(...face.normal);
  // Standing on the face: Z turned to its normal (the shortest turn; facing down: half a turn about X)
  const z = new THREE.Vector3(0, 0, 1), axis = z.clone().cross(n);
  const tilt = axis.length() > 1e-9 ? { axis: axis.normalize(), deg: THREE.MathUtils.radToDeg(z.angleTo(n)) } : n.z < 0 ? { axis: new THREE.Vector3(1, 0, 0), deg: 180 } : null;
  const lift = [1, 0, -1][o.align] ?? 1; // (the middle that many half heights out along the normal)
  const placeOf = (s: ScatterSpot) => n.clone().multiplyScalar(lift * kits[s.pick].hz * s.scale).add(new THREE.Vector3(...s.at));
  return spots.map((s) => {
    const { source, c } = kits[s.pick];
    const m = new THREE.Matrix4().makeTranslation(placeOf(s));
    if (tilt) m.multiply(new THREE.Matrix4().makeRotationAxis(tilt.axis, THREE.MathUtils.degToRad(tilt.deg)));
    m.multiply(new THREE.Matrix4().makeRotationZ(THREE.MathUtils.degToRad(s.spin)))
      .multiply(new THREE.Matrix4().makeScale(s.scale, s.scale, s.scale))
      .multiply(new THREE.Matrix4().makeTranslation(-c[0], -c[1], -c[2]));
    const build = (): Geom => {
      let g: Geom = cloneShape(source.shape);
      if (Math.abs(s.scale - 1) > 1e-12) g = scaleShape(g, [s.scale, s.scale, s.scale], c);
      if (s.spin) g = rotateShape(g, s.spin, c, [0, 0, 1]);
      if (tilt) g = rotateShape(g, tilt.deg, c, tilt.axis.toArray() as V3);
      return translateShape(g, placeOf(s).sub(new THREE.Vector3(...c)).toArray() as V3);
    };
    return { pick: s.pick, build, matrix: m };
  });
}
