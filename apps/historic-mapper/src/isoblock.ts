// Block of houses from manual clicks in an isometric (parallel-projection) drawing — pure geometry, no DOM / three.js.
//
// Workflow (isobuild.html): 1. the block — 3 visible ground corners + the top of a wall; 2. the outline — the ground
// line may be bent (kinks on any edge, the hidden far corner D) and the top line (eaves over the visible walls) tuned
// with its own vertices; 3. building boundaries — every click on a wall or roof splits the building under it, inner
// courtyards in one step; 4. roofs per building — 1–2 ridge ends, the ridge across or along the street.
//
// Camera: a parallel projection  img(X) = O + x·ex + y·ey + z·ez  (image px; X in metres, z up), fixed by the block:
//   B = the front (lowest) corner, C the right and A the left one; world x runs along B→C, y along B→A (right-handed
//   with z up for a view from above), verticals are image-vertical. Scale: |B→C| = settings.width metres; the y axis
//   may be foreshortened differently (ratio), heights may be exaggerated by the draughtsman (exag).
// Block: four ground edges F = B→C, S = B→A, K = A→D, E = C→D, each a polyline through its kinks (image points at the
//   ground). The block parameters (u, v) ∈ [0, 1]² map to the plan by a Coons patch of the edges (u by arc length along
//   F / K, v along S / E), so cells stay rectangles in (u, v) while the buildings follow the bent outline.
// Buildings: cells tiling (u, v); a click splits one cell, a boundary between cells can be moved or removed
//   independently. Cells are buildings or yards. Heights come from the top line (over the visible walls) or from a
//   per-building eaves point; ridges are stored as clicked image points.
// Texture: every vertex projects to the image, so visible faces take the image directly; faces turned away from the
//   viewer or hidden by another building take the image of their mirror counterpart (the opposite wall / slope).
//   Party walls covered by the neighbour are left out (only the part above a lower neighbour stays).

export type V2 = [number, number];
export type V3 = [number, number, number];

export interface Settings { width: number; ratio: number; exag: number }
export type RoofKind = 'auto' | 'gable' | 'hip' | 'flat';
export type RidgeDir = 'auto' | 'x' | 'y';
export type Edge = 'F' | 'S' | 'K' | 'E';
/** Cell in block parameters: [u0, u1, v0, v1]. */
export type Cell = [number, number, number, number];
export interface Leaf { id: string; r: Cell; name?: string; yard?: boolean; eave?: V2 | null; eaveSet?: boolean; ridge: V2[]; roof: RoofKind; dir: RidgeDir; done?: boolean }
/** Vertex of the top line: s along the visible outline (0 = A, 1 = B, 2 = C), dy = image px above the ground line. */
export interface TopPt { s: number; dy: number }
export interface Block {
  corners: V2[];                      // A, B, C at the ground (click order)
  D?: V2 | null;                      // hidden far corner at the ground; null = parallelogram
  kinks: Record<Edge, V2[]>;          // inner vertices of the ground edges (image, at the ground), in order along the edge
  top: TopPt[];                       // eaves line over the visible walls
  eave?: V2 | null;                   // legacy (format 2): one eaves click for the whole block
  cells: Leaf[];
}
/** A straight boundary between cells: the line axis = at (fraction), running from lo to hi along the other axis. */
export interface Boundary { axis: 'x' | 'y'; at: number; lo: number; hi: number }
export interface Cam { O: V2; ex: V2; ey: V2; ez: V2; d: V3 }
export interface Poly { w: V2[]; c: number[] }   // plan polyline + cumulative arc-length fraction per vertex
export interface BlockMap { A: V2; B: V2; C: V2; D: V2; F: Poly; S: Poly; K: Poly; E: Poly; ub: number[]; vb: number[] }

export interface Shape {
  r: Cell; H: number;
  roof: 'gable' | 'hip' | 'flat'; dir: 'x' | 'y'; r0: number; r1: number; Hr: number;   // ridge from r0 to r1 (0..1) along dir
}
export type Side = 's0' | 's1' | 't0' | 't1';
export interface Face {
  house: number; kind: 'wall' | 'roof'; pts: V3[]; n: V3;
  vis: number;              // visible share 0..1 (0 = turned away)
  tex: 'own' | 'mirror';    // where the texture comes from
  uv: V2[];                 // image px of the texture source per vertex
  q: V3[];                  // local (s, t, z) per vertex: s, t ∈ [0, 1] across the cell
  m: 's' | 't' | null;      // mirror axis for the texture of a hidden face
  side?: Side;              // walls: which side of the cell
}

export const DEFAULTS: Settings = { width: 40, ratio: 1, exag: 1 };
export const MIN = 0.5;   // smallest building side [m]
const EPS = 1e-6;

const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const len = (a: V2) => Math.hypot(a[0], a[1]);
const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm3 = (a: V3): V3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

let seq = 1;
export const newLeaf = (r: Cell = [0, 1, 0, 1]): Leaf => ({ id: `b${Date.now().toString(36)}${seq++}`, r, eave: null, ridge: [], roof: 'auto', dir: 'auto' });
export const newBlock = (): Block => ({ corners: [], D: null, kinks: { F: [], S: [], K: [], E: [] }, top: [], cells: [newLeaf()] });

/** Front corner B (lowest in the image), left A and right C of three base clicks. */
export function orderBase(p: V2[]): { A: V2; B: V2; C: V2 } {
  const s = [...p].sort((a, b) => b[1] - a[1]);
  const B = s[0]; const [p1, p2] = [s[1], s[2]];
  return p1[0] < p2[0] ? { A: p1, B, C: p2 } : { A: p2, B, C: p1 };
}

/** Solve [a b]·(s, t) = r. */
function solve2(a: V2, b: V2, r: V2): V2 | null {
  const det = a[0] * b[1] - a[1] * b[0];
  if (Math.abs(det) < 1e-12) return null;
  return [(r[0] * b[1] - r[1] * b[0]) / det, (a[0] * r[1] - a[1] * r[0]) / det];
}

/** Block camera from its three ground corners. */
export function camera(corners: V2[], st: Settings): Cam | null {
  if (corners.length < 3) return null;
  const { A, B, C } = orderBase(corners);
  const bc = sub(C, B), ba = sub(A, B);
  if (len(bc) < 2 || len(ba) < 2) return null;
  const k = len(bc) / Math.max(0.1, st.width);                    // px per metre along x
  const ex: V2 = [bc[0] / len(bc) * k, bc[1] / len(bc) * k];
  const ky = k * Math.max(0.05, st.ratio);
  const ey: V2 = [ba[0] / len(ba) * ky, ba[1] / len(ba) * ky];
  const ez: V2 = [0, -k * Math.max(0.05, st.exag)];
  if (Math.abs(ex[0] * ey[1] - ex[1] * ey[0]) < 1e-6) return null;
  let d = norm3(cross3([ex[0], ey[0], ez[0]], [ex[1], ey[1], ez[1]]));  // null vector of the 2×3 projection = viewing axis
  if (d[2] < 0) d = [-d[0], -d[1], -d[2]];                           // the viewer is above
  return { O: B, ex, ey, ez, d };
}

export const project = (c: Cam, p: V3): V2 => [c.O[0] + c.ex[0] * p[0] + c.ey[0] * p[1] + c.ez[0] * p[2], c.O[1] + c.ex[1] * p[0] + c.ey[1] * p[1] + c.ez[1] * p[2]];
/** Plan position of an image point lying at height z (default the ground). */
export const ground = (c: Cam, p: V2, z = 0): V2 => solve2(c.ex, c.ey, [p[0] - c.O[0] - c.ez[0] * z, p[1] - c.O[1] - c.ez[1] * z]) ?? [0, 0];
/** Image px per metre of height. */
const kz = (c: Cam) => Math.abs(c.ez[1]) || 1;

// ---------------------------------------------------------------- the deformable block

function polyOf(w: V2[]): Poly {
  const c = [0];
  for (let i = 1; i < w.length; i++) c.push(c[i - 1] + len(sub(w[i], w[i - 1])));
  const L = c[c.length - 1] || 1;
  return { w, c: c.map(x => x / L) };
}
/** Point at arc-length fraction t (linear extrapolation outside 0..1). */
export function along(P: Poly, t: number): V2 {
  let i = 0;
  while (i < P.w.length - 2 && t > P.c[i + 1]) i++;
  const a = P.w[i], b = P.w[i + 1], d = P.c[i + 1] - P.c[i] || 1, k = (t - P.c[i]) / d;
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
}
const uniq = (xs: number[]) => [...xs].sort((a, b) => a - b).filter((x, i, a) => i === 0 || x - a[i - 1] > 1e-9);

/** Plan geometry of the block from its corners, far corner and kinks. */
export function blockMap(cam: Cam, block: Block): BlockMap {
  const { A, B, C } = orderBase(block.corners);
  const g = (p: V2) => ground(cam, p);
  const Aw = g(A), Bw = g(B), Cw = g(C);
  const Dw: V2 = block.D ? g(block.D) : [Aw[0] + Cw[0] - Bw[0], Aw[1] + Cw[1] - Bw[1]];
  const k = block.kinks ?? { F: [], S: [], K: [], E: [] };
  const F = polyOf([Bw, ...k.F.map(g), Cw]), S = polyOf([Bw, ...k.S.map(g), Aw]);
  const K = polyOf([Aw, ...k.K.map(g), Dw]), E = polyOf([Cw, ...k.E.map(g), Dw]);
  const inner = (P: Poly) => P.c.slice(1, -1);
  return { A: Aw, B: Bw, C: Cw, D: Dw, F, S, K, E, ub: uniq([...inner(F), ...inner(K)]), vb: uniq([...inner(S), ...inner(E)]) };
}
/** Plan point of block parameters (u, v) — Coons patch of the four edges. */
export function X(m: BlockMap, u: number, v: number): V2 {
  const f = along(m.F, u), k = along(m.K, u), s = along(m.S, v), e = along(m.E, v);
  const o = (i: 0 | 1) => (1 - v) * f[i] + v * k[i] + (1 - u) * s[i] + u * e[i]
    - ((1 - u) * (1 - v) * m.B[i] + u * (1 - v) * m.C[i] + (1 - u) * v * m.A[i] + u * v * m.D[i]);
  return [o(0), o(1)];
}
/** Block parameters (u, v) of a plan point (Newton from the parallelogram estimate). */
export function inv(m: BlockMap, q: V2): V2 {
  let uv = solve2(sub(m.C, m.B), sub(m.A, m.B), sub(q, m.B)) ?? [0.5, 0.5];
  const h = 1e-6;
  for (let it = 0; it < 30; it++) {
    const p = X(m, uv[0], uv[1]), r = sub(q, p);
    if (len(r) < 1e-9) break;
    const pu = X(m, uv[0] + h, uv[1]), pv = X(m, uv[0], uv[1] + h);
    const d = solve2([(pu[0] - p[0]) / h, (pu[1] - p[1]) / h], [(pv[0] - p[0]) / h, (pv[1] - p[1]) / h], r);
    if (!d) break;
    uv = [uv[0] + d[0], uv[1] + d[1]];
  }
  return uv;
}
/** 3D point of local cell coordinates (s, t ∈ [0, 1]) at height z. */
export function pt(m: BlockMap, r: Cell, s: number, t: number, z: number): V3 {
  const w = X(m, r[0] + s * (r[1] - r[0]), r[2] + t * (r[3] - r[2]));
  return [w[0], w[1], z];
}
/** Kinks of the grid inside (a, b), as local fractions. */
const lbreaks = (br: number[], a: number, b: number) => br.filter(x => x > a + EPS && x < b - EPS).map(x => (x - a) / (b - a));
const sBreaks = (m: BlockMap, r: Cell) => lbreaks(m.ub, r[0], r[1]);
const tBreaks = (m: BlockMap, r: Cell) => lbreaks(m.vb, r[2], r[3]);
const d2 = (a: V2, b: V2) => len(sub(a, b));
/** Cell size [m]: mean length along u and along v. */
export function cellSize(m: BlockMap, r: Cell): [number, number] {
  return [(d2(X(m, r[1], r[2]), X(m, r[0], r[2])) + d2(X(m, r[1], r[3]), X(m, r[0], r[3]))) / 2,
    (d2(X(m, r[0], r[3]), X(m, r[0], r[2])) + d2(X(m, r[1], r[3]), X(m, r[1], r[2]))) / 2];
}
const minSize = (m: BlockMap, r: Cell): [number, number] => [
  Math.min(d2(X(m, r[1], r[2]), X(m, r[0], r[2])), d2(X(m, r[1], r[3]), X(m, r[0], r[3]))),
  Math.min(d2(X(m, r[0], r[3]), X(m, r[0], r[2])), d2(X(m, r[1], r[3]), X(m, r[1], r[2]))),
];
/** Image outline of a cell at height z (through the kinks). */
export function cellOutline(c: Cam, m: BlockMap, r: Cell, z = 0): V2[] {
  const sb = [0, ...sBreaks(m, r)], tb = [0, ...tBreaks(m, r)];
  const loc: V2[] = [...sb.map(s => [s, 0] as V2), ...tb.map(t => [1, t] as V2), ...sb.map(s => [1 - s, 1] as V2), ...tb.map(t => [0, 1 - t] as V2)];
  return loc.map(([s, t]) => project(c, pt(m, r, s, t, z)));
}
/** Image polyline of a block edge at the ground. */
export function edgeImg(c: Cam, m: BlockMap, e: Edge): V2[] { return m[e].w.map(w => project(c, [w[0], w[1], 0])); }

// ---------------------------------------------------------------- the visible outline and the top line

/** Visible ground outline A → B → C: image points with their s (0 = A, 1 = B, 2 = C). */
export function outline(c: Cam, m: BlockMap): { s: number; p: V2 }[] {
  const out: { s: number; p: V2 }[] = [];
  for (let i = m.S.w.length - 1; i >= 0; i--) out.push({ s: 1 - m.S.c[i], p: project(c, [m.S.w[i][0], m.S.w[i][1], 0]) });
  for (let i = 1; i < m.F.w.length; i++) out.push({ s: 1 + m.F.c[i], p: project(c, [m.F.w[i][0], m.F.w[i][1], 0]) });
  return out;
}
/** The point of the visible outline under image x: s and the image y of the ground there. */
export function groundAt(ol: { s: number; p: V2 }[], x: number): { s: number; y: number } {
  for (let i = 0; i < ol.length - 1; i++) {
    const a = ol[i].p, b = ol[i + 1].p;
    if ((x - a[0]) * (x - b[0]) <= 0 && Math.abs(b[0] - a[0]) > 1e-9) {
      const t = (x - a[0]) / (b[0] - a[0]);
      return { s: ol[i].s + t * (ol[i + 1].s - ol[i].s), y: a[1] + t * (b[1] - a[1]) };
    }
  }
  const e = Math.abs(x - ol[0].p[0]) < Math.abs(x - ol[ol.length - 1].p[0]) ? ol[0] : ol[ol.length - 1];
  return { s: e.s, y: e.p[1] };
}
/** Ground image point at s of the visible outline. */
export function groundImg(c: Cam, m: BlockMap, s: number): V2 {
  const w = s <= 1 ? along(m.S, 1 - s) : along(m.F, s - 1);
  return project(c, [w[0], w[1], 0]);
}
/** dy of the top line at s. */
export function dyAt(top: TopPt[], s: number): number {
  if (!top.length) return 0;
  if (s <= top[0].s) return top[0].dy;
  for (let i = 0; i < top.length - 1; i++) if (s <= top[i + 1].s) {
    const a = top[i], b = top[i + 1], k = b.s - a.s > 1e-12 ? (s - a.s) / (b.s - a.s) : 0;
    return a.dy + k * (b.dy - a.dy);
  }
  return top[top.length - 1].dy;
}
/** Height [m] of the top line at s. */
export const topZ = (c: Cam, top: TopPt[], s: number) => dyAt(top, s) / kz(c);
/** Image polyline of the top line (through the kinks of the ground and its own vertices). */
export function topImg(c: Cam, m: BlockMap, top: TopPt[]): V2[] {
  const ss = uniq([...outline(c, m).map(o => o.s), ...top.map(t => t.s)]).filter(s => s >= -EPS && s <= 2 + EPS);
  return ss.map(s => { const g = groundImg(c, m, s); return [g[0], g[1] - dyAt(top, s)]; });
}

/** Height [m] of a click on the top of a wall of cell r: the frontmost wall under it, else the nearest corner. */
export function eaveHeight(c: Cam, m: BlockMap, r: Cell, e: V2): number {
  let gy = -Infinity;
  const ol = cellOutline(c, m, r, 0);
  for (let i = 0; i < ol.length; i++) {
    const a = ol[i], b = ol[(i + 1) % ol.length];
    if ((e[0] - a[0]) * (e[0] - b[0]) <= 0 && Math.abs(b[0] - a[0]) > 0.3) gy = Math.max(gy, a[1] + (e[0] - a[0]) / (b[0] - a[0]) * (b[1] - a[1]));
  }
  if (gy === -Infinity) gy = ol.reduce((best, p) => (Math.abs(p[0] - e[0]) < Math.abs(best[0] - e[0]) ? p : best))[1];
  return Math.max(0.3, (gy - e[1]) / kz(c));
}
/** A flat top line at the height of an eaves click over the whole block. */
export function flatTop(c: Cam, m: BlockMap, e: V2): TopPt[] {
  const dy = eaveHeight(c, m, [0, 1, 0, 1], e) * kz(c);
  return [{ s: 0, dy }, { s: 1, dy }, { s: 2, dy }];
}
/** Convert a format-2 block (one eaves click) to a top line; adds missing fields. */
export function upgrade(block: Block, st: Settings) {
  block.kinks ??= { F: [], S: [], K: [], E: [] };
  block.top ??= [];
  block.D ??= null;
  const cam = camera(block.corners, st);
  if (cam && block.eave && !block.top.length) block.top = flatTop(cam, blockMap(cam, block), block.eave);
  delete block.eave;
}
/** Default height of a cell: the top line over its visible wall(s), else the height at B. */
export function cellH(c: Cam, top: TopPt[], r: Cell): number {
  const hs: number[] = [];
  if (r[2] < EPS) hs.push(topZ(c, top, 1 + (r[0] + r[1]) / 2));
  if (r[0] < EPS) hs.push(topZ(c, top, 1 - (r[2] + r[3]) / 2));
  return hs.length ? Math.max(...hs) : topZ(c, top, 1);
}

// ---------------------------------------------------------------- roofs

/** Ridge point from one click: position a (0..1, along dir, centred across the cell) and height. */
function ridgePoint(c: Cam, m: BlockMap, r: Cell, dir: 'x' | 'y', q: V2): { a: number; h: number } | null {
  const br = [0, ...(dir === 'x' ? sBreaks(m, r) : tBreaks(m, r)), 1];
  const im = br.map(a => project(c, dir === 'x' ? pt(m, r, a, 0.5, 0) : pt(m, r, 0.5, a, 0)));
  let i = im.findIndex((p, k) => k < im.length - 1 && (q[0] - p[0]) * (q[0] - im[k + 1][0]) <= 0 && Math.abs(im[k + 1][0] - p[0]) > 1e-9);
  if (i < 0) i = Math.abs(q[0] - im[0][0]) < Math.abs(q[0] - im[im.length - 1][0]) ? 0 : im.length - 2;
  const p0 = im[i], p1 = im[i + 1];
  if (Math.abs(p1[0] - p0[0]) < 1e-6) return null;
  const t = (q[0] - p0[0]) / (p1[0] - p0[0]);
  return { a: br[i] + t * (br[i + 1] - br[i]), h: (p0[1] + t * (p1[1] - p0[1]) - q[1]) / kz(c) };
}

const SNAP = 0.15;   // ridge end within 15 % of the length from the gable → gable

/** Building shape from its cell, eaves height and ridge clicks. */
export function shapeOf(c: Cam, m: BlockMap, r: Cell, H: number, h: Pick<Leaf, 'ridge' | 'roof' | 'dir'>): Shape {
  const [wu, wv] = cellSize(m, r);
  const out: Shape = { r, H, roof: 'flat', dir: wu >= wv ? 'x' : 'y', r0: 0, r1: 1, Hr: H };
  if (h.roof === 'flat' || !h.ridge.length) return out;
  // ridge direction: as chosen, or by the drawn ridge line (2 clicks) / the more gable-like solution (1 click)
  let dir: 'x' | 'y' = h.dir === 'auto' ? out.dir : h.dir;
  if (h.dir === 'auto') {
    if (h.ridge.length >= 2) {
      const v = sub(h.ridge[1], h.ridge[0]);
      const eu = sub(project(c, pt(m, r, 1, 0.5, 0)), project(c, pt(m, r, 0, 0.5, 0))), ev = sub(project(c, pt(m, r, 0.5, 1, 0)), project(c, pt(m, r, 0.5, 0, 0)));
      dir = Math.abs(v[0] * eu[0] + v[1] * eu[1]) / (len(eu) || 1) >= Math.abs(v[0] * ev[0] + v[1] * ev[1]) / (len(ev) || 1) ? 'x' : 'y';
    } else {
      const end = (d: 'x' | 'y') => {
        const p = ridgePoint(c, m, r, d, h.ridge[0]); if (!p) return 9;
        return Math.min(Math.abs(p.a), Math.abs(1 - p.a)) + (p.a < -0.1 || p.a > 1.1 ? 5 : 0);
      };
      dir = end('x') <= end('y') ? 'x' : 'y';
    }
  }
  const rs = h.ridge.slice(0, 2).map(p => ridgePoint(c, m, r, dir, p)).filter((p): p is { a: number; h: number } => !!p);
  if (!rs.length) return out;
  const Hr = Math.max(H + 0.1, rs.reduce((t, p) => t + p.h, 0) / rs.length);
  const us = rs.map(p => Math.min(1, Math.max(0, p.a))).sort((p, q) => p - q);
  let roof: 'gable' | 'hip' = 'gable', r0 = 0, r1 = 1;
  if (h.roof !== 'gable') {
    if (us.length === 1) {   // one ridge end: a hip only if asked, mirrored about the middle
      if (h.roof === 'hip') { const i = Math.min(us[0], 1 - us[0]); r0 = i; r1 = 1 - i; roof = 'hip'; }
    } else {
      r0 = us[0] < SNAP && h.roof !== 'hip' ? 0 : us[0];
      r1 = 1 - us[1] < SNAP && h.roof !== 'hip' ? 1 : us[1];
      roof = r0 > 0 || r1 < 1 ? 'hip' : 'gable';
    }
  }
  return { ...out, roof, dir, r0, r1, Hr };
}
/** Image points of the ridge ends of a roof along dir at height Hr (r0, r1: ends along the ridge). */
export function ridgeEnds(c: Cam, m: BlockMap, r: Cell, dir: 'x' | 'y', Hr: number, r0 = 0, r1 = 1): V2[] {
  return [r0, r1].map(a => project(c, dir === 'x' ? pt(m, r, a, 0.5, Hr) : pt(m, r, 0.5, a, Hr)));
}
/** A default roof: gable along the longer side, 45° slopes. */
export function defaultRidge(c: Cam, m: BlockMap, r: Cell, H: number): { dir: 'x' | 'y'; ridge: V2[] } {
  const [wu, wv] = cellSize(m, r), dir = wu >= wv ? 'x' : 'y';
  return { dir, ridge: ridgeEnds(c, m, r, dir, H + Math.min(wu, wv) / 2) };
}
/** Roof (or eaves) height at local (s, t). */
export function zr(s: Shape, ls: number, lt: number): number {
  if (s.roof === 'flat') return s.H;
  const [a, b] = s.dir === 'x' ? [ls, lt] : [lt, ls];
  let ramp = 1;
  if (a < s.r0) ramp = a / s.r0; else if (a > s.r1) ramp = (1 - a) / (1 - s.r1);
  return s.H + (s.Hr - s.H) * Math.max(0, Math.min(1 - Math.abs(2 * b - 1), ramp));
}

// ---------------------------------------------------------------- partition of the block

/** Cells with their parameters, along the front B–A (v) and then into the block (u). */
export function leaves(block: Block): Leaf[] {
  return [...block.cells].sort((a, b) => a.r[2] - b.r[2] || a.r[0] - b.r[0]);
}
/** Is every cell at least MIN metres wide? */
export const valid = (block: Block, m: BlockMap) => block.cells.every(l => { const [a, b] = minSize(m, l.r); return a >= MIN - 1e-9 && b >= MIN - 1e-9; });

function split(block: Block, m: BlockMap, l: Leaf, axis: 'x' | 'y', f: number): Leaf | null {
  const k = axis === 'x' ? 0 : 2;
  if (f <= l.r[k] + EPS || f >= l.r[k + 1] - EPS) return null;
  const a: Cell = [...l.r], b: Cell = [...l.r]; a[k + 1] = f; b[k] = f;
  const ia = axis === 'x' ? 0 : 1;
  if (minSize(m, a)[ia] < MIN || minSize(m, b)[ia] < MIN) return null;
  const n = newLeaf(b); n.yard = l.yard;
  l.r = a; l.ridge = []; l.done = false;              // a roof drawn over the whole building no longer applies
  block.cells.push(n);
  return n;
}
/** Split one cell at block fraction f of the axis (x: the cut line is u = f); false if a piece would be too small. */
export function splitCell(block: Block, m: BlockMap, id: string, axis: 'x' | 'y', f: number): boolean {
  const l = block.cells.find(c => c.id === id);
  return !!l && !!split(block, m, l, axis, f);
}
/** Split every cell the line axis = f crosses (a cut through the whole block). */
export function cutLine(block: Block, m: BlockMap, axis: 'x' | 'y', f: number): number {
  const k = axis === 'x' ? 0 : 2;
  return block.cells.filter(l => l.r[k] < f - EPS && l.r[k + 1] > f + EPS).reduce((n, l) => n + (split(block, m, l, axis, f) ? 1 : 0), 0);
}
/** An inner courtyard: the cell becomes 4 corner buildings, 4 wings of the given depth [m] and the yard inside. */
export function courtyard(block: Block, m: BlockMap, id: string, depth: number): boolean {
  const l = block.cells.find(c => c.id === id); if (!l) return false;
  const [wu, wv] = cellSize(m, l.r);
  if (wu < 2 * depth + MIN || wv < 2 * depth + MIN) return false;
  const [u0, u1, v0, v1] = l.r, du = depth / wu * (u1 - u0), dv = depth / wv * (v1 - v0);
  const c1 = split(block, m, l, 'x', u0 + du); if (!c1) return false;
  const c2 = split(block, m, c1, 'x', u1 - du); if (!c2) return false;
  for (const col of [l, c1, c2]) { const mid = split(block, m, col, 'y', v0 + dv); if (mid) split(block, m, mid, 'y', v1 - dv); }
  const yard = block.cells.find(c => Math.abs(c.r[0] - (u0 + du)) < EPS && Math.abs(c.r[2] - (v0 + dv)) < EPS);
  if (yard) yard.yard = true;
  return true;
}

/** Inner boundaries: collinear shared edges of neighbouring cells, joined into straight segments. */
export function boundaries(block: Block): Boundary[] {
  const out: Boundary[] = [];
  for (const axis of ['x', 'y'] as const) {
    const k = axis === 'x' ? 0 : 2, o = axis === 'x' ? 2 : 0;
    const ats = [...new Set(block.cells.map(l => l.r[k + 1]).filter(a => a < 1 - EPS).map(a => a.toFixed(9)))].map(Number);
    for (const at of ats) {
      const lo = block.cells.filter(l => Math.abs(l.r[k + 1] - at) < EPS), hi = block.cells.filter(l => Math.abs(l.r[k] - at) < EPS);
      const iv: [number, number][] = [];
      for (const a of lo) for (const b of hi) { const s0 = Math.max(a.r[o], b.r[o]), s1 = Math.min(a.r[o + 1], b.r[o + 1]); if (s1 > s0 + EPS) iv.push([s0, s1]); }
      iv.sort((p, q) => p[0] - q[0]);
      for (const [s0, s1] of iv) {
        const last = out[out.length - 1];
        if (last && last.axis === axis && Math.abs(last.at - at) < EPS && s0 <= last.hi + EPS) last.hi = Math.max(last.hi, s1);
        else out.push({ axis, at, lo: s0, hi: s1 });
      }
    }
  }
  return out;
}
const onB = (b: Boundary, l: Leaf, side: 0 | 1) => {
  const k = b.axis === 'x' ? 0 : 2, o = b.axis === 'x' ? 2 : 0;
  return Math.abs(l.r[k + 1 - side] - b.at) < EPS && l.r[o] >= b.lo - EPS && l.r[o + 1] <= b.hi + EPS;
};
/** Move a boundary to fraction at; false (and unchanged) if a cell would become too small. */
export function moveBoundary(block: Block, m: BlockMap, b: Boundary, at: number): boolean {
  const k = b.axis === 'x' ? 0 : 2;
  const lo = block.cells.filter(l => onB(b, l, 0)), hi = block.cells.filter(l => onB(b, l, 1));
  const old = [...lo.map(l => l.r[k + 1]), ...hi.map(l => l.r[k])];
  lo.forEach(l => { l.r[k + 1] = at; }); hi.forEach(l => { l.r[k] = at; });
  if (at > 0 && at < 1 && valid(block, m)) { b.at = at; return true; }
  lo.forEach((l, i) => { l.r[k + 1] = old[i]; }); hi.forEach((l, i) => { l.r[k] = old[lo.length + i]; });
  return false;
}
/** Remove a boundary: the cells facing each other across it merge pairwise; false if they do not match up. */
export function removeBoundary(block: Block, b: Boundary): boolean {
  const k = b.axis === 'x' ? 0 : 2, o = b.axis === 'x' ? 2 : 0;
  const lo = block.cells.filter(l => onB(b, l, 0)), hi = block.cells.filter(l => onB(b, l, 1));
  const pairs = lo.map(a => [a, hi.find(c => Math.abs(c.r[o] - a.r[o]) < EPS && Math.abs(c.r[o + 1] - a.r[o + 1]) < EPS)] as const);
  if (!pairs.length || pairs.some(([, c]) => !c) || hi.length !== lo.length) return false;
  for (const [a, c] of pairs) { a.r[k + 1] = c!.r[k + 1]; a.ridge = []; a.done = false; block.cells.splice(block.cells.indexOf(c!), 1); }
  return true;
}
/** Merge a cell with a neighbour sharing a whole edge (the narrower direction first). */
export function mergeNeighbour(block: Block, m: BlockMap, id: string): boolean {
  const l = block.cells.find(c => c.id === id); if (!l) return false;
  const [wu, wv] = cellSize(m, l.r);
  for (const axis of (wu >= wv ? ['y', 'x'] : ['x', 'y']) as ('x' | 'y')[]) {
    const k = axis === 'x' ? 0 : 2, o = axis === 'x' ? 2 : 0;
    for (const side of [1, 0]) {
      const at = l.r[k + side];
      const c = block.cells.find(n => n !== l && Math.abs(n.r[k + 1 - side] - at) < EPS && Math.abs(n.r[o] - l.r[o]) < EPS && Math.abs(n.r[o + 1] - l.r[o + 1]) < EPS);
      if (c) { l.r[k] = Math.min(l.r[k], c.r[k]); l.r[k + 1] = Math.max(l.r[k + 1], c.r[k + 1]); l.ridge = []; l.done = false; block.cells.splice(block.cells.indexOf(c), 1); return true; }
    }
  }
  return false;
}

// ---------------------------------------------------------------- faces

function newell(p: V3[]): V3 {
  const n: V3 = [0, 0, 0];
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return norm3(n);
}
const dedupe = <T extends number[]>(p: T[], e = 1e-9): T[] => p.filter((a, i) => { const b = p[(i + 1) % p.length]; return p.length < 2 || a.some((x, k) => Math.abs(x - b[k]) > e); });

/** Cut a convex polygon by the line coord[axis] = c. */
function cutPoly(p: V2[], axis: 0 | 1, c: number): V2[][] {
  const lo: V2[] = [], hi: V2[] = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length], da = a[axis] - c, db = b[axis] - c;
    if (da <= 1e-12) lo.push(a);
    if (da >= -1e-12) hi.push(a);
    if ((da < -1e-12 && db > 1e-12) || (da > 1e-12 && db < -1e-12)) {
      const k = da / (da - db), q: V2 = [a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])];
      lo.push(q); hi.push(q);
    }
  }
  const area = (q: V2[]) => Math.abs(q.reduce((t, a, i) => { const b = q[(i + 1) % q.length]; return t + a[0] * b[1] - a[1] * b[0]; }, 0));
  return [dedupe(lo), dedupe(hi)].filter(q => q.length >= 3 && area(q) > 1e-10);
}

const SIDE: Record<Side, { at: (w: number) => V2; m: 's' | 't'; opp: Side }> = {
  s0: { at: w => [0, w], m: 's', opp: 's1' }, s1: { at: w => [1, w], m: 's', opp: 's0' },
  t0: { at: w => [w, 0], m: 't', opp: 't1' }, t1: { at: w => [w, 1], m: 't', opp: 't0' },
};
/** Block coordinate along a side at local w, and back. */
const alongB = (r: Cell, side: Side, w: number) => (side[0] === 's' ? r[2] + w * (r[3] - r[2]) : r[0] + w * (r[1] - r[0]));
const toW = (r: Cell, side: Side, x: number) => (side[0] === 's' ? (x - r[2]) / (r[3] - r[2]) : (x - r[0]) / (r[1] - r[0]));
const extent = (r: Cell, side: Side): V2 => (side[0] === 's' ? [r[2], r[3]] : [r[0], r[1]]);
function adjacent(r: Cell, side: Side, n: Cell): boolean {
  const [lo, hi] = extent(r, side), [nlo, nhi] = extent(n, side);
  const touch = side === 's0' ? n[1] - r[0] : side === 's1' ? n[0] - r[1] : side === 't0' ? n[3] - r[2] : n[2] - r[3];
  return Math.abs(touch) < EPS && nlo < hi - EPS && nhi > lo + EPS;
}
const prof = (s: Shape, side: Side, w: number) => { const [a, b] = SIDE[side].at(w); return zr(s, a, b); };

function orient(f: Face, out: V3): Face {
  if (dot3(f.n, out) < 0) { f.pts.reverse(); f.q.reverse(); f.n = [-f.n[0], -f.n[1], -f.n[2]]; }
  return f;
}

/** One side wall of building i: only the parts above its neighbours there; pieces follow the kinks. */
function wallFaces(m: BlockMap, shapes: (Shape | null)[], i: number, side: Side): Face[] {
  const s = shapes[i]!, r = s.r, [lo, hi] = extent(r, side), opp = SIDE[side].opp;
  const nb = shapes.filter((n, j): n is Shape => !!n && j !== i && adjacent(r, side, n.r));
  const grid = [0, ...lbreaks(side[0] === 's' ? m.vb : m.ub, lo, hi), 1];
  const ws = uniq([...grid, 0.5, ...nb.flatMap(n => { const [a, b] = extent(n.r, side); return [a, b, (a + b) / 2].map(x => toW(r, side, x)); })].filter(w => w >= 0 && w <= 1));
  const f = (w: number) => prof(s, side, w);
  const sc = pt(m, r, ...SIDE[side].at(0.5), 0), cc = pt(m, r, 0.5, 0.5, 0), out: V3 = [sc[0] - cc[0], sc[1] - cc[1], 0];
  const faces: Face[] = [];
  type Run = { xs: number[]; bot: number[]; top: number[]; zero: boolean };
  const emit = (run: Run | null) => {
    if (!run) return;
    const loc: V2[] = dedupe([...run.xs.map((x, k) => [x, run.bot[k]] as V2), ...run.xs.map((x, k) => [x, run.top[k]] as V2).reverse()]);
    if (loc.length < 3) return;
    const q: V3[] = loc.map(([w, z]) => { const [a, b] = SIDE[side].at(w); return [a, b, z]; });
    const pts = q.map(([a, b, z]) => pt(m, r, a, b, z));
    faces.push(orient({ house: i, kind: 'wall', pts, q, n: newell(pts), vis: 0, tex: 'own', uv: [], m: SIDE[side].m, side }, out));
  };
  for (let k = 0; k < grid.length - 1; k++) {
    const seg = ws.filter(w => w >= grid[k] - 1e-12 && w <= grid[k + 1] + 1e-12);
    let run: Run | null = null;
    for (let j = 0; j < seg.length - 1; j++) {
      const wa = seg[j], wb = seg[j + 1]; if (wb - wa < 1e-9) continue;
      const xm = alongB(r, side, (wa + wb) / 2);
      const n = nb.find(n => { const [a, b] = extent(n.r, side); return xm > a && xm < b; });
      const g = (w: number) => (n ? prof(n, opp, toW(n.r, opp, alongB(r, side, w))) : 0);
      const fa = f(wa), fb = f(wb), ga = g(wa), gb = g(wb), da = fa - ga, db = fb - gb;
      let segs: [number, number, number, number, number, number][] = [];   // w0, w1, bot0, bot1, top0, top1
      if (da > 1e-6 && db > 1e-6) segs = [[wa, wb, ga, gb, fa, fb]];
      else if (da > 1e-6 || db > 1e-6) {
        const wc = wa + (wb - wa) * da / (da - db), zc = f(wc);
        segs = da > 0 ? [[wa, wc, ga, zc, fa, zc]] : [[wc, wb, zc, gb, zc, fb]];
      }
      for (const [w0, w1, b0, b1, t0, t1] of segs) {
        const zero = !n;
        if (run && zero && run.zero && Math.abs(run.xs[run.xs.length - 1] - w0) < 1e-9) { run.xs.push(w1); run.bot.push(b1); run.top.push(t1); }
        else { emit(run); run = { xs: [w0, w1], bot: [b0, b1], top: [t0, t1], zero }; }
      }
    }
    emit(run);
  }
  return faces;
}

/** Roof faces of building i: facets of the roof, cut along the kinks of the block. */
function roofFaces(m: BlockMap, s: Shape, i: number): Face[] {
  const R0: V2 = [s.r0, 0.5], R1: V2 = [s.r1, 0.5];
  const facets: { p: V2[]; m: 'a' | 'b' }[] = s.roof === 'flat'
    ? [{ p: [[0, 0], [1, 0], [1, 1], [0, 1]], m: 'b' }]
    : [
      { p: dedupe([[0, 0], [1, 0], R1, R0]), m: 'b' }, { p: dedupe([[1, 1], [0, 1], R0, R1]), m: 'b' },
      ...(s.r0 > 1e-6 ? [{ p: [[0, 1], [0, 0], R0] as V2[], m: 'a' as const }] : []),
      ...(s.r1 < 1 - 1e-6 ? [{ p: [[1, 0], [1, 1], R1] as V2[], m: 'a' as const }] : []),
    ];
  const toST = (p: V2): V2 => (s.dir === 'x' ? p : [p[1], p[0]]);
  const sb = sBreaks(m, s.r), tb = tBreaks(m, s.r);
  const faces: Face[] = [];
  for (const fc of facets) {
    let ps = [fc.p.map(toST)];
    for (const c of sb) ps = ps.flatMap(p => cutPoly(p, 0, c));
    for (const c of tb) ps = ps.flatMap(p => cutPoly(p, 1, c));
    const mir: 's' | 't' = (fc.m === 'b') === (s.dir === 'x') ? 't' : 's';
    for (const p of ps) {
      const q: V3[] = p.map(([a, b]) => [a, b, zr(s, a, b)]);
      const pts = q.map(([a, b, z]) => pt(m, s.r, a, b, z));
      faces.push(orient({ house: i, kind: 'roof', pts, q, n: newell(pts), vis: 0, tex: 'own', uv: [], m: s.roof === 'flat' ? null : mir }, [0, 0, 1]));
    }
  }
  return faces;
}

/** Faces of building i, oriented outwards, party walls left out. */
export function houseFaces(m: BlockMap, shapes: (Shape | null)[], i: number): Face[] {
  return [...(['t0', 's1', 't1', 's0'] as Side[]).flatMap(side => wallFaces(m, shapes, i, side)), ...roofFaces(m, shapes[i]!, i)];
}

/** Ray (origin o, direction r) against triangle abc; distance or Infinity. */
function hit(o: V3, r: V3, a: V3, b: V3, c: V3): number {
  const e1: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2: V3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const p = cross3(r, e2), det = dot3(e1, p);
  if (Math.abs(det) < 1e-12) return Infinity;
  const t0: V3 = [o[0] - a[0], o[1] - a[1], o[2] - a[2]];
  const u = dot3(t0, p) / det; if (u < 0 || u > 1) return Infinity;
  const q = cross3(t0, e1), v = dot3(r, q) / det; if (v < 0 || u + v > 1) return Infinity;
  const t = dot3(e2, q) / det;
  return t > 1e-6 ? t : Infinity;
}

const tris = (p: V3[]): [V3, V3, V3][] => p.slice(1, -1).map((_, i) => [p[0], p[i + 1], p[i + 2]]);
const FAR = 1e4;
type BBox = [number, number, number, number];
const bbox = (c: Cam, f: Face): BBox => {
  const ps = f.pts.map(p => project(c, p));
  return [Math.min(...ps.map(p => p[0])), Math.min(...ps.map(p => p[1])), Math.max(...ps.map(p => p[0])), Math.max(...ps.map(p => p[1]))];
};
const inBox = (b: BBox, q: V2) => q[0] >= b[0] - 0.01 && q[0] <= b[2] + 0.01 && q[1] >= b[1] - 0.01 && q[1] <= b[3] + 0.01;

/** Faces of the whole block with visibility and texture source. */
export function blockFaces(c: Cam, m: BlockMap, shapes: (Shape | null)[]): Face[] {
  const faces = shapes.flatMap((s, i) => (s ? houseFaces(m, shapes, i) : []));
  const all = faces.map(f => tris(f.pts)), boxes = faces.map(f => bbox(c, f));
  const r: V3 = [-c.d[0], -c.d[1], -c.d[2]];
  for (const [fi, f] of faces.entries()) {
    if (dot3(f.n, c.d) <= 1e-4) { f.vis = 0; continue; }
    const g = f.pts.reduce<V3>((t, p) => [t[0] + p[0] / f.pts.length, t[1] + p[1] / f.pts.length, t[2] + p[2] / f.pts.length], [0, 0, 0]);
    const samples: V3[] = [g, ...f.pts.slice(0, 6).map(p => [g[0] + 0.7 * (p[0] - g[0]), g[1] + 0.7 * (p[1] - g[1]), g[2] + 0.7 * (p[2] - g[2])] as V3)];
    let seen = 0;
    for (const sp of samples) {
      const o: V3 = [sp[0] + c.d[0] * FAR, sp[1] + c.d[1] * FAR, sp[2] + c.d[2] * FAR], q = project(c, sp);
      let blocked = false;
      for (let fj = 0; fj < faces.length && !blocked; fj++) {
        if (fj === fi || !inBox(boxes[fj], q)) continue;
        for (const [a, b, cc] of all[fj]) if (hit(o, r, a, b, cc) < FAR - 0.02) { blocked = true; break; }
      }
      if (!blocked) seen++;
    }
    f.vis = seen / samples.length;
  }
  for (const f of faces) {
    if (f.vis >= 0.5 || !f.m) { f.tex = 'own'; f.uv = f.pts.map(p => project(c, p)); continue; }
    // mirror counterpart: the same local point on the opposite wall / slope of the building
    const rr = shapes[f.house]!.r;
    f.tex = 'mirror'; f.uv = f.q.map(([a, b, z]) => project(c, pt(m, rr, f.m === 's' ? 1 - a : a, f.m === 't' ? 1 - b : b, z)));
  }
  return faces;
}

/** Frontmost face under an image point: index into faces and the 3D point. */
export function pick(c: Cam, faces: Face[], p: V2): { face: number; X: V3 } | null {
  const g = ground(c, p);
  const o: V3 = [g[0] + c.d[0] * FAR, g[1] + c.d[1] * FAR, c.d[2] * FAR], r: V3 = [-c.d[0], -c.d[1], -c.d[2]];
  let best: { face: number; X: V3 } | null = null, bt = Infinity;
  faces.forEach((f, i) => {
    if (!inBox(bbox(c, f), p)) return;
    for (const [a, b, cc] of tris(f.pts)) {
      const t = hit(o, r, a, b, cc);
      if (t < bt) { bt = t; best = { face: i, X: [o[0] + r[0] * t, o[1] + r[1] * t, o[2] + r[2] * t] }; }
    }
  });
  return best;
}
/** Cell under a plan point. */
export const cellAt = (block: Block, m: BlockMap, g: V2): Leaf | undefined => {
  const [u, v] = inv(m, g);
  return block.cells.find(l => u >= l.r[0] - EPS && u <= l.r[1] + EPS && v >= l.r[2] - EPS && v <= l.r[3] + EPS);
};

export interface Built { leaf: Leaf; r: Cell; shape: Shape | null; H: number }

/** Everything the UI needs from the project. */
export function build(block: Block, st: Settings) {
  const cam = camera(block.corners, st);
  if (!cam) return { cam: null, map: null, H: 0, items: [] as Built[], faces: [] as Face[] };
  const map = blockMap(cam, block);
  const top = block.top?.length ? block.top : block.eave ? flatTop(cam, map, block.eave) : [];
  const H = top.length ? topZ(cam, top, 1) : 0;
  const items: Built[] = leaves(block).map(leaf => {
    const h = !top.length ? 0 : leaf.eave ? eaveHeight(cam, map, leaf.r, leaf.eave) : cellH(cam, top, leaf.r);
    return { leaf, r: leaf.r, H: h, shape: leaf.yard || h <= 0 ? null : shapeOf(cam, map, leaf.r, h, leaf) };
  });
  return { cam, map, H, items, faces: blockFaces(cam, map, items.map(i => i.shape)) };
}
