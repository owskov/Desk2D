/**
 * Synthetic sheet-metal DXF drawings for the DXF laser cleanup tests (Vitest + Suite 08).
 * 100 % generated here — no customer files. License: same as Desk2D (GPL-3.0-or-later).
 *
 * Every drawing contains a known set of "cut" geometry (returned as `expect`) plus the noise a
 * real workshop drawing carries: A3 frame + title block, texts, dimensions, a leader, bend lines,
 * countersink symbol, thread ¾-arc, centre marks, hatch, a duplicate line and zero-length debris.
 */

const f = (n) => (Number.isInteger(n) ? String(n) : String(n));

/** Build an ASCII DXF (AC1015-style sections, readable by Desk2D and most CAD tools). */
export function buildDxf({ units = 4, layers = [], ltypes = [], blocks = [], entities = [] }) {
  const L = [];
  const p = (c, v) => {
    L.push(String(c));
    L.push(typeof v === 'number' ? f(v) : String(v));
  };
  p(0, 'SECTION'); p(2, 'HEADER');
  p(9, '$ACADVER'); p(1, 'AC1015');
  if (units !== null) { p(9, '$INSUNITS'); p(70, units); }
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'TABLES');
  p(0, 'TABLE'); p(2, 'LTYPE');
  // A linetype is a name (no pattern) or { name, pattern: [dash, -gap, …] } in drawing units.
  for (const lt of ['CONTINUOUS', ...ltypes]) {
    const name = typeof lt === 'string' ? lt : lt.name;
    const pattern = typeof lt === 'string' ? [] : lt.pattern;
    p(0, 'LTYPE'); p(2, name); p(70, 0); p(3, name); p(72, 65); p(73, pattern.length); p(40, pattern.reduce((s, v) => s + Math.abs(v), 0));
    for (const v of pattern) { p(49, v); p(74, 0); }
  }
  p(0, 'ENDTAB');
  p(0, 'TABLE'); p(2, 'LAYER');
  for (const ly of [{ name: '0', color: 7 }, ...layers]) {
    p(0, 'LAYER'); p(2, ly.name); p(70, 0); p(62, ly.color ?? 7); p(6, ly.ltype ?? 'CONTINUOUS');
    if (ly.printable === false) p(290, 0);
  }
  p(0, 'ENDTAB');
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'BLOCKS');
  for (const b of blocks) {
    p(0, 'BLOCK'); p(8, '0'); p(2, b.name); p(70, b.attdefs?.length ? 2 : 0); p(10, b.base?.[0] ?? 0); p(20, b.base?.[1] ?? 0); p(30, 0); p(3, b.name);
    for (const e of b.entities) writeEntity(p, e);
    for (const a of b.attdefs ?? []) {
      p(0, 'ATTDEF'); p(8, a.layer ?? '0'); p(10, a.p[0]); p(20, a.p[1]); p(30, 0); p(40, a.h ?? 3); p(1, a.def ?? ''); p(3, a.tag); p(2, a.tag); p(70, 0);
    }
    p(0, 'ENDBLK'); p(8, '0');
  }
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'ENTITIES');
  for (const e of entities) writeEntity(p, e);
  p(0, 'ENDSEC');
  p(0, 'EOF');
  return L.join('\n') + '\n';
}

/** Only the diagonal is on a non-plotting layer. The horizontal fold and outline are printable. */
export const makePlotPlateDxf = () => buildDxf({
  layers: [{ name: 'CUT', color: 1 }, { name: 'SCORE', color: 5, printable: false }, { name: 'FOLD', color: 5 }],
  entities: [
    { t: 'LWPOLYLINE', layer: 'CUT', closed: true, pts: [[0, 0], [160, 0], [160, 100], [0, 100]] },
    { t: 'LINE', layer: 'SCORE', a: [12, 12], b: [148, 88] },
    { t: 'LINE', layer: 'FOLD', a: [12, 70], b: [148, 70] },
  ],
});

function common(p, e) {
  p(8, e.layer ?? '0');
  if (e.ltype) p(6, e.ltype);
  if (e.color !== undefined) p(62, e.color);
}

function writeEntity(p, e) {
  switch (e.t) {
    case 'LINE':
      p(0, 'LINE'); common(p, e); p(10, e.a[0]); p(20, e.a[1]); p(30, 0); p(11, e.b[0]); p(21, e.b[1]); p(31, 0);
      break;
    case 'CIRCLE':
      p(0, 'CIRCLE'); common(p, e); p(10, e.c[0]); p(20, e.c[1]); p(30, 0); p(40, e.r);
      break;
    case 'ARC':
      p(0, 'ARC'); common(p, e); p(10, e.c[0]); p(20, e.c[1]); p(30, 0); p(40, e.r); p(50, e.s); p(51, e.e);
      break;
    case 'LWPOLYLINE':
      p(0, 'LWPOLYLINE'); common(p, e); p(90, e.pts.length); p(70, e.closed ? 1 : 0);
      for (const v of e.pts) { p(10, v[0]); p(20, v[1]); if (v[2]) p(42, v[2]); }
      break;
    case 'TEXT':
      p(0, 'TEXT'); common(p, e); p(10, e.p[0]); p(20, e.p[1]); p(30, 0); p(40, e.h ?? 3.5); p(1, e.text);
      break;
    case 'MTEXT':
      p(0, 'MTEXT'); common(p, e); p(10, e.p[0]); p(20, e.p[1]); p(30, 0); p(40, e.h ?? 3.5); p(41, e.w ?? 60); p(1, e.text);
      break;
    case 'DIMLINEAR':
      p(0, 'DIMENSION'); common(p, e); p(2, '*D1'); p(10, e.dimLine[0]); p(20, e.dimLine[1]); p(30, 0); p(11, e.textPos[0]); p(21, e.textPos[1]); p(31, 0);
      p(70, 32); p(1, '<>'); p(13, e.a[0]); p(23, e.a[1]); p(33, 0); p(14, e.b[0]); p(24, e.b[1]); p(34, 0); p(50, e.angle ?? 0);
      break;
    case 'DIMDIAMETER':
      p(0, 'DIMENSION'); common(p, e); p(2, '*D2'); p(10, e.a[0]); p(20, e.a[1]); p(30, 0); p(11, e.textPos[0]); p(21, e.textPos[1]); p(31, 0);
      p(70, 35); p(1, '<>'); p(15, e.b[0]); p(25, e.b[1]); p(35, 0);
      break;
    case 'LEADER':
      p(0, 'LEADER'); common(p, e); p(71, 1); p(76, e.pts.length);
      for (const v of e.pts) { p(10, v[0]); p(20, v[1]); p(30, 0); }
      break;
    case 'HATCH':
      p(0, 'HATCH'); common(p, e); p(10, 0); p(20, 0); p(30, 0); p(2, 'ANSI31'); p(70, 0); p(71, 0); p(91, 1);
      p(92, 2); p(72, 0); p(73, 1); p(93, e.loop.length);
      for (const v of e.loop) { p(10, v[0]); p(20, v[1]); }
      p(97, 0); p(75, 0); p(76, 1); p(52, 45); p(41, 1); p(77, 0); p(78, 0);
      break;
    case 'INSERT':
      p(0, 'INSERT'); common(p, e); if (e.attribs?.length) p(66, 1); p(2, e.name); p(10, e.p[0]); p(20, e.p[1]); p(30, 0);
      if (e.scale) { p(41, e.scale); p(42, e.scale); }
      if (e.rot) p(50, e.rot);
      for (const a of e.attribs ?? []) {
        p(0, 'ATTRIB'); p(8, a.layer ?? e.layer ?? '0'); p(10, a.p[0]); p(20, a.p[1]); p(30, 0); p(40, a.h ?? 3); p(1, a.value); p(2, a.tag); p(70, 0);
        if (a.rot !== undefined) p(50, a.rot);
      }
      if (e.attribs?.length) { p(0, 'SEQEND'); p(8, e.layer ?? '0'); }
      break;
    case 'XLINE':
      p(0, 'XLINE'); common(p, e); p(10, e.a[0]); p(20, e.a[1]); p(30, 0); p(11, 1); p(21, 0); p(31, 0);
      break;
    case 'POINT':
      p(0, 'POINT'); common(p, e); p(10, e.a[0]); p(20, e.a[1]); p(30, 0);
      break;
    default:
      throw new Error(`unknown synthetic entity ${e.t}`);
  }
}

/**
 * Title block as a BLOCK + INSERT (common in CAD exports): A3 outer frame, inner border,
 * title grid and attribute texts.
 */
function a3FrameEntities({ asBlock, ox = -30, oy = -60 }) {
  const W = 420;
  const H = 297;
  const ents = [
    { t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[ox, oy], [ox + W, oy], [ox + W, oy + H], [ox, oy + H]] },
    { t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[ox + 20, oy + 10], [ox + W - 10, oy + 10], [ox + W - 10, oy + H - 10], [ox + 20, oy + H - 10]] },
    // title grid (bottom right, 180 × 40) touching the inner border
    { t: 'LINE', layer: '0', a: [ox + W - 190, oy + 10], b: [ox + W - 190, oy + 50] },
    { t: 'LINE', layer: '0', a: [ox + W - 190, oy + 50], b: [ox + W - 10, oy + 50] },
    { t: 'LINE', layer: '0', a: [ox + W - 190, oy + 30], b: [ox + W - 10, oy + 30] },
    { t: 'LINE', layer: '0', a: [ox + W - 100, oy + 10], b: [ox + W - 100, oy + 50] },
  ];
  const texts = [
    { t: 'TEXT', layer: '0', p: [ox + W - 185, oy + 38], h: 5, text: 'SYNTHETIC BRACKET' },
    { t: 'TEXT', layer: '0', p: [ox + W - 95, oy + 38], h: 3.5, text: 'DWG 0001' },
    { t: 'TEXT', layer: '0', p: [ox + W - 185, oy + 18], h: 3.5, text: 'MATERIAL S235 t=3' },
    { t: 'TEXT', layer: '0', p: [ox + W - 95, oy + 18], h: 3.5, text: 'SCALE 1:1' },
  ];
  return asBlock ? ents : [...ents, ...texts];
}

/**
 * One synthetic sheet-metal part drawing.
 * @param {object} o
 * @param {number} [o.w=200] plate width
 * @param {number} [o.h=100] plate height
 * @param {'geometry'|'block'|'layer'|'none'} [o.frame='geometry'] how the title block is drawn
 * @param {boolean} [o.openGap=false] leave a 0.5 mm gap in the outline (→ open contour warning)
 */
export function makeSheetMetalDrawing(o = {}) {
  const w = o.w ?? 200;
  const h = o.h ?? 100;
  const frame = o.frame ?? 'geometry';
  const gap = o.openGap ? 0.5 : 0;
  const layers = [
    { name: 'KONTUR', color: 7 },
    { name: 'BEMAALING', color: 3 },
    { name: 'TEKST', color: 2 },
    { name: 'BUKKELINJER', color: 1, ltype: 'PHANTOM' },
    { name: 'CENTER', color: 4, ltype: 'CENTER' },
    { name: 'SKRAVERING', color: 8 },
    { name: 'TITLEBLOCK', color: 7 },
    { name: 'HJAELP', color: 9 },
  ];
  const entities = [];
  // --- CUT GEOMETRY (expect) -----------------------------------------------------------------
  // Outline as 4 loose LINEs → must be joined into one closed polyline.
  entities.push(
    { t: 'LINE', layer: 'KONTUR', a: [0, 0], b: [w, 0] },
    { t: 'LINE', layer: 'KONTUR', a: [w, 0], b: [w, h] },
    { t: 'LINE', layer: 'KONTUR', a: [w, h], b: [gap, h] },
    { t: 'LINE', layer: 'KONTUR', a: [0, h], b: [0, 0] },
  );
  // Slot: closed polyline with two bulge ends.
  entities.push({ t: 'LWPOLYLINE', layer: 'KONTUR', closed: true, pts: [[40, 70, 0], [80, 70, 1], [80, 80, 0], [40, 80, 1]] });
  // Ø10 hole with countersink symbol Ø20 (outer circle removed).
  entities.push({ t: 'CIRCLE', layer: 'KONTUR', c: [40, 30], r: 5 });
  entities.push({ t: 'CIRCLE', layer: 'KONTUR', c: [40, 30], r: 10 });
  // M8 tapped hole: drill Ø6.8 + ¾ thread arc r=4 (arc removed).
  entities.push({ t: 'CIRCLE', layer: 'KONTUR', c: [w - 40, 30], r: 3.4 });
  entities.push({ t: 'ARC', layer: 'KONTUR', c: [w - 40, 30], r: 4, s: 0, e: 270 });
  // Plain hole Ø12 with a centre-mark cross on layer 0 (cross removed).
  entities.push({ t: 'CIRCLE', layer: 'KONTUR', c: [w - 40, 75], r: 6 });
  entities.push({ t: 'LINE', layer: '0', a: [w - 49, 75], b: [w - 31, 75] });
  entities.push({ t: 'LINE', layer: '0', a: [w - 40, 66], b: [w - 40, 84] });
  // Duplicate outline line and zero-length debris.
  entities.push({ t: 'LINE', layer: 'KONTUR', a: [0, 0], b: [w, 0] });
  entities.push({ t: 'LINE', layer: 'KONTUR', a: [10, 10], b: [10, 10] });
  // --- NOISE -----------------------------------------------------------------------------------
  // Bend line: dashed PHANTOM via layer, edge to edge.
  entities.push({ t: 'LINE', layer: 'BUKKELINJER', a: [120, 0], b: [120, h] });
  // Bend line on layer 0 with explicit DASHED linetype, edge to edge (geometry heuristic).
  entities.push({ t: 'LINE', layer: '0', ltype: 'DASHED', a: [0, 55], b: [w, 55] });
  // Centre line through the slot.
  entities.push({ t: 'LINE', layer: 'CENTER', a: [30, 75], b: [90, 75] });
  // Dimensions + leader + texts.
  entities.push({ t: 'DIMLINEAR', layer: 'BEMAALING', a: [0, 0], b: [w, 0], dimLine: [0, -15], textPos: [w / 2, -15] });
  entities.push({ t: 'DIMLINEAR', layer: 'BEMAALING', a: [w, 0], b: [w, h], dimLine: [w + 15, 0], textPos: [w + 15, h / 2], angle: 90 });
  entities.push({ t: 'DIMDIAMETER', layer: 'BEMAALING', a: [w - 46, 75], b: [w - 34, 75], textPos: [w - 20, 95] });
  entities.push({ t: 'LEADER', layer: 'BEMAALING', pts: [[w - 40, 30], [w - 20, 45], [w - 5, 45]] });
  entities.push({ t: 'TEXT', layer: 'TEKST', p: [w - 30, 47], h: 3.5, text: 'M8' });
  entities.push({ t: 'MTEXT', layer: 'TEKST', p: [10, h + 20], h: 3.5, text: 'Bend up 90° R2' });
  entities.push({ t: 'TEXT', layer: 'TEKST', p: [30, 15], h: 3, text: '%%c10 CSK 90°' });
  // Hatch (section fill) and construction noise.
  entities.push({ t: 'HATCH', layer: 'SKRAVERING', loop: [[150, 10], [170, 10], [170, 20], [150, 20]] });
  entities.push({ t: 'XLINE', layer: 'HJAELP', a: [0, 50] });
  entities.push({ t: 'POINT', layer: 'Defpoints', a: [5, 5] });

  const blocks = [];
  if (frame === 'geometry') entities.push(...a3FrameEntities({ asBlock: false }));
  if (frame === 'layer') entities.push(...a3FrameEntities({ asBlock: false }).map((e) => ({ ...e, layer: 'TITLEBLOCK' })));
  if (frame === 'block') {
    blocks.push({
      name: 'A3_RAMME',
      entities: a3FrameEntities({ asBlock: true, ox: 0, oy: 0 }),
      attdefs: [{ tag: 'TITLE', p: [240, 38], def: '' }, { tag: 'DWGNO', p: [330, 38], def: '' }],
    });
    entities.push({ t: 'INSERT', name: 'A3_RAMME', layer: '0', p: [-30, -60], attribs: [{ tag: 'TITLE', value: 'SYNTHETIC BRACKET', p: [220, -22] }, { tag: 'DWGNO', value: '0001', p: [310, -22] }] });
  }

  return {
    dxf: buildDxf({ units: 4, layers, ltypes: ['PHANTOM', 'CENTER', 'DASHED'], blocks, entities }),
    expect: {
      // After cleanup: outline (1 closed polyline, or open when openGap), slot, Ø10, drill Ø6.8, Ø12
      closedContours: o.openGap ? 4 : 5,
      openContours: o.openGap ? 1 : 0,
      circles: [
        { c: [40, 30], r: 5 },
        { c: [w - 40, 30], r: 3.4 },
        { c: [w - 40, 75], r: 6 },
      ],
      outline: { w, h },
      slot: [[40, 70, 0], [80, 70, 1], [80, 80, 0], [40, 80, 1]],
    },
  };
}

/** A batch of N varied synthetic drawings: `{ name, dxf, expect }[]`. */
export function makeSyntheticBatch(n = 100) {
  const frames = ['geometry', 'block', 'layer', 'none'];
  const out = [];
  for (let i = 0; i < n; i++) {
    const w = 160 + (i % 9) * 10;
    const h = 90 + (i % 5) * 5;
    const frame = frames[i % frames.length];
    const openGap = i % 17 === 5;
    const d = makeSheetMetalDrawing({ w, h, frame, openGap });
    out.push({ name: `plate_${String(i + 1).padStart(3, '0')}_${frame}.dxf`, ...d });
  }
  return out;
}

/**
 * laser-keep-felt-01: a 300 × 200 bend part with everything a workshop drawing tells the operator. Outline and five
 * holes on KONTUR; bend line 1 on BEND (layer DASHED, object ByLayer) and bend line 2 on Buk (object DASHED); the notes
 * »BEND UP 90 R2« (NOTES) and »Buk 90 grader op« (Tekst) next to them; a dimension on DIM; a centre cross on CENTER.
 */
export function makeBendPartDxf() {
  return buildDxf({
    layers: [
      { name: 'KONTUR', color: 7 },
      { name: 'BEND', color: 3, ltype: 'DASHED' },
      { name: 'Buk', color: 1, ltype: 'DASHED' },
      { name: 'NOTES', color: 2 },
      { name: 'Tekst', color: 2 },
      { name: 'DIM', color: 4 },
      { name: 'CENTER', color: 6, ltype: 'CENTER' },
    ],
    ltypes: [{ name: 'DASHED', pattern: [10, -5] }, { name: 'CENTER', pattern: [20, -4, 4, -4] }],
    entities: [
      { t: 'LWPOLYLINE', layer: 'KONTUR', closed: true, pts: [[0, 0], [300, 0], [300, 200], [0, 200]] },
      { t: 'CIRCLE', layer: 'KONTUR', c: [20, 20], r: 4 },
      { t: 'CIRCLE', layer: 'KONTUR', c: [280, 20], r: 4 },
      { t: 'CIRCLE', layer: 'KONTUR', c: [20, 180], r: 4 },
      { t: 'CIRCLE', layer: 'KONTUR', c: [280, 180], r: 4 },
      { t: 'CIRCLE', layer: 'KONTUR', c: [150, 100], r: 15 },
      { t: 'LINE', layer: 'BEND', a: [0, 50], b: [300, 50] },
      { t: 'LINE', layer: 'Buk', ltype: 'DASHED', a: [0, 150], b: [300, 150] },
      { t: 'TEXT', layer: 'NOTES', p: [10, 55], h: 5, text: 'BEND UP 90 R2' },
      { t: 'TEXT', layer: 'Tekst', p: [10, 155], h: 5, text: 'Buk 90 grader op' },
      { t: 'DIMLINEAR', layer: 'DIM', a: [0, 0], b: [300, 0], dimLine: [150, -20], textPos: [150, -20] },
      { t: 'LINE', layer: 'CENTER', a: [150, 80], b: [150, 120] },
      { t: 'LINE', layer: 'CENTER', a: [130, 100], b: [170, 100] },
    ],
  });
}
