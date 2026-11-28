// isobuild.html — standalone helper: a 3D block of houses from manual clicks in an isometric map.
//   1. block corners (3 at the ground) + top of a wall → camera, block, default height
//   2. outline: kinks of the ground line (any edge, hidden corner D) and of the top (eaves) line
//   3. building boundaries: clicks on walls / roofs split the building under the cursor (Ctrl: through the block),
//      inner courtyards in one step
//   4. roofs per building: 1–2 ridge ends, ridge across / along the street, eaves from the top line or dragged
// Input: any image of an isometric / bird's-eye drawing; output: textured glTF (.glb) of the block, project JSON.
// Geometry lives in isoblock.ts (pure, tested); this file is the editor (image canvas, three.js preview, export).
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import {
  boundaries, build, cellAt, cellOutline, cellSize, courtyard, cutLine, DEFAULTS, defaultRidge, dyAt, edgeImg, flatTop, ground, groundAt, groundImg,
  inv, mergeNeighbour, moveBoundary, newBlock, orderBase, outline, pick, project, pt, removeBoundary, ridgeEnds, splitCell, topImg, upgrade, X,
  type Block, type Boundary, type Built, type Cell, type Edge, type Leaf, type Settings, type V2, type V3,
} from './isoblock';

interface Project { format: 'isobuild-3'; image: string; size: [number, number]; settings: Settings; block: Block }
type Tool = 'block' | 'lines' | 'split' | 'roof';
const TOOLS: Tool[] = ['block', 'lines', 'split', 'roof'];
const KEY = 'isobuild3:', KEY2 = 'isobuild2:';
const EDGES: Edge[] = ['F', 'S', 'K', 'E'];

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------------------------------------------------------------- texts (cs / en)
let lang: 'cs' | 'en' = 'cs';
const EN: Record<string, string> = {
  title: 'Block of houses from an isometric map', open: 'Open map…', sample: 'Map TE 1618', reset: 'Start over', load: 'Load project…', save: 'Save project', glb: 'Export 3D (.glb)',
  hSteps: 'Steps', t1: 'Block corners', t2: 'Outline and lines', t3: 'Building boundaries', t4: 'Roofs',
  h1: 'Click the 3 visible corners of the block at the ground — left, front (lowest) and right — then the top edge of the wall above one of them. That is the default height of all buildings.',
  width: 'B–C of the block [m]', ratio: 'depth B–A ×', exag: 'height exaggeration ×',
  scaleHint: 'Block axes: x along B–C, y along B–A, verticals are vertical. Drawings often exaggerate heights — exaggeration 2 means heights twice the plan scale.',
  hL: 'The yellow lower line is the outline of the block at the ground, the blue upper line the eaves over the visible walls. Click a line to add a kink, drag to move it, double-click to delete. Corners A, B, C and the hidden corner D at the back can be dragged.',
  kReset: 'straight edges', dReset: 'D parallel', tReset: 'flat eaves',
  h2: 'Click a wall where one building ends and the next begins — the block is split there across the wall. A click on a roof splits as chosen below. With <kbd>Ctrl</kbd> the cut runs through the whole block (e.g. to separate back yards). Drag the diamond to move a boundary, double-click it to remove it.',
  cut: 'cut on a roof', cAuto: 'across the ridge / longer side', cX: 'parallel to B–A', cY: 'parallel to B–C',
  cdepth: 'wing depth [m]', court: 'inner courtyard', courtHint: 'An inner courtyard splits the selected building (or the whole block) into 4 corner houses, 4 wings of the given depth and a yard in the middle.',
  h3: 'For the selected building click 1–2 ridge ends. The eaves come from the top line; drag point H to adjust them. <kbd>R</kbd> turns the ridge across / along the wall. When done, the next building is selected.',
  rotate: 'turn the ridge', flat: 'no ridge', done: 'done', nextB: 'next building', eaveLine: 'eaves from the line', defRoofs: 'default roofs for the rest',
  roof: 'roof', rAuto: 'from the points', rGable: 'gable', rHip: 'hip', rFlat: 'flat', dir: 'ridge', dAuto: 'from the points', dX: 'along B–C', dY: 'along B–A',
  hBuild: 'Buildings of the block', yard: 'yard (no building)', merge: 'merge with neighbour', undo: 'undo', hHelp: 'Controls',
  help: 'Dragging a point or a diamond moves it; dragging elsewhere or with the right button pans, the wheel zooms. <kbd>Shift</kbd>+click selects a building, <kbd>Tab</kbd> next building, <kbd>1</kbd>–<kbd>4</kbd> steps, <kbd>Ctrl+Z</kbd> undo. Double-click in the list zooms to the building.',
  texHint: 'Visible faces take their texture straight from the map; faces turned away or hidden take it from the opposite (mirrored) face of the same building. Party walls are left out.',
  capImg: 'isometric map', drop: 'Open an image of an isometric map (or drop it here), or the TE 1618 map.', cap3: '3D model of the block',
  asDrawn: 'view as drawn', persp: 'perspective', edges: 'edges', tint: 'mark inferred',
};
const CS: Record<string, string> = {};
document.querySelectorAll<HTMLElement>('[data-t]').forEach(e => { CS[e.dataset.t!] = e.innerHTML; });
const T = (c: string, e: string) => (lang === 'cs' ? c : e);
function applyLang() {
  document.documentElement.lang = lang;
  document.querySelectorAll<HTMLElement>('[data-t]').forEach(e => { e.innerHTML = (lang === 'en' ? EN : CS)[e.dataset.t!] ?? e.innerHTML; });
  $('lang').textContent = lang === 'cs' ? 'EN' : 'CS';
  document.title = lang === 'cs' ? 'Blok z izometrické mapy' : 'Block from an isometric map';
  refresh(); drawImg();
}
$('lang').onclick = () => { lang = lang === 'cs' ? 'en' : 'cs'; applyLang(); };
const plural = (n: number, one: string, few: string, many: string) => `${n} ${n === 1 ? one : n >= 2 && n <= 4 ? few : many}`;

// ---------------------------------------------------------------- state
const blank = (image = '', size: [number, number] = [0, 0]): Project => ({ format: 'isobuild-3', image, size, settings: { ...DEFAULTS }, block: newBlock() });
let P: Project = blank();
let tool: Tool = 'block';
let sel: string | null = null;            // selected building (leaf id)
let img: HTMLImageElement | null = null;
type Res = ReturnType<typeof build>;
let res: Res = build(P.block, P.settings);
const view = { s: 1, tx: 0, ty: 0 };
const undoStack: string[] = [];
let flashT = 0;               // a warning in the hint bar is showing

const blockDone = () => P.block.corners.length >= 3 && P.block.top.length >= 2;
const items = () => res.items;
const itemOf = (id: string | null) => res.items.find(i => i.leaf.id === id);
const idx = (id: string | null) => res.items.findIndex(i => i.leaf.id === id);
const label = (i: number) => res.items[i]?.leaf.name || (res.items[i]?.leaf.yard ? T(`dvůr ${i + 1}`, `yard ${i + 1}`) : T(`budova ${i + 1}`, `building ${i + 1}`));
const stage = (l?: Leaf) => (!l ? 'none' : l.yard ? 'yard' : l.done || l.ridge.length >= 2 ? 'done' : 'ridge');
const fmt = (r: Cell) => { const [a, b] = res.map ? cellSize(res.map, r) : [0, 0]; return `${a.toFixed(1)} × ${b.toFixed(1)} m`; };

function snapshot() { undoStack.push(JSON.stringify({ block: P.block, settings: P.settings })); if (undoStack.length > 200) undoStack.shift(); }
function undo() {
  const s = undoStack.pop(); if (!s) return;
  const o = JSON.parse(s); P.block = o.block; P.settings = o.settings;
  update(true);
}
function save() {
  if (!P.image) return;
  try { localStorage.setItem(KEY + P.image, JSON.stringify(P)); } catch { /* storage unavailable */ }
}
function setTool(t: Tool) {
  if (t !== 'block' && !blockDone()) return;
  tool = t;
  if (t === 'roof' && ['none', 'yard', 'done'].includes(stage(itemOf(sel)?.leaf))) sel = nextTodo(sel);
  refresh(); drawImg(); rebuild3d();
}
function nextTodo(from: string | null): string | null {
  const its = items(), i0 = idx(from);
  for (let k = 1; k <= its.length; k++) { const it = its[(i0 + k + its.length) % its.length]; if (stage(it.leaf) === 'ridge') return it.leaf.id; }
  return from;
}

// ---------------------------------------------------------------- image canvas
const cv = $<HTMLCanvasElement>('img');
const ctx = cv.getContext('2d')!;
const toImg = (sx: number, sy: number): V2 => [(sx - view.tx) / view.s, (sy - view.ty) / view.s];
const toScr = (p: V2): V2 => [p[0] * view.s + view.tx, p[1] * view.s + view.ty];

function fitView() {
  if (!img) return;
  const r = cv.getBoundingClientRect();
  view.s = Math.min(r.width / img.width, r.height / img.height);
  view.tx = (r.width - img.width * view.s) / 2; view.ty = (r.height - img.height * view.s) / 2;
}
function zoomTo(pts: V2[]) {
  if (!pts.length) return;
  const r = cv.getBoundingClientRect();
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const w = Math.max(30, Math.max(...xs) - Math.min(...xs)), h = Math.max(30, Math.max(...ys) - Math.min(...ys));
  view.s = Math.min(10, 0.7 * Math.min(r.width / w, r.height / h));
  view.tx = r.width / 2 - (Math.min(...xs) + w / 2) * view.s; view.ty = r.height / 2 - (Math.min(...ys) + h / 2) * view.s;
}
const cellPts = (r: Cell, H: number): V2[] => (res.cam && res.map ? [...cellOutline(res.cam, res.map, r, 0), ...cellOutline(res.cam, res.map, r, H)] : []);
/** Default place of the eaves handle: the middle of the frontmost wall of the building, at its eaves. */
function eavePos(it: Built): V2 {
  const c = res.cam!, m = res.map!;
  const mids: V2[] = [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]];
  const best = mids.reduce((a, b) => (project(c, pt(m, it.r, ...b, 0))[1] > project(c, pt(m, it.r, ...a, 0))[1] ? b : a));
  return project(c, pt(m, it.r, best[0], best[1], it.H));
}
const isFixedTop = (i: number) => [0, 1, 2].some(s => Math.abs(P.block.top[i].s - s) < 1e-9);

interface Handle { kind: 'corner' | 'D' | 'kink' | 'top' | 'eave' | 'ridge' | 'split'; i: number; p: V2; name: string; e?: Edge; leaf?: Leaf; bnd?: Boundary; z?: number }
function handles(): Handle[] {
  const out: Handle[] = [];
  const b = P.block, c = res.cam, m = res.map;
  if (tool === 'block' || tool === 'lines' || !c) {
    const abc = b.corners.length === 3 ? orderBase(b.corners) : null;
    b.corners.forEach((p, i) => out.push({ kind: 'corner', i, p, name: abc ? (p === abc.A ? 'A' : p === abc.B ? 'B' : 'C') : String(i + 1) }));
  }
  if (!c || !m) return out;
  if (tool === 'lines') {
    out.push({ kind: 'D', i: 0, p: b.D ?? project(c, [m.D[0], m.D[1], 0]), name: 'D' });
    for (const e of EDGES) b.kinks[e].forEach((p, i) => out.push({ kind: 'kink', i, p, e, name: '' }));
    b.top.forEach((t, i) => { const g = groundImg(c, m, t.s); out.push({ kind: 'top', i, p: [g[0], g[1] - t.dy], name: '' }); });
  }
  if (tool === 'split') for (const bnd of boundaries(b)) {
    // diamond on the front end of the boundary, half-way up the lower adjacent building
    const u = bnd.axis === 'x' ? bnd.at : bnd.lo, v = bnd.axis === 'x' ? bnd.lo : bnd.at;
    const near = items().filter(it => it.shape && u >= it.r[0] - 1e-6 && u <= it.r[1] + 1e-6 && v >= it.r[2] - 1e-6 && v <= it.r[3] + 1e-6);
    const hs = near.map(it => it.H), z = (hs.length ? Math.min(...hs) : res.H) / 2, w = X(m, u, v);
    out.push({ kind: 'split', i: 0, p: project(c, [w[0], w[1], z]), name: '', bnd, z });
  }
  if (tool === 'roof') for (const it of items()) {
    if (it.leaf.id !== sel || !it.shape) continue;
    out.push({ kind: 'eave', i: 0, p: it.leaf.eave ?? eavePos(it), name: 'H', leaf: it.leaf });
    it.leaf.ridge.forEach((p, i) => out.push({ kind: 'ridge', i, p, name: 'R' + (i + 1), leaf: it.leaf }));
  }
  return out;
}

let hover: V2 | null = null;   // image point under the mouse (split preview)

function drawImg() {
  const r = cv.getBoundingClientRect(), dpr = devicePixelRatio || 1;
  if (cv.width !== Math.round(r.width * dpr) || cv.height !== Math.round(r.height * dpr)) { cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, r.width, r.height);
  $('drop').style.display = img ? 'none' : '';
  if (!flashT) $('next').textContent = img ? nextHint() : '';
  $('next').style.display = img ? '' : 'none';
  if (!img) return;
  ctx.imageSmoothingEnabled = view.s < 2;
  ctx.drawImage(img, view.tx, view.ty, img.width * view.s, img.height * view.s);
  const c = res.cam, m = res.map;
  const path = (q: V2[], close = true) => { ctx.beginPath(); q.forEach((p, i) => { const s = toScr(p); if (i) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]); }); if (close) ctx.closePath(); };
  const line = (q: V2[], color: string, w: number, dash: number[] = [], close = false) => { path(q, close); ctx.setLineDash(dash); ctx.strokeStyle = color; ctx.lineWidth = w; ctx.stroke(); ctx.setLineDash([]); };
  const isSel = (house: number) => (tool === 'split' || tool === 'roof') && res.items[house]?.leaf.id === sel;
  if (c && m) {
    const quiet = tool === 'lines';
    // selected building: tinted visible faces
    for (const f of res.faces) if (isSel(f.house) && f.vis >= 0.5) { path(f.pts.map(p => project(c, p))); ctx.fillStyle = 'rgba(220,70,40,.22)'; ctx.fill(); }
    // model outlines: visible faces solid, the rest dashed only for the selection
    for (const f of res.faces) {
      const on = isSel(f.house);
      if (f.vis < 0.5 && !on) continue;
      line(f.pts.map(p => project(c, p)), on ? 'rgba(200,50,30,.95)' : quiet ? 'rgba(30,100,190,.35)' : 'rgba(30,100,190,.85)', f.vis >= 0.5 ? (on ? 2 : 1.3) : 0.8, f.vis >= 0.5 ? [] : [4, 4], true);
    }
    // yards: outline on the ground
    for (const it of items()) if (it.leaf.yard) line(cellOutline(c, m, it.r, 0), it.leaf.id === sel ? 'rgba(200,50,30,.95)' : 'rgba(60,140,60,.9)', 1.2, [2, 3], true);
    // split preview
    if (tool === 'split' && hover && !drag) {
      const cut = cutAt(hover);
      if (cut) {
        const { it, axis, f } = cut, z = it.H || res.H;
        const [a, b] = axis === 'x' ? [it.r[2], it.r[3]] : [it.r[0], it.r[1]];
        const ks = [a, ...(axis === 'x' ? m.vb : m.ub).filter(x => x > a && x < b), b];
        const at = (k: number, zz: number): V2 => { const w = axis === 'x' ? X(m, f, k) : X(m, k, f); return project(c, [w[0], w[1], zz]); };
        for (const zz of [0, z]) line(ks.map(k => at(k, zz)), 'rgba(255,170,0,.95)', 2, [6, 3]);
        line([at(a, 0), at(a, z)], 'rgba(255,170,0,.95)', 2, [6, 3]);
      }
    }
    // outline of the block: the ground edges (hidden ones dashed) and the eaves line
    if (tool === 'block' || tool === 'lines') {
      const gold = 'rgba(255,200,0,.95)';
      for (const e of EDGES) line(edgeImg(c, m, e), gold, e === 'F' || e === 'S' ? 2 : 1.2, e === 'F' || e === 'S' ? [] : [5, 4]);
      if (P.block.top.length) {
        const tl = topImg(c, m, P.block.top);
        line(tl, 'rgba(40,150,255,.95)', 2);
        for (const s of [0, 1, 2]) { const g = groundImg(c, m, s); line([g, [g[0], g[1] - dyAt(P.block.top, s)]], 'rgba(40,150,255,.7)', 1, [3, 3]); }
      }
    }
  }
  // guides: verticals above the corners for the first eaves click
  if (c && m && tool === 'block' && !P.block.top.length) {
    for (const s of [0, 1, 2]) { const g = groundImg(c, m, s); line([g, [g[0], g[1] - 4000]], 'rgba(255,200,0,.9)', 1, [6, 4]); }
  }
  // handles
  ctx.font = '600 11px system-ui'; ctx.textBaseline = 'bottom';
  for (const hd of handles()) {
    const s = toScr(hd.p);
    ctx.beginPath();
    if (hd.kind === 'split') { ctx.moveTo(s[0], s[1] - 7); ctx.lineTo(s[0] + 6, s[1]); ctx.lineTo(s[0], s[1] + 7); ctx.lineTo(s[0] - 6, s[1]); ctx.closePath(); ctx.fillStyle = '#ffb000'; }
    else if (hd.kind === 'kink' || hd.kind === 'top') { ctx.rect(s[0] - 4, s[1] - 4, 8, 8); ctx.fillStyle = hd.kind === 'kink' ? '#ffd23f' : '#5cb8ff'; }
    else { ctx.arc(s[0], s[1], 5, 0, 7); ctx.fillStyle = hd.kind === 'corner' ? '#ffd23f' : hd.kind === 'D' ? '#fff3b0' : hd.kind === 'ridge' ? '#ff7a5c' : '#6fe08a'; }
    ctx.strokeStyle = '#1f2427'; ctx.lineWidth = 1.2; ctx.fill(); ctx.stroke();
    if (hd.name) { ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.strokeText(hd.name, s[0] + 7, s[1] - 3); ctx.fillStyle = '#1f2427'; ctx.fillText(hd.name, s[0] + 7, s[1] - 3); }
  }
}

function nextHint(): string {
  const b = P.block;
  if (tool === 'block') {
    if (b.corners.length < 3) {
      const n = 3 - b.corners.length;
      return n === 3 ? T('1 · Blok: klikněte na 3 viditelné rohy bloku u země – levý, přední (nejníž) a pravý.', '1 · Block: click the 3 visible corners of the block at the ground — left, front (lowest) and right.')
        : T(`1 · Blok: ještě ${plural(n, 'roh', 'rohy', 'rohů')} u země.`, `1 · Block: ${n} more ground corner${n > 1 ? 's' : ''}.`);
    }
    if (!b.top.length) return T('1 · Blok: klikněte na horní hranu stěny (okap) nad některým rohem – žluté svislice. To je výchozí výška budov.', '1 · Block: click the top edge of a wall (eaves) above a corner — yellow verticals. That is the default height of the buildings.');
    return T('1 · Blok je hotový – rohy lze dotáhnout. Pokračujte krokem 2.', '1 · The block is complete — corners can be dragged. Continue with step 2.');
  }
  if (tool === 'lines') {
    const k = EDGES.reduce((n, e) => n + b.kinks[e].length, 0), t = b.top.length - 3;
    return T(`2 · Obrys: klik na žlutou linii u země přidá zlom, na modrou linii okapu bod; tažením doladíte, dvojklikem smažete. Teď ${plural(k, 'zlom', 'zlomy', 'zlomů')} obrysu, ${plural(Math.max(0, t), 'bod', 'body', 'bodů')} okapu. Pak krok 3.`,
      `2 · Outline: a click on the yellow ground line adds a kink, on the blue eaves line a point; drag to adjust, double-click to delete. Now ${k} kink${k === 1 ? '' : 's'}, ${Math.max(0, t)} eaves point${t === 1 ? '' : 's'}. Then step 3.`);
  }
  if (tool === 'split') {
    const n = items().filter(i => !i.leaf.yard).length, y = items().length - n;
    return T(`3 · Hranice: klikněte na stěnu tam, kde se střídají budovy (náhled oranžově), Ctrl = řez přes celý blok. Teď ${plural(n, 'budova', 'budovy', 'budov')}${y ? `, ${plural(y, 'dvůr', 'dvory', 'dvorů')}` : ''}. Pak krok 4.`,
      `3 · Boundaries: click a wall where one building meets the next (orange preview), Ctrl = cut through the block. Now ${n} building${n === 1 ? '' : 's'}${y ? `, ${y} yard${y === 1 ? '' : 's'}` : ''}. Then step 4.`);
  }
  const it = itemOf(sel), st = stage(it?.leaf), name = it ? label(idx(sel)) : '';
  if (st === 'none') return T('4 · Klikněte na budovu, kterou chcete upravit.', '4 · Click the building to edit.');
  if (st === 'yard') return T(`4 · ${name}: dvůr bez budovy – vyberte jinou budovu (Tab).`, `4 · ${name}: a yard without a building — select another building (Tab).`);
  if (st === 'ridge') return it!.leaf.ridge.length
    ? T(`4 · ${name}: druhý konec hřebene, nebo „hotovo“ (sedlová střecha přes celou budovu).`, `4 · ${name}: the other ridge end, or “done” (gable roof over the whole building).`)
    : T(`4 · ${name}: klikněte na konec hřebene (vrchol štítu / konec valby). R otočí hřeben, „bez hřebene“ = plochá.`, `4 · ${name}: click a ridge end (gable tip / hip end). R turns the ridge, “no ridge” = flat.`);
  const left = items().filter(i => stage(i.leaf) === 'ridge').length;
  return left ? T(`4 · ${name} je hotová (R otočí hřeben), zbývá ${plural(left, 'budova', 'budovy', 'budov')} (Tab).`, `4 · ${name} is complete (R turns the ridge), ${left} left (Tab).`)
    : T('Všechny budovy jsou hotové – body lze dotáhnout, model exportovat.', 'All buildings are complete — points can be dragged, the model exported.');
}

/** Building under an image point: the frontmost face, else the ground (yards, empty block). */
function hitAt(p: V2): { it: Built; X: V3; face: number | null } | null {
  const c = res.cam, m = res.map; if (!c || !m) return null;
  const h = pick(c, res.faces, p);
  if (h) return { it: res.items[res.faces[h.face].house], X: h.X, face: h.face };
  const g = ground(c, p), l = cellAt(P.block, m, g), it = l && itemOf(l.id);
  return it ? { it, X: [g[0], g[1], 0], face: null } : null;
}
/** Where a split click at image point p would cut: the building under it, the axis and the block fraction. */
function cutAt(p: V2): { it: Built; axis: 'x' | 'y'; f: number } | null {
  const h = hitAt(p); if (!h || !res.map) return null;
  const { it } = h, f = h.face !== null ? res.faces[h.face] : null;
  const [u, v] = inv(res.map, [h.X[0], h.X[1]]);
  let axis: 'x' | 'y';
  if (f && f.kind === 'wall') axis = f.side === 's0' || f.side === 's1' ? 'y' : 'x';   // across the wall
  else {
    const mm = ($<HTMLSelectElement>('cutDir')).value;
    if (mm === 'x' || mm === 'y') axis = mm;
    else if (it.shape && it.shape.roof !== 'flat') axis = it.shape.dir;                  // across the ridge
    else { const [a, b] = cellSize(res.map, it.r); axis = a >= b ? 'x' : 'y'; }        // across the longer side
  }
  return { it, axis, f: axis === 'x' ? u : v };
}

function selectAt(p: V2) {
  const h = hitAt(p); if (h) sel = h.it.leaf.id;
  refresh(); drawImg(); rebuild3d();
}

// ---------------------------------------------------------------- interaction
let drag: { h?: Handle; sx: number; sy: number; tx: number; ty: number; moved: boolean; pan: boolean; snap: boolean } | null = null;
const handleAt = (sx: number, sy: number, kinds?: Handle['kind'][]) => {
  let best = 9, h: Handle | undefined;
  for (const hd of handles()) { if (kinds && !kinds.includes(hd.kind)) continue; const s = toScr(hd.p), d = Math.hypot(s[0] - sx, s[1] - sy); if (d < best) { best = d; h = hd; } }
  return h;
};
cv.addEventListener('contextmenu', e => e.preventDefault());
cv.addEventListener('mousedown', e => {
  const r = cv.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
  drag = { h: e.button === 0 ? handleAt(sx, sy) : undefined, sx, sy, tx: view.tx, ty: view.ty, moved: false, pan: e.button !== 0, snap: false };
});
window.addEventListener('mousemove', e => {
  const r = cv.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
  if (!drag) {
    if (tool === 'split' && e.target === cv) { hover = toImg(sx, sy); drawImg(); }
    return;
  }
  if (Math.hypot(sx - drag.sx, sy - drag.sy) > 3) drag.moved = true;
  if (!drag.moved) return;
  const hd = drag.h;
  if (!hd) { view.tx = drag.tx + sx - drag.sx; view.ty = drag.ty + sy - drag.sy; drawImg(); return; }
  if (!drag.snap) { snapshot(); drag.snap = true; }
  const p = toImg(sx, sy), b = P.block, c = res.cam, m = res.map;
  if (hd.kind === 'corner') b.corners[hd.i] = p;
  else if (hd.kind === 'D') b.D = p;
  else if (hd.kind === 'kink') b.kinks[hd.e!][hd.i] = p;
  else if (hd.kind === 'top' && c && m) {
    const t = b.top[hd.i];
    if (!isFixedTop(hd.i)) t.s = Math.min(b.top[hd.i + 1].s - 1e-3, Math.max(b.top[hd.i - 1].s + 1e-3, groundAt(outline(c, m), p[0]).s));
    t.dy = Math.max(1, groundImg(c, m, t.s)[1] - p[1]);
  }
  else if (hd.kind === 'eave') { hd.leaf!.eave = p; hd.leaf!.eaveSet = true; }
  else if (hd.kind === 'ridge') hd.leaf!.ridge[hd.i] = p;
  else if (hd.kind === 'split' && c && m) {
    const [u, v] = inv(m, ground(c, p, hd.z)), bnd = hd.bnd!;
    moveBoundary(b, m, bnd, bnd.axis === 'x' ? u : v);
  }
  update(false);
});
window.addEventListener('mouseup', e => {
  if (!drag) return;
  const d = drag; drag = null;
  if (d.h && d.moved) { update(true); return; }
  if (d.moved || d.pan || !img) return;
  const r = cv.getBoundingClientRect();
  const p = toImg(e.clientX - r.left, e.clientY - r.top);
  if (e.shiftKey && (tool === 'split' || tool === 'roof')) { selectAt(p); return; }
  if (d.h) return;   // a click on a point or a diamond does not add another one
  clickAt(p, e.ctrlKey || e.metaKey);
});
cv.addEventListener('dblclick', e => {
  const r = cv.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top, b = P.block;
  if (tool === 'split') {
    const h = handleAt(sx, sy, ['split']);
    if (h) { snapshot(); if (removeBoundary(b, h.bnd!)) update(true); else { undoStack.pop(); flash(T('Tuhle hranici nejde zrušit – buňky na obou stranách si neodpovídají. Použijte „sloučit se sousedem“.', 'This boundary cannot be removed — the cells on both sides do not match. Use “merge with neighbour”.')); } }
  } else if (tool === 'lines') {
    const h = handleAt(sx, sy, ['kink', 'top', 'D']); if (!h) return;
    if (h.kind === 'top' && isFixedTop(h.i)) return;
    snapshot();
    if (h.kind === 'kink') b.kinks[h.e!].splice(h.i, 1); else if (h.kind === 'top') b.top.splice(h.i, 1); else b.D = null;
    update(true);
  }
});
cv.addEventListener('mouseleave', () => { hover = null; drawImg(); });
cv.addEventListener('wheel', e => {
  e.preventDefault();
  const r = cv.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
  const f = Math.exp(-e.deltaY * 0.0015), s = Math.min(30, Math.max(0.05, view.s * f)), k = s / view.s;
  view.tx = sx - (sx - view.tx) * k; view.ty = sy - (sy - view.ty) * k; view.s = s; drawImg();
}, { passive: false });

/** Lines tool: a click on the eaves line adds a point, on a ground edge a kink. */
function addVertex(p: V2): boolean {
  const c = res.cam, m = res.map, b = P.block; if (!c || !m) return false;
  const tol = 8 / view.s, ga = groundAt(outline(c, m), p[0]);
  if (ga.s > 1e-3 && ga.s < 2 - 1e-3 && Math.abs(ga.y - dyAt(b.top, ga.s) - p[1]) < tol && !b.top.some(t => Math.abs(t.s - ga.s) < 1e-3)) {
    b.top.push({ s: ga.s, dy: Math.max(1, ga.y - p[1]) }); b.top.sort((x, y) => x.s - y.s); return true;
  }
  let best = tol, at: { e: Edge; k: number; q: V2 } | null = null;
  for (const e of EDGES) {
    const w = edgeImg(c, m, e);
    for (let k = 0; k < w.length - 1; k++) {
      const a = w[k], d: V2 = [w[k + 1][0] - a[0], w[k + 1][1] - a[1]], L = d[0] * d[0] + d[1] * d[1]; if (L < 1e-9) continue;
      const t = ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / L; if (t < 0.02 || t > 0.98) continue;
      const q: V2 = [a[0] + t * d[0], a[1] + t * d[1]], dist = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (dist < best) { best = dist; at = { e, k, q }; }
    }
  }
  if (!at) return false;
  b.kinks[at.e].splice(at.k, 0, at.q);
  return true;
}

function clickAt(p: V2, through = false) {
  const b = P.block, c = res.cam, m = res.map;
  if (tool === 'block') {
    if (b.corners.length < 3) { snapshot(); b.corners.push(p); update(true); }
    else if (!b.top.length && c && m) { snapshot(); b.top = flatTop(c, m, p); update(true); setTool('lines'); }
    return;
  }
  if (tool === 'lines') {
    snapshot();
    if (addVertex(p)) update(true);
    else { undoStack.pop(); flash(T('Klikněte přímo na žlutou linii obrysu nebo modrou linii okapu.', 'Click right on the yellow outline or the blue eaves line.')); }
    return;
  }
  if (tool === 'split') {
    const cut = cutAt(p); if (!cut || !m) return;
    snapshot();
    if (!(through ? cutLine(b, m, cut.axis, cut.f) : splitCell(b, m, cut.it.leaf.id, cut.axis, cut.f))) { undoStack.pop(); flash(T('Tady dělit nejde – vznikla by užší budova než 0,5 m.', 'Cannot split here — a building would be narrower than 0.5 m.')); return; }
    update(true); return;
  }
  // roof tool
  const it = itemOf(sel);
  if (!it || stage(it.leaf) !== 'ridge') { selectAt(p); return; }
  snapshot();
  it.leaf.ridge.push(p); if (it.leaf.ridge.length >= 2) finish(it.leaf);
  update(true);
}
function finish(l: Leaf) { l.done = true; sel = nextTodo(l.id); }

/** Turn the ridge of a building across / along (or to dir), keeping its height. */
function turnRidge(l: Leaf, dir?: 'x' | 'y') {
  const it = itemOf(l.id), c = res.cam, m = res.map; if (!it?.shape || !c || !m) return;
  const s = it.shape, nd = dir ?? (s.dir === 'x' ? 'y' : 'x');
  if (nd === s.dir && s.roof !== 'flat') { l.dir = nd; return; }
  const [wu, wv] = cellSize(m, l.r), Hr = s.roof === 'flat' ? it.H + Math.min(wu, wv) / 2 : s.Hr;
  l.dir = nd; if (l.roof === 'flat') l.roof = 'auto';
  l.ridge = ridgeEnds(c, m, l.r, nd, Hr, s.roof === 'hip' ? s.r0 : 0, s.roof === 'hip' ? s.r1 : 1);
}

window.addEventListener('keydown', e => {
  const tg = (e.target as HTMLElement).tagName;
  if (tg === 'INPUT' || tg === 'SELECT') return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
  else if (e.key === 'Tab') { e.preventDefault(); const its = items(); if (its.length) { sel = its[(idx(sel) + (e.shiftKey ? -1 : 1) + its.length) % its.length].leaf.id; refresh(); drawImg(); rebuild3d(); } }
  else if (e.key >= '1' && e.key <= '4') setTool(TOOLS[+e.key - 1]);
  else if (e.key.toLowerCase() === 'r' && tool === 'roof') withSel(l => turnRidge(l))();
});
for (const t of TOOLS) $('t-' + t).onclick = () => setTool(t);
$('undo').onclick = undo;
const withSel = (fn: (l: Leaf) => void) => () => { const it = itemOf(sel); if (!it) return; snapshot(); fn(it.leaf); update(true); };
$('eaveLine').onclick = withSel(l => { l.eave = null; l.eaveSet = false; });
$('rotate').onclick = withSel(l => turnRidge(l));
$('flat').onclick = withSel(l => { l.ridge = []; l.roof = 'flat'; finish(l); });
$('done').onclick = withSel(l => finish(l));
$('nextB').onclick = () => { sel = nextTodo(sel); refresh(); drawImg(); rebuild3d(); };
$('defRoofs').onclick = () => {
  const c = res.cam, m = res.map; if (!c || !m) return;
  const todo = items().filter(it => it.shape && stage(it.leaf) === 'ridge'); if (!todo.length) return;
  snapshot();
  for (const it of todo) { const d = defaultRidge(c, m, it.r, it.H); it.leaf.dir = d.dir; it.leaf.ridge = d.ridge; it.leaf.done = true; }
  update(true);
};
$<HTMLSelectElement>('roof').onchange = e => withSel(l => { l.roof = (e.target as HTMLSelectElement).value as Leaf['roof']; })();
$<HTMLSelectElement>('dir').onchange = e => withSel(l => { const v = (e.target as HTMLSelectElement).value as Leaf['dir']; if (v === 'auto') l.dir = v; else turnRidge(l, v); })();
$<HTMLInputElement>('yard').onchange = e => withSel(l => { l.yard = (e.target as HTMLInputElement).checked; })();
$('merge').onclick = () => {
  if (!sel || !res.map) return;
  snapshot();
  if (mergeNeighbour(P.block, res.map, sel)) update(true);
  else { undoStack.pop(); flash(T('Žádný soused nesdílí celou stěnu této budovy.', 'No neighbour shares a whole wall of this building.')); }
};
$('court').onclick = () => {
  const m = res.map; if (!m) return;
  const it = itemOf(sel) ?? (items().length === 1 ? items()[0] : undefined);
  if (!it) { flash(T('Vyberte budovu (Shift+klik), ve které má být dvůr.', 'Select the building (Shift+click) to hold the courtyard.')); return; }
  const depth = parseFloat(($<HTMLInputElement>('cdepth')).value) || 8;
  snapshot();
  if (courtyard(P.block, m, it.leaf.id, depth)) update(true);
  else { undoStack.pop(); flash(T(`Budova je na dvůr s křídly ${depth} m příliš malá.`, `The building is too small for a courtyard with ${depth} m wings.`)); }
};
$('kReset').onclick = () => { snapshot(); P.block.kinks = { F: [], S: [], K: [], E: [] }; update(true); };
$('dReset').onclick = () => { snapshot(); P.block.D = null; update(true); };
$('tReset').onclick = () => { snapshot(); const dy = dyAt(P.block.top, 1); P.block.top = [0, 1, 2].map(s => ({ s, dy })); update(true); };
function flash(msg: string) { const n = $('next'); n.textContent = msg; n.style.background = 'rgba(160,40,30,.92)'; clearTimeout(flashT); flashT = window.setTimeout(() => { flashT = 0; n.style.background = ''; drawImg(); }, 2600); }
for (const k of ['width', 'ratio', 'exag'] as const) $<HTMLInputElement>(k).addEventListener('change', e => {
  const v = parseFloat((e.target as HTMLInputElement).value); if (!(v > 0)) return;
  snapshot(); P.settings[k] = v; fitted = false; update(true);
});
$('reset').onclick = () => {
  if (!confirm(T('Smazat celý blok a začít znovu?', 'Delete the whole block and start over?'))) return;
  snapshot(); P.block = newBlock(); sel = null; tool = 'block'; fitted = false; update(true);
};

// ---------------------------------------------------------------- side panel
function refresh() {
  for (const t of TOOLS) {
    const b = $<HTMLButtonElement>('t-' + t);
    b.classList.toggle('on', tool === t); b.disabled = t !== 'block' && !blockDone();
    b.classList.toggle('ok', t === 'block' || t === 'lines' ? blockDone() : t === 'split' ? items().length > 1 : items().length > 0 && items().every(i => ['done', 'yard'].includes(stage(i.leaf))));
    $('p-' + t).classList.toggle('hide', tool !== t);
  }
  const ul = $('houses'); ul.innerHTML = '';
  if (blockDone()) items().forEach((it, i) => {
    const li = document.createElement('li'), st = stage(it.leaf), s = it.shape;
    li.className = it.leaf.id === sel ? 'on' : '';
    const info = st === 'yard' ? T('dvůr', 'yard') : fmt(it.r) + (st === 'done' && s ? ` · ${s.Hr.toFixed(1)} m` : '');
    li.innerHTML = `<span>${label(i)}</span><small class="${st === 'done' ? 'ok' : ''}">${info}${st === 'done' ? ' ✓' : ''}</small>`;
    li.onclick = () => { sel = it.leaf.id; refresh(); drawImg(); rebuild3d(); };
    li.ondblclick = () => { zoomTo(cellPts(it.r, it.H)); drawImg(); };
    ul.appendChild(li);
  });
  const it = itemOf(sel);
  ($<HTMLSelectElement>('roof')).value = it?.leaf.roof ?? 'auto';
  ($<HTMLSelectElement>('dir')).value = it?.leaf.dir ?? 'auto';
  ($<HTMLInputElement>('yard')).checked = !!it?.leaf.yard;
  for (const id of ['roof', 'dir', 'yard', 'merge', 'eaveLine', 'rotate', 'flat', 'done', 'nextB']) ($<HTMLInputElement>(id)).disabled = !it;
  ($<HTMLButtonElement>('undo')).disabled = !undoStack.length;
  for (const k of ['width', 'ratio', 'exag'] as const) { const el = $<HTMLInputElement>(k); if (document.activeElement !== el) el.value = String(P.settings[k]); }
  ($<HTMLButtonElement>('glb')).disabled = !res.faces.length || !img;
  const s = it?.shape;
  const fs = res.faces.filter(f => res.items[f.house]?.leaf.id === sel);
  $('dims').innerHTML = it ? [
    `<b>${label(idx(sel))}</b>`,
    T(`půdorys ${fmt(it.r)} (B–C × B–A)`, `plan ${fmt(it.r)} (B–C × B–A)`),
    s ? T(`okap ${s.H.toFixed(1)} m${it.leaf.eave ? ' (vlastní)' : ' (z linie)'}`, `eaves ${s.H.toFixed(1)} m${it.leaf.eave ? ' (own)' : ' (from the line)'}`) + (s.roof === 'flat' ? T(', plochá střecha', ', flat roof')
      : T(`, hřeben ${s.Hr.toFixed(1)} m ${s.dir === 'x' ? 'podél B–C' : 'podél B–A'}, ${s.roof === 'gable' ? 'sedlová' : 'valbová'}`, `, ridge ${s.Hr.toFixed(1)} m ${s.dir === 'x' ? 'along B–C' : 'along B–A'}, ${s.roof}`)) : '',
    s ? T(`plochy: ${fs.filter(f => f.tex === 'own').length} z mapy, ${fs.filter(f => f.tex === 'mirror').length} zrcadlené`, `faces: ${fs.filter(f => f.tex === 'own').length} from the map, ${fs.filter(f => f.tex === 'mirror').length} mirrored`) : '',
  ].filter(Boolean).join('<br>') : (res.map && blockDone() ? T(`blok ${fmt([0, 1, 0, 1])}, výška u B ${res.H.toFixed(1)} m`, `block ${fmt([0, 1, 0, 1])}, height at B ${res.H.toFixed(1)} m`) : '');
}

// ---------------------------------------------------------------- 3D preview
const v3 = $<HTMLCanvasElement>('v3');
const renderer = new THREE.WebGLRenderer({ canvas: v3, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(devicePixelRatio || 1);
const scene = new THREE.Scene(); scene.background = new THREE.Color(0xe9ece9);
const groundMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0xd6dbd3 }));
groundMesh.rotation.x = -Math.PI / 2; groundMesh.position.y = -0.02; scene.add(groundMesh);
const blockG = new THREE.Group(); scene.add(blockG);
const ortho = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 5000);
const persp = new THREE.PerspectiveCamera(35, 1, 0.1, 5000);
let camera3: THREE.Camera = ortho;
let controls = new OrbitControls(camera3, v3);
let tex: THREE.Texture | null = null;
let fitted = false;

const T3 = (p: V3) => new THREE.Vector3(p[0], p[2], -p[1]);   // model (x, y, z up) → three.js (x, y up, -z)

function faceGeometry(fs: typeof res.faces, W: number, H: number, crop?: [number, number, number, number]) {
  const pos: number[] = [], uv: number[] = [];
  const [cx, cy, cw, ch] = crop ?? [0, 0, W, H];
  for (const f of fs) for (let i = 1; i < f.pts.length - 1; i++) for (const k of [0, i, i + 1]) {
    const p = T3(f.pts[k]); pos.push(p.x, p.y, p.z);
    uv.push((f.uv[k][0] - cx) / cw, 1 - (f.uv[k][1] - cy) / ch);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

function rebuild3d() {
  for (const o of [...blockG.children]) { blockG.remove(o); (o as THREE.Mesh).geometry?.dispose(); }
  if (!img || !tex || !res.faces.length || !blockDone()) { render3(); return; }
  const tint = ($<HTMLInputElement>('tint')).checked;
  const own = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide });
  const mir = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, color: tint ? 0xc8a0a0 : 0xffffff });
  for (const kind of ['own', 'mirror'] as const) {
    const fs = res.faces.filter(f => f.tex === kind);
    if (fs.length) blockG.add(new THREE.Mesh(faceGeometry(fs, img.width, img.height), kind === 'own' ? own : mir));
  }
  if (($<HTMLInputElement>('edges')).checked) {
    const pts: number[] = [], hi: number[] = [];
    for (const f of res.faces) for (let i = 0; i < f.pts.length; i++) {
      const a = T3(f.pts[i]), b = T3(f.pts[(i + 1) % f.pts.length]);
      (res.items[f.house]?.leaf.id === sel && (tool === 'split' || tool === 'roof') ? hi : pts).push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
    const line = (p: number[], color: number, opacity: number) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity })); };
    blockG.add(line(pts, 0x2b2b2b, 0.45)); if (hi.length) blockG.add(line(hi, 0xd03a20, 1));
  }
  const box = new THREE.Box3().setFromObject(blockG), c = box.getCenter(new THREE.Vector3()), sz = box.getSize(new THREE.Vector3());
  groundMesh.scale.set(Math.max(sz.x, sz.z) * 2 + 20, Math.max(sz.x, sz.z) * 2 + 20, 1); groundMesh.position.set(c.x, -0.02, c.z);
  if (!fitted) { asDrawn(); fitted = true; }
  render3();
}

function asDrawn() {
  const box = new THREE.Box3().setFromObject(blockG);
  if (box.isEmpty() || !res.cam) return;
  const c = box.getCenter(new THREE.Vector3()), r = box.getSize(new THREE.Vector3()).length() / 2 + 2;
  const d = T3(res.cam.d).normalize();
  ortho.position.copy(c).addScaledVector(d, r * 4); ortho.up.set(0, 1, 0); ortho.lookAt(c); ortho.zoom = 1; ortho.userData.r = r * 1.1;
  persp.position.copy(c).addScaledVector(d, r / Math.tan(THREE.MathUtils.degToRad(persp.fov / 2)) * 1.1); persp.up.set(0, 1, 0); persp.lookAt(c);
  controls.target.copy(c); controls.update();
  resize3();
}
function resize3() {
  const r = v3.getBoundingClientRect(); if (!r.width || !r.height) return;
  renderer.setSize(r.width, r.height, false);
  const a = r.width / r.height, k = ortho.userData.r ?? 20;
  Object.assign(ortho, { left: -k * a, right: k * a, top: k, bottom: -k }); ortho.updateProjectionMatrix();
  persp.aspect = a; persp.updateProjectionMatrix();
  render3();
}
function render3() { renderer.render(scene, camera3); }
controls.addEventListener('change', render3);
$('asDrawn').onclick = asDrawn;
$<HTMLInputElement>('persp').onchange = e => {
  camera3 = (e.target as HTMLInputElement).checked ? persp : ortho;
  controls.dispose(); controls = new OrbitControls(camera3, v3); controls.addEventListener('change', render3); asDrawn();
};
$<HTMLInputElement>('edges').onchange = rebuild3d;
$<HTMLInputElement>('tint').onchange = rebuild3d;
new ResizeObserver(() => { resize3(); drawImg(); }).observe(document.body);

// ---------------------------------------------------------------- update cycle
function update(persist: boolean) {
  res = build(P.block, P.settings);
  if (sel && !itemOf(sel)) sel = null;
  refresh(); drawImg(); rebuild3d();
  if (persist) save();
}

// ---------------------------------------------------------------- input / output
function adopt(pj: Project | (Omit<Project, 'format'> & { format: string })) {
  P = { ...blank(pj.image, pj.size), ...pj, format: 'isobuild-3', settings: { ...DEFAULTS, ...pj.settings } };
  undoStack.length = 0; sel = null; fitted = false;
  if (!Array.isArray(P.block?.cells)) P.block = newBlock();
  upgrade(P.block, P.settings);
  tool = blockDone() ? (P.block.cells.length > 1 ? 'roof' : 'lines') : 'block';
}
function setImage(src: string, name: string, project?: Project | null) {
  const im = new Image();
  im.onload = () => {
    img = im;
    const max = renderer.capabilities.maxTextureSize;
    let source: HTMLImageElement | HTMLCanvasElement = im;
    if (im.width > max || im.height > max) {   // shrink for the GPU; uv stay normalised
      const k = max / Math.max(im.width, im.height), c = document.createElement('canvas');
      c.width = Math.floor(im.width * k); c.height = Math.floor(im.height * k); c.getContext('2d')!.drawImage(im, 0, 0, c.width, c.height); source = c;
    }
    tex?.dispose(); tex = new THREE.Texture(source); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4; tex.needsUpdate = true;
    let stored: Project | null = null;
    try { stored = JSON.parse(localStorage.getItem(KEY + name) ?? localStorage.getItem(KEY2 + name) ?? 'null'); } catch { /* none */ }
    adopt(project ?? stored ?? blank(name, [im.width, im.height]));
    P.image = name; P.size = [im.width, im.height];
    fitView();
    res = build(P.block, P.settings);
    if (res.cam && res.map) zoomTo(cellPts([0, 1, 0, 1], res.H || 1));
    if (tool === 'roof') sel = nextTodo(null);
    update(false);
  };
  im.onerror = () => alert(T(`Obrázek ${name} se nepodařilo načíst.`, `Could not load the image ${name}.`));
  im.src = src;
}

$<HTMLInputElement>('file').onchange = e => {
  const f = (e.target as HTMLInputElement).files?.[0]; if (!f) return;
  setImage(URL.createObjectURL(f), f.name); (e.target as HTMLInputElement).value = '';
};
const ipane = $('ipane');
ipane.addEventListener('dragover', e => e.preventDefault());
ipane.addEventListener('drop', e => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (f && f.type.startsWith('image/')) setImage(URL.createObjectURL(f), f.name);
  else if (f && f.name.endsWith('.json')) f.text().then(loadProject);
});
const SAMPLE = '/data/historic/sources/te-1618.jpg';
$('sample').onclick = () => setImage(SAMPLE, 'te-1618.jpg');

function download(blob: Blob, name: string) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const base = () => (P.image || 'blok').replace(/\.[a-z0-9]+$/i, '');
$('psave').onclick = () => download(new Blob([JSON.stringify(P, null, 1)], { type: 'application/json' }), `isobuild_${base()}.json`);
function loadProject(text: string) {
  try {
    const pj = JSON.parse(text) as Project;
    if (pj.format !== 'isobuild-3' && (pj.format as string) !== 'isobuild-2') throw new Error('format');
    if (img && pj.image === P.image) { adopt(pj); update(true); }
    else if (pj.image === 'te-1618.jpg') setImage(SAMPLE, pj.image, pj);
    else alert(T(`Projekt patří k obrázku ${pj.image} – otevřete nejdřív ten obrázek.`, `The project belongs to the image ${pj.image} — open that image first.`));
  } catch { alert(T('Soubor není projekt tohoto nástroje.', 'The file is not a project of this tool.')); }
}
$<HTMLInputElement>('pfile').onchange = e => {
  const f = (e.target as HTMLInputElement).files?.[0]; if (f) f.text().then(loadProject); (e.target as HTMLInputElement).value = '';
};

/** glTF binary of the block: one mesh per building, texture = the map cropped to what the block uses. */
async function exportGlb() {
  if (!img || !res.faces.length) return;
  const uvs = res.faces.flatMap(f => f.uv);
  const x0 = Math.max(0, Math.floor(Math.min(...uvs.map(p => p[0])) - 4)), y0 = Math.max(0, Math.floor(Math.min(...uvs.map(p => p[1])) - 4));
  const x1 = Math.min(img.width, Math.ceil(Math.max(...uvs.map(p => p[0])) + 4)), y1 = Math.min(img.height, Math.ceil(Math.max(...uvs.map(p => p[1])) + 4));
  const c = document.createElement('canvas'); c.width = x1 - x0; c.height = y1 - y0;
  c.getContext('2d')!.drawImage(img, x0, y0, c.width, c.height, 0, 0, c.width, c.height);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({ map: t, side: THREE.DoubleSide, name: 'map' });
  const root = new THREE.Group(); root.name = base();
  items().forEach((_, i) => {
    const fs = res.faces.filter(f => f.house === i); if (!fs.length) return;
    const m = new THREE.Mesh(faceGeometry(fs, img!.width, img!.height, [x0, y0, c.width, c.height]), mat); m.name = label(i); root.add(m);
  });
  const out = await new GLTFExporter().parseAsync(root, { binary: true }) as ArrayBuffer;
  download(new Blob([out], { type: 'model/gltf-binary' }), `${base()}_blok.glb`);
}
$('glb').onclick = () => { exportGlb(); };

// debug handle (dev)
(window as unknown as { __iso: unknown }).__iso = {
  get P() { return P; }, get res() { return res; }, get sel() { return sel; }, set sel(v: string | null) { sel = v; },
  clickAt, undo, update, setImage, setTool, view, drawImg, exportGlb, cutAt, turnRidge, handles, toScr, get camera3() { return camera3; }, get controls() { return controls; }, render3,
};

applyLang();
resize3();
if (new URLSearchParams(location.search).get('sample') !== null) setImage(SAMPLE, 'te-1618.jpg');
