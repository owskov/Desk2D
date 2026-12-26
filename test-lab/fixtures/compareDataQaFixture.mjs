/**
 * Synthetic two-revision meeting-room drawing for the `compare_data_qa` workflow tests (Suite 08).
 * Own geometry only (public domain, generated at runtime — no third-party CAD data).
 *
 * rev A: walls, table block BORD, 8 chairs (block STOL with attributes VARENR / BESKRIVELSE),
 * a plant (PLANTE) and a cabinet (SKAB) removed in rev B.
 * rev B: plant moved, 2 extra chairs at the table ends, a whiteboard (block TAVLE exists only in rev B), plus typical "dirty" things:
 *        one chair pasted twice on the same spot, a zero-length line, a line with Z = 0.4 and a helper line on a
 *        layer that is switched off.
 */
export function makeMeetingRoomDxf(rev, { lockFurniture = false } = {}) {
  const out = [];
  const g = (c, v) => out.push(String(c), String(v));
  const B = rev === 'B';
  g(0, 'SECTION'); g(2, 'HEADER');
  g(9, '$ACADVER'); g(1, 'AC1015'); g(9, '$INSUNITS'); g(70, 4); g(9, '$TEXTSIZE'); g(40, 120);
  g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'TABLES');
  g(0, 'TABLE'); g(2, 'LTYPE'); g(70, 1); g(0, 'LTYPE'); g(2, 'CONTINUOUS'); g(70, 0); g(3, 'Solid line'); g(72, 65); g(73, 0); g(40, 0); g(0, 'ENDTAB');
  const layers = [['0', 7], ['WALLS', 7], ['FURNITURE', 4], ['TEXT', 2], ['HELPER', B ? -8 : 8]];
  g(0, 'TABLE'); g(2, 'LAYER'); g(70, layers.length);
  for (const [n, c] of layers) { g(0, 'LAYER'); g(2, n); g(70, n === 'FURNITURE' && lockFurniture ? 4 : 0); g(62, c); g(6, 'CONTINUOUS'); }
  g(0, 'ENDTAB'); g(0, 'ENDSEC');

  g(0, 'SECTION'); g(2, 'BLOCKS');
  const lw = (pts, closed = true, layer = '0') => { g(0, 'LWPOLYLINE'); g(8, layer); g(100, 'AcDbEntity'); g(100, 'AcDbPolyline'); g(90, pts.length); g(70, closed ? 1 : 0); for (const [x, y] of pts) { g(10, x); g(20, y); } };
  const ln = (x1, y1, x2, y2, layer = '0', z = 0) => { g(0, 'LINE'); g(8, layer); g(10, x1); g(20, y1); g(30, z); g(11, x2); g(21, y2); g(31, z); };
  const ci = (x, y, r, layer = '0') => { g(0, 'CIRCLE'); g(8, layer); g(10, x); g(20, y); g(30, 0); g(40, r); };
  const attdef = (tag, def) => { g(0, 'ATTDEF'); g(8, '0'); g(10, 0); g(20, 0); g(30, 0); g(40, 60); g(1, def); g(3, tag); g(2, tag); g(70, 1); };
  const block = (name, fn) => { g(0, 'BLOCK'); g(8, '0'); g(2, name); g(70, 2); g(10, 0); g(20, 0); g(30, 0); g(3, name); fn(); g(0, 'ENDBLK'); g(8, '0'); };
  block('STOL', () => { lw([[-250, -250], [250, -250], [250, 200], [-250, 200]]); lw([[-250, 200], [250, 200], [250, 250], [-250, 250]]); attdef('VARENR', 'ST-100'); attdef('BESKRIVELSE', 'Conference chair'); });
  block('BORD', () => { lw([[-1200, -500], [1200, -500], [1200, 500], [-1200, 500]]); attdef('VARENR', 'BD-240'); attdef('BESKRIVELSE', 'Table 2400 x 1000'); });
  block('PLANTE', () => { ci(0, 0, 250); ci(0, 0, 120); attdef('VARENR', 'PL-01'); attdef('BESKRIVELSE', 'Plant'); });
  if (B) {
    block('TAVLE', () => {
      lw([[-900, -40], [900, -40], [900, 40], [-900, 40]]);
      ln(-500, -700, 500, -700, 'HELPER'); // hidden in this revision, visible layer in the copy target
      attdef('VARENR', 'WB-180'); attdef('BESKRIVELSE', 'Whiteboard 1800');
    });
  }
  else block('SKAB', () => lw([[-250, -150], [250, -150], [250, 150], [-250, 150]]));
  g(0, 'ENDSEC');

  g(0, 'SECTION'); g(2, 'ENTITIES');
  lw([[0, 0], [6000, 0], [6000, 4000], [0, 4000]], true, 'WALLS');
  lw([[1500, 150], [5850, 150], [5850, 3850], [150, 3850], [150, 150], [600, 150]], false, 'WALLS');
  ln(600, 0, 600, 150, 'WALLS'); ln(1500, 0, 1500, 150, 'WALLS');
  const insert = (name, x, y, rot, attrs) => {
    g(0, 'INSERT'); g(8, 'FURNITURE'); g(66, attrs.length ? 1 : 0); g(2, name); g(10, x); g(20, y); g(30, 0); g(41, 1); g(42, 1); g(43, 1); g(50, rot);
    for (const [tag, val] of attrs) { g(0, 'ATTRIB'); g(8, 'FURNITURE'); g(10, x); g(20, y); g(30, 0); g(40, 60); g(1, val); g(2, tag); g(70, 1); }
    if (attrs.length) { g(0, 'SEQEND'); g(8, 'FURNITURE'); }
  };
  const STOL = [['VARENR', 'ST-100'], ['BESKRIVELSE', 'Conference chair']];
  insert('BORD', 3000, 2000, 0, [['VARENR', 'BD-240'], ['BESKRIVELSE', 'Table 2400 x 1000']]);
  for (const x of [2100, 2700, 3300, 3900]) { insert('STOL', x, 2800, 0, STOL); insert('STOL', x, 1200, 180, STOL); }
  if (B) {
    insert('STOL', 1500, 2000, 90, STOL); insert('STOL', 4500, 2000, 270, STOL);
    insert('STOL', 3300, 2800, 0, STOL); // same chair twice on the same spot
    insert('PLANTE', 5450, 550, 0, [['VARENR', 'PL-01'], ['BESKRIVELSE', 'Plant']]);
    insert('TAVLE', 3000, 3790, 0, [['VARENR', 'WB-180'], ['BESKRIVELSE', 'Whiteboard 1800']]);
  } else {
    insert('PLANTE', 5450, 3450, 0, [['VARENR', 'PL-01'], ['BESKRIVELSE', 'Plant']]);
    insert('SKAB', 4550, 3400, 0, []);
  }
  g(0, 'TEXT'); g(8, 'TEXT'); g(10, 400); g(20, 3450); g(30, 0); g(40, 180); g(1, B ? 'MEETING ROOM rev B' : 'MEETING ROOM rev A');
  if (B) {
    ln(4200, 600, 4200, 600, 'FURNITURE'); // zero-length line
    ln(150, 1000, 1200, 1000, 'WALLS', 0.4); // Z = 0.4
    ln(0, 2000, 6000, 2000, 'HELPER'); // helper line on a layer that is off
  }
  g(0, 'ENDSEC'); g(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}

/** Identical labels exceed the 32 safe offsets available in one automatic spacing operation. */
export function makeCrowdedDimensionsDxf() {
  const out = [0, 'SECTION', 2, 'ENTITIES'];
  for (let i = 0; i < 34; i++) {
    out.push(0, 'DIMENSION', 5, (256 + i).toString(16), 8, '0', 70, 0,
      10, 500, 20, 100, 13, 0, 23, 0, 14, 1000, 24, 0, 50, 0);
  }
  out.push(0, 'ENDSEC', 0, 'EOF');
  return out.join('\r\n') + '\r\n';
}

/** Revisions exported with sequential handles, with the added line listed first in B. */
export function makeRenumberedLineDxf(revision, { hiddenDestination = false, hiddenReference = false, linePositions, extraCircle = false } = {}) {
  const out = [];
  const layers = [];
  if (hiddenDestination) layers.push(revision === 'B' ? ['HELPER', 8] : ['Helper', -8]);
  if (hiddenReference) layers.push(['REFERENCE', -8]);
  if (layers.length > 0) {
    out.push(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, layers.length);
    for (const [layer, color] of layers) out.push(0, 'LAYER', 2, layer, 70, 0, 62, color, 6, 'CONTINUOUS');
    out.push(0, 'ENDTAB', 0, 'ENDSEC');
  }
  out.push(0, 'SECTION', 2, 'ENTITIES');
  const positions = linePositions ?? (hiddenReference
    ? (revision === 'B' ? [0, -1000, 300, 100, 200] : [0, -1000, 100, 200])
    : (revision === 'B' ? [300, 0, 100, 200] : [0, 100, 200]));
  positions.forEach((x, i) => {
    const layer = hiddenDestination && x === 300 ? 'HELPER' : x === -1000 ? 'REFERENCE' : '0';
    out.push(0, 'LINE', 5, (32 + i).toString(16), 8, layer, 10, x, 20, 0, 11, x + 10, 21, 0);
  });
  if (extraCircle) out.push(0, 'CIRCLE', 5, (32 + positions.length).toString(16), 8, '0', 10, 420, 20, 50, 40, 10);
  out.push(0, 'ENDSEC', 0, 'EOF');
  return out.join('\r\n') + '\r\n';
}

/**
 * count-blokke-i-blokke-01: a kitchen with blocks inside blocks (own synthetic geometry). ISLAND holds 3 STOOL;
 * one more STOOL lies loose at (6000, 1000). Facit: STOOL 4 (1 in the drawing, 3 inside other blocks), ISLAND 1.
 */
export function makeNestedKitchenDxf() {
  const out = [];
  const g = (c, v) => out.push(String(c), String(v));
  g(0, 'SECTION'); g(2, 'HEADER'); g(9, '$ACADVER'); g(1, 'AC1015'); g(9, '$INSUNITS'); g(70, 4); g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'TABLES');
  g(0, 'TABLE'); g(2, 'LAYER'); g(70, 2);
  for (const n of ['0', 'FURNITURE']) { g(0, 'LAYER'); g(2, n); g(70, 0); g(62, 7); g(6, 'CONTINUOUS'); }
  g(0, 'ENDTAB'); g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'BLOCKS');
  const block = (name, fn) => { g(0, 'BLOCK'); g(8, '0'); g(2, name); g(70, 0); g(10, 0); g(20, 0); g(30, 0); g(3, name); fn(); g(0, 'ENDBLK'); g(8, '0'); };
  const insert = (name, x, y, layer = '0') => { g(0, 'INSERT'); g(8, layer); g(2, name); g(10, x); g(20, y); g(30, 0); g(41, 1); g(42, 1); g(43, 1); g(50, 0); };
  block('STOOL', () => { g(0, 'CIRCLE'); g(8, '0'); g(10, 0); g(20, 0); g(30, 0); g(40, 200); });
  block('ISLAND', () => {
    g(0, 'LWPOLYLINE'); g(8, '0'); g(100, 'AcDbEntity'); g(100, 'AcDbPolyline'); g(90, 4); g(70, 1);
    for (const [x, y] of [[0, 0], [2400, 0], [2400, 900], [0, 900]]) { g(10, x); g(20, y); }
    for (const x of [500, 1200, 1900]) insert('STOOL', x, -350);
  });
  g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'ENTITIES');
  insert('ISLAND', 1000, 1000, 'FURNITURE');
  insert('STOOL', 6000, 1000, 'FURNITURE');
  g(0, 'ENDSEC'); g(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}

/**
 * sammenlign-retning-01: a bracket sent to a supplier (rev A) and the copy that came back (rev B), own synthetic
 * geometry. Facit, read from older (A) to newer (B):
 *   unchanged 2  — contour, hole at (20, 20)
 *   removed 1    — hole at (20, 60)
 *   added 2      — chamfer line (110, 80)–(120, 70), small hole r3 at (60, 60)
 *   moved 1      — hole (100, 60) → (100, 57)
 *   changed 5    — radius: hole (100, 20) r4 → r4.5; length: centre line (60, 0)–(60, 30) → (60, 40);
 *                  text: "BRACKET A-102 REV A" → "… REV B" and "MATERIAL S235 t=4" → "MATERIAL S355 t=4";
 *                  layer: line (10, 40)–(30, 40) CONTOUR → HIDDEN.
 * `revisionText: false` leaves the revision out of the title text (then only names, dates and opening order tell
 * which is newer). `savedJulian` writes $TDUPDATE (Julian date) into the header.
 */
export const BRACKET_FACIT = Object.freeze({ unchanged: 2, removed: 1, added: 2, moved: 1, changed: 5, radius: 1, length: 1, text: 2, layer: 1, dimension: 0 });
export function makeBracketCompareDxf(rev, { revisionText = true, savedJulian } = {}) {
  const out = [];
  const g = (c, v) => out.push(String(c), String(v));
  const B = rev === 'B';
  g(0, 'SECTION'); g(2, 'HEADER');
  g(9, '$ACADVER'); g(1, 'AC1015'); g(9, '$INSUNITS'); g(70, 4);
  if (savedJulian !== undefined) { g(9, '$TDUPDATE'); g(40, savedJulian); }
  g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'TABLES');
  const layers = [['0', 7], ['CONTOUR', 7], ['CENTER', 1], ['HIDDEN', 3], ['NOTES', 2]];
  g(0, 'TABLE'); g(2, 'LAYER'); g(70, layers.length);
  for (const [n, c] of layers) { g(0, 'LAYER'); g(2, n); g(70, 0); g(62, c); g(6, 'CONTINUOUS'); }
  g(0, 'ENDTAB'); g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'ENTITIES');
  const line = (layer, x1, y1, x2, y2) => { g(0, 'LINE'); g(8, layer); g(10, x1); g(20, y1); g(30, 0); g(11, x2); g(21, y2); g(31, 0); };
  const circle = (x, y, r) => { g(0, 'CIRCLE'); g(8, 'CONTOUR'); g(10, x); g(20, y); g(30, 0); g(40, r); };
  const text = (y, h, value) => { g(0, 'TEXT'); g(8, 'NOTES'); g(10, 0); g(20, y); g(30, 0); g(40, h); g(1, value); };
  g(0, 'LWPOLYLINE'); g(8, 'CONTOUR'); g(100, 'AcDbEntity'); g(100, 'AcDbPolyline'); g(90, 4); g(70, 1);
  for (const [x, y] of [[0, 0], [120, 0], [120, 80], [0, 80]]) { g(10, x); g(20, y); }
  circle(20, 20, 4);
  circle(100, 20, B ? 4.5 : 4);
  circle(100, B ? 57 : 60, 4);
  if (!B) circle(20, 60, 4);
  line('CENTER', 60, 0, 60, B ? 40 : 30);
  line(B ? 'HIDDEN' : 'CONTOUR', 10, 40, 30, 40);
  if (B) { line('CONTOUR', 110, 80, 120, 70); circle(60, 60, 3); }
  text(-10, 3.5, revisionText ? `BRACKET A-102 REV ${B ? 'B' : 'A'}` : 'BRACKET A-102');
  text(-16, 2.5, B ? 'MATERIAL S355 t=4' : 'MATERIAL S235 t=4');
  g(0, 'ENDSEC'); g(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}
