/**
 * sammenlign-panel-01: synthetic flange plate in two revisions for the DWG Compare result panel (own geometry,
 * public domain, generated at runtime — no third-party CAD data).
 *
 * Facit, read from rev 1 (older) to rev 2 (newer), all in millimetres:
 *   dimension 200 → 220   — linear dimension along the bottom edge, (0, 0)–(200, 0) → (0, 0)–(220, 0)
 *   bottom edge length 200 → 220, top edge length 200 → 220, right edge moved X +20
 *   centre bore Ø40 → Ø50 — circle at (100, 60), r20 → r25
 *   corner arc R15 → R20  — arc at (40, 90), 90°–180°
 *   title text "FLANGE PLATE REV 1 STEEL S235 t=8" → "FLANGE PLATE REV 2 STEEL S355 t=8"
 *   far detail: a gusset 2000 mm to the right, hole Ø10 → Ø12 at (2100, 60)
 * `units: 'in'` writes the same plate in inches ($INSUNITS 1, every length ÷ 25.4): compared with the mm revision it
 * must show the same changes, not a plate 25.4 times smaller.
 */
export const FLANGE_FACIT = Object.freeze({
  dimension: ['200', '220'], bore: ['Ø40', 'Ø50'], arc: ['R15', 'R20'],
  text: ['FLANGE PLATE REV 1 STEEL S235 t=8', 'FLANGE PLATE REV 2 STEEL S355 t=8'], farHole: ['Ø10', 'Ø12'],
});

export function makeFlangeDxf(rev, { units = 'mm' } = {}) {
  const out = [];
  const g = (c, v) => out.push(String(c), String(v));
  const two = rev === 2;
  const f = units === 'in' ? 1 / 25.4 : 1;
  const n = (v) => String(Number((v * f).toPrecision(12)));
  const w = two ? 220 : 200;
  g(0, 'SECTION'); g(2, 'HEADER');
  g(9, '$ACADVER'); g(1, 'AC1015'); g(9, '$INSUNITS'); g(70, units === 'in' ? 1 : 4);
  g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'TABLES');
  const layers = [['0', 7], ['PART', 7], ['CENTER', 1], ['DIM', 3], ['TEXT', 2]];
  g(0, 'TABLE'); g(2, 'LAYER'); g(70, layers.length);
  for (const [name, color] of layers) { g(0, 'LAYER'); g(2, name); g(70, 0); g(62, color); g(6, 'CONTINUOUS'); }
  g(0, 'ENDTAB'); g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'ENTITIES');
  const line = (layer, x1, y1, x2, y2) => { g(0, 'LINE'); g(8, layer); g(10, n(x1)); g(20, n(y1)); g(30, 0); g(11, n(x2)); g(21, n(y2)); g(31, 0); };
  const circle = (x, y, r) => { g(0, 'CIRCLE'); g(8, 'PART'); g(10, n(x)); g(20, n(y)); g(30, 0); g(40, n(r)); };
  const arc = (x, y, r, a1, a2) => { g(0, 'ARC'); g(8, 'PART'); g(10, n(x)); g(20, n(y)); g(30, 0); g(40, n(r)); g(50, a1); g(51, a2); };
  line('PART', 0, 0, w, 0);
  line('PART', w, 0, w, 120);
  line('PART', w, 120, 0, 120);
  line('PART', 0, 120, 0, 0);
  circle(100, 60, two ? 25 : 20);
  circle(30, 30, 6);
  circle(170, 30, 6);
  arc(40, 90, two ? 20 : 15, 90, 180);
  line('CENTER', 100, -10, 100, 130);
  g(0, 'DIMENSION'); g(8, 'DIM'); g(70, 0); g(10, n(w / 2)); g(20, n(-25)); g(30, 0); g(13, n(0)); g(23, n(0)); g(33, 0); g(14, n(w)); g(24, n(0)); g(34, 0); g(50, 0);
  g(0, 'TEXT'); g(8, 'TEXT'); g(10, n(0)); g(20, n(-60)); g(30, 0); g(40, n(8));
  g(1, two ? 'FLANGE PLATE REV 2 STEEL S355 t=8' : 'FLANGE PLATE REV 1 STEEL S235 t=8');
  // A far detail: its change must get its own cloud.
  line('PART', 2000, 0, 2200, 0); line('PART', 2200, 0, 2200, 120); line('PART', 2200, 120, 2000, 120); line('PART', 2000, 120, 2000, 0);
  circle(2100, 60, two ? 6 : 5);
  g(0, 'ENDSEC'); g(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}

/** Two revisions of a hole plate where `count` holes changed diameter (Ø10 → Ø12): a long list of changes. */
export function makeManyHolesDxf(rev, count = 200) {
  const out = [];
  const g = (c, v) => out.push(String(c), String(v));
  g(0, 'SECTION'); g(2, 'HEADER'); g(9, '$ACADVER'); g(1, 'AC1015'); g(9, '$INSUNITS'); g(70, 4); g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'ENTITIES');
  const cols = 20;
  for (let i = 0; i < count; i++) {
    const x = (i % cols) * 40, y = Math.floor(i / cols) * 40;
    g(0, 'CIRCLE'); g(8, '0'); g(10, x); g(20, y); g(30, 0); g(40, rev === 2 ? 6 : 5);
  }
  g(0, 'ENDSEC'); g(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}
