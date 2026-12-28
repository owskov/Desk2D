// Suite 08 · 8.G[dxf_laser_cleanup] — DXF Laser Cleanup (LASERCLEAN) on the shared BatchFileStudio.
// Real mouse/keyboard workflows on synthetic DXFs (test-lab/fixtures/synthetic-laser-dxf.mjs, no customer data):
// Ribbon reachability, verb-first (blank + populated), noun-first selection, Apply + one Undo, a 100-file batch
// (keyboard browsing, before/after, slider, note column, search/filter/sort, per-file exception, exclude),
// Direct DXF and batch ZIP verification on disk, actionable errors, Esc behaviour.
import check from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeBendPartDxf, makePlotPlateDxf, makeSheetMetalDrawing, makeSyntheticBatch, buildDxf } from '../../fixtures/synthetic-laser-dxf.mjs';

// Own Ribbon icon check (kept in this group file so an isolated test stage needs no extra helper module).
/**
 * Reads the icon of a visible Ribbon button as the user sees it: its rendered size, its SVG markup and the number
 * of pixels in a given colour when the same SVG is drawn at that size and device pixel ratio.
 * Used by Suite 08 groups that check a tool has its own recognisable icon (not one borrowed from another tool).
 */
async function inspectRibbonIcon(page, cmd, { colour = '#ea580c', tolerance = 60 } = {}) {
  const btn = page.locator(`.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="${cmd}"]`).first();
  await btn.waitFor({ state: 'visible', timeout: 5000 });
  return btn.evaluate(async (b, { colour, tolerance }) => {
    const svg = b.querySelector('svg');
    if (!svg) return { missing: true };
    const box = svg.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('color', getComputedStyle(b).color);
    const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone));
    const img = new Image();
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = url; });
    const w = Math.round(box.width * dpr), h = Math.round(box.height * dpr);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const g = canvas.getContext('2d');
    g.drawImage(img, 0, 0, w, h);
    const { data } = g.getImageData(0, 0, w, h);
    const want = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16));
    let hits = 0, ink = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      ink++;
      if (Math.abs(data[i] - want[0]) + Math.abs(data[i + 1] - want[1]) + Math.abs(data[i + 2] - want[2]) <= tolerance) hits++;
    }
    return { w: box.width, h: box.height, dpr, html: svg.innerHTML, colourPixels: hits, inkPixels: ink };
  }, { colour, tolerance });
}

/** Signatures of icons a laser tool must not borrow: Text (T glyph), Trim (cutting cross) and the unknown-icon square. */
const BORROWED_ICON_SIGNATURES = {
  TEXT: 'points="5,7 5,5 19,5 19,7"',
  TRIM: 'x1="12" y1="3" x2="12" y2="21"',
  fallback: '<rect x="5" y="5" width="14" height="14" rx="2"',
};

// File pickers may enumerate a directory in any order. Keep navigation positional
// and address the fixtures used for edits by their original names.
const geometryFile = 'plate_005_geometry.dxf';
const noteFile = 'plate_002_block.dxf';
const threadFile = 'plate_003_layer.dxf';
const excludedFile = 'plate_004_none.dxf';
const noteText = 'Synthetic revision B';

export async function captureFolder(input) {
  // Snapshot the File objects during capture, before the app can reset the input.
  return input.evaluateHandle((element) => {
    const changes = [];
    const capture = (event) => {
      if (event.target === element) changes.push(Array.from(element.files));
    };
    window.addEventListener('change', capture, { capture: true, passive: true });
    return {
      release: () => window.removeEventListener('change', capture, true),
      async read() {
        if (changes.length !== 1) throw Error('Expected exactly one folder change');
        return Promise.all(changes[0].map(async (file) => {
          const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
          const sha = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
          return { name: file.name, path: file.webkitRelativePath, size: file.size, sha };
        }));
      },
    };
  });
}

const digest = (data) => createHash('sha256').update(data).digest('hex');

function checkSources(batch, dir) {
  const names = new Set(fs.readdirSync(dir));
  check.equal(names.size, 100, 'source directory count');
  for (const { name, dxf } of batch) {
    check(names.delete(name), `Missing or duplicate source: ${name}`);
    const bytes = fs.readFileSync(path.join(dir, name));
    check.equal(bytes.length, Buffer.byteLength(dxf), `Source size: ${name}`);
    check.equal(digest(bytes), digest(dxf), `Source SHA-256: ${name}`);
  }
}

export function checkedOrder(batch, dir, received) {
  check.equal(batch.length, 100, 'generated file count');
  checkSources(batch, dir);
  check.equal(received.length, 100, 'folder input count');
  const remaining = new Map(batch.map(({ name, dxf }) => [name, dxf]));
  for (const file of received) {
    const dxf = remaining.get(file.name);
    check(remaining.delete(file.name), `Unexpected or duplicate input: ${file.name}`);
    check.equal(file.path, `${path.basename(dir)}/${file.name}`, 'relative path');
    check.equal(file.size, Buffer.byteLength(dxf), `Input size: ${file.name}`);
    check.equal(file.sha, digest(dxf), `Input SHA-256: ${file.name}`);
  }
  return received.map((file) => file.name);
}

export function checkRows(order, displayed) {
  check.equal(displayed.length, order.length, 'displayed file count');
  for (const [i, name] of order.entries()) {
    const row = displayed[i];
    check.equal(row.name, name, `File at position ${i + 1}`);
    check.equal(row.label, name, `Visible name at position ${i + 1}`);
    check.equal(row.title, `batch/${name}`, `Source path at position ${i + 1}`);
  }
  check.equal(displayed.filter((r) => r.status === 'ready').length, 94, 'ready files');
  check.equal(displayed.filter((r) => r.status === 'warning').length, 6, 'files to check');
}

export function checkPreview(order, index, label) {
  check(index >= 0 && index < order.length, 'preview position in range');
  check.equal(label.trim(), `${index + 1}/100 · ${order[index]}`, 'preview position and name');
}

export function checkContours(name, cuts) {
  check((cuts?.match(/M/g)?.length ?? 0) >= 5, `${name}: visible cut contours`);
}

// The fixture contains one slot, one outline and three drilled holes. The open
// outlines have a 0.5 mm gap. Only the explicit thread exception keeps an arc.
function checkGeometry({ name, expect }, text) {
  check(text.includes('AC1009') && /\$INSUNITS\r?\n\s*70\r?\n4\r?\n/.test(text), `${name}: R12 in mm`);
  check(!/SYNTHETIC BRACKET|BEMAALING|DIMENSION|HATCH|TEXT\r?\n/.test(text), `${name}: annotation leaked`);
  check(/\r?\n 40\r?\n3\.4\r?\n/.test(text), `${name}: exact drill radius 3.4`);
  const layers = new Set([...text.matchAll(/\r?\n  8\r?\n([^\r\n]+)/g)].map((m) => m[1]));
  check.deepEqual(layers, new Set(['CUT']), name);
  const types = dxfEntityTypes(text);
  check.equal(types.POLYLINE, 2, name);
  check.equal(types.SEQEND, 2, name);
  check.equal(types.CIRCLE, 3, name);
  check.equal(types.ARC ?? 0, Number(name === threadFile), name);

  const entities = text.split(/\r?\nENTITIES\r?\n/)[1].split(/\r?\n\s*0\r?\nENDSEC/)[0].split(/\r?\n/);
  const holes = new Set(expect.circles.map(({ c, r }) => [...c, r].join()));
  const polylines = [];
  let current;
  for (let i = 0; i < entities.length;) {
    check.equal(entities[i++].trim(), '0', name);
    const type = entities[i++].trim();
    const fields = {};
    while (i < entities.length && entities[i].trim() !== '0') {
      const code = entities[i++].trim();
      fields[code] = entities[i++].trim();
    }
    check.equal(fields[8], 'CUT', name);
    const x = Number(fields[10]);
    const y = Number(fields[20]);
    if (current) check(type === 'VERTEX' || type === 'SEQEND', name);
    if (type === 'CIRCLE') {
      check(holes.delete([x, y, Number(fields[40])].join()), `${name}: hole centre or radius`);
    } else if (type === 'ARC') {
      check.deepEqual([x, y, +fields[40], +fields[50], +fields[51]], [expect.outline.w - 40, 30, 4, 0, 270], name);
    } else if (type === 'POLYLINE') {
      current = { closed: +fields[70], points: [] };
      polylines.push(current);
    } else if (type === 'VERTEX') {
      check(current, name);
      current.points.push([x, y, Number(fields[42] ?? 0)]);
    } else {
      check(current, name);
      current = undefined;
      check.equal(type, 'SEQEND', `${name}: unexpected entity`);
    }
  }
  check(!current && holes.size === 0, name);
  const slot = polylines.find((p) => p.points.some((v) => v[2]));
  check.equal(slot?.closed, 1, `${name}: closed slot`);
  const slotKey = (vertices) => geometryKey({
    type: 'polyline', layer: 'CUT', closed: true,
    vertices: vertices.map(([x, y, bulge]) => ({ x, y, bulge })),
  });
  check.equal(slotKey(slot.points), slotKey(expect.slot), `${name}: slot edges and bulges`);
  const outline = polylines.find((p) => p !== slot);
  const { w, h } = expect.outline;
  const open = expect.openContours === 1;
  check.equal(outline.closed, open ? 0 : 1, `${name}: outline closure`);
  // Compare undirected edges so the start corner and traversal direction are immaterial.
  const corners = [[0, h, 0], [0, 0, 0], [w, 0, 0], [w, h, 0], [open ? 0.5 : 0, h, 0]];
  const points = outline.points;
  if (!open) points.push(points[0]);
  check.equal(points.length, corners.length, `${name}: outline vertices`);
  const edge = (a, b) => [a.join(), b.join()].join('|');
  const edges = new Set(corners.slice(1).map((b, i) => edge(corners[i], b)));
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    check(edges.delete(edge(a, b)) || edges.delete(edge(b, a)), `${name}: outline edge`);
  }
}

function csvCell(value) {
  const s = String(value ?? '');
  return /[",;]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function checkBatchContents(batch, dir, files) {
  checkSources(batch, dir);
  check.equal(files.size, 101, '99 drawings and two reports');
  const report = JSON.parse(files.get('laser-clean-report.json').toString('utf8'));
  check.equal(report.profile?.output?.format, 'R12');
  check.equal(report.items.length, 100);
  const byPath = new Map(report.items.map((row) => [row.file, row]));
  const csv = files.get('laser-clean-report.csv').toString('utf8');
  check(csv.includes(noteText) && csv.includes('thread=off'), 'CSV note and exception');
  const [header, ...lines] = csv.trimEnd().split(/\r?\n/);
  check.equal(lines.length, 100, 'CSV row count');
  const columns = header.split(',');
  check.equal(new Set(columns).size, columns.length, 'unique CSV fields');
  check.deepEqual(new Set(columns), new Set(report.items.flatMap(Object.keys)), 'CSV report fields');
  const csvRows = new Set(lines);
  for (const file of batch) {
    const { name, expect } = file;
    const row = byPath.get(`batch/${name}`);
    check(row, `Missing report row: ${name}`);
    check.equal(row.note, name === noteFile ? noteText : '', `${name}: note`);
    check.equal(row.overrides, name === threadFile ? 'thread=off' : '', `${name}: exception`);
    check.equal(row.reviewed, 'yes', `${name}: review`);
    check.equal(row.cutObjects, 5 + Number(name === threadFile), `${name}: cut objects`);
    check.equal(row.closedContours, expect.closedContours, name);
    check.equal(row.openContours, expect.openContours + Number(name === threadFile), name);
    check.equal(row.status, row.openContours ? 'warning' : 'ready', name);
    const output = name.replace(/\.dxf$/, '_laser.dxf');
    const included = name !== excludedFile;
    check.equal(row.included, included ? 'yes' : 'no', `${name}: inclusion`);
    check.equal(row.savedAs, included ? output : '', `${name}: saved name`);
    check(csvRows.delete(columns.map((key) => csvCell(row[key])).join(',')), `${name}: CSV differs from JSON`);
    check.equal(files.has(output), included, `${name}: ZIP membership`);
    if (included) checkGeometry(file, files.get(output).toString('utf8'));
  }
  return report;
}

export function checkBatchExport(batch, dir, files) {
  const report = checkBatchContents(batch, dir, files);
  checkReportHeader(report, 100, 7, 99);
  for (const row of report.items) {
    const name = row.file.slice('batch/'.length);
    check.equal(row.cutLayers, 'KONTUR', `${name}: source layer`);
    // The basic bracket has three labels. A frame adds six lines and either
    // two block attributes or four ordinary labels. Only one file keeps its thread.
    const framed = !name.endsWith('_none.dxf');
    checkRemovals(row, {
      titleblock: framed ? 6 : 0, text: !framed ? 3 : name.endsWith('_block.dxf') ? 5 : 7,
      dimension: 4, bend: 2, countersink: 1, thread: name === threadFile ? 0 : 1,
      centerline: 3, hatch: 1, construction: 2, duplicates: 1, tiny: 1,
    });
    if (row.savedAs) {
      const { layers } = readLaserRecords(files.get(row.savedAs), row.savedAs);
      check.deepEqual([...layers.keys()].sort(), ['0', 'CUT'], row.savedAs);
    }
  }
}

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

/** Minimal reader for the stored (method 0) ZIPs Desk2D writes. */
export function readStoredZip(buf) {
  const files = new Map();
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('ZIP: no end of central directory');
  const count = buf.readUInt16LE(eocd + 10);
  check.equal(eocd + 22, buf.length, 'unexpected ZIP trailer');
  check.equal(buf.readUInt16LE(eocd + 8), count, 'ZIP entry count');
  check.equal(buf.readUInt32LE(eocd + 12) + buf.readUInt32LE(eocd + 16), eocd, 'ZIP directory bounds');
  let nextLocal = 0;
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('ZIP: bad central header');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    if (method !== 0) throw new Error(`ZIP: unexpected method ${method} for ${name}`);
    check.equal(local, nextLocal, 'ZIP local header offset');
    check.equal(buf.readUInt32LE(local), 0x04034b50, 'ZIP local header');
    check([0, 0x0800].includes(buf.readUInt16LE(p + 8)), 'stored ZIP without encryption or descriptor');
    check.equal(buf.readUInt32LE(p + 24), size, 'stored ZIP size');
    // Version, flags, method, timestamp, CRC, both sizes and name length are repeated locally.
    check.deepEqual(buf.subarray(local + 4, local + 28), buf.subarray(p + 6, p + 30), `ZIP local metadata: ${name}`);
    const lNameLen = buf.readUInt16LE(local + 26);
    const lExtraLen = buf.readUInt16LE(local + 28);
    const start = local + 30 + lNameLen + lExtraLen;
    check(!files.has(name), `Duplicate ZIP entry: ${name}`);
    check.equal(buf.slice(local + 30, local + 30 + lNameLen).toString('utf8'), name, 'ZIP local filename');
    nextLocal = start + size;
    const data = buf.subarray(start, start + size);
    check.equal(data.length, size, name);
    check.equal(crc32(data), buf.readUInt32LE(p + 16), `ZIP checksum: ${name}`);
    files.set(name, data);
    p += 46 + nameLen + extraLen + commentLen;
  }
  check.equal(nextLocal, buf.readUInt32LE(eocd + 16), 'end of stored entries');
  check.equal(p, eocd, 'end of ZIP directory');
  return files;
}

// The fixtures use R12. Check both the raw records and the reopened document
// against the same source geometry. A matching pair of broken files must fail.
const point = (x, y) => ({ x, y });
const circle = (x, y, radius) => ({ type: 'circle', layer: 'CUT', center: point(x, y), radius });
const laserLine = (layer, x, y, x2, y2) => ({ type: 'line', layer, p1: point(x, y), p2: point(x2, y2) });
const outline = (w, h) => ({
  type: 'polyline', layer: 'CUT', closed: true,
  vertices: [point(0, 0), point(w, 0), point(w, h), point(0, h)],
});

export function bendPartGeometry(notes) {
  const part = [
    outline(300, 200), circle(20, 20, 4), circle(280, 20, 4), circle(20, 180, 4), circle(280, 180, 4), circle(150, 100, 15),
    laserLine('BEND', 0, 50, 300, 50), laserLine('Buk', 0, 150, 300, 150),
  ];
  if (notes) part.push(
    { type: 'text', layer: 'BEND', position: point(10, 55), height: 5, text: 'BEND UP 90 R2' },
    { type: 'text', layer: 'Buk', position: point(10, 155), height: 5, text: 'Buk 90 grader op' },
  );
  return part.map((e) => e.layer === 'CUT' ? e : { ...e, linetype: 'DASHED' });
}

function bracketGeometry({ outline: { w, h }, circles, slot }) {
  return [
    outline(w, h), ...circles.map(({ c, r }) => circle(...c, r)),
    { type: 'polyline', layer: 'CUT', closed: true, vertices: slot.map(([x, y, bulge]) => ({ x, y, bulge })) },
  ];
}

function geometryKey(e) {
  const xy = (p) => [p.x, p.y];
  const key = [e.layer, e.type];
  switch (e.type) {
    case 'circle': key.push(...xy(e.center), e.radius); break;
    case 'line': key.push(...[xy(e.p1), xy(e.p2)].sort()); break;
    case 'text': key.push(...xy(e.position), e.text, e.height, e.rotation ?? 0); break;
    case 'polyline': {
      // Ignore the choice of start vertex and traversal direction. A reversed arc changes bulge sign.
      const edges = [];
      const v = e.vertices;
      for (let i = 0; i < v.length - (e.closed ? 0 : 1); i++) {
        const a = xy(v[i]), b = xy(v[(i + 1) % v.length]), bulge = v[i].bulge ?? 0;
        edges.push(String(a) < String(b) ? [a, b, bulge] : [b, a, -bulge]);
      }
      key.push(e.closed, edges.sort());
      break;
    }
    default: check.fail(`unexpected laser entity ${e.type}`);
  }
  return JSON.stringify(key);
}

function checkGeometryAgainstSource(entities, expected, label) {
  check.deepEqual(entities.map(geometryKey).sort(), expected.map(geometryKey).sort(), label);
}

function rawGeometry(records) {
  const entities = [];
  let poly;
  for (const { type, g } of records) {
    const layer = g[8], p = point(+g[10], +g[20]);
    if (poly) {
      check.equal(layer, poly.layer, 'polyline member layer');
      if (type === 'SEQEND') poly = undefined;
      else {
        check.equal(type, 'VERTEX');
        poly.vertices.push({ ...p, bulge: +(g[42] ?? 0) });
      }
      continue;
    }
    switch (type) {
      case 'CIRCLE': entities.push({ layer, type: 'circle', center: p, radius: +g[40] }); break;
      case 'LINE': entities.push(laserLine(layer, p.x, p.y, +g[11], +g[21])); break;
      case 'TEXT': entities.push({ layer, type: 'text', position: p, height: +g[40], text: g[1], rotation: +(g[50] ?? 0) * Math.PI / 180 }); break;
      case 'POLYLINE':
        poly = { type: 'polyline', layer, vertices: [], closed: Boolean(+g[70] & 1) };
        entities.push(poly);
        break;
      default: check.fail(`unexpected DXF record ${type}`);
    }
  }
  check(!poly, 'missing SEQEND');
  return entities;
}

/** Inspect the stored layer record before import can synthesize a missing layer. */
function readLaserRecords(bytes, name) {
  check(Buffer.isBuffer(bytes) && !bytes.includes(0), 'expected raw ASCII DXF bytes');
  const text = bytes.toString('utf8');
  check.match(text, /^\s*0\r?\nSECTION\r?\n\s*2\r?\nHEADER\r?\n/);
  check.match(text, /\r?\n\s*0\r?\nENDSEC\r?\n\s*0\r?\nEOF\s*$/, `${name}: missing ENDSEC/EOF`);
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const records = [];
  for (let i = 0; i < lines.length - 1; i += 2) {
    if (lines[i] === '0') records.push({ type: lines[i + 1], g: {} });
    else if (records.length) records[records.length - 1].g[lines[i]] ??= lines[i + 1];
  }
  const tables = records.findIndex((r) => r.type === 'SECTION' && r.g[2] === 'TABLES');
  const endTables = records.findIndex((r, i) => i > tables && r.type === 'ENDSEC');
  const table = records.findIndex((r, i) => i > tables && r.type === 'TABLE' && r.g[2] === 'LAYER');
  const endTable = records.findIndex((r, i) => i > table && r.type === 'ENDTAB');
  check(tables >= 0 && table > tables && endTable > table && endTable < endTables, `${name}: missing layer table`);
  const layerRecords = records.slice(table + 1, endTable);
  check(layerRecords.every((r) => r.type === 'LAYER'), 'invalid layer table');
  const layers = new Map(layerRecords.map(({ g }) => [g[2], g[6]]));
  check.equal(layers.size, layerRecords.length, 'unique layer names');
  check.equal(layers.size, +records[table].g[70], 'declared layer count');
  const cut = layerRecords.find((r) => r.g[2] === 'CUT')?.g;
  check(cut, `${name}: missing CUT definition`);
  check.equal(+cut[62], 7, `${name}: visible CUT with ACI 7`);
  check(Number.isInteger(+cut[70]) && !(+cut[70] & 1), `${name}: unfrozen CUT`);
  check.equal(cut[6], 'CONTINUOUS', `${name}: CUT linetype`);
  return { text, records, layers };
}

/** A single laser file without reports is the drawing itself, including its suggested name. */
export function readSingleLaserDxf(bytes, name, expectedName, count) {
  check.equal(name, expectedName, 'suggested DXF filename');
  const { text, records, layers } = readLaserRecords(bytes, name);
  check.match(text, /\$ACADVER\r?\n\s*1\r?\nAC1009\r?\n/);
  check.match(text, /\$INSUNITS\r?\n\s*70\r?\n4\r?\n/);
  const start = records.findIndex((r) => r.type === 'SECTION' && r.g['2'] === 'ENTITIES');
  check(start >= 0, 'missing ENTITIES');
  const ents = records.slice(start + 1).filter((r) => !['VERTEX', 'SEQEND', 'ENDSEC', 'EOF'].includes(r.type))
    .map(({ type, g }) => ({ type, layer: g[8], text: g[1], x: +g[10], y: +g[20], radius: +g[40] }));
  check.equal(ents.length, count, `${name}: raw object count`);
  const end = records.findIndex((r, i) => i > start && r.type === 'ENDSEC');
  check.equal(end, records.length - 2, 'ENTITIES must be the last section');
  const geometry = rawGeometry(records.slice(start + 1, end));
  return { name, bytes, text, layers, ents, geometry };
}

async function reopenLaserDxf(ctx, page, name, bytes) {
  await page.getByTestId('file-open-input').setInputFiles({ name, mimeType: 'application/dxf', buffer: bytes });
  await page.waitForFunction((name) => {
    const { activeTabName } = window.__DESK2D_TEST__.getStateSummary();
    return activeTabName === name || activeTabName === name.replace(/\.dxf$/, '');
  }, name, { timeout: 15000 });
  await ctx.waitRaf(page);
  const doc = await ctx.getActiveDoc(page);
  const cut = doc.layers.find((l) => l.name === 'CUT');
  check.equal(cut?.visible, true, `${name}: reopened CUT visibility`);
  check.equal(cut.frozen, false, `${name}: reopened CUT freeze flag`);
  check.equal(cut.colorAci, 7, `${name}: reopened CUT ACI`);
  check(doc.entities.some((e) => e.layer === 'CUT'), `${name}: no reopened cuts`);
  return doc;
}

async function reopenLaserZip(ctx, files, count) {
  const drawings = [...files].filter(([name]) => name.endsWith('.dxf'));
  check.equal(drawings.length, count, 'ZIP drawing count');
  const reopened = await ctx.openWorkflowPage();
  try {
    for (const [name, bytes] of drawings) {
      readLaserRecords(bytes, name);
      await reopenLaserDxf(ctx, reopened.page, name, bytes);
    }
    check.deepEqual(reopened.guards.telemetry.pageErrors, []);
    check.deepEqual(reopened.guards.telemetry.consoleErrors, []);
  } finally {
    await reopened.context.close();
  }
}

export async function saveSingleLaserDxf(ctx, page, expectedName, expected, click = () => page.getByTestId('bfs-save').click()) {
  const downloads = [];
  const collect = (download) => downloads.push(download.suggestedFilename());
  page.on('download', collect);
  try {
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), click()]);
    const name = download.suggestedFilename();
    const bytes = fs.readFileSync(await download.path());
    const file = readSingleLaserDxf(bytes, name, expectedName, expected.length);
    checkGeometryAgainstSource(file.geometry, expected, `${name}: raw geometry`);
    const layers = new Map([['0', 'CONTINUOUS'], ['CUT', 'CONTINUOUS']]);
    for (const e of expected) layers.set(e.layer, e.linetype ?? 'CONTINUOUS');
    check.deepEqual(file.layers, layers, `${name}: DXF layer definitions`);
    check.equal(await page.getByTestId('bfs-include-report').isChecked(), false);
    // Keep the original studio, selection and undo history intact while testing the actual downloaded bytes.
    const reopened = await ctx.openWorkflowPage();
    try {
      const doc = await reopenLaserDxf(ctx, reopened.page, name, bytes);
      checkGeometryAgainstSource(doc.entities, expected, `${name}: reopened geometry`);
      check.deepEqual(new Map(doc.layers.map((l) => [l.name, l.linetype])), layers, `${name}: reopened layer definitions`);
      check.deepEqual(reopened.guards.telemetry.pageErrors, []);
      check.deepEqual(reopened.guards.telemetry.consoleErrors, []);
    } finally {
      await reopened.context.close();
    }
    check.deepEqual(downloads, [expectedName], 'exactly one download');
    return file;
  } finally {
    page.off('download', collect);
  }
}

const standardRules = {
  titleblock: true, text: true, dimension: true, bend: true, countersink: true, thread: true,
  centerline: true, hatch: true, construction: true, duplicates: true, tiny: true,
};

function checkRemovals(row, expected) {
  let total = 0;
  for (const rule of [...Object.keys(standardRules), 'custom', 'unsupported']) {
    const count = expected[rule] ?? 0;
    check.equal(row[`removed_${rule}`], count, `${row.file}: removed ${rule}`);
    total += count;
  }
  check.equal(row.removedTotal, total, `${row.file}: total removed`);
}

// Smaller batches include an unreadable source or a per-layer exception.
// Check the source names and counts independently of the CSV and JSON.
const supplierRows = {
  'supplier_0.dxf': { custom: 1 },
  'supplier_1.dxf': { layers: 'CUT, SHOP_B' },
  'supplier_2.dxf': { custom: 1 },
  'supplier_unsupported_units.dxf': null,
};
const engravingRows = { 'k2_engrave.dxf': {}, 'k1_neardup.dxf': { duplicates: 2 }, 'k2_plain.dxf': {} };

function checkOtherBatchReport(files, expected, format) {
  const report = JSON.parse(files.get('laser-clean-report.json').toString('utf8'));
  check.deepEqual(report.profile.rules, standardRules);
  check.deepEqual(report.profile.output, { format, layerName: 'CUT', colorAci: 7 });
  check.deepEqual(report.items.map((row) => row.file).sort(), Object.keys(expected).sort());
  const [header, ...rows] = files.get('laser-clean-report.csv').toString('utf8').trimEnd().split(/\r?\n/);
  const columns = header.split(',');
  check.equal(new Set(columns).size, columns.length);
  check.deepEqual(new Set(columns), new Set(report.items.flatMap(Object.keys)));
  check.equal(rows.length, report.items.length);
  for (const [i, row] of report.items.entries()) {
    check.equal(rows[i], columns.map((key) => csvCell(row[key])).join(','), row.file);
    const source = expected[row.file];
    if (!source) {
      check.equal(row.status, 'error');
      check(!Object.hasOwn(row, 'removedTotal') && !Object.hasOwn(row, 'cutLayers'));
      continue;
    }
    check.equal(row.cutLayers, source.layers ?? 'CUT', row.file);
    checkRemovals(row, source);
  }
}

function checkReportHeader(report, total, warnings, included) {
  check.equal(report.operation, 'laser-clean');
  check.equal(report.profile?.id, 'standard');
  check.deepEqual(report.profile.rules, standardRules, 'standard removal rules');
  check.deepEqual(report.profile?.output, { format: 'R12', layerName: 'CUT', colorAci: 7 });
  check.deepEqual(report.summary, {
    total, ready: total - warnings, warning: warnings, error: 0, pending: 0, included, reviewed: total, saveable: included,
  });
  const required = ['file', 'status', 'included', 'reviewed', 'savedAs', 'warnings', 'error', 'note', 'overrides',
    'cutObjects', 'closedContours', 'openContours', 'bendLinesKept', 'bendNotesKept', 'bendNotesRemoved',
    'engraveObjectsKept', 'cutLayers', 'removedTotal', 'overlaps'];
  for (const row of report.items) {
    for (const key of required) check(Object.hasOwn(row, key), `${row.file}: missing ${key}`);
    check.equal(row.error, '');
    for (const key of ['bendLinesKept', 'bendNotesKept', 'bendNotesRemoved', 'engraveObjectsKept', 'overlaps']) {
      check.equal(row[key], 0, `${row.file}: ${key}`);
    }
  }
}

export function checkSingleLaserReport(files, drawing, source, sourceLayer = '0') {
  check.deepEqual(new Set(files.keys()), new Set([drawing.name, 'laser-clean-report.json', 'laser-clean-report.csv']));
  check.deepEqual(files.get(drawing.name), drawing.bytes, 'including reports must not change the DXF');
  readLaserRecords(files.get(drawing.name), drawing.name);
  const report = JSON.parse(files.get('laser-clean-report.json').toString('utf8'));
  checkReportHeader(report, 1, 0, 1);
  check.equal(report.items.length, 1);
  const [row] = report.items;
  check.equal(row.file, source);
  check.equal(row.cutLayers, sourceLayer, 'source layer of the circle');
  checkRemovals(row, {});
  check.equal(row.status, 'ready');
  check.equal(row.reviewed, 'yes');
  check.equal(row.savedAs, drawing.name);
  check.equal(row.included, 'yes');
  check.equal(row.cutObjects, drawing.ents.length);
  check.equal(row.closedContours, 1);
  check.equal(row.openContours, 0);
  check.equal(row.removedTotal, 0);
  const [header, ...rows] = files.get('laser-clean-report.csv').toString('utf8').trimEnd().split(/\r?\n/);
  const columns = header.split(',');
  check.equal(new Set(columns).size, columns.length, 'unique CSV fields');
  check.deepEqual(new Set(columns), new Set(Object.keys(row)));
  check.deepEqual(rows, [columns.map((key) => row[key]).join(',')], 'CSV agrees with JSON for the unnamed drawing');
}

export async function saveLaserZip(page, target, count) {
  const name = `laser-clean-${count}-${count === 1 ? 'file' : 'files'}.zip`;
  const downloads = [];
  const collect = (download) => downloads.push(download.suggestedFilename());
  page.on('download', collect);
  try {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.locator('[data-testid="bfs-save"]').click(),
    ]);
    await download.saveAs(target);
    check.deepEqual(downloads, [name], 'one correctly named ZIP per save');
    return download;
  } finally {
    page.off('download', collect);
  }
}

/** Count DXF entities in the ENTITIES section by type (group code 0 values). */
function dxfEntityTypes(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l, i) => l.trim() === 'ENTITIES' && lines[i - 1]?.trim() === '2');
  const out = {};
  for (let i = start + 1; i < lines.length - 1; i += 2) {
    if (lines[i].trim() === '0') {
      const t = lines[i + 1].trim();
      if (t === 'ENDSEC') break;
      out[t] = (out[t] ?? 0) + 1;
    }
  }
  return out;
}

async function previewPixels(page, side) {
  const png = await page.locator(`[data-testid="bfs-${side}"] svg`).screenshot();
  return page.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    bitmap.close();
    let ink = 0;
    let colored = 0;
    for (let i = 0; i < data.length; i += 4) {
      const rgb = [data[i], data[i + 1], data[i + 2]];
      if (rgb.some((v, j) => Math.abs(v - data[j]) > 50)) ink++;
      if (Math.max(...rgb) - Math.min(...rgb) > 60) colored++;
    }
    return { ink, colored };
  }, png.toString('base64'));
}

export default {
  id: 'dxf_laser_cleanup',
  title: 'DXF Laser Cleanup: Ribbon, verb/noun-first, Apply+Undo, 100-file batch with list/notes/before-after, Save + on-disk verification',
  commands: ['LASERCLEAN'],
  async run(ctx) {
    const { assert, recordStep, waitRaf } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-laser-'));
    const width = Number(process.env.SUITE08_LASER_WIDTH || 1440);
    const height = width === 1280 ? 720 : width === 1920 ? 1080 : 900;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width, height } });
    const evidence = process.env.SUITE08_LASER_SCREENSHOTS;
    const capture = async (name) => {
      if (!evidence) return;
      fs.mkdirSync(evidence, { recursive: true });
      await page.screenshot({ path: path.join(evidence, `${width}-${name}.png`) });
    };
    const studio = page.locator('[data-testid="batch-file-studio"]');
    const rows = page.locator('[data-testid="bfs-row"]');
    const openStudioViaRibbon = async () => {
      await ctx.clickRibbonTab(page, 'Output');
      await ctx.clickRibbonTool(page, /^Laser Clean$/);
      await studio.waitFor({ state: 'visible', timeout: 5000 });
    };
    const waitAllProcessed = async (expected) =>
      page.waitForFunction(
        (n) => {
          const rs = [...document.querySelectorAll('[data-testid="bfs-row"]')];
          return rs.length === n && rs.every((r) => !['queued', 'processing'].includes(r.getAttribute('data-status')));
        },
        expected,
        { timeout: 60000 },
      );
    const summary = async () => (await page.locator('[data-testid="bfs-summary"]').textContent()) ?? '';
    const cell = (row, col) => row.locator(`td[data-col="${col}"]`);
    const saveDxf = (name, expected, click) => saveSingleLaserDxf(ctx, page, name, expected, click);
    const clickedDownload = async (target, count, sources, format = 'R12') => {
      const download = await saveLaserZip(page, target, count);
      const files = readStoredZip(fs.readFileSync(target));
      if (sources) checkOtherBatchReport(files, sources, format);
      await reopenLaserZip(ctx, files, count);
      return { download, files };
    };
    const scenePixelsAt = async (x, y) => {
      const at = await ctx.worldToPagePoint(page, x, y);
      return page.locator('[data-testid="cad-scene-canvas"]').evaluate((canvas, { x, y }) => {
        const bounds = canvas.getBoundingClientRect();
        const px = Math.round((x - bounds.left) * canvas.width / bounds.width);
        const py = Math.round((y - bounds.top) * canvas.height / bounds.height);
        const { data } = canvas.getContext('2d').getImageData(px - 4, py - 4, 9, 9);
        let lit = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (Math.max(data[i], data[i + 1], data[i + 2]) > 128) lit++;
        }
        return lit;
      }, at);
    };
    /** `exact`: the drawing's object count, for drawings with 10 objects or fewer (waits for that count instead). */
    const loadDrawing = async (name, dxf, exact) => {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, dxf);
      const expectedName = name.replace(/\.dxf$/i, '');
      await page.setInputFiles('[data-testid="file-open-input"]', p);
      // The opened file's own tab (not a stale one) holding the drawing: exactly `exact` objects, or more than 10.
      await page.waitForFunction(
        ({ want, exact, min }) => {
          const s = window.__DESK2D_TEST__.getStateSummary();
          const n = s.entityCount ?? 0;
          return (s.activeTabName === want || s.activeTabName === `${want}.dxf`) && (exact !== null ? n === exact : n > min);
        },
        { want: expectedName, exact: exact ?? null, min: 10 },
        { timeout: 15000 },
      );
      await waitRaf(page);
      return page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
    };

    try {
      // 1 — Ribbon reachable + verb-first on a blank drawing: empty state with an enabled escape hatch.
      await recordStep('DXF Laser Cleanup', 'Ribbon > Output > Laser Clean', 'Verb-First (blank drawing, 0 selection)', async () => {
        await ctx.startBlankViaRibbon(page);
        await ctx.clickRibbonTab(page, 'Output');
        const icon = await inspectRibbonIcon(page, 'LASERCLEAN');
        assert(!icon.missing && icon.w >= 14 && icon.w <= 21 && icon.h === icon.w, 'Icon size: ' + JSON.stringify({ w: icon.w, h: icon.h }));
        for (const [name, sig] of Object.entries(BORROWED_ICON_SIGNATURES)) assert(!icon.html.includes(sig), `Laser Clean must not use the ${name} icon: ${icon.html}`);
        assert(/stroke="#f87171"[^>]*stroke-dasharray="3 2"/.test(icon.html) && icon.html.includes('rotate(-45'), 'Expected red dashed bend lines being wiped off: ' + icon.html);
        assert(icon.colourPixels >= 12, `The laser-ready part outline must be visible at ${icon.w} px: ${icon.colourPixels} orange of ${icon.inkPixels} pixels`);
        await openStudioViaRibbon();
        await page.locator('[data-testid="bfs-empty"]').waitFor({ state: 'visible', timeout: 3000 });
        const dead = await ctx.inspectOpenModalForDeadEnd(page);
        assert(dead.open && !dead.deadEnd, `Laser Clean on blank drawing is a dead-end modal: ${JSON.stringify(dead)}`);
        assert(await page.locator('[data-testid="bfs-save"]').isDisabled(), 'Save must be disabled with 0 files');
        assert(await page.locator('[data-testid="bfs-footer-add"]').isEnabled(), 'Footer "+ Add Files…" escape hatch must be enabled');
        await capture('empty');
        await page.keyboard.press('Escape');
        await studio.waitFor({ state: 'detached', timeout: 3000 });
        assert((await page.locator('.modal-card').count()) === 0, 'Esc must close the studio without orphans');
        return `own icon (bend lines wiped off a laser-ready part, ${icon.w} px), empty state + enabled Add Files escape hatch, Save disabled, Esc closes`;
      });

      // 2 — Verb-first on a populated drawing: whole drawing listed, before/after, Apply = one Undo step.
      const n0 = await loadDrawing('synthetic_bracket.dxf', makeSheetMetalDrawing({ frame: 'block' }).dxf);
      await recordStep('DXF Laser Cleanup', 'Ribbon > Output > Laser Clean', 'Verb-First (open drawing) + Apply to Drawing + Undo', async () => {
        await ctx.submitCli(page, 'ZE');
        await waitRaf(page);
        const bendBefore = await scenePixelsAt(120, 35) + await scenePixelsAt(120, 40) + await scenePixelsAt(120, 45);
        assert(bendBefore > 0, 'bend is visible in the original drawing');
        await openStudioViaRibbon();
        await waitAllProcessed(1);
        const row = rows.first();
        const label = (await row.getAttribute('data-file')) ?? '';
        assert(label.startsWith('Current drawing'), `first row should be the open drawing, got "${label}"`);
        assert(Number(await cell(row, 'titleblock').innerText()) >= 6, 'title block objects counted');
        assert(Number(await cell(row, 'dimension').innerText()) >= 4, 'dimensions counted');
        assert(Number(await cell(row, 'bend').innerText()) === 2, 'bend lines counted');
        assert(Number(await cell(row, 'countersink').innerText()) === 1, 'countersink counted');
        assert(Number(await cell(row, 'thread').innerText()) === 1, 'thread counted');
        assert(Number(await cell(row, 'kept').innerText()) === 5, 'five cut contours after joining');
        const beforeCats = await page.locator('[data-testid="bfs-before"] path').evaluateAll((ps) => ps.map((p) => p.getAttribute('data-cat')));
        const afterCats = await page.locator('[data-testid="bfs-after"] path').evaluateAll((ps) => ps.map((p) => p.getAttribute('data-cat')));
        assert(beforeCats.includes('dimension') && beforeCats.includes('keep') && beforeCats.includes('titleblock'), `before preview: ${beforeCats}`);
        assert(afterCats.length > 0 && afterCats.every((c) => c === 'keep'), `after preview must only show cut geometry: ${afterCats}`);
        const beforePixels = await previewPixels(page, 'before');
        const afterPixels = await previewPixels(page, 'after');
        assert(beforePixels.colored > 20 && afterPixels.colored < 5 && afterPixels.ink > 20, `preview raster before ${JSON.stringify(beforePixels)}, after ${JSON.stringify(afterPixels)}`);
        await capture('open-drawing');
        await page.locator('[data-testid="bfs-apply-drawing"]').click();
        await studio.waitFor({ state: 'detached', timeout: 4000 });
        await waitRaf(page);
        assert((await page.locator('.modal-card').count()) === 0, 'Result must be visible (studio closed) after Apply');
        const bendAfter = await scenePixelsAt(120, 35) + await scenePixelsAt(120, 40) + await scenePixelsAt(120, 45);
        assert(bendAfter === 0 && await scenePixelsAt(0, 35) > 0, `Apply canvas: bend ${bendBefore} → ${bendAfter}, outline visible`);
        await capture('applied');
        const doc = await ctx.getActiveDoc(page);
        const types = doc.entities.map((e) => e.type);
        assert(!types.some((t) => ['text', 'mtext', 'dimension', 'leader', 'insert', 'hatch', 'xline', 'point'].includes(t)), `noise left in drawing: ${types}`);
        const circles = doc.entities.filter((e) => e.type === 'circle').map((e) => e.radius).sort((a, b) => a - b);
        assert(JSON.stringify(circles) === JSON.stringify([3.4, 5, 6]), `kept circles ${circles}`);
        // Apply matches the "After" preview: the four loose outline lines became one closed polyline.
        assert(!types.includes('line'), `loose lines left after Apply (preview showed them joined): ${types}`);
        assert(doc.entities.some((e) => e.type === 'polyline' && e.closed && e.vertices.length === 4), 'joined closed outline polyline in the drawing');
        const n1 = doc.entities.length;
        await page.keyboard.press('Control+z');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, n0, { timeout: 4000 });
        return `Apply removed ${n0 - n1} objects (exact circles 3.4/5/6 kept); one Ctrl+Z restored all ${n0}`;
      });

      // 3 — Noun-first: a window selection limits the cleanup to the selected objects.
      await recordStep('DXF Laser Cleanup', 'Ribbon > Output > Laser Clean', 'Noun-First (window selection of the title area)', async () => {
        await page.keyboard.press('Escape');
        await ctx.submitCli(page, 'ZE');
        await waitRaf(page);
        // Window (left → right) around the stand-alone "M8" text and the leader end — fully enclosed objects only.
        const a = await ctx.worldToPagePoint(page, 166, 44);
        const b = await ctx.worldToPagePoint(page, 182, 52);
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
        await page.mouse.move(b.x, b.y, { steps: 4 });
        await page.mouse.up();
        await waitRaf(page);
        const sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length);
        assert(sel >= 1, `window selection picked nothing (${sel})`);
        await openStudioViaRibbon();
        await waitAllProcessed(1);
        const label = (await rows.first().getAttribute('data-file')) ?? '';
        assert(label.startsWith(`Selection (${sel})`), `noun-first row label: "${label}"`);
        const removed = Number(await cell(rows.first(), 'removed').innerText());
        assert(removed >= 1 && removed <= sel, `noun-first removed ${removed} of ${sel}`);
        await page.locator('[data-testid="bfs-apply-drawing"]').click();
        await studio.waitFor({ state: 'detached', timeout: 4000 });
        const n2 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
        assert(n2 === n0 - removed, `only the selection was cleaned: ${n0} → ${n2} (removed ${removed})`);
        await page.keyboard.press('Control+z');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, n0, { timeout: 4000 });
        return `selection of ${sel} → ${removed} removed, rest untouched, Undo restores`;
      });

      // 3b — What Apply leaves: open contours are counted, selected and shown; a profile switch re-runs. A line partly on
      //      top of another is cut back so the edge is cut once (laserclean-rester-01); with Duplicates off it is reported.
      const leftoverDxf = buildDxf({
        layers: [{ name: 'KONTUR' }, { name: 'TEKST' }],
        entities: [
          { t: 'LINE', layer: 'KONTUR', a: [0, 0], b: [120, 0] },
          { t: 'LINE', layer: 'KONTUR', a: [120, 0], b: [120, 60] },
          { t: 'LINE', layer: 'KONTUR', a: [120, 60], b: [0, 60] },
          { t: 'LINE', layer: 'KONTUR', a: [0, 60], b: [0, 0] },
          { t: 'LINE', layer: 'KONTUR', a: [15, 15], b: [15, 40] }, // open U
          { t: 'LINE', layer: 'KONTUR', a: [15, 15], b: [40, 15] },
          { t: 'LINE', layer: 'KONTUR', a: [40, 15], b: [40, 40] },
          { t: 'LINE', layer: 'KONTUR', a: [55, 45], b: [80, 45] }, // partly overlapping pair: cut back to one 55–95 cut
          { t: 'LINE', layer: 'KONTUR', a: [65, 45], b: [95, 45] },
          { t: 'CIRCLE', layer: 'KONTUR', c: [95, 22], r: 3.4 },
          { t: 'ARC', layer: 'KONTUR', c: [95, 22], r: 4, s: 0, e: 270 }, // ¾ thread arc: geometry rule only
          { t: 'TEXT', layer: 'TEKST', p: [5, 52], h: 3, text: 'POS 7' },
        ],
      });
      const nLeft = await loadDrawing('synthetic_leftovers.dxf', leftoverDxf);
      await recordStep('DXF Laser Cleanup', 'Studio > Profile + Apply to Drawing', 'Leftover open contours/overlaps reported, selected and shown; profile switch re-runs', async () => {
        await ctx.submitCli(page, 'ZE');
        await waitRaf(page);
        await openStudioViaRibbon();
        await waitAllProcessed(1);
        const read = async () => ({ open: Number(await cell(rows.first(), 'open').innerText()), thread: Number(await cell(rows.first(), 'thread').innerText()) });
        const std = await read();
        assert(std.open === 2 && std.thread === 1, `Standard (overlap cut back, U + one 55–95 line): ${JSON.stringify(std)}`);
        await page.locator('[data-testid="laser-profile"]').selectOption('names-only');
        await waitAllProcessed(1);
        const cons = await read();
        assert(cons.open === 3 && cons.thread === 0, `Conservative keeps the thread arc as an open cut: ${JSON.stringify(cons)}`);
        await page.locator('[data-testid="laser-profile"]').selectOption('standard');
        await waitAllProcessed(1);
        const back = await read();
        assert(back.open === std.open && back.thread === std.thread, `back to Standard: ${JSON.stringify(back)}`);
        // Duplicates off: the overlap is left as drawn and reported (both lines open, nothing cut back).
        // The rule re-runs the cleanup: wait for the new count itself (the row can still read "done" for a moment).
        const waitOpen = (n) => page.waitForFunction((v) => {
          const c = document.querySelector('[data-testid="bfs-row"] td[data-col="open"]');
          return c && c.textContent.trim() === String(v);
        }, n, { timeout: 15000 });
        await page.locator('[data-testid="laser-rule-duplicates"]').uncheck();
        await waitOpen(3);
        await waitAllProcessed(1);
        const kept = await read();
        const warnOff = await page.locator('[data-testid="bfs-warnings"]').innerText();
        assert(kept.open === 3 && /overlapping line/i.test(warnOff), `Duplicates off keeps and reports the overlap: ${JSON.stringify(kept)} ${warnOff}`);
        await page.locator('[data-testid="laser-rule-duplicates"]').check();
        await waitOpen(std.open).catch(() => undefined);
        await waitAllProcessed(1);
        const again = await read();
        assert(again.open === std.open, `Duplicates on again cuts the overlap back: ${JSON.stringify(again)}`);
        await page.locator('[data-testid="bfs-apply-drawing"]').click();
        await studio.waitFor({ state: 'detached', timeout: 4000 });
        await waitRaf(page);
        const s = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        const line = s.lastLogs[s.lastLogs.length - 1] ?? '';
        assert(line.includes('⚠ Left in the drawing: 2 open contour(s), 0 overlapping line(s)/arc(s).') && line.includes('They are selected'), `log line: ${line}`);
        assert(s.selectionIds.length === 2, `leftovers selected: ${s.selectionIds.length}`);
        const doc = await ctx.getActiveDoc(page);
        const segs = doc.entities.filter((e) => e.type === 'line' && Math.abs(e.start.y - 45) < 1e-9 && Math.abs(e.end.y - 45) < 1e-9);
        const polys = doc.entities.filter((e) => e.type === 'polyline' && e.vertices.every((v) => Math.abs(v.y - 45) < 1e-9));
        const xs = [...segs.flatMap((e) => [e.start.x, e.end.x]), ...polys.flatMap((e) => e.vertices.map((v) => v.x))];
        const len = segs.reduce((a, e) => a + Math.abs(e.end.x - e.start.x), 0) + polys.reduce((a, e) => a + e.vertices.slice(1).reduce((b, v, i) => b + Math.abs(v.x - e.vertices[i].x), 0), 0);
        assert(Math.abs(len - 40) < 1e-6 && Math.min(...xs) === 55 && Math.max(...xs) === 95, `the 55–95 edge is cut once (length ${len}, ${Math.min(...xs)}–${Math.max(...xs)})`);
        const bar = page.locator('[data-testid="command-outcome-bar"]');
        await bar.waitFor({ state: 'visible', timeout: 3000 });
        assert((await bar.getAttribute('data-outcome-cmd')) === 'LASERCLEAN', 'result bar is the Laser Clean one');
        const zoom0 = s.camera.zoom;
        await page.locator('[data-testid="outcome-zoom-btn"]').click();
        await waitRaf(page);
        const cam = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().camera);
        assert(cam.x !== s.camera.x || cam.y !== s.camera.y || cam.zoom !== zoom0, 'Show moves the view to the leftovers');
        await capture('leftovers');
        await page.locator('[data-testid="outcome-undo-btn"]').click();
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, nLeft, { timeout: 4000 });
        return `Standard open ${std.open} → Conservative ${cons.open} → Standard ${back.open}; Duplicates off reports the overlap; Apply cut the 55–95 edge once (40 mm, was 55 mm), reported 2 open + 0 overlaps, selected 2, Show zoomed, Undo restored ${nLeft}`;
      });

      // 3b2 — A 0.03 mm stub goes once the join tolerance covers it; small holes stay; a tolerance above the limit is
      //       never cut short silently, and the preview follows while typing, without Enter (laserclean-rester-01).
      const stubDxf = buildDxf({
        layers: [{ name: 'KONTUR' }],
        entities: [
          { t: 'LINE', layer: 'KONTUR', a: [0, 0], b: [100, 0] },
          { t: 'LINE', layer: 'KONTUR', a: [100, 0], b: [100, 60] },
          { t: 'LINE', layer: 'KONTUR', a: [100, 60], b: [0, 60] },
          { t: 'LINE', layer: 'KONTUR', a: [0, 60], b: [0, 0] },
          { t: 'LINE', layer: 'KONTUR', a: [100, 60], b: [100.021, 60.021] }, // 0.03 mm stub on a corner
          { t: 'CIRCLE', layer: 'KONTUR', c: [20, 20], r: 0.4 }, // small hole: never debris
        ],
      });
      const nStub = await loadDrawing('synthetic_stub.dxf', stubDxf, 6);
      await recordStep('DXF Laser Cleanup', 'Studio > Tolerance', 'Short stub removed within the tolerance; limit shown; preview follows while typing', async () => {
        await openStudioViaRibbon();
        await waitAllProcessed(1);
        const openNow = async () => Number(await cell(rows.first(), 'open').innerText());
        assert(await openNow() === 1, `at 0.001 mm the 0.03 mm stub is left as an open contour: ${await openNow()}`);
        const tol = page.locator('[data-testid="laser-tolerance"]');
        await tol.click();
        await tol.fill('5');
        const limit = page.locator('[data-testid="laser-tolerance-limit"]');
        await limit.waitFor({ state: 'visible', timeout: 3000 });
        const msg = (await limit.innerText()).trim();
        assert(msg === 'Max 1 mm: 5 mm was changed to 1 mm.', `limit notice: "${msg}"`);
        assert(await tol.evaluate((el) => el === document.activeElement), 'the field keeps focus (no Enter, no blur)');
        await page.waitForFunction(() => {
          const c = document.querySelector('[data-testid="bfs-row"] td[data-col="open"]');
          return c && c.textContent.trim() === '0';
        }, null, { timeout: 8000 });
        assert(Number(await cell(rows.first(), 'kept').innerText()) === 2, 'outline and the small hole are kept');
        await tol.fill('0.05');
        await page.waitForFunction(() => !document.querySelector('[data-testid="laser-tolerance-limit"]'), null, { timeout: 3000 });
        await capture('tolerance-limit');
        await tol.press('Enter');
        await waitAllProcessed(1);
        await page.locator('[data-testid="bfs-apply-drawing"]').click();
        await studio.waitFor({ state: 'detached', timeout: 4000 });
        const doc = await ctx.getActiveDoc(page);
        assert(doc.entities.some((e) => e.type === 'circle' && Math.abs(e.radius - 0.4) < 1e-9), 'small hole kept after Apply');
        assert(!doc.entities.some((e) => e.type === 'line'), `stub gone, outline joined: ${doc.entities.map((e) => e.type)}`);
        await page.keyboard.press('Control+z');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, nStub, { timeout: 4000 });
        return `0.001 mm: 1 open (stub) → typed 5: "${msg}", preview 0 open without Enter; Apply kept outline + 0.4 hole, one Undo restored ${nStub}`;
      });

      // 3c — Bend lines the user keeps are never cut (finde-ux-20261224-1600 K1): they stay on their own layer in
      //      After, in the count, in the drawing after Apply and in the saved DXF. An object on the bend layer that is
      //      not a straight line is asked about before Save/Apply.
      const bendDxf = buildDxf({
        layers: [{ name: 'KONTUR' }, { name: 'BEND', color: 3 }, { name: 'TEKST' }],
        entities: [
          { t: 'LINE', layer: 'KONTUR', a: [0, 0], b: [200, 0] },
          { t: 'LINE', layer: 'KONTUR', a: [200, 0], b: [200, 100] },
          { t: 'LINE', layer: 'KONTUR', a: [200, 100], b: [0, 100] },
          { t: 'LINE', layer: 'KONTUR', a: [0, 100], b: [0, 0] },
          { t: 'CIRCLE', layer: 'KONTUR', c: [30, 50], r: 5 },
          { t: 'CIRCLE', layer: 'KONTUR', c: [105, 50], r: 4 },
          { t: 'LINE', layer: 'BEND', a: [70, 0], b: [70, 100] },
          { t: 'LINE', layer: 'BEND', a: [140, 0], b: [140, 100] },
          { t: 'CIRCLE', layer: 'BEND', c: [170, 50], r: 8 },
          { t: 'TEXT', layer: 'TEKST', p: [5, 90], h: 3, text: 'POS 12' },
          { t: 'TEXT', layer: 'TEKST', p: [72, 90], h: 3, text: 'UP 90' },
        ],
      });
      const nBend = await loadDrawing('synthetic_bends.dxf', bendDxf);
      await recordStep('DXF Laser Cleanup', 'Studio > Remove: Bend lines off / Keep layers BEND', 'Kept bend lines stay on their own layer, never on CUT; an unclear object asks first', async () => {
        await ctx.submitCli(page, 'ZE');
        await waitRaf(page);
        await openStudioViaRibbon();
        await waitAllProcessed(1);
        const row = rows.first();
        const kept = async () => Number(await cell(row, 'kept').innerText());
        assert(Number(await cell(row, 'bend').innerText()) === 3 && await kept() === 3, 'default: bend layer removed, 3 cut contours');
        assert(await page.locator('[data-testid="laser-bend-choice"]').count() === 0, 'no question while the bend rule removes the layer');
        // Keep the bend lines: clear »Bend lines« under Remove with the mouse.
        await page.locator('[data-testid="laser-rule-bend"]').click();
        await page.locator('[data-testid="laser-bend-choice"][role="alert"]').waitFor({ timeout: 5000 });
        await waitAllProcessed(1);
        assert(await kept() === 3 && Number(await cell(row, 'open').innerText()) === 0, `bend lines are not cut objects or open contours: kept ${await kept()}`);
        const count = await page.locator('[data-testid="laser-bend-count"]').innerText();
        assert(count.includes('2 bend lines, not cut (layer BEND)'), `count: ${count}`);
        assert(await page.locator('[data-testid="laser-legend-bend-kept"]').isVisible(), 'legend names the kept bend lines');
        const afterCats = await page.locator('[data-testid="bfs-after"] path[data-cat]').evaluateAll((ps) => ps.map((p) => p.getAttribute('data-cat')));
        assert(afterCats.includes('bend') && afterCats.includes('keep'), `After shows bend lines apart from the cut: ${afterCats}`);
        assert(await page.locator('[data-testid="laser-uncertain-bend"]').count() === 1, 'the unclear circle is highlighted in After');
        const apply = page.locator('[data-testid="bfs-apply-drawing"]');
        assert(await apply.isDisabled(), 'Apply waits for the choice');
        assert(((await apply.getAttribute('title')) ?? '').includes('bend lines or cuts'), `Apply says why: ${await apply.getAttribute('title')}`);
        await capture('bend-question');
        await page.locator('[data-testid="laser-bend-choice-bend"]').click();
        await page.waitForFunction(() => document.querySelector('[data-testid="laser-bend-choice-bend"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 5000 });
        await waitAllProcessed(1);
        assert(await page.locator('[data-testid="laser-bend-choice"][role="alert"]').count() === 0, 'question answered');
        assert((await page.locator('[data-testid="laser-bend-count"]').innerText()).includes('3 bend lines'), 'the circle now counts as a bend line');
        assert(await apply.isEnabled(), 'Apply enabled after the choice');
        await capture('bend-kept');
        await apply.click();
        await studio.waitFor({ state: 'detached', timeout: 4000 });
        await waitRaf(page);
        const doc = await ctx.getActiveDoc(page);
        const onBend = doc.entities.filter((e) => e.layer === 'BEND');
        assert(onBend.length === 3 && onBend.filter((e) => e.type === 'line').length === 2, `bend lines stay on BEND: ${onBend.map((e) => e.type)}`);
        assert(doc.entities.some((e) => e.type === 'polyline' && e.closed && e.vertices.length === 4 && e.layer === 'KONTUR'), 'outline joined without the bend lines');
        const s = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        const line = s.lastLogs[s.lastLogs.length - 1] ?? '';
        assert(line.includes('Kept 3 bend line(s) on their own layer — not cut.'), `log line: ${line}`);
        await page.keyboard.press('Control+z');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, nBend, { timeout: 4000 });

        // »Keep layers: BEND« with the bend rule on, the circle cut on purpose, then Save the DXF.
        await openStudioViaRibbon();
        await waitAllProcessed(1);
        const keep = page.locator('[data-testid="laser-keep-layers"]');
        await keep.click();
        await keep.fill('BEND');
        await page.keyboard.press('Enter');
        await page.locator('[data-testid="laser-bend-choice"][role="alert"]').waitFor({ timeout: 5000 });
        await page.locator('[data-testid="laser-bend-choice-cut"]').click();
        await page.waitForFunction(() => document.querySelector('[data-testid="laser-bend-choice-cut"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 5000 });
        await waitAllProcessed(1);
        assert(await kept() === 4, `the circle is cut by choice: kept ${await kept()}`);
        const { text } = await saveDxf('synthetic_bends_laser.dxf', [
          outline(200, 100), circle(30, 50, 5), circle(105, 50, 4), circle(170, 50, 8),
          laserLine('BEND', 70, 0, 70, 100), laserLine('BEND', 140, 0, 140, 100),
        ]);
        const ents = text.split(/\r?\nENTITIES\r?\n/)[1].split(/\r?\n\s*0\r?\nENDSEC/)[0];
        const records = [...ents.matchAll(/(?:^|\r?\n)\s*0\r?\n(\w+)\r?\n\s*8\r?\n([^\r\n]+)\r?\n\s*62\r?\n-?\d+\r?\n\s*10\r?\n([^\r\n]+)/g)].map((m) => ({ type: m[1], layer: m[2], x: Number(m[3]) }));
        const bendLines = records.filter((r) => r.layer === 'BEND');
        assert(bendLines.length === 2 && bendLines.every((r) => r.type === 'LINE' && (r.x === 70 || r.x === 140)), `BEND layer in the file: ${JSON.stringify(bendLines)}`);
        assert(!records.some((r) => r.layer === 'CUT' && r.type === 'LINE'), `no bend line on CUT: ${JSON.stringify(records)}`);
        assert(records.some((r) => r.layer === 'CUT' && r.type === 'CIRCLE' && r.x === 170), 'the circle the user chose to cut is on CUT');
        assert(new Set(records.map((r) => r.layer)).size === 2, `exactly CUT and BEND: ${[...new Set(records.map((r) => r.layer))]}`);
        await capture('bend-saved');
        await page.keyboard.press('Escape');
        if (await page.locator('[data-testid="bfs-confirm-close"]').isVisible().catch(() => false)) await page.locator('[data-testid="bfs-confirm-discard"]').click();
        await studio.waitFor({ state: 'detached', timeout: 3000 });
        return 'Bend lines off: 3 cut + 2 bend lines in After/count, circle asked first, Apply kept 3 on BEND (one Undo); Keep layers BEND + »Cut them«: DXF with 2 LINEs on BEND, circle on CUT';
      });

      // 3d — laser-keep-felt-01 (finde-ux-20261224-2012 K3): kept bend lines stay dashed on their layer and their notes
      //      go with them; »Keep layers« applies while typing, once per pause; a Save clicked right after typing is
      //      not lost; the open drawing's file is named after the drawing.
      const nPart = await loadDrawing('bukkedel.dxf', makeBendPartDxf());
      await recordStep('DXF Laser Cleanup', 'Studio > Remove: Bend lines off > Notes for bending', 'Kept bend lines stay DASHED on their layer with their notes (file and Apply); Remove notes says how many', async () => {
        await ctx.submitCli(page, 'ZE');
        await waitRaf(page);
        await openStudioViaRibbon();
        await waitAllProcessed(1);
        const row = rows.first();
        const kept = async () => Number(await cell(row, 'kept').innerText());
        assert(await kept() === 6, `standard: outline + 5 holes cut: ${await kept()}`);
        // Keep the bend lines (mouse): their notes come along by default, on their bend layer.
        await page.locator('[data-testid="laser-rule-bend"]').click();
        await waitAllProcessed(1);
        const notesBox = page.locator('[data-testid="laser-bend-notes"]');
        await notesBox.waitFor({ timeout: 5000 });
        assert(await page.locator('[data-testid="laser-bend-notes-keep"]').getAttribute('aria-pressed') === 'true', 'notes kept by default');
        const details = async () => page.locator('[data-testid="laser-bend-notes-count"]').innerText();
        assert((await details()).includes('2 bend notes kept on the bend layer (BEND, Buk) — not cut.'), `details: ${await details()}`);
        assert((await page.locator('[data-testid="laser-bend-count"]').innerText()).includes('2 bend lines'), 'two bend lines kept');
        await capture('bend-notes-kept');
        const k = await saveDxf('bukkedel_laser.dxf', bendPartGeometry(true));
        assert(k.name === 'bukkedel_laser.dxf', `file named after the drawing: ${k.name}`);
        assert(k.layers.get('BEND') === 'DASHED' && k.layers.get('Buk') === 'DASHED' && k.layers.get('CUT') === 'CONTINUOUS', `layer linetypes: ${JSON.stringify([...k.layers])}`);
        const on = (layer, type) => k.ents.filter((e) => e.layer === layer && (!type || e.type === type));
        assert(on('BEND', 'LINE').length === 1 && on('Buk', 'LINE').length === 1, `one bend line per bend layer: ${JSON.stringify(k.ents)}`);
        assert(on('BEND', 'TEXT').map((e) => e.text).join() === 'BEND UP 90 R2' && on('Buk', 'TEXT').map((e) => e.text).join() === 'Buk 90 grader op', `notes on their bend layer: ${JSON.stringify(k.ents)}`);
        assert(on('CUT').length === 6 && on('CUT', 'TEXT').length === 0, `cut layer: 6 objects, no text: ${JSON.stringify(on('CUT'))}`);
        // »Remove notes«: the count of removed notes is said, and the file has no text.
        await page.locator('[data-testid="laser-bend-notes-remove"]').click();
        await page.waitForFunction(() => document.querySelector('[data-testid="laser-bend-notes-remove"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 5000 });
        await waitAllProcessed(1);
        assert((await details()).includes('2 bend notes removed — they are not in the file.'), `details: ${await details()}`);
        const r = await saveDxf('bukkedel_laser.dxf', bendPartGeometry(false));
        assert(!r.ents.some((e) => e.type === 'TEXT') && r.layers.get('BEND') === 'DASHED', `no notes, bend layer still dashed: ${JSON.stringify(r.ents)}`);
        await page.locator('[data-testid="laser-bend-notes-keep"]').click();
        await waitAllProcessed(1);
        await page.keyboard.press('Escape');
        if (await page.locator('[data-testid="bfs-confirm-close"]').isVisible().catch(() => false)) await page.locator('[data-testid="bfs-confirm-discard"]').click();
        await studio.waitFor({ state: 'detached', timeout: 3000 });
        // Apply on the drawing: the bend layers stay dashed and the notes move onto them.
        await openStudioViaRibbon();
        await waitAllProcessed(1);
        await page.locator('[data-testid="laser-rule-bend"]').click();
        await waitAllProcessed(1);
        await page.locator('[data-testid="bfs-apply-drawing"]').click();
        await studio.waitFor({ state: 'detached', timeout: 4000 });
        await waitRaf(page);
        const doc = await ctx.getActiveDoc(page);
        const layer = (n) => doc.layers.find((l) => l.name === n);
        assert(layer('BEND')?.linetype === 'DASHED' && layer('Buk')?.linetype === 'DASHED', `bend layers dashed after Apply: ${JSON.stringify(doc.layers.map((l) => [l.name, l.linetype]))}`);
        const texts = (n) => doc.entities.filter((e) => e.layer === n && e.type === 'text').map((e) => e.text).join();
        assert(texts('BEND') === 'BEND UP 90 R2' && texts('Buk') === 'Buk 90 grader op', `notes moved with the lines: ${texts('BEND')} / ${texts('Buk')}`);
        await page.keyboard.press('Control+z');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, nPart, { timeout: 4000 });
        return 'Bend lines off: BEND/Buk DASHED with their notes in the DXF, CUT 6 objects without text; Remove notes: »2 bend notes removed«, no TEXT; Apply kept the layers DASHED and moved the notes (one Undo)';
      });

      await recordStep('DXF Laser Cleanup', 'Studio > Keep layers (typed) > Save', 'The field applies while typing, once per pause; a Save clicked right after typing is not lost', async () => {
        await openStudioViaRibbon();
        await waitAllProcessed(1);
        const row = rows.first();
        assert(await page.locator('[data-testid="laser-bend-count"]').count() === 0, 'standard profile: bend lines removed');
        await row.evaluate((el) => {
          window.__laserRuns = 0;
          new MutationObserver(() => { if (el.getAttribute('data-status') === 'queued') window.__laserRuns += 1; }).observe(el, { attributes: true, attributeFilter: ['data-status'] });
        });
        const keep = page.locator('[data-testid="laser-keep-layers"]');
        await keep.click();
        await page.keyboard.type('BEND', { delay: 60 });
        await page.locator('[data-testid="laser-bend-count"]').waitFor({ timeout: 5000 });
        await waitAllProcessed(1);
        assert(await keep.evaluate((el) => el === document.activeElement), 'still typing in the field: no Enter, no Tab');
        assert((await page.locator('[data-testid="laser-bend-count"]').innerText()).includes('1 bend line, not cut (layer BEND)'), 'Keep layers BEND applied while typing');
        const runs = await page.evaluate(() => window.__laserRuns);
        assert(runs === 1, `cleaned once for 4 keys, not per key: ${runs}`);
        // Type », Buk« and click Save at once with the mouse, where the button is now: the click must not be lost.
        const box = await page.locator('[data-testid="bfs-save"]').boundingBox();
        await page.keyboard.type(', Buk', { delay: 20 });
        const f = await saveDxf('bukkedel_laser.dxf', bendPartGeometry(true), () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2));
        assert(f.layers.get('Buk') === 'DASHED' && f.ents.some((e) => e.layer === 'Buk' && e.type === 'LINE'), `the save has the typed »Buk«: ${JSON.stringify([...f.layers])}`);
        await capture('keep-typed-saved');
        await page.keyboard.press('Escape');
        if (await page.locator('[data-testid="bfs-confirm-close"]').isVisible().catch(() => false)) await page.locator('[data-testid="bfs-confirm-discard"]').click();
        await studio.waitFor({ state: 'detached', timeout: 3000 });
        return `Keep layers »BEND« typed without Enter: applied after the pause, ${runs} run for 4 keys; Save clicked while typing », Buk« saved the file with Buk`;
      });

      await recordStep('DXF Laser Cleanup', 'File › New > Laser Clean > Save', 'The open drawing\'s file is named after the drawing', async () => {
        // An unnamed drawing: the saved file is named after it, never »Current drawing — …«.
        await ctx.startBlankViaRibbon(page);
        await ctx.submitCli(page, 'CIRCLE');
        await ctx.submitCli(page, '50,50');
        await ctx.submitCli(page, '20');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 1, null, { timeout: 5000 });
        const docName = (await ctx.getActiveDoc(page)).name;
        await openStudioViaRibbon();
        await waitAllProcessed(1);
        const u = await saveDxf(`${docName}_laser.dxf`, [circle(50, 50, 20)]);
        assert(u.name === `${docName}_laser.dxf` && !/Current drawing|—/.test(u.name), `unnamed drawing file: ${u.name}`);
        check.deepEqual(u.ents.map((e) => [e.layer, e.type, e.x, e.y, e.radius]), [['CUT', 'CIRCLE', 50, 50, 20]]);
        await page.getByTestId('bfs-include-report').check();
        const reportPath = path.join(tmp, 'with-report.zip');
        const { download: reported, files: reportedFiles } = await clickedDownload(reportPath, 1);
        check.equal(reported.suggestedFilename(), 'laser-clean-1-file.zip');
        checkSingleLaserReport(reportedFiles, u, `Current drawing — ${docName}`);
        await page.keyboard.press('Escape');
        if (await page.locator('[data-testid="bfs-confirm-close"]').isVisible().catch(() => false)) await page.locator('[data-testid="bfs-confirm-discard"]').click();
        await studio.waitFor({ state: 'detached', timeout: 3000 });
        return `Unnamed drawing saved as ${u.name}`;
      });

      // 4 — 100-file batch: list, keyboard browsing, before/after, notes, search/filter/sort, exception, exclude, Save.
      const batch = makeSyntheticBatch(100);
      const batchDir = path.join(tmp, 'batch');
      fs.mkdirSync(batchDir);
      for (const f of batch) fs.writeFileSync(path.join(batchDir, f.name), f.dxf);
      let order;
      const rowFor = (name) => page.locator(`[data-testid="bfs-row"][data-file="${name}"]`);
      const verifyList = async () => {
        const displayed = await rows.evaluateAll((list) => list.map((row) => ({
          name: row.dataset.file,
          label: row.querySelector('.bfs-file-name')?.innerText,
          title: row.querySelector('.bfs-file')?.title,
          status: row.dataset.status,
        })));
        checkRows(order, displayed);
      };
      const verifyPreview = async (index) => {
        checkPreview(order, index, await page.locator('[data-testid="bfs-preview-name"]').innerText());
      };
      const zipPath = path.join(tmp, 'out.zip');
      let downloads = 0;
      page.on('download', () => downloads++);
      await recordStep('DXF Laser Cleanup', 'Studio > + Add Folder…', 'Import and list of 100 drawings', async () => {
        await ctx.startBlankViaRibbon(page);
        await openStudioViaRibbon();
        const input = '[data-testid="bfs-folder-input"]';
        const snapshot = await captureFolder(page.locator(input));
        try {
          await page.setInputFiles(input, batchDir);
          await waitAllProcessed(100);
          order = checkedOrder(batch, batchDir, await snapshot.evaluate((s) => s.read()));
        } finally {
          await snapshot.evaluate((s) => s.release());
          await snapshot.dispose();
        }
        const s = await summary();
        assert(/100 files/.test(s) && /6 to check/.test(s), `summary: ${s}`);
        assert(await page.getByRole('columnheader', { name: /Note/ }).isVisible(), 'free-text column is visible');
        await verifyList();
        // The default list fits its pane at every width: no sideways scroll, and file, status and the
        // row's ✕ stay in view. Category columns that do not fit are hidden behind a visible toggle.
        const fit = await studio.evaluate((root) => {
          const list = root.querySelector('.bfs-table-wrap');
          const left = list.getBoundingClientRect().left;
          const row = list.querySelector('tbody tr');
          const inView = (el) => {
            const r = el?.getBoundingClientRect();
            return !!r && r.width > 0 && r.left >= left - 1 && r.right <= left + list.clientWidth + 1;
          };
          const toggle = root.querySelector('.laser-category-columns');
          return {
            scrollWidth: list.scrollWidth,
            clientWidth: list.clientWidth,
            file: inView(row.querySelector('.bfs-file')),
            status: inView(row.querySelector('.bfs-status')),
            remove: inView(row.querySelector('td:last-child .bfs-remove')),
            categoriesHidden: getComputedStyle(root.querySelector('th[data-col="other"]')).display === 'none',
            toggleVisible: !!toggle && toggle.getBoundingClientRect().width > 0,
          };
        });
        assert(fit.scrollWidth <= fit.clientWidth + 1 && fit.file && fit.status && fit.remove,
          `list fits its pane at ${width} px: ${JSON.stringify(fit)}`);
        assert(!fit.categoriesHidden || fit.toggleVisible, `hidden category columns need the toggle: ${JSON.stringify(fit)}`);
        await capture('batch100-default');
        if (fit.categoriesHidden) {
          const extraColumns = studio.getByRole('checkbox', { name: 'Show category columns' });
          await extraColumns.check();
          assert(await studio.locator('th[data-col="other"]').isVisible(), 'the toggle reveals the category columns');
          await capture('batch100-categories');
          await extraColumns.uncheck();
        }
        if (width === 1280) {
          await studio.getByTestId('laser-batch-layers').locator('summary').click();
          const layout = await studio.evaluate((root) => {
            const list = root.querySelector('.bfs-table-wrap');
            const view = list.getBoundingClientRect();
            const removed = root.querySelector('th[data-col="removed"]').getBoundingClientRect();
            const preview = root.querySelector('.bfs-preview-pane').getBoundingClientRect();
            const fitPart = root.querySelector('[data-testid="laser-fit-part"]').getBoundingClientRect();
            return {
              fullRows: [...list.querySelectorAll('tbody tr')].filter((row) => row.getBoundingClientRect().bottom <= view.bottom).length,
              removedFits: removed.right <= view.left + list.clientWidth + 1,
              fitPartVisible: fitPart.bottom <= preview.bottom,
            };
          });
          assert(layout.fullRows >= 4 && layout.removedFits && layout.fitPartVisible, `compact layout: ${JSON.stringify(layout)}`);
          const extraColumns = studio.getByRole('checkbox', { name: 'Show category columns' });
          await extraColumns.check();
          assert(await studio.getByTestId('bfs-sort-bend').isVisible(), 'compact view can reveal category columns');
          await extraColumns.uncheck();
          await capture('batch100-compact-layers');
          await studio.getByTestId('laser-batch-layers').locator('summary').click();
        }
        return 'Folder import listed all 100 DXFs with file names, Note and six warnings';
      });

      await recordStep('DXF Laser Cleanup', 'Studio > Before/After', 'Review every drawing with keyboard and mouse', async () => {
        // Keyboard browsing (list focus) + Prev/Next buttons.
        await rows.nth(0).locator('td').nth(2).click();
        await page.locator('[data-testid="bfs-list"]').focus();
        for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
        await verifyPreview(3);
        await page.locator('[data-testid="bfs-next"]').click();
        await verifyPreview(4);
        await page.locator('[data-testid="bfs-prev"]').click();
        await verifyPreview(3);
        await page.locator('[data-testid="bfs-list"]').focus();
        await page.keyboard.press('Home');
        for (const [i, name] of order.entries()) {
          await verifyPreview(i);
          const cuts = await page.locator('[data-testid="bfs-after"] svg path[data-cat="keep"]').getAttribute('d');
          checkContours(name, cuts);
          if (i < order.length - 1) await page.keyboard.press('ArrowDown');
        }
        assert(await page.locator('[data-testid="bfs-next"]').isDisabled(), 'Next disabled at final file');
        await page.locator('[data-testid="bfs-unreviewed-note"]').waitFor({ state: 'detached', timeout: 4000 });
        assert(await page.locator('[data-testid="bfs-unreviewed-note"]').count() === 0, 'all 100 rows were reviewed');
        await page.keyboard.press('Home');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        // The colour comparison needs the drawing with a geometric frame.
        await rowFor(geometryFile).locator('td').nth(2).click();
        await verifyPreview(order.indexOf(geometryFile));
        // Before/after: removed categories only in "before"; slider mode works.
        const before = await page.locator('[data-testid="bfs-before"] path[data-cat]').count();
        const afterNoise = await page.locator('[data-testid="bfs-after"] path:not([data-cat="keep"])').count();
        assert(before >= 8 && afterNoise === 0, `before ${before} categories, after noise ${afterNoise}`);
        const beforePixels = await previewPixels(page, 'before');
        const afterPixels = await previewPixels(page, 'after');
        assert(beforePixels.colored > 20 && afterPixels.colored < 5 && afterPixels.ink > 20, 'batch previews visibly distinguish annotations from cuts');
        await capture('batch');
        await page.locator('[data-testid="bfs-view-slider"]').click();
        await page.locator('[data-testid="bfs-slider"]').fill('30');
        const clip = await page.locator('.bfs-layer-after').getAttribute('style');
        assert(/inset\(0(px)? 0(px)? 0(px)? 30%\)/.test(clip ?? ''), `slider clip ${clip}`);
        await capture('slider');
        await page.locator('[data-testid="bfs-view-side"]').click();
        const previewY = await page.locator('[data-testid="bfs-preview"]').evaluate((pane) => pane.scrollTop);
        assert(previewY === 0, 'switching preview modes shows both full previews from the top');
        return 'Browsed all 100 files individually, saw colored marks disappear in After, and checked slider and Prev/Next';
      });

      await recordStep('DXF Laser Cleanup', 'Studio > Note and Exceptions', 'Free-text, filter, sort and change one file', async () => {
        // Free-text note on file 2 (Enter edits the note, typed text stays).
        await rowFor(noteFile).locator('td').nth(2).click();
        await rowFor(noteFile).locator('[data-testid="bfs-note-input"]').fill(noteText);
        await page.locator('[data-testid="bfs-search"]').fill('revision b');
        assert((await rows.count()) === 1 && (await rowFor(noteFile).count()) === 1, 'search by note finds file 2');
        assert(await rows.first().locator('[data-testid="bfs-note-input"]').inputValue() === noteText, 'note remains visible on its row');
        await capture('note');
        await page.locator('[data-testid="bfs-search"]').fill('');
        // Filter "To check": the 6 drawings with an open outline.
        await page.locator('[data-testid="bfs-filter-warnings"]').click();
        assert((await rows.count()) === 6, `To check filter shows ${await rows.count()}`);
        await page.locator('[data-testid="bfs-filter-all"]').click();
        // Sort by Open contours (desc) → an open file first.
        await page.locator('[data-testid="bfs-sort-open"]').click();
        await page.locator('[data-testid="bfs-sort-open"]').click();
        assert(Number(await cell(rows.first(), 'open').innerText()) === 1, 'sort by Open desc');
        await page.locator('[data-testid="bfs-sort-#"]').click();
        await verifyList();
        // Per-file exception on file 3: keep the thread arc for this file only.
        await rowFor(threadFile).locator('td').nth(2).click();
        await page.locator('.bfs-overrides summary').click();
        await page.locator('[data-testid="bfs-override-thread"]').uncheck();
        await page.waitForFunction(
          (name) => document.querySelector(`[data-testid="bfs-row"][data-file="${name}"] td[data-col="thread"]`)?.textContent === '0',
          threadFile,
          { timeout: 5000 },
        );
        assert((await cell(rowFor(excludedFile), 'thread').innerText()) === '1', 'exception must not touch other files');
        const review = page.locator('[data-testid="bfs-mark-reviewed"]');
        await review.click();
        await review.waitFor({ state: 'detached' });
        return 'Free-text survived filtering and one file kept its thread marking';
      });

      await recordStep('DXF Laser Cleanup', 'Studio > Save', 'Exclude one file and save the reviewed DXFs', async () => {
        // Exclude file 4 from saving.
        await rowFor(excludedFile).locator('[data-testid="bfs-include"]').uncheck();
        assert(/Save 99 file/.test(await page.locator('[data-testid="bfs-save"]').innerText()), 'Save button counts 99');
        // Save → ZIP download.
        assert(downloads === 0 && !fs.existsSync(zipPath), 'nothing was downloaded before Save');
        assert(await page.locator('[data-testid="bfs-save-target"]').count() === 0, 'laser output uses the browser download and cannot write into the source folder');
        assert(await page.locator('[data-testid="bfs-apply-drawing"]').isVisible() && await page.locator('[data-testid="bfs-apply-drawing"]').isEnabled(), 'batch files keep Apply to Drawing enabled (unified with Illustrator -> Laser and Engrave Name)');
        await clickedDownload(zipPath, 99);
        assert(downloads === 1, 'one batch ZIP download');
        await page.locator('[data-testid="bfs-banner"]').filter({ hasText: 'Extract to a folder separate from the source files' }).waitFor({ timeout: 5000 });
        await capture('saved');
        return 'Save downloaded 99 selected DXFs and reports in a ZIP';
      });

      await recordStep('DXF Laser Cleanup', 'Saved ZIP on disk', 'Visible, correct outcome (file content)', async () => {
        const files = readStoredZip(fs.readFileSync(zipPath));
        const dxfs = [...files.keys()].filter((n) => n.endsWith('.dxf'));
        assert(dxfs.length === 99, `99 cleaned DXFs expected, got ${dxfs.length}`);
        assert(dxfs.every((n) => /^plate_\d{3}_[a-z]+_laser\.dxf$/.test(n)), 'names = original + _laser');
        checkBatchExport(batch, batchDir, files);
        return `99 DXF R12 files on one CUT layer, exact geometry, excluded file absent, CSV/JSON report with note + exception`;
      });

      // 5 — Actionable errors: unreadable file and a file whose rules remove everything.
      await recordStep('DXF Laser Cleanup', 'Studio > + Add Files… (bad input)', 'Actionable errors + Esc confirm', async () => {
        const bad = path.join(tmp, 'broken.dxf');
        fs.writeFileSync(bad, 'this is not a dxf');
        const allDim = path.join(tmp, 'only_dims.dxf');
        fs.writeFileSync(allDim, buildDxf({ layers: [{ name: 'DIM', color: 3 }], entities: [{ t: 'LINE', layer: 'DIM', a: [0, 0], b: [10, 0] }] }));
        await page.setInputFiles('[data-testid="bfs-file-input"]', [bad, allDim]);
        await waitAllProcessed(102);
        await page.locator('[data-testid="bfs-filter-errors"]').click();
        assert((await rows.count()) === 1, 'broken file listed as error');
        await rows.first().locator('td').nth(2).click();
        await page.locator('[data-testid="bfs-preview-error"]').waitFor({ timeout: 3000 });
        assert(await page.locator('.bfs-preview-pane button', { hasText: 'Remove from list' }).isVisible(), 'error offers a 1-click remedy');
        await page.locator('[data-testid="bfs-filter-all"]').click();
        await page.locator('[data-testid="bfs-search"]').fill('only_dims');
        await rows.first().locator('td').nth(2).click();
        const warn = await page.locator('[data-testid="bfs-warnings"]').innerText();
        assert(/No cut geometry left.*Exceptions.*Keep layers/s.test(warn), `actionable warning: ${warn}`);
        // Remedy in one click: switch the dimension rule off for this file only → the line becomes cut geometry.
        await page.locator('.bfs-overrides summary').click();
        await page.locator('[data-testid="bfs-override-dimension"]').uncheck();
        await page.waitForFunction(() => document.querySelector('[data-testid="bfs-row"] td[data-col="kept"]')?.textContent === '1', null, { timeout: 5000 });
        await page.locator('[data-testid="bfs-search"]').fill('');
        // Esc with unsaved additions asks first; "Keep working" keeps the studio, Discard closes it cleanly.
        await page.locator('[data-testid="bfs-list"]').focus();
        await page.keyboard.press('Escape');
        await page.locator('[data-testid="bfs-confirm-close"]').waitFor({ timeout: 3000 });
        await page.locator('[data-testid="bfs-confirm-close"] button', { hasText: 'Keep working' }).click();
        assert(await studio.isVisible(), 'Keep working leaves the studio open');
        // A second Esc on the question never discards — it means "keep working".
        await page.keyboard.press('Escape');
        await page.locator('[data-testid="bfs-confirm-close"]').waitFor({ timeout: 3000 });
        await page.keyboard.press('Escape');
        await page.locator('[data-testid="bfs-confirm-close"]').waitFor({ state: 'detached', timeout: 3000 });
        assert(await studio.isVisible(), 'Esc on the unsaved-work question keeps the studio (no silent discard)');
        await page.keyboard.press('Escape');
        await page.locator('[data-testid="bfs-confirm-discard"]').click();
        await studio.waitFor({ state: 'detached', timeout: 3000 });
        assert((await page.locator('.modal-card').count()) === 0, 'no orphan modal');
        return 'unreadable file → error + Remove/Retry; all-removed file → warning naming Exceptions/Keep layers, 1-click exception fixes it; Esc confirm';
      });

      await recordStep('DXF Laser Cleanup', 'Studio > Exceptions > Correct source units to mm', 'Explicit correction for one file and for the open drawing', async () => {
        const mislabeled = makeSheetMetalDrawing({ frame: 'none' }).dxf.replace('$INSUNITS\n70\n4\n', '$INSUNITS\n70\n10\n');
        const source = path.join(tmp, 'incorrect_units.dxf');
        fs.writeFileSync(source, mislabeled);
        await openStudioViaRibbon();
        await page.setInputFiles('[data-testid="bfs-file-input"]', source);
        await page.locator('[data-testid="bfs-preview-error"]').filter({ hasText: /yards.*Correct source units to mm/ }).waitFor();
        const save = page.locator('[data-testid="bfs-save"]');
        assert(await save.isDisabled(), 'unsupported units block output before the user corrects the declaration');
        await page.locator('.bfs-overrides').getByText('Exceptions for this file').click();
        const correction = page.locator('[data-testid="bfs-override-correct-source-units-mm"]');
        await correction.check();
        await page.locator('[data-testid="bfs-warnings"]').filter({ hasText: 'Unit declaration corrected to millimetres' }).waitFor();
        const { text: dxf } = await saveDxf('incorrect_units_laser.dxf', bracketGeometry(makeSheetMetalDrawing({ frame: 'none' }).expect));
        assert(/\$INSUNITS\r?\n\s*70\r?\n4\r?\n/.test(dxf) && /\r?\n 40\r?\n3\.4\r?\n/.test(dxf), 'corrected DXF declares mm and retains the original drill size');
        assert(fs.readFileSync(source, 'utf8') === mislabeled, 'source declaration remains as provided');
        await page.keyboard.press('Escape');
        await studio.waitFor({ state: 'detached' });

        await loadDrawing('open_incorrect_units.dxf', mislabeled);
        assert((await ctx.getActiveDoc(page)).settings.unsupportedSourceUnitsCode === 10, 'open drawing retains the original declaration');
        await openStudioViaRibbon();
        await page.locator('[data-testid="bfs-preview-error"]').filter({ hasText: 'yards' }).waitFor();
        await page.locator('.bfs-overrides').getByText('Exceptions for this file').click();
        await correction.check();
        await page.locator('[data-testid="bfs-warnings"]').filter({ hasText: 'Unit declaration corrected to millimetres' }).waitFor();
        await capture('corrected-units');
        await page.locator('[data-testid="bfs-apply-drawing"]').click();
        await studio.waitFor({ state: 'detached' });
        const corrected = await ctx.getActiveDoc(page);
        assert(corrected.settings.units === 'mm' && corrected.settings.unsupportedSourceUnitsCode === undefined, 'Apply stores the explicit unit correction');
        await page.keyboard.press('Control+z');
        await page.waitForFunction(
          () => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.settings.unsupportedSourceUnitsCode === 10,
          null,
          { timeout: 5000 },
        );
        await page.keyboard.press('Control+y');
        await page.waitForFunction(
          () => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.settings.unsupportedSourceUnitsCode === undefined,
          null,
          { timeout: 5000 },
        );
        return 'Unsupported units blocked Save and Apply until explicit correction; coordinates unchanged and Undo/Redo restore both declarations';
      });

      await recordStep('DXF Laser Cleanup', 'Studio > Batch layers', 'Inspect and remove source layers across files', async () => {
        await ctx.startBlankViaRibbon(page);
        await openStudioViaRibbon();
        const sources = ['SHOP_A', 'SHOP_B', 'shop_a'].map((layer, i) => {
          const dxf = buildDxf({
            layers: [{ name: 'CUT' }, { name: layer }, { name: 'UNUSED' }],
            entities: [
              { t: 'CIRCLE', layer: 'CUT', c: [10, 10], r: 4 },
              { t: 'CIRCLE', layer, c: [35, 35], r: 2 },
            ],
          });
          const file = path.join(tmp, `supplier_${i}.dxf`);
          fs.writeFileSync(file, dxf);
          return { file, dxf };
        });
        await page.setInputFiles('[data-testid="bfs-file-input"]', sources.map(({ file }) => file));
        await waitAllProcessed(3);
        const panel = studio.getByTestId('laser-batch-layers');
        await panel.locator('summary').click();
        assert(await panel.getByRole('button', { name: 'SHOP_B 1 file' }).isVisible(), 'other supplier layer is listed');
        assert(await panel.getByText('UNUSED', { exact: true }).count() === 0, 'unused layer is omitted');
        await panel.getByRole('button', { name: /^SHOP_A 2 files$/i }).click();
        const matching = studio.locator('[data-testid="bfs-row"][data-highlighted="true"]');
        assert((await matching.count()) === 2, 'same layer name highlights both matching files; other supplier is untouched');
        assert((await rows.count()) === 3, 'all files remain visible');
        await matching.last().locator('td').nth(2).click();
        const geometry = studio.getByTestId('bfs-before').getByTestId('laser-layer-geometry');
        assert(await geometry.isVisible() && (await geometry.getAttribute('d'))?.includes('37'), 'selected source layer geometry is visibly highlighted');
        assert(await cell(matching.last(), 'kept').innerText() === '2', 'inspection alone preserves the export');
        await capture('batch-layer-highlight');
        const remove = panel.getByRole('checkbox', { name: /^Remove layer SHOP_A from the batch$/i });
        const waitForCutCount = (expected) => page.waitForFunction((count) => {
          const row = document.querySelector('[data-testid="bfs-row"][data-file="supplier_2.dxf"]');
          return row && ['ready', 'warning'].includes(row.dataset.status) &&
            row.querySelector('td[data-col="kept"]')?.textContent === count;
        }, expected);
        await remove.check();
        await waitForCutCount('1');
        await waitAllProcessed(3);
        await remove.uncheck();
        await waitForCutCount('2');
        await waitAllProcessed(3);
        await remove.check();
        await waitForCutCount('1');
        await waitAllProcessed(3);
        const blockedUnits = path.join(tmp, 'supplier_unsupported_units.dxf');
        fs.writeFileSync(blockedUnits, buildDxf({
          units: 10,
          layers: [{ name: 'UNITS_MARK' }, { name: 'SHOP_A' }],
          entities: [{ t: 'CIRCLE', layer: 'UNITS_MARK', c: [10, 10], r: 4 }, { t: 'CIRCLE', layer: 'SHOP_A', c: [25, 25], r: 3 }],
        }));
        await page.setInputFiles('[data-testid="bfs-file-input"]', blockedUnits);
        await waitAllProcessed(4);
        const blocked = rows.filter({ hasText: 'supplier_unsupported_units.dxf' });
        await panel.getByRole('button', { name: 'UNITS_MARK 1 file' }).click();
        assert(await blocked.getAttribute('data-highlighted') === 'true', 'readable source layers remain discoverable for blocked units');
        assert(await cell(blocked, 'kept').innerText() === '' && await cell(blocked, 'removed').innerText() === '' &&
          await cell(blocked, 'thumb').locator('svg').count() === 0, 'unit error does not show cleaned metrics or thumbnail');
        const layerZip = path.join(tmp, 'layers.zip');
        const { files } = await clickedDownload(layerZip, 3, supplierRows);
        assert(dxfEntityTypes(files.get('supplier_0_laser.dxf').toString('utf8')).CIRCLE === 1, 'supplier 0 removed the selected layer');
        assert(dxfEntityTypes(files.get('supplier_1_laser.dxf').toString('utf8')).CIRCLE === 2, 'supplier 1 retained its different layer');
        assert(dxfEntityTypes(files.get('supplier_2_laser.dxf').toString('utf8')).CIRCLE === 1, 'supplier 2 matched the same layer case-insensitively');
        const report = JSON.parse(files.get('laser-clean-report.json').toString('utf8'));
        assert(report.removedLayerKeys.join() === 'shop_a', 'report records exact batch removal');
        const failedRow = report.items.find((item) => item.file === 'supplier_unsupported_units.dxf');
        assert(failedRow?.status === 'error' && !Object.hasOwn(failedRow, 'cutObjects') && !Object.hasOwn(failedRow, 'batchLayersRemoved'),
          'report lists unit error without claiming an analysis or layer removal');
        assert(!files.has('supplier_unsupported_units_laser.dxf'), 'unit error stays out of ZIP');
        assert(sources.every(({ file, dxf }) => fs.readFileSync(file, 'utf8') === dxf), 'source bytes unchanged');
        await capture('batch-layer-saved');
        return 'Cross-file layer list, row and geometry highlight, reversible toggle and exported content verified';
      });

      // R2-B1: the close warning counts only files that are not saved, and is not shown when all are saved.
      await recordStep('DXF Laser Cleanup', 'Studio > Save some files > Close', 'Close warning counts only unsaved files', async () => {
        const closeButton = studio.locator('button.btn-secondary', { hasText: /^Close$/ });
        const question = page.locator('[data-testid="bfs-confirm-close"]');
        const keepWorking = question.getByRole('button', { name: 'Keep working' });
        const savedMarks = studio.locator('[data-testid="bfs-row"] .bfs-saved');
        const askedText = async () => {
          await closeButton.click();
          await question.waitFor({ timeout: 3000 });
          const text = (await question.innerText()).replace(/\s+/g, ' ');
          await keepWorking.click();
          await question.waitFor({ state: 'detached', timeout: 3000 });
          return text;
        };
        const addCleaned = async (names) => {
          const before = await rows.count();
          const files = names.map((name, i) => {
            const file = path.join(tmp, name);
            fs.writeFileSync(file, buildDxf({ layers: [{ name: 'CUT' }], entities: [{ t: 'CIRCLE', layer: 'CUT', c: [10 + i, 10], r: 4 }] }));
            return file;
          });
          await page.setInputFiles('[data-testid="bfs-file-input"]', files);
          await waitAllProcessed(before + names.length);
        };
        assert(await savedMarks.count() === 3, 'three files are marked saved after the layer ZIP');
        // Two new files next to three saved ones: only the two are counted.
        await addCleaned(['late_a.dxf', 'late_b.dxf']);
        const two = await askedText();
        assert(/^2 cleaned files are not saved yet\. Close anyway\?/.test(two), `two unsaved files counted, got: ${two}`);
        // Leave one new file out of the save: one unsaved file, singular.
        await rowFor('late_b.dxf').locator('[data-testid="bfs-include"]').uncheck();
        const one = await askedText();
        assert(/^1 cleaned file is not saved yet\. Close anyway\?/.test(one), `one unsaved file counted, got: ${one}`);
        // Unticking the last unsaved file while the question is open removes the question (no "0 files" text).
        await closeButton.click();
        await question.waitFor({ timeout: 3000 });
        await rowFor('late_a.dxf').locator('[data-testid="bfs-include"]').uncheck();
        await question.waitFor({ state: 'detached', timeout: 3000 });
        assert(await studio.isVisible(), 'unticking leaves the studio open');
        await rowFor('late_a.dxf').locator('[data-testid="bfs-include"]').check();
        const again = await askedText();
        assert(/^1 cleaned file is not saved yet\. Close anyway\?/.test(again), `question asks again after re-ticking, got: ${again}`);
        // Save all → every saveable file is saved; leaving a saved file out afterwards changes nothing unsaved.
        await clickedDownload(path.join(tmp, 'close-warning.zip'), 4, { ...supplierRows, 'late_a.dxf': {}, 'late_b.dxf': {} });
        assert(await savedMarks.count() === 4, 'four files are marked saved after Save all');
        await rowFor('late_a.dxf').locator('[data-testid="bfs-include"]').uncheck();
        await closeButton.click();
        await studio.waitFor({ state: 'detached', timeout: 3000 });
        assert(await question.count() === 0, 'no warning when every file is saved');
        // Single file: warned before Save, not after.
        await openStudioViaRibbon();
        await addCleaned(['single.dxf']);
        const single = await askedText();
        assert(/^1 cleaned file is not saved yet\. Close anyway\?/.test(single), `single unsaved file counted, got: ${single}`);
        const saved = await saveDxf('single_laser.dxf', [circle(10, 10, 4)]);
        check.deepEqual(saved.ents.map((e) => [e.layer, e.type, e.x, e.y, e.radius]), [['CUT', 'CIRCLE', 10, 10, 4]]);
        await closeButton.click();
        await studio.waitFor({ state: 'detached', timeout: 3000 });
        return 'Warning counted 2, then 1 unsaved file next to saved ones; no warning after Save all or after saving a single file';
      });

      // K1 & K2 (finde-fejl-20261225-0905): engraving layers stay separate from CUT in R12, R2000, batch ZIP
      // and Apply to Drawing; Keep layers protects texts on those layers; near-duplicate lines (0.00002 mm) and
      // circles (0.0006 mm) across a rounding boundary are caught with no false sub-micron join note.
      await recordStep('DXF Laser Cleanup', 'Batch ZIP (R12 + R2000) + Keep layers + Apply with ENGRAVE/GRAVERING & near-duplicates',
        'Engraving stays on own layers; Keep layers protects texts; near-duplicates caught without false join note; plain part stays CUT-only', async () => {
          const engraveDxf = buildDxf({
            layers: [{ name: 'CUT', color: 7 }, { name: 'ENGRAVE', color: 3 }, { name: 'GRAVERING', color: 5 }],
            entities: [
              { t: 'LWPOLYLINE', layer: 'CUT', closed: true, pts: [[0, 0], [100, 0], [100, 60], [0, 60]] },
              { t: 'LWPOLYLINE', layer: 'ENGRAVE', closed: true, pts: [[10, 10], [30, 10], [30, 25], [10, 25]] },
              { t: 'TEXT', layer: 'ENGRAVE', p: [12, 15], h: 3, text: 'PART-A' },
              { t: 'LINE', layer: 'GRAVERING', a: [40, 10], b: [80, 10] },
              { t: 'MTEXT', layer: 'GRAVERING', p: [40, 30], h: 3, text: 'REV 2' },
            ],
          });
          const nearDupDxf = buildDxf({
            layers: [{ name: 'CUT', color: 7 }],
            entities: [
              { t: 'LWPOLYLINE', layer: 'CUT', closed: true, pts: [[0, 0], [100, 0], [100, 60], [0, 60]] },
              { t: 'LINE', layer: 'CUT', a: [10, 40.00049], b: [90, 40.00049] },
              { t: 'LINE', layer: 'CUT', a: [10, 40.00051], b: [90, 40.00051] },
              { t: 'CIRCLE', layer: 'CUT', c: [50, 20], r: 8 },
              { t: 'CIRCLE', layer: 'CUT', c: [50.0006, 20], r: 8 },
            ],
          });
          const plainDxf = buildDxf({
            layers: [{ name: 'CUT', color: 7 }],
            entities: [
              { t: 'LWPOLYLINE', layer: 'CUT', closed: true, pts: [[0, 0], [80, 0], [80, 50], [0, 50]] },
              { t: 'CIRCLE', layer: 'CUT', c: [40, 25], r: 6 },
            ],
          });
          const fEngrave = path.join(tmp, 'k2_engrave.dxf');
          const fNearDup = path.join(tmp, 'k1_neardup.dxf');
          const fPlain = path.join(tmp, 'k2_plain.dxf');
          fs.writeFileSync(fEngrave, engraveDxf);
          fs.writeFileSync(fNearDup, nearDupDxf);
          fs.writeFileSync(fPlain, plainDxf);

          const entityLayers = (dxfText) => {
            const ents = dxfText.split(/\r?\nENTITIES\r?\n/)[1]?.split(/\r?\n\s*0\r?\nENDSEC/)[0] ?? '';
            return [...new Set([...ents.matchAll(/\r?\n\s*8\r?\n([^\r\n]+)/g)].map((m) => m[1].trim()))].sort();
          };

          await openStudioViaRibbon();
          await page.setInputFiles('[data-testid="bfs-file-input"]', [fEngrave, fNearDup, fPlain]);
          await waitAllProcessed(3);

          // 1. Default profile: engrave_part keeps ENGRAVE & GRAVERING geometry on own layers; their two texts are engraved
          //    with them by default (laser-lagnavne-01), and the layer overview says so.
          await rowFor('k2_engrave.dxf').click();
          const detailsEng = await studio.getByTestId('laser-details').innerText();
          assert(/ENGRAVE/.test(detailsEng) && /GRAVERING/.test(detailsEng), `Details must show engraving layers, got: ${detailsEng}`);
          assert(/4 engraving objects, not cut/i.test(detailsEng) && !/texts & attributes/i.test(detailsEng), `Texts on engraving layers are engraved, got: ${detailsEng}`);
          const engravedText = await studio.getByTestId('laser-plan-engrave-text').innerText();
          assert(engravedText.includes('2 texts on engraving layers are engraved.'), `The overview names the engraved texts, got: ${engravedText}`);
          assert(await studio.getByTestId('laser-legend-engrave-kept').isVisible(), 'Engraving legend item must be visible');

          // 2. Near-duplicate file: 2 duplicates removed, no false sub-micron join note.
          await rowFor('k1_neardup.dxf').click();
          const detailsDup = await studio.getByTestId('laser-details').innerText();
          assert(/duplicates 2/i.test(detailsDup), `Both near-duplicate pairs must be removed, got: ${detailsDup}`);
          assert(!/sub-micron mismatch/i.test(detailsDup), `No false sub-micron join note allowed, got: ${detailsDup}`);

          // 3. Save multi-file ZIP (R12) and verify all 3 cleaned DXFs inside.
          const zipR12 = path.join(tmp, 'k12-r12.zip');
          const { files: filesR12 } = await clickedDownload(zipR12, 3, engravingRows);
          const engR12Text = filesR12.get('k2_engrave_laser.dxf').toString('utf8');
          const dupR12Text = filesR12.get('k1_neardup_laser.dxf').toString('utf8');
          const plainR12Text = filesR12.get('k2_plain_laser.dxf').toString('utf8');
          assert(JSON.stringify(entityLayers(engR12Text)) === JSON.stringify(['CUT', 'ENGRAVE', 'GRAVERING']),
            `R12 ZIP engrave DXF must preserve ENGRAVE & GRAVERING layers, got ${JSON.stringify(entityLayers(engR12Text))}`);
          const dupR12Types = dxfEntityTypes(dupR12Text);
          assert((dupR12Types.LINE ?? 0) === 1 && (dupR12Types.CIRCLE ?? 0) === 1,
            `R12 near-dup DXF must have 1 LINE and 1 CIRCLE, got ${JSON.stringify(dupR12Types)}`);
          assert(JSON.stringify(entityLayers(plainR12Text)) === JSON.stringify(['CUT']),
            `Plain part without engraving must stay CUT-only, got ${JSON.stringify(entityLayers(plainR12Text))}`);

          // 4. Keep layers = "ENGRAVE, GRAVERING" + R2000: protects TEXT/MTEXT on those layers and writes them on own layers.
          const keepInput = studio.getByTestId('laser-keep-layers');
          await keepInput.fill('ENGRAVE, GRAVERING');
          await studio.getByTestId('laser-format').selectOption('R2000');
          await waitAllProcessed(3);
          await rowFor('k2_engrave.dxf').click();
          const detailsKeep = await studio.getByTestId('laser-details').innerText();
          assert(/4 engraving objects/i.test(detailsKeep) && /nothing removed/i.test(detailsKeep),
            `Keep layers must keep all 4 engraving objects incl. texts, got: ${detailsKeep}`);
          const zipR2000 = path.join(tmp, 'k12-r2000.zip');
          const { files: filesR2000 } = await clickedDownload(zipR2000, 3, engravingRows, 'R2000');
          const engR2000Text = filesR2000.get('k2_engrave_laser.dxf').toString('utf8');
          assert(JSON.stringify(entityLayers(engR2000Text)) === JSON.stringify(['CUT', 'ENGRAVE', 'GRAVERING']),
            `R2000 ZIP engrave DXF must keep ENGRAVE & GRAVERING layers, got ${JSON.stringify(entityLayers(engR2000Text))}`);
          assert(/PART-A/.test(engR2000Text) && /REV 2/.test(engR2000Text), 'R2000 ZIP engrave DXF must include kept TEXT and MTEXT');

          // 5. Turn off Duplicates rule: near-duplicate file warns about overlaps and STILL shows no false sub-micron join note.
          await keepInput.fill('');
          await studio.getByTestId('laser-format').selectOption('R12');
          await studio.getByTestId('laser-rule-duplicates').uncheck();
          await waitAllProcessed(3);
          await rowFor('k1_neardup.dxf').click();
          const warnOv = await page.locator('[data-testid="bfs-warnings"]').innerText();
          const detailsOv = await studio.getByTestId('laser-details').innerText();
          assert(/overlapping line/i.test(warnOv), `Near-duplicates with Duplicates off must warn about overlaps, got: ${warnOv}`);
          assert(!/sub-micron mismatch/i.test(detailsOv + warnOv), `No false sub-micron join note with Duplicates off, got: ${detailsOv}`);
          // Restore defaults before closing.
          await studio.getByTestId('laser-rule-duplicates').check();
          await waitAllProcessed(3);
          const closeBtn = studio.locator('button.btn-secondary', { hasText: /^Close$/ });
          await closeBtn.click();
          const confirmClose = page.locator('[data-testid="bfs-confirm-close"]');
          if (await confirmClose.isVisible().catch(() => false)) {
            await confirmClose.getByRole('button', { name: /Discard & Close/i }).click();
          }
          await studio.waitFor({ state: 'detached', timeout: 3000 });

          // 6. Open engrave DXF directly in Desk2D and Apply to Drawing: must match saved DXF layers & objects.
          await page.locator('[data-testid="file-open-input"]').setInputFiles(fEngrave);
          await page.waitForFunction(
            () => document.querySelector('.doc-tab.active')?.textContent?.includes('k2_engrave.dxf'),
            null,
            { timeout: 10000 },
          );
          await openStudioViaRibbon();
          await waitAllProcessed(1);
          // By default the two texts are engraved with their layers, so the drawing is already what the file holds.
          const applyBtn = page.locator('[data-testid="bfs-apply-drawing"]');
          assert(await applyBtn.isDisabled() && /nothing to change/.test((await applyBtn.getAttribute('title')) ?? ''), 'Apply has nothing to change while the engraved texts are kept');
          // »Remove text«: the Texts rule takes them, and Apply gives the same layers as the saved file.
          await studio.getByTestId('laser-engrave-text-remove').click();
          await page.waitForFunction(() => (document.querySelector('[data-testid="laser-plan-engrave-text"]')?.textContent ?? '').includes('2 texts on engraving layers are removed'), null, { timeout: 10000 });
          await waitAllProcessed(1);
          await applyBtn.click();
          await studio.waitFor({ state: 'detached', timeout: 5000 });
          const appliedDoc = await ctx.getActiveDoc(page);
          const appliedLayers = [...new Set(appliedDoc.entities.map((e) => e.layer))].sort();
          assert(JSON.stringify(appliedLayers) === JSON.stringify(['CUT', 'ENGRAVE', 'GRAVERING']),
            `Apply to Drawing must preserve CUT, ENGRAVE, GRAVERING layers, got ${JSON.stringify(appliedLayers)}`);
          assert(appliedDoc.entities.length === 3, `Apply to Drawing must keep 3 objects (1 cut + 2 engrave), got ${appliedDoc.entities.length}`);
          return 'R12/R2000 ZIP + Apply preserved ENGRAVE/GRAVERING; Keep layers protected texts; near-dups caught without false join note; plain part stayed CUT-only';
        });

      await recordStep('DXF Laser Cleanup', 'Output > Laser Clean', 'Plot off requires a per-file choice', async () => {
        await loadDrawing('plot_plate.dxf', makePlotPlateDxf(), 3);
        await openStudioViaRibbon();
        await waitAllProcessed(1);
        const score = studio.getByTestId('laser-plot-off').getByRole('checkbox', { name: 'SCORE' });
        assert(await score.isVisible() && !(await score.isChecked()), 'SCORE must start visibly excluded');
        const scoreRow = studio.locator('[data-testid="laser-plan-row"][data-layer="SCORE"]');
        await studio.getByTestId('laser-plan-change').locator('summary').click();
        assert((await scoreRow.innerText()).includes('Plot off') && !(await scoreRow.locator('button').count()), 'No misleading role while blocked');
        assert((await studio.getByTestId('laser-plan-plot').innerText()).includes('Keep layers'), 'Explain Keep layers while blocked');
        await studio.getByTestId('laser-plan-change').locator('summary').click();
        assert((await studio.getByTestId('bfs-warnings').innerText()).includes('Left out because Plot is off: SCORE'), 'reason for omission');
        await studio.getByTestId('bfs-include-report').uncheck();
        await studio.getByTestId('laser-format').selectOption('R12');
        await waitAllProcessed(1);
        await saveDxf('plot_plate_laser.dxf', [outline(160, 100)]);
        await score.check();
        await waitAllProcessed(1);
        await saveDxf('plot_plate_laser.dxf', [outline(160, 100), laserLine('SCORE', 12, 12, 148, 88)]);
        await score.uncheck();
        await waitAllProcessed(1);
        await saveDxf('plot_plate_laser.dxf', [outline(160, 100)]);
        await page.keyboard.press('Escape');
        await studio.waitFor({ state: 'detached', timeout: 5000 });
        const doc = await ctx.getActiveDoc(page);
        check.deepEqual(doc.entities.map(e => e.layer), ['CUT', 'SCORE', 'FOLD']);
        check.equal(doc.layers.find(l => l.name === 'SCORE').printable, false);
        await openStudioViaRibbon();
        await waitAllProcessed(1);
        await studio.getByTestId('laser-format').selectOption('R2000');
        await score.check();
        await waitAllProcessed(1);
        await studio.getByTestId('bfs-apply-drawing').click();
        await studio.waitFor({ state: 'detached', timeout: 5000 });
        const [copy] = await Promise.all([page.waitForEvent('download'), page.getByTestId('outcome-laser-compact-btn').click()]);
        const bytes = fs.readFileSync(await copy.path());
        assert(bytes.includes('AC1015'), 'Result bar respects R2000');
        const reopened = await reopenLaserDxf(ctx, page, copy.suggestedFilename(), bytes);
        checkGeometryAgainstSource(reopened.entities, [outline(160, 100), laserLine('SCORE', 12, 12, 148, 88)], 'Result bar copy');
        check.equal(reopened.layers.find(l => l.name === 'SCORE').printable, true);
        return 'SCORE present only after opt-in, absent again after opt-out. Original and Plot unchanged.';
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Console/page errors: ${JSON.stringify(guards.telemetry).slice(0, 400)}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
