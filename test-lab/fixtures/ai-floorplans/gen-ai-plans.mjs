// Synthetic floor plans (hand-written DXF, SVG and PDF) that mimic the export structure of floor-plan
// generators: layers, blocks, wide polylines, hatches, units, texts and dimensions.
// Usage: node gen-ai-plans.mjs <outDir>
// test-lab/corpus/public/regressions/ai-plan-web-tspan.svg is ai-plan-web.svg from this script.
import fs from 'node:fs';
import path from 'node:path';

const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });

let handle = 0x100;
const h = () => (handle++).toString(16).toUpperCase();

function pairs(list) { return list.map(([c, v]) => `${String(c).padStart(3)}\n${v}`).join('\n') + '\n'; }

// ---- shared plan model (mm) ------------------------------------------------
// 10 x 8 m house, 200 mm outer walls, one internal wall, 2 rooms, door + window.
const S = 1; // scale factor applied per variant
const outer = [[0, 0], [10000, 0], [10000, 8000], [0, 8000]];
const inner = [[200, 200], [9800, 200], [9800, 7800], [200, 7800]];
const rooms = [
  { name: 'Living room', area: '43.7 m²', poly: [[200, 200], [6000, 200], [6000, 7800], [200, 7800]], label: [3100, 4000] },
  { name: 'Bedroom', area: '28.9 m²', poly: [[6100, 200], [9800, 200], [9800, 7800], [6100, 7800]], label: [7950, 4000] },
];

function header(ver, insunits, extra = []) {
  return pairs([[0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, ver], [9, '$HANDSEED'], [5, 'FFFF'],
    ...(insunits == null ? [] : [[9, '$INSUNITS'], [70, insunits]]), ...extra, [0, 'ENDSEC']]);
}

function tablesR2000(layers) {
  const lt = h(), la = h(), st = h();
  let s = [[0, 'SECTION'], [2, 'TABLES'],
    [0, 'TABLE'], [2, 'LTYPE'], [5, lt], [100, 'AcDbSymbolTable'], [70, 1],
    [0, 'LTYPE'], [5, h()], [100, 'AcDbSymbolTableRecord'], [100, 'AcDbLinetypeTableRecord'], [2, 'CONTINUOUS'], [70, 0], [3, 'Solid line'], [72, 65], [73, 0], [40, 0.0],
    [0, 'ENDTAB'],
    [0, 'TABLE'], [2, 'LAYER'], [5, la], [100, 'AcDbSymbolTable'], [70, layers.length + 1],
    [0, 'LAYER'], [5, h()], [100, 'AcDbSymbolTableRecord'], [100, 'AcDbLayerTableRecord'], [2, '0'], [70, 0], [62, 7], [6, 'CONTINUOUS']];
  for (const [name, color] of layers) {
    s.push([0, 'LAYER'], [5, h()], [100, 'AcDbSymbolTableRecord'], [100, 'AcDbLayerTableRecord'], [2, name], [70, 0], [62, color], [6, 'CONTINUOUS']);
  }
  s.push([0, 'ENDTAB'],
    [0, 'TABLE'], [2, 'STYLE'], [5, st], [100, 'AcDbSymbolTable'], [70, 1],
    [0, 'STYLE'], [5, h()], [100, 'AcDbSymbolTableRecord'], [100, 'AcDbTextStyleTableRecord'], [2, 'Standard'], [70, 0], [40, 0.0], [41, 1.0], [50, 0.0], [71, 0], [42, 2.5], [3, 'arial.ttf'], [4, ''],
    [0, 'ENDTAB'], [0, 'ENDSEC']);
  return pairs(s);
}

const ent = (type, layer, sub, body) => [[0, type], [5, h()], [100, 'AcDbEntity'], [8, layer], ...(sub ? [[100, sub]] : []), ...body];

function lwpoly(layer, pts, { closed = true, width, widths, bulges } = {}, f = 1) {
  const body = [[90, pts.length], [70, closed ? 1 : 0]];
  if (width != null) body.push([43, width * f]);
  pts.forEach(([x, y], i) => {
    body.push([10, x * f], [20, y * f]);
    if (widths) body.push([40, widths[i][0] * f], [41, widths[i][1] * f]);
    if (bulges && bulges[i]) body.push([42, bulges[i]]);
  });
  return ent('LWPOLYLINE', layer, 'AcDbPolyline', body);
}

function hatchSolid(layer, loops, f = 1, { pattern = 'SOLID', scale = 1, angle = 0 } = {}) {
  const solid = pattern === 'SOLID';
  const body = [[10, 0], [20, 0], [30, 0], [210, 0], [220, 0], [230, 1], [2, pattern], [70, solid ? 1 : 0], [71, 0], [91, loops.length]];
  for (const loop of loops) {
    body.push([92, 2 | 1], [72, 0], [73, 1], [93, loop.length]);
    for (const [x, y] of loop) body.push([10, x * f], [20, y * f]);
    body.push([97, 0]);
  }
  body.push([75, 1], [76, 1]);
  if (!solid) {
    body.push([52, angle], [41, scale], [77, 0], [78, 1], [53, 45], [43, 0], [44, 0], [45, -3.175 * scale * 0.7071], [46, 3.175 * scale * 0.7071], [79, 0]);
  }
  body.push([98, 0]);
  return ent('HATCH', layer, 'AcDbHatch', body);
}

function hatchEdges(layer, f = 1) {
  // Boundary made of line + arc edges (bay window), like geometry-library exporters write.
  const body = [[10, 0], [20, 0], [30, 0], [210, 0], [220, 0], [230, 1], [2, 'SOLID'], [70, 1], [71, 0], [91, 1],
    [92, 1], [93, 2],
    [72, 1], [10, 3000 * f], [20, 8000 * f], [11, 5000 * f], [21, 8000 * f],
    [72, 2], [10, 4000 * f], [20, 8000 * f], [40, 1000 * f], [50, 0], [51, 180], [73, 1],
    [97, 0], [75, 1], [76, 1], [98, 0]];
  return ent('HATCH', layer, 'AcDbHatch', body);
}

function mtext(layer, [x, y], hgt, text, f = 1, attach = 5) {
  return ent('MTEXT', layer, 'AcDbMText', [[10, x * f], [20, y * f], [30, 0], [40, hgt * f], [41, 0], [71, attach], [72, 5], [1, text], [7, 'Standard']]);
}
function text(layer, [x, y], hgt, s, f = 1, { center = false } = {}) {
  const b = [[10, x * f], [20, y * f], [30, 0], [40, hgt * f], [1, s], [7, 'Standard']];
  if (center) b.push([72, 1], [11, x * f], [21, y * f], [31, 0]);
  b.push([100, 'AcDbText']);
  if (center) b.push([73, 2]);
  return ent('TEXT', layer, 'AcDbText', b);
}
function line(layer, a, b, f = 1) {
  return ent('LINE', layer, 'AcDbLine', [[10, a[0] * f], [20, a[1] * f], [30, 0], [11, b[0] * f], [21, b[1] * f], [31, 0]]);
}
function arc(layer, c, r, a0, a1, f = 1) {
  return ent('ARC', layer, 'AcDbCircle', [[10, c[0] * f], [20, c[1] * f], [30, 0], [40, r * f], [100, 'AcDbArc'], [50, a0], [51, a1]]);
}
function insert(layer, name, [x, y], rot = 0, sc = 1, f = 1) {
  return ent('INSERT', layer, 'AcDbBlockReference', [[2, name], [10, x * f], [20, y * f], [30, 0], [41, sc], [42, sc], [43, 1], [50, rot]]);
}
function dimLinear(layer, p1, p2, dimLine, f = 1, { block = null, override = '', measurement } = {}) {
  const m = measurement ?? Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) * f;
  const mid = [(p1[0] + p2[0]) / 2 * f, dimLine[1] * f];
  const body = [[100, 'AcDbEntity'], [8, layer], [100, 'AcDbDimension']];
  if (block) body.push([2, block]);
  body.push([10, dimLine[0] * f], [20, dimLine[1] * f], [30, 0], [11, mid[0]], [21, mid[1]], [31, 0], [70, 32 | 0], [1, override], [71, 5], [42, m], [3, 'Standard'],
    [100, 'AcDbAlignedDimension'], [13, p1[0] * f], [23, p1[1] * f], [33, 0], [14, p2[0] * f], [24, p2[1] * f], [34, 0], [50, 0], [100, 'AcDbRotatedDimension']);
  return [[0, 'DIMENSION'], [5, h()], ...body];
}

function blockDef(name, entsPairs, layer = '0') {
  const bh = h();
  return [[0, 'BLOCK'], [5, bh], [100, 'AcDbEntity'], [8, layer], [100, 'AcDbBlockBegin'], [2, name], [70, name.startsWith('*') ? 1 : 0], [10, 0], [20, 0], [30, 0], [3, name], [1, ''],
    ...entsPairs,
    [0, 'ENDBLK'], [5, h()], [100, 'AcDbEntity'], [8, layer], [100, 'AcDbBlockEnd']];
}

function writeFull(file, { ver = 'AC1024', insunits = 4, f = 1, txt = 1, extraHeader = [], dimBlocks = true, units = 'mm', dimOverride = '' }) {
  handle = 0x100;
  const layers = [['A-WALL', 7], ['A-WALL-PATT', 8], ['A-DOOR', 3], ['A-GLAZ', 4], ['A-AREA', 2], ['A-AREA-IDEN', 2], ['A-ANNO-DIMS', 1]];
  const door = blockDef('DOOR_900', [
    ...line('0', [0, 0], [0, 900], f), ...arc('0', [0, 0], 900, 0, 90, f),
  ]);
  const win = blockDef('WINDOW_1200', [
    ...line('0', [0, 0], [1200, 0], f), ...line('0', [0, 200], [1200, 200], f), ...line('0', [0, 100], [1200, 100], f),
  ]);
  const dimBlk = dimBlocks ? blockDef('*D1', [
    ...line('0', [0, -600], [10000, -600], f), ...line('0', [0, 0], [0, -700], f), ...line('0', [10000, 0], [10000, -700], f),
    ...mtext('0', [5000, -450], 250 * txt, dimOverride || (units === 'in' ? "32'-9 3/4\"" : '10000'), f),
  ]) : [];
  const entities = [
    // walls: outer polygon + inner polygon as two closed polylines, solid hatch between (typical "poché")
    ...lwpoly('A-WALL', outer, {}, f),
    ...lwpoly('A-WALL', inner, {}, f),
    ...hatchSolid('A-WALL-PATT', [outer, inner], f),
    // internal partition as wide polyline (centerline + constant width)
    ...lwpoly('A-WALL', [[6050, 200], [6050, 7800]], { closed: false, width: 100 }, f),
    // tapered segment with per-vertex widths (stair arrow style)
    ...lwpoly('A-WALL', [[1000, 1000], [2500, 1000]], { closed: false, widths: [[0, 300], [0, 0]] }, f),
    // room outlines + pattern hatch in bedroom
    ...rooms.flatMap(r => lwpoly('A-AREA', r.poly, {}, f)),
    ...hatchSolid('A-AREA', [rooms[1].poly], f, { pattern: 'ANSI31', scale: 1000 * f / 25.4 / 10 }),
    // bay window with line+arc boundary hatch
    ...hatchEdges('A-GLAZ', f),
    // labels
    ...rooms.flatMap(r => mtext('A-AREA-IDEN', r.label, 300 * txt, `${r.name}\\P${r.area}`, f)),
    ...text('A-AREA-IDEN', [5000, 8600], 400 * txt, 'GROUND FLOOR PLAN', f, { center: true }),
    // door & window blocks
    ...insert('A-DOOR', 'DOOR_900', [6000, 3000], 90, 1, f),
    ...insert('A-DOOR', 'DOOR_900', [2000, 0], 0, 1, f),
    ...insert('A-GLAZ', 'WINDOW_1200', [7500, 8000 - 200], 0, 1, f),
    // door swing drawn as polyline with bulge (rather than arc)
    ...lwpoly('A-DOOR', [[8000, 200], [8000, 1100], [8900, 200]], { closed: false, bulges: [0, -0.41421356] }, f),
    // overall dimension
    ...dimLinear('A-ANNO-DIMS', [0, 0], [10000, 0], [0, -600], f, { block: dimBlocks ? '*D1' : null, override: dimOverride }),
  ];
  const blocksSec = pairs([[0, 'SECTION'], [2, 'BLOCKS'],
    ...blockDef('*Model_Space', []), ...blockDef('*Paper_Space', []),
    ...door, ...win, ...dimBlk, [0, 'ENDSEC']]);
  const txtOut = header(ver, insunits, extraHeader) + tablesR2000(layers) + blocksSec +
    pairs([[0, 'SECTION'], [2, 'ENTITIES'], ...entities, [0, 'ENDSEC'], [0, 'EOF']]);
  fs.writeFileSync(path.join(out, file), txtOut.replace(/\n/g, '\r\n'), 'utf8');
}

// 1. ezdxf-style R2010, millimetres
writeFull('ai-plan-r2010-mm.dxf', { ver: 'AC1024', insunits: 4, extraHeader: [[9, '$MEASUREMENT'], [70, 1], [9, '$DWGCODEPAGE'], [3, 'ANSI_1252']] });
// 2. metres (coordinates in m, text heights in m)
writeFull('ai-plan-r2018-m.dxf', { ver: 'AC1032', insunits: 6, f: 0.001, extraHeader: [[9, '$MEASUREMENT'], [70, 1]], dimBlocks: false });
// 3. US tool: inches, architectural units, no dimension block
writeFull('ai-plan-r2013-in.dxf', { ver: 'AC1027', insunits: 1, f: 1 / 25.4, extraHeader: [[9, '$MEASUREMENT'], [70, 0], [9, '$LUNITS'], [70, 4], [9, '$DIMLUNIT'], [70, 4]], dimBlocks: false });
// 4. US tool: feet
writeFull('ai-plan-r2013-ft.dxf', { ver: 'AC1027', insunits: 2, f: 1 / 304.8, extraHeader: [[9, '$MEASUREMENT'], [70, 0]], dimBlocks: false });

// 5. R12 minimal JS-writer style: no handles, POLYLINE/VERTEX, layers not in table, UTF-8 text, $DWGCODEPAGE ANSI_1252
{
  const p = [];
  p.push([0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1009'], [9, '$INSUNITS'], [70, 4], [9, '$DWGCODEPAGE'], [3, 'ANSI_1252'], [0, 'ENDSEC']);
  p.push([0, 'SECTION'], [2, 'TABLES'], [0, 'TABLE'], [2, 'LAYER'], [70, 1], [0, 'LAYER'], [2, 'walls'], [70, 0], [62, 7], [6, 'CONTINUOUS'], [0, 'ENDTAB'], [0, 'ENDSEC']);
  p.push([0, 'SECTION'], [2, 'ENTITIES']);
  const poly = (layer, pts, closed, w) => {
    p.push([0, 'POLYLINE'], [8, layer], [66, 1], [10, 0], [20, 0], [30, 0], [70, closed ? 1 : 0]);
    if (w) p.push([40, w], [41, w]);
    for (const [x, y] of pts) p.push([0, 'VERTEX'], [8, layer], [10, x], [20, y], [30, 0]);
    p.push([0, 'SEQEND'], [8, layer]);
  };
  poly('walls', outer, true);
  poly('walls', inner, true);
  poly('walls', [[6050, 200], [6050, 7800]], false, 100);
  poly('rooms', rooms[0].poly, true);
  poly('rooms', rooms[1].poly, true);
  p.push([0, 'TEXT'], [8, 'labels'], [10, 2500], [20, 4000], [30, 0], [40, 300], [1, 'Stue 43,7 m²']);
  p.push([0, 'TEXT'], [8, 'labels'], [10, 7000], [20, 4000], [30, 0], [40, 300], [1, 'Soveværelse 28,9 m²']);
  p.push([0, 'LINE'], [8, 'doors'], [10, 2000], [20, 0], [30, 0], [11, 2000], [21, 900], [31, 0]);
  p.push([0, 'ARC'], [8, 'doors'], [10, 2000], [20, 0], [30, 0], [40, 900], [50, 0], [51, 90]);
  p.push([0, 'ENDSEC'], [0, 'EOF']);
  fs.writeFileSync(path.join(out, 'ai-plan-r12-minimal.dxf'), pairs(p), 'utf8');
}

// 6. ENTITIES-only DXF (no HEADER, no TABLES) — what very small exporters emit
{
  const p = [[0, 'SECTION'], [2, 'ENTITIES']];
  const L = (a, b, layer = 'WALL') => p.push([0, 'LINE'], [8, layer], [10, a[0]], [20, a[1]], [30, 0], [11, b[0]], [21, b[1]], [31, 0]);
  for (const ring of [outer, inner]) for (let i = 0; i < 4; i++) L(ring[i], ring[(i + 1) % 4]);
  L([6000, 200], [6000, 7800]); L([6100, 200], [6100, 7800]);
  p.push([0, 'TEXT'], [8, 'TEXT'], [10, 2500], [20, 4000], [30, 0], [40, 300], [1, 'Living room']);
  p.push([0, 'ENDSEC'], [0, 'EOF']);
  fs.writeFileSync(path.join(out, 'ai-plan-entities-only.dxf'), pairs(p), 'utf8');
}

// 7. SVG export (web editor style): px viewBox, groups per layer, evenodd wall path, text, 1 px = 10 mm
{
  const sx = v => v / 10, sy = v => 820 - v / 10;
  const ring = r => r.map(([x, y], i) => `${i ? 'L' : 'M'}${sx(x)} ${sy(y)}`).join(' ') + ' Z';
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1020" height="840" viewBox="0 0 1020 840">
  <g id="walls"><path d="${ring(outer)} ${ring(inner)}" fill="#222" fill-rule="evenodd" stroke="#000" stroke-width="1"/>
    <rect x="${sx(6000)}" y="${sy(7800)}" width="10" height="760" fill="#222"/></g>
  <g id="rooms" fill="none" stroke="#999">
    ${rooms.map(r => `<polygon points="${r.poly.map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ')}"/>`).join('\n    ')}
  </g>
  <g id="doors" stroke="#06c" fill="none"><path d="M${sx(2000)} ${sy(0)} L${sx(2000)} ${sy(900)} A90 90 0 0 1 ${sx(2900)} ${sy(0)}"/></g>
  <g id="labels" font-family="Arial" font-size="24">
    ${rooms.map(r => `<text x="${sx(r.label[0])}" y="${sy(r.label[1])}" text-anchor="middle">${r.name}<tspan x="${sx(r.label[0])}" dy="28">${r.area}</tspan></text>`).join('\n    ')}
  </g>
</svg>
`;
  fs.writeFileSync(path.join(out, 'ai-plan-web.svg'), svg, 'utf8');
}

// 8. SVG with physical size in mm (1:100 sheet), transform on the root group
{
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="100mm" viewBox="0 0 120 100">
  <g transform="translate(10,90) scale(0.01,-0.01)">
    <g id="walls"><polygon points="${outer.map(p => p.join(',')).join(' ')}" fill="none" stroke="#000" stroke-width="20"/>
    <polygon points="${inner.map(p => p.join(',')).join(' ')}" fill="none" stroke="#000" stroke-width="20"/></g>
  </g>
  <text x="60" y="8" font-size="4" text-anchor="middle">Plan 1:100</text>
</svg>
`;
  fs.writeFileSync(path.join(out, 'ai-plan-mm-sheet.svg'), svg, 'utf8');
}

// 9. Vector PDF (A4 landscape, plan at 1:100), lines, filled walls, Helvetica text
{
  const mm = v => (v * 72 / 25.4).toFixed(3);
  const X = x => mm(20 + x / 100), Y = y => mm(30 + y / 100);
  const ringOps = r => r.map(([x, y], i) => `${X(x)} ${Y(y)} ${i ? 'l' : 'm'}`).join('\n') + '\nh';
  const content = [
    '0 g', ringOps(outer), ringOps(inner), 'f*',
    '0.5 w 0 G', ...rooms.map(r => ringOps(r.poly) + '\nS'),
    'BT /F1 9 Tf', `${X(1500)} ${Y(4000)} Td (Living room 43.7 m2) Tj`, 'ET',
    'BT /F1 9 Tf', `${X(6600)} ${Y(4000)} Td (Bedroom 28.9 m2) Tj`, 'ET',
    'BT /F1 12 Tf', `${X(2500)} ${Y(8700)} Td (GROUND FLOOR PLAN 1:100) Tj`, 'ET',
  ].join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${mm(297)} ${mm(210)}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  fs.writeFileSync(path.join(out, 'ai-plan-a4-1to100.pdf'), pdf, 'latin1');
}
console.log(fs.readdirSync(out).join('\n'));
