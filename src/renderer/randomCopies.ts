/**
 * Random copies on a flat face (Macro → Random, and the AI agents' edit random): where each copy goes (scatter.ts)
 * and the copy itself — the source sized, spun about Z, stood on the face (Z turned to its normal) and lifted by
 * Align. No UI here: the macro's panel and the agent both call it.
 */
import * as THREE from "three";
import { boundsOf, cloneShape, rotateShape, scaleShape, translateShape, type Geom, type V3 } from "./kernel";
import { scatter, type ScatterSpot } from "./scatter";
import { isBrep, type Body } from "./document";
import { call, release } from "./kernelClient";
import * as kn from "./kernelApi.gen";
import { goesNative, refFor } from "./mainNativeOps";
import { BODY, nshape } from "./mainNative";
import type { ShapeRef } from "./shapeRef";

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
    const box = boundsOf(source.shape);
    return kitOf(source, box, isBrep(source) ? source.shape.edges.map((e) => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((k) => e.pointAt(k / 15).toTuple() as V3)) : null);
  });
  return placed(kits, face, o);
}

/** A source's box middle, half height and footprint radius (its edges' points `pts`, each pointAt(k / 15)). */
function kitOf(source: Body, [lo, hi]: [V3, V3], pts: V3[][] | null): Kit {
  const c = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) as V3, hz = (hi[2] - lo[2]) / 2;
  let r0 = Math.hypot(hi[0] - lo[0], hi[1] - lo[1]) / 2;
  if (pts) {
    const far = Math.max(...pts.flatMap((e) => e.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1]))));
    if (far > 0 && far < r0) r0 = far;
  }
  return { source, c, hz, r0 };
}

interface Kit {
  source: Body;
  c: V3;
  hz: number;
  r0: number;
}

/** A copy built in the native doc kernel (kernel=native): `buildAsync` gives a body shape straight from it. */
export interface RandomCopyAsync extends RandomCopy {
  buildAsync: () => Promise<Geom>;
}

/**
 * randomCopies with native body shapes read in the doc kernel (kernel=native: their box and footprint — rustocc
 * bounds / edgePoints — and each copy built there: `buildAsync`); others as randomCopies. Same spots, same matrices.
 */
export async function randomCopiesAsync(sources: Body[], face: { normal: V3; point: V3; segs: [V3, V3][] }, o: RandomOptions): Promise<RandomCopyAsync[]> {
  const refs = await Promise.all(sources.map((s) => (goesNative(s.shape) ? refFor(s.shape) : null)));
  const kits = await Promise.all(
    sources.map(async (source, i) => {
      const ref = refs[i];
      if (!ref) return kitOf(source, boundsOf(source.shape), isBrep(source) ? source.shape.edges.map((e) => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((k) => e.pointAt(k / 15).toTuple() as V3)) : null);
      const [box, pts] = await Promise.all([ref.info.bbox ?? kn.bounds(ref), kn.edgePoints(ref, 16)]);
      return kitOf(source, box, pts);
    }),
  );
  return placed(kits, face, o).map((c) => {
    const ref = refs[c.pick];
    const steps = (c as RandomCopy & { steps: { scale: number; c: V3; rest: unknown[] } }).steps;
    const buildAsync = async (): Promise<Geom> => {
      if (!ref) return c.build();
      const scaled = Math.abs(steps.scale - 1) > 1e-12 ? await call<ShapeRef>("scaleShape", [ref, [steps.scale, steps.scale, steps.scale], steps.c], { mesh: "none", info: null }) : null;
      try {
        return await nshape(await call<ShapeRef>("transformShape", [scaled ?? ref, steps.rest], BODY));
      } finally {
        if (scaled) release([scaled]);
      }
    };
    return { ...c, buildAsync };
  });
}

/** Where the copies go (scatter.ts) and how each is built from its source. */
function placed(kits: Kit[], face: { normal: V3; point: V3; segs: [V3, V3][] }, o: RandomOptions): RandomCopy[] {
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
    // (the same steps for the doc kernel: randomCopiesAsync)
    const rest = [
      ...(s.spin ? [{ type: "rotate", angleDeg: s.spin, center: c, axis: [0, 0, 1] }] : []),
      ...(tilt ? [{ type: "rotate", angleDeg: tilt.deg, center: c, axis: tilt.axis.toArray() }] : []),
      { type: "translate", vector: placeOf(s).sub(new THREE.Vector3(...c)).toArray() },
    ];
    return { pick: s.pick, build, matrix: m, steps: { scale: s.scale, c, rest } } as RandomCopy;
  });
}
