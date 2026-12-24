/**
 * gns-maal-tekst-02: own synthetic drawings for the dimension, text and hatch review (Suite 08 annotation_review).
 * No customer data. Coordinates in mm.
 */

/**
 * A 100 mm edge with two dimensions under it whose texts lie on top of each other (90 and 100 mm), and a note
 * "SECTION A-A 1:20" where moving the longer dimension one step down would put its text. Optionally a title block
 * (block TB: frame + text) below the note.
 */
export function makeSpacingNoteDxf({ titleBlock = false } = {}) {
  const out = [];
  const g = (c, v) => out.push(String(c), String(v));
  if (titleBlock) {
    g(0, 'SECTION'); g(2, 'BLOCKS');
    g(0, 'BLOCK'); g(8, '0'); g(2, 'TB'); g(70, 0); g(10, 0); g(20, 0); g(3, 'TB');
    g(0, 'LWPOLYLINE'); g(8, '0'); g(90, 4); g(70, 1);
    for (const [x, y] of [[0, 0], [120, 0], [120, 30], [0, 30]]) { g(10, x); g(20, y); }
    g(0, 'TEXT'); g(8, '0'); g(10, 5); g(20, 20); g(40, 5); g(1, 'DRAWING TITLE');
    g(0, 'ENDBLK'); g(8, '0');
    g(0, 'ENDSEC');
  }
  g(0, 'SECTION'); g(2, 'ENTITIES');
  g(0, 'LINE'); g(5, '20'); g(8, '0'); g(10, 0); g(20, 0); g(11, 100); g(21, 0);
  const dim = (handle, x2) => {
    g(0, 'DIMENSION'); g(5, handle); g(8, '0'); g(70, 0);
    g(10, x2 / 2); g(20, -20); g(11, x2 / 2); g(21, -20);
    g(13, 0); g(23, 0); g(14, x2); g(24, 0); g(50, 0);
  };
  dim('21', 90);
  dim('22', 100);
  g(0, 'TEXT'); g(5, '23'); g(8, '0'); g(10, 20); g(20, -48); g(40, 10); g(1, 'SECTION A-A 1:20');
  if (titleBlock) {
    g(0, 'INSERT'); g(5, '24'); g(8, '0'); g(2, 'TB'); g(10, -10); g(20, -95);
  }
  g(0, 'ENDSEC'); g(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}

/** A 100 × 100 outline whose left side stops 2 mm short of the corner: HATCH inside finds the gap. */
export function makeOpenOutlineDxf() {
  const out = [];
  const g = (c, v) => out.push(String(c), String(v));
  g(0, 'SECTION'); g(2, 'ENTITIES');
  const line = (h, x1, y1, x2, y2) => { g(0, 'LINE'); g(5, h); g(8, '0'); g(10, x1); g(20, y1); g(11, x2); g(21, y2); };
  line('30', 0, 0, 100, 0);
  line('31', 100, 0, 100, 100);
  line('32', 100, 100, 0, 100);
  line('33', 0, 100, 0, 2);
  g(0, 'ENDSEC'); g(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}

/** A closed "D": one LWPOLYLINE of two vertices, a 100 mm side and a half circle of radius 50 (area π·50²/2). */
export function makeDShapeDxf() {
  const out = [];
  const g = (c, v) => out.push(String(c), String(v));
  g(0, 'SECTION'); g(2, 'ENTITIES');
  g(0, 'LWPOLYLINE'); g(5, '40'); g(8, '0'); g(90, 2); g(70, 1);
  g(10, 0); g(20, 0);
  g(10, 100); g(20, 0); g(42, 1);
  g(0, 'ENDSEC'); g(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}
