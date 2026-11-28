import { describe, expect, it } from 'vitest';
import {
  boundaries, build, camera, courtyard, cutLine, DEFAULTS, defaultRidge, inv, leaves, mergeNeighbour, moveBoundary, newBlock,
  pick, project, removeBoundary, splitCell, upgrade, X, type Block, type V2,
} from '../src/isoblock';

// a synthetic isometric drawing: x axis to the right and up, y axis to the left and up, verticals up, ~12 px per metre on every axis
const O: V2 = [500, 600];
const KZ = Math.hypot(10.4, 6);
const cam0 = { O, ex: [10.4, -6] as V2, ey: [-10.4, -6] as V2, ez: [0, -KZ] as V2, d: [0, 0, 1] as [number, number, number] };
const P = (x: number, y: number, z = 0) => project(cam0, [x, y, z]);
const st = { ...DEFAULTS, width: 30 };

/** Block 30 × 20 m, eaves 6 m. */
function block(): Block {
  const b = newBlock();
  b.corners = [P(0, 20), P(0, 0), P(30, 0)];
  b.top = [{ s: 0, dy: 6 * KZ }, { s: 1, dy: 6 * KZ }, { s: 2, dy: 6 * KZ }];
  return b;
}
const mapOf = (b: Block) => build(b, st).map!;
const leafAt = (b: Block, i: number) => leaves(b)[i];
const near = (a: number[], b: number[], d = 1e-6) => a.every((x, i) => Math.abs(x - b[i]) < d);

describe('isometric block', () => {
  it('recovers the camera, the block and its height', () => {
    const b = block();
    const c = camera(b.corners, st)!;
    expect(c.ex[0]).toBeCloseTo(10.4); expect(c.ey[1]).toBeCloseTo(-6); expect(c.d[2]).toBeGreaterThan(0);
    const r = build(b, st);
    expect(near(X(r.map!, 1, 0), [30, 0])).toBe(true); expect(near(X(r.map!, 1, 1), [30, 20])).toBe(true);
    expect(r.H).toBeCloseTo(6);
    expect(r.items.length).toBe(1); expect(r.faces.length).toBe(5);   // 4 walls + flat top
  });

  it('upgrades a format-2 block with one eaves click', () => {
    const b = block(); b.top = []; b.eave = P(0, 0, 6);
    upgrade(b, st);
    expect(b.eave).toBeUndefined(); expect(b.top.length).toBe(3);
    expect(build(b, st).H).toBeCloseTo(6);
  });

  it('splits the block into buildings, moves and removes boundaries independently', () => {
    const b = block(), m = mapOf(b);
    // three strips along the front B–A (cuts y = 8 and y = 14), then the middle strip split into front part and yard
    expect(splitCell(b, m, leafAt(b, 0).id, 'y', 8 / 20)).toBe(true);
    expect(splitCell(b, m, leafAt(b, 1).id, 'y', 14 / 20)).toBe(true);
    expect(splitCell(b, m, leafAt(b, 1).id, 'x', 12 / 30)).toBe(true);
    expect(splitCell(b, m, leafAt(b, 0).id, 'y', 7.8 / 20)).toBe(false);   // too thin
    const sizes = () => leaves(b).map(l => [(l.r[1] - l.r[0]) * 30, (l.r[3] - l.r[2]) * 20].map(v => +v.toFixed(3)));
    expect(sizes()).toEqual([[30, 8], [12, 6], [18, 6], [30, 6]]);
    const bs = boundaries(b);
    expect(bs.length).toBe(3);
    const b14 = bs.find(x => x.axis === 'y' && Math.abs(x.at - 0.7) < 1e-6)!;
    expect(moveBoundary(b, m, b14, 0.75)).toBe(true);                     // only that boundary moves
    expect(sizes()).toEqual([[30, 8], [12, 7], [18, 7], [30, 5]]);
    expect(moveBoundary(b, m, b14, 0.401)).toBe(false);                   // would squeeze the middle strip below MIN
    expect(removeBoundary(b, boundaries(b).find(x => x.axis === 'y' && Math.abs(x.at - 0.75) < 1e-6)!)).toBe(false);
    expect(removeBoundary(b, boundaries(b).find(x => x.axis === 'x')!)).toBe(true);
    expect(sizes()).toEqual([[30, 8], [30, 7], [30, 5]]);
    expect(mergeNeighbour(b, m, leafAt(b, 2).id)).toBe(true);
    expect(sizes()).toEqual([[30, 8], [30, 12]]);
    expect(cutLine(b, m, 'x', 20 / 30)).toBe(2);
    expect(leaves(b).length).toBe(4);
  });

  it('builds heights and roofs per building and drops covered party walls', () => {
    const b = block(), m = mapOf(b);
    splitCell(b, m, leafAt(b, 0).id, 'x', 1 / 3);                  // two buildings side by side along x
    const l0 = leafAt(b, 0), l1 = leafAt(b, 1);
    l0.ridge = [P(0, 10, 10), P(10, 10, 10)];                       // gable roof along x, ridge 10 m
    l1.eave = P(20, 0, 4); l1.ridge = [P(14, 10, 8), P(26, 10, 8)]; // lower building with a hip roof
    const r = build(b, st);
    const [s0, s1] = r.items.map(i => i.shape!);
    expect(s0.H).toBeCloseTo(6); expect(s0.Hr).toBeCloseTo(10); expect(s0.roof).toBe('gable'); expect(s0.dir).toBe('x');
    expect(s1.H).toBeCloseTo(4); expect(s1.roof).toBe('hip'); expect(s1.r0).toBeCloseTo(0.2); expect(s1.r1).toBeCloseTo(0.8);
    // the party wall of the higher building keeps only its part above the lower neighbour, the lower one's is gone
    const party0 = r.faces.filter(f => f.house === 0 && f.n[0] > 0.9);
    expect(party0.length).toBeGreaterThan(0);
    expect(party0.every(f => Math.min(...f.pts.map(p => p[2])) >= 4 - 1e-6)).toBe(true);
    expect(r.faces.some(f => f.house === 1 && f.n[0] < -0.9)).toBe(false);
  });

  it('turns the ridge along the street', () => {
    const b = block(), m = mapOf(b);
    splitCell(b, m, leafAt(b, 0).id, 'x', 1 / 3);
    const l0 = leafAt(b, 0), c = build(b, st).cam!;
    const d = defaultRidge(c, m, l0.r, 6);
    expect(d.dir).toBe('y');                                        // 10 × 20 m: along the longer side
    l0.ridge = d.ridge; l0.dir = d.dir;
    const s = build(b, st).items[0].shape!;
    expect(s.dir).toBe('y'); expect(s.roof).toBe('gable'); expect(s.Hr).toBeCloseTo(11);
    l0.dir = 'x'; l0.ridge = [P(0, 10, 9), P(10, 10, 9)];
    expect(build(b, st).items[0].shape!.dir).toBe('x');
  });

  it('textures hidden faces from their mirror counterparts and picks the frontmost face', () => {
    const b = block();
    const r = build(b, st);
    const front = r.faces.find(f => f.kind === 'wall' && f.n[1] < -0.9)!;   // y0 side faces the viewer
    const back = r.faces.find(f => f.kind === 'wall' && f.n[1] > 0.9)!;
    expect(front.vis).toBe(1); expect(front.tex).toBe('own');
    expect(back.vis).toBe(0); expect(back.tex).toBe('mirror');
    const key = (f: typeof front) => f.uv.map(p => p.map(v => Math.round(v)).join(',')).sort();
    expect(key(back)).toEqual(key(front));
    const hitWall = pick(r.cam!, r.faces, P(15, 0, 3))!;
    expect(r.faces[hitWall.face]).toBe(front); expect(hitWall.X[0]).toBeCloseTo(15); expect(hitWall.X[2]).toBeCloseTo(3);
    const hitTop = pick(r.cam!, r.faces, P(15, 10, 6))!;
    expect(r.faces[hitTop.face].kind).toBe('roof');
  });

  it('marks faces hidden behind a building in front', () => {
    const b = block(), m = mapOf(b);
    splitCell(b, m, leafAt(b, 0).id, 'y', 0.4);
    const back = leafAt(b, 1); back.eave = P(0, 8, 2);              // low building behind
    const r = build(b, st);
    const wall = r.faces.find(f => f.house === 1 && f.kind === 'wall' && f.n[0] < -0.9)!;   // its side wall on x = 0 is visible
    expect(wall.vis).toBe(1);
    expect(r.faces.some(f => f.house === 1 && f.n[1] < -0.9)).toBe(false);   // its front is against the front building
  });

  it('bends the block along kinks of its outline', () => {
    const b = block();
    b.kinks.F = [P(15, -2)];                                        // the street front bulges out by 2 m in the middle
    const m = mapOf(b);
    expect(near(X(m, 0.5, 0), [15, -2])).toBe(true);
    expect(near(X(m, 0.5, 1), [15, 20])).toBe(true);                // the far edge stays straight
    for (const q of [[3, 4], [15, -1], [27, 18]] as V2[]) expect(near(X(m, ...inv(m, q)), q, 1e-6)).toBe(true);
    const r = build(b, st);
    const front = r.faces.filter(f => f.kind === 'wall' && f.side === 't0');
    expect(front.length).toBe(2);                                   // the front wall is broken at the kink
    expect(front.every(f => f.vis === 1)).toBe(true);
    expect(r.faces.filter(f => f.kind === 'roof').length).toBe(2);  // and so is the flat roof
    // a building split at the kink has straight walls again
    splitCell(b, m, leafAt(b, 0).id, 'x', 0.5);
    expect(build(b, st).faces.filter(f => f.side === 't0').length).toBe(2);
  });

  it('takes building heights from the top line', () => {
    const b = block(), m = mapOf(b);
    b.top = [{ s: 0, dy: 6 * KZ }, { s: 1, dy: 6 * KZ }, { s: 1.5, dy: 10 * KZ }, { s: 2, dy: 10 * KZ }];
    splitCell(b, m, leafAt(b, 0).id, 'y', 0.5);
    cutLine(b, m, 'x', 0.5);
    const r = build(b, st);
    const H = (u: number, v: number) => r.items.find(i => i.r[0] <= u && i.r[1] >= u && i.r[2] <= v && i.r[3] >= v)!.H;
    expect(H(0.25, 0.25)).toBeCloseTo(8);                           // max of the front (s 1.25 → 8 m) and the side (6 m)
    expect(H(0.75, 0.25)).toBeCloseTo(10);
    expect(H(0.25, 0.75)).toBeCloseTo(6);                           // the side B–A only
    expect(H(0.75, 0.75)).toBeCloseTo(6);                           // inside the block: the height at B
  });

  it('makes an inner courtyard of wings around a yard', () => {
    const b = block(), m = mapOf(b);
    expect(courtyard(b, m, leafAt(b, 0).id, 6)).toBe(true);
    expect(b.cells.length).toBe(9);
    const yard = b.cells.filter(c => c.yard);
    expect(yard.length).toBe(1);
    expect(near(yard[0].r, [0.2, 0.8, 0.3, 0.7])).toBe(true);
    const r = build(b, st);
    expect(r.items.filter(i => i.shape).length).toBe(8);
    // walls facing the yard exist, walls between wings are gone
    const yardWalls = r.faces.filter(f => f.kind === 'wall' && f.pts.every(p => p[0] >= 6 - 1e-6 && p[0] <= 24 + 1e-6 && p[1] >= 6 - 1e-6 && p[1] <= 14 + 1e-6));
    expect(yardWalls.length).toBe(4);
    expect(courtyard(b, m, leafAt(b, 0).id, 6)).toBe(false);        // a corner building is too small
  });
});
