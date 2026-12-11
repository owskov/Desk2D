/**
 * Synthetic large ASCII DXF drawings for the large-file import regression/perf tests (Vitest) and for
 * manual/agent user tests. 100 % generated here — no customer files. License: same as Desk2D
 * (GPL-3.0-or-later).
 *
 * The drawing mimics the shape of a heavy survey DXF: hundreds of layers, thousands of small block
 * definitions plus one giant "site plan" block inserted once, and a model space dominated by lines, arcs
 * and splines, with light-weight and old-style (POLYLINE/VERTEX/SEQEND) polylines, circles, texts, MTEXT,
 * hatches and a few block references (some with attributes). Output is deterministic for a given seed.
 *
 * CLI (writes the file in a stream, so multi-hundred-MB drawings need little memory):
 *   node test-lab/fixtures/synthetic-large-dxf.mjs --out <file.dxf> [--mb 300] [--seed 1] [--lf]
 */

/** Small deterministic PRNG (mulberry32). */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const num = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(6));

/**
 * Stream the DXF as text parts of roughly `partChars` characters.
 * @param {object} [o]
 * @param {number} [o.targetBytes] approximate output size (default 8 MB)
 * @param {number} [o.layers] layer count (default 480)
 * @param {number} [o.blockShare] share of the size spent on block definitions (default 0.35)
 * @param {number} [o.seed]
 * @param {boolean} [o.crlf] CRLF line ends like AutoCAD on Windows (default true)
 * @param {boolean} [o.latin1Text] put Windows-1252 text (æøå) in TEXT values; the caller must then
 *   encode with `encodeLatin1` (the file is not valid UTF-8, like many older DXFs)
 * @param {number} [o.partChars]
 * @param {object} [counts] filled with the number of each emitted top-level/block item
 */
export function* largeDxfParts(o = {}, counts = newCounts()) {
  const targetBytes = o.targetBytes ?? 8_000_000;
  const layerCount = o.layers ?? 480;
  const blockShare = o.blockShare ?? 0.35;
  const nl = o.crlf === false ? '\n' : '\r\n';
  const partChars = o.partChars ?? 1 << 20;
  const textWord = o.latin1Text ? 'Bygning æøå ÆØÅ' : 'Building A-12';
  const rand = rng(o.seed ?? 1);
  const coord = (span) => Math.round(rand() * span * 1000) / 1000;

  let buf = [];
  let bufLen = 0;
  let written = 0;
  const p = (c, v) => {
    const s = `${c}${nl}${typeof v === 'number' ? num(v) : v}${nl}`;
    buf.push(s);
    bufLen += s.length;
  };
  const flush = function* (force) {
    if (bufLen >= partChars || (force && bufLen > 0)) {
      const out = buf.join('');
      written += out.length;
      buf = [];
      bufLen = 0;
      yield out;
    }
  };
  const layerName = (i) => `SURVEY-${String(i).padStart(3, '0')}-${['WALL', 'DOOR', 'TEXT', 'GRID', 'DIM'][i % 5]}`;
  const randomLayer = () => layerName(Math.floor(rand() * layerCount));

  const line = (layer, x, y) => {
    p(0, 'LINE'); p(8, layer); p(10, x); p(20, y); p(30, 0); p(11, x + coord(5)); p(21, y + coord(5)); p(31, 0);
  };
  const circle = (layer, x, y) => {
    p(0, 'CIRCLE'); p(8, layer); p(10, x); p(20, y); p(30, 0); p(40, 0.05 + coord(2));
  };
  const arc = (layer, x, y) => {
    p(0, 'ARC'); p(8, layer); p(10, x); p(20, y); p(30, 0); p(40, 0.1 + coord(3)); p(50, coord(180)); p(51, 180 + coord(180));
  };
  const lwpoly = (layer, x, y, n) => {
    p(0, 'LWPOLYLINE'); p(8, layer); p(90, n); p(70, rand() < 0.3 ? 1 : 0);
    for (let k = 0; k < n; k++) { p(10, x + coord(8)); p(20, y + coord(8)); }
  };
  const oldPoly = (layer, x, y, n) => {
    p(0, 'POLYLINE'); p(8, layer); p(66, 1); p(10, 0); p(20, 0); p(30, 0); p(70, 0);
    for (let k = 0; k < n; k++) { p(0, 'VERTEX'); p(8, layer); p(10, x + coord(8)); p(20, y + coord(8)); p(30, 0); }
    p(0, 'SEQEND'); p(8, layer);
  };
  const spline = (layer, x, y) => {
    const n = 6;
    p(0, 'SPLINE'); p(8, layer); p(70, 8); p(71, 3); p(72, n + 4); p(73, n);
    for (const k of [0, 0, 0, 0, 1, 2, 3, 3, 3, 3]) p(40, k);
    for (let k = 0; k < n; k++) { p(10, x + k * 0.8); p(20, y + coord(2)); p(30, 0); }
  };
  const text = (layer, x, y) => {
    p(0, 'TEXT'); p(8, layer); p(10, x); p(20, y); p(30, 0); p(40, 0.25); p(1, `${textWord} ${Math.floor(rand() * 1000)}`);
  };
  const mtext = (layer, x, y) => {
    p(0, 'MTEXT'); p(8, layer); p(10, x); p(20, y); p(30, 0); p(40, 0.2); p(41, 6); p(71, 1);
    p(1, `{\\fArial|b0|i0;${textWord}}\\PRoom ${Math.floor(rand() * 500)}`);
  };
  const hatch = (layer, x, y) => {
    const w = 1 + coord(4);
    p(0, 'HATCH'); p(8, layer); p(10, 0); p(20, 0); p(30, 0); p(210, 0); p(220, 0); p(230, 1);
    p(2, 'SOLID'); p(70, 1); p(71, 0); p(91, 1); p(92, 2); p(72, 0); p(73, 1); p(93, 4);
    for (const [dx, dy] of [[0, 0], [w, 0], [w, w], [0, w]]) { p(10, x + dx); p(20, y + dy); }
    p(97, 0); p(75, 0); p(76, 1); p(98, 0);
  };

  const emitMixed = (layer, x, y, target) => {
    const r = rand();
    if (r < 0.55) { line(layer, x, y); target.line++; }
    else if (r < 0.62) { lwpoly(layer, x, y, 3 + Math.floor(rand() * 10)); target.lwpolyline++; }
    else if (r < 0.66) { const n = 3 + Math.floor(rand() * 12); oldPoly(layer, x, y, n); target.polyline++; target.vertices += n; }
    else if (r < 0.76) { spline(layer, x, y); target.spline++; }
    else if (r < 0.88) { arc(layer, x, y); target.arc++; }
    else if (r < 0.91) { circle(layer, x, y); target.circle++; }
    else if (r < 0.95) { text(layer, x, y); target.text++; }
    else if (r < 0.98) { mtext(layer, x, y); target.mtext++; }
    else { hatch(layer, x, y); target.hatch++; }
  };

  p(999, 'Desk2D synthetic large DXF (generated test data)');
  p(0, 'SECTION'); p(2, 'HEADER');
  p(9, '$ACADVER'); p(1, 'AC1015');
  p(9, '$DWGCODEPAGE'); p(3, 'ANSI_1252');
  p(9, '$INSUNITS'); p(70, 6);
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'TABLES');
  p(0, 'TABLE'); p(2, 'LTYPE'); p(70, 1);
  p(0, 'LTYPE'); p(2, 'CONTINUOUS'); p(70, 0); p(3, 'Solid line'); p(72, 65); p(73, 0); p(40, 0);
  p(0, 'ENDTAB');
  p(0, 'TABLE'); p(2, 'LAYER'); p(70, layerCount);
  for (let i = 0; i < layerCount; i++) {
    p(0, 'LAYER'); p(2, layerName(i)); p(70, 0); p(62, 1 + (i % 254)); p(6, 'CONTINUOUS');
  }
  p(0, 'ENDTAB');
  p(0, 'ENDSEC');
  yield* flush(true);

  // Block definitions: fill roughly `blockShare` of the target size — one giant site-plan block (inserted
  // once in model space) and many small symbols.
  p(0, 'SECTION'); p(2, 'BLOCKS');
  const blockNames = [];
  const attBlocks = new Set();
  const blockBudget = targetBytes * blockShare;
  const giantBudget = blockBudget * 0.6;
  while (written + bufLen < blockBudget || blockNames.length < 3) {
    const giant = blockNames.length === 0;
    const name = giant ? 'SITE_PLAN' : `SYM_${blockNames.length}`;
    const withAtt = !giant && blockNames.length % 7 === 1;
    blockNames.push(name);
    if (withAtt) attBlocks.add(name);
    p(0, 'BLOCK'); p(8, '0'); p(2, name); p(70, withAtt ? 2 : 0); p(10, 0); p(20, 0); p(30, 0); p(3, name);
    if (giant) {
      while (written + bufLen < giantBudget) {
        emitMixed(randomLayer(), coord(800), coord(600), counts.block);
        yield* flush(false);
      }
    } else {
      const n = 2 + Math.floor(rand() * 30);
      for (let k = 0; k < n; k++) emitMixed(randomLayer(), coord(10), coord(10), counts.block);
    }
    if (withAtt) {
      p(0, 'ATTDEF'); p(8, '0'); p(10, 0); p(20, -1); p(30, 0); p(40, 0.25); p(1, ''); p(3, 'Room no.'); p(2, 'ROOM'); p(70, 0);
    }
    p(0, 'ENDBLK'); p(8, '0');
    counts.blocks++;
    yield* flush(false);
  }
  p(0, 'ENDSEC');
  yield* flush(true);

  // Model space.
  p(0, 'SECTION'); p(2, 'ENTITIES');
  p(0, 'INSERT'); p(8, '0'); p(2, 'SITE_PLAN'); p(10, 0); p(20, 0); p(30, 0);
  counts.top.insert++;
  while (written + bufLen < targetBytes) {
    const layer = randomLayer();
    const x = coord(5000);
    const y = coord(3000);
    if (rand() < 0.01) {
      const name = blockNames[1 + Math.floor(rand() * (blockNames.length - 1))];
      const withAtt = attBlocks.has(name);
      p(0, 'INSERT'); p(8, layer);
      if (withAtt) p(66, 1);
      p(2, name); p(10, x); p(20, y); p(30, 0); p(41, 1); p(42, 1); p(50, coord(360));
      if (withAtt) {
        p(0, 'ATTRIB'); p(8, layer); p(10, x); p(20, y - 1); p(30, 0); p(40, 0.25); p(1, `R${counts.top.insert}`); p(2, 'ROOM'); p(70, 0);
        p(0, 'SEQEND'); p(8, layer);
        counts.top.attribs++;
      }
      counts.top.insert++;
    } else {
      emitMixed(layer, x, y, counts.top);
    }
    yield* flush(false);
  }
  p(0, 'ENDSEC');
  p(0, 'EOF');
  yield* flush(true);
}

function zeroTypeCounts() {
  return { line: 0, lwpolyline: 0, polyline: 0, vertices: 0, spline: 0, arc: 0, circle: 0, text: 0, mtext: 0, hatch: 0, insert: 0, attribs: 0 };
}

/** Counters filled by `largeDxfParts`. */
export function newCounts() {
  return { blocks: 0, top: zeroTypeCounts(), block: zeroTypeCounts() };
}

/** Whole drawing as one string plus the emitted item counts. */
export function buildLargeDxf(o = {}) {
  const counts = newCounts();
  const text = Array.from(largeDxfParts(o, counts)).join('');
  return { text, counts };
}

/** Encode text whose characters are all ≤ U+00FF as single bytes (Windows-1252/Latin-1 file). */
export function encodeLatin1(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

async function cli(argv) {
  const arg = (name, def) => {
    const i = argv.indexOf(name);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : def;
  };
  const out = arg('--out', '');
  if (!out) {
    console.error('usage: node test-lab/fixtures/synthetic-large-dxf.mjs --out <file.dxf> [--mb 300] [--seed 1] [--lf]');
    process.exit(2);
  }
  const fs = await import('node:fs');
  const mb = Number(arg('--mb', '300'));
  const counts = newCounts();
  const stream = fs.createWriteStream(out);
  for (const part of largeDxfParts({ targetBytes: mb * 1_000_000, seed: Number(arg('--seed', '1')), crlf: !argv.includes('--lf'), partChars: 4 << 20 }, counts)) {
    if (!stream.write(part)) await new Promise((resolve) => stream.once('drain', resolve));
  }
  await new Promise((resolve) => stream.end(resolve));
  const size = fs.statSync(out).size;
  console.log(JSON.stringify({ out, bytes: size, ...counts }));
}

const isMain = typeof process !== 'undefined' && process.argv?.[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, '/').replace(/^\/?/, '/')}`).href;
if (isMain) await cli(process.argv.slice(2));
