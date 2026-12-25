#!/usr/bin/env node
/**
 * Deterministic synthetic CAD fixture generator for Desk2D performance benchmarks
 * and the beta-to-beta performance gate (`scripts/bench-beta-gate.mjs`).
 *
 * Produces zero tracked large files in git — fixtures are generated on demand
 * into a temporary/cache directory and verified against locked SHA-256 hashes.
 *
 * Usage:
 *   node scripts/bench-fixtures.mjs [--out <dir>] [--keys simple-50k,heavy-50k,heavy-200k] [--all]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const f3 = (v) => Number(v.toFixed(3));

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Build a valid tiny 16x16 synthetic RGBA PNG data URL (zero external dependencies). */
function makeSyntheticPngDataUrl() {
  const w = 16;
  const h = 16;
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 4);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const p = row + 1 + x * 4;
      const checker = ((x >> 2) ^ (y >> 2)) & 1;
      raw[p] = checker ? 180 : 60;
      raw[p + 1] = checker ? 200 : 120;
      raw[p + 2] = 220;
      raw[p + 3] = 255;
    }
  }
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
  return 'data:image/png;base64,' + png.toString('base64');
}

const LAYER_COLORS = [
  '#ffffff',
  '#ff4d4f',
  '#fadb14',
  '#52c41a',
  '#13c2c2',
  '#1677ff',
  '#eb2f96',
  '#fa8c16',
  '#a0d911',
  '#722ed1',
];

export function generateSimpleDxf(n, seed) {
  const rnd = makeRng(seed);
  const chunks = [];
  const push = (...a) => {
    for (const x of a) chunks.push(String(x));
  };
  push('0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC');
  push('0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LAYER', '70', '10');
  for (let k = 0; k < 10; k++) {
    push('0', 'LAYER', '2', 'L' + k, '70', '0', '62', String(1 + k), '6', 'CONTINUOUS');
  }
  push('0', 'ENDTAB', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES');

  const side = Math.ceil(Math.sqrt(n / 10));
  let made = 0;
  for (let i = 0; made < n; i++) {
    const cx = (i % side) * 100;
    const cy = Math.floor(i / side) * 100;
    const lay = 'L' + (i % 10);
    for (let j = 0; j < 10 && made < n; j++, made++) {
      const x = f3(cx + rnd() * 80);
      const y = f3(cy + rnd() * 80);
      if (j < 5) {
        push('0', 'LINE', '8', lay, '10', x, '20', y, '30', '0', '11', f3(x + 12 + rnd() * 15), '21', f3(y + rnd() * 15), '31', '0');
      } else if (j < 8) {
        if (j < 7 || (i % 2 === 0)) {
          push('0', 'CIRCLE', '8', lay, '10', x, '20', y, '30', '0', '40', f3(2 + rnd() * 7));
        } else {
          push(
            '0', 'LWPOLYLINE', '8', lay, '90', '4', '70', '1',
            '10', x, '20', y,
            '10', f3(x + 10), '20', y, '42', '0.35',
            '10', f3(x + 10), '20', f3(y + 6),
            '10', x, '20', f3(y + 6),
          );
        }
      } else {
        push(
          '0', 'LWPOLYLINE', '8', lay, '90', '4', '70', '1',
          '10', x, '20', y,
          '10', f3(x + 10), '20', y, '42', '0.35',
          '10', f3(x + 10), '20', f3(y + 6),
          '10', x, '20', f3(y + 6),
        );
      }
    }
  }
  push('0', 'ENDSEC', '0', 'EOF');
  return Buffer.from(chunks.join('\r\n') + '\r\n', 'latin1');
}

function baseProps(id, layer) {
  return { id, layer, color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
}

export function generateHeavyF2d(n, seed) {
  const rnd = makeRng(seed);
  const pngUrl = makeSyntheticPngDataUrl();
  const layers = [
    { name: '0', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
  ];
  for (let k = 0; k < 10; k++) {
    layers.push({
      name: 'L' + k,
      color: LAYER_COLORS[k],
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    });
  }

  // 3-level nested blocks: BLK_TOP -> 2 x BLK_MID -> 2 x BLK_LEAF (each BLK_TOP expands to 15 leaves)
  const blocks = {
    BLK_LEAF: {
      name: 'BLK_LEAF',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...baseProps('bl_l1', '0'), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 8, y: 0 } },
        { ...baseProps('bl_l2', '0'), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 0, y: 6 } },
        { ...baseProps('bl_c1', '0'), type: 'circle', center: { x: 4, y: 3 }, radius: 2 },
      ],
    },
    BLK_MID: {
      name: 'BLK_MID',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...baseProps('bm_i1', '0'), type: 'insert', blockName: 'BLK_LEAF', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
        { ...baseProps('bm_i2', '0'), type: 'insert', blockName: 'BLK_LEAF', position: { x: 10, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
        { ...baseProps('bm_l1', '0'), type: 'line', p1: { x: 0, y: 7 }, p2: { x: 18, y: 7 } },
      ],
    },
    BLK_TOP: {
      name: 'BLK_TOP',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...baseProps('bt_i1', '0'), type: 'insert', blockName: 'BLK_MID', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
        { ...baseProps('bt_i2', '0'), type: 'insert', blockName: 'BLK_MID', position: { x: 0, y: 9 }, scaleX: 1, scaleY: 1, rotation: 0 },
        {
          ...baseProps('bt_p1', '0'),
          type: 'polyline',
          vertices: [{ x: 0, y: 0 }, { x: 18, y: 0 }, { x: 18, y: 16 }, { x: 0, y: 16 }],
          closed: true,
        },
      ],
    },
  };

  const xrefCount = n >= 200000 ? 2000 : n >= 50000 ? 1000 : 500;
  const xrefEntities = [];
  const xSide = Math.ceil(Math.sqrt(xrefCount));
  for (let i = 0; i < xrefCount; i++) {
    const xx = (i % xSide) * 20;
    const yy = Math.floor(i / xSide) * 20;
    if (i % 3 === 0) {
      xrefEntities.push({ ...baseProps('xr_' + i, 'L0'), type: 'circle', center: { x: xx + 5, y: yy + 5 }, radius: 4 });
    } else {
      xrefEntities.push({ ...baseProps('xr_' + i, 'L0'), type: 'line', p1: { x: xx, y: yy }, p2: { x: xx + 12, y: yy + 8 } });
    }
  }

  const side = Math.ceil(Math.sqrt((n - 2) / 10));
  const totalSpan = side * 120;
  const entities = [];

  entities.push({
    ...baseProps('h_img_0', 'L0'),
    type: 'image',
    position: { x: 0, y: 0 },
    width: Math.min(400, totalSpan * 0.2),
    height: Math.min(400, totalSpan * 0.2),
    rotation: 0,
    opacity: 0.6,
    dataUrl: pngUrl,
    name: 'synthetic-plan-underlay.png',
    underlay: true,
  });

  const xrefPos = { x: f3(totalSpan * 0.4), y: f3(totalSpan * 0.4) };
  entities.push({
    ...baseProps('h_xref_0', 'L1'),
    type: 'xref',
    name: 'XREF_GRID',
    fileName: 'xref-grid.dxf',
    position: xrefPos,
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    opacity: 0.85,
    loaded: true,
    entities: xrefEntities,
  });

  let made = 2;
  for (let i = 0; made < n; i++) {
    const cx = (i % side) * 120;
    const cy = Math.floor(i / side) * 120;
    const lay = 'L' + (i % 10);
    for (let j = 0; j < 10 && made < n; j++, made++) {
      const id = 'he_' + made;
      const x = f3(cx + 10 + rnd() * 80);
      const y = f3(cy + 10 + rnd() * 80);
      if (j === 0) {
        entities.push({
          ...baseProps(id, lay),
          type: 'insert',
          blockName: 'BLK_TOP',
          position: { x, y },
          scaleX: 1,
          scaleY: 1,
          rotation: f3(rnd() * 0.5),
        });
      } else if (j === 1 || (j === 9 && i % 2 === 0)) {
        entities.push({
          ...baseProps(id, lay),
          type: 'hatch',
          loops: [[{ x, y }, { x: f3(x + 14), y }, { x: f3(x + 14), y: f3(y + 10) }, { x, y: f3(y + 10) }]],
          pattern: 'ANSI31',
          scale: 2,
          angle: 0,
        });
      } else if (j === 2 || (j === 9 && i % 2 === 1)) {
        entities.push({
          ...baseProps(id, lay),
          type: 'dimension',
          dimType: 'linear',
          p1: { x, y },
          p2: { x: f3(x + 18), y },
          textPos: { x: f3(x + 9), y: f3(y + 6) },
          linearDir: 'horizontal',
        });
      } else if (j === 3) {
        entities.push({
          ...baseProps(id, lay),
          type: 'text',
          position: { x, y },
          text: 'LBL-' + made,
          height: 2.5,
          rotation: 0,
        });
      } else if (j === 4) {
        entities.push({
          ...baseProps(id, lay),
          type: 'mtext',
          position: { x, y },
          text: 'NOTE ' + made + '\\PVAL=' + f3(x),
          height: 2.5,
          width: 40,
          rotation: 0,
          lineSpacing: 1.0,
        });
      } else if (j === 5 || j === 6) {
        entities.push({
          ...baseProps(id, lay),
          type: 'line',
          p1: { x, y },
          p2: { x: f3(x + 16), y: f3(y + 8) },
        });
      } else if (j === 7) {
        entities.push({
          ...baseProps(id, lay),
          type: 'circle',
          center: { x, y },
          radius: f3(3 + rnd() * 5),
        });
      } else {
        entities.push({
          ...baseProps(id, lay),
          type: 'polyline',
          vertices: [
            { x, y },
            { x: f3(x + 12), y, bulge: 0.35 },
            { x: f3(x + 12), y: f3(y + 8) },
            { x, y: f3(y + 8) },
          ],
          closed: true,
        });
      }
    }
  }

  const doc = {
    id: 'doc_heavy_' + n,
    name: 'heavy-' + (n / 1000) + 'k',
    createdAt: '2026-12-25T10:00:00.000Z',
    modifiedAt: '2026-12-25T10:00:00.000Z',
    camera: { x: f3(totalSpan * 0.5), y: f3(totalSpan * 0.5), zoom: f3(600 / Math.max(100, totalSpan)) },
    layers,
    currentLayer: '0',
    entities,
    blocks,
    dimStyle: {
      name: 'Standard',
      textHeight: 2.5,
      arrowSize: 2.5,
      extOffset: 1.25,
      extExtend: 1.5,
      precision: 2,
      unitSuffix: '',
      scale: 1,
      tickStyle: 'arrow',
      textColor: 'BYLAYER',
      lineColor: 'BYLAYER',
    },
    settings: {
      units: 'mm',
      precision: 2,
      gridVisible: true,
      gridSpacing: 10,
      gridMajorEvery: 5,
      snapEnabled: false,
      snapSpacing: 10,
      ortho: false,
      polar: false,
      polarAngleDeg: 45,
      osnapEnabled: true,
      osnapModes: {
        endpoint: true,
        midpoint: true,
        center: true,
        geometricCenter: false,
        quadrant: false,
        intersection: true,
        perpendicular: true,
        tangent: false,
        nearest: false,
        node: true,
        extension: false,
        parallel: false,
        insertion: false,
      },
      otrack: true,
      dynInput: true,
      showLineweights: false,
      ltscale: 1,
      pdmode: 0,
      pdsize: 0,
      filletRadius: 0,
      chamferDist1: 0,
      chamferDist2: 0,
      offsetDist: 10,
      hatchPattern: 'ANSI31',
      hatchScale: 1,
      hatchAngle: 0,
      textHeight: 2.5,
      polygonSides: 6,
      donutInner: 5,
      donutOuter: 10,
      mlineWidth: 20,
      mlineJustification: 'zero',
      wipeoutFrame: true,
    },
    layouts: [],
    activeSpace: 'model',
  };

  return Buffer.from(JSON.stringify({ format: 'Free2dCad', schemaVersion: 4, document: doc }), 'utf8');
}

export const FIXTURE_SPECS = {
  'simple-10k': { kind: 'simple', ext: 'dxf', n: 10000, seed: 1001, sha256Prefix: 'c0dfcba2' },
  'heavy-10k': { kind: 'heavy', ext: 'f2d', n: 10000, seed: 1008, sha256Prefix: 'daeefa39' },
  'simple-50k': { kind: 'simple', ext: 'dxf', n: 50000, seed: 5001, sha256Prefix: '8c2972fd' },
  'heavy-50k': { kind: 'heavy', ext: 'f2d', n: 50000, seed: 5008, sha256Prefix: 'e2626705' },
  'simple-200k': { kind: 'simple', ext: 'dxf', n: 200000, seed: 20001, sha256Prefix: 'a9b180dd' },
  'heavy-200k': { kind: 'heavy', ext: 'f2d', n: 200000, seed: 20008, sha256Prefix: '3843551b' },
};

export const DEFAULT_GATE_FIXTURES = ['simple-50k', 'heavy-50k', 'heavy-200k'];

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Generates (or reuses cached, SHA-256 verified) synthetic benchmark fixtures in `outDir`.
 * Returns a manifest keyed by fixture name with `{ file, fileName, n, bytes, sha256 }`.
 */
export function ensureBenchFixtures(outDir, keys = DEFAULT_GATE_FIXTURES) {
  fs.mkdirSync(outDir, { recursive: true });
  const manifest = {};
  for (const key of keys) {
    const spec = FIXTURE_SPECS[key];
    if (!spec) throw new Error(`Unknown synthetic fixture key: ${key}`);
    const fileName = `${key}.${spec.ext}`;
    const filePath = path.join(outDir, fileName);
    let buf = null;
    let hash = null;
    if (fs.existsSync(filePath)) {
      const existing = fs.readFileSync(filePath);
      const existingHash = sha256Hex(existing);
      if (existingHash.startsWith(spec.sha256Prefix)) {
        buf = existing;
        hash = existingHash;
      }
    }
    if (!buf) {
      buf = spec.kind === 'simple' ? generateSimpleDxf(spec.n, spec.seed) : generateHeavyF2d(spec.n, spec.seed);
      hash = sha256Hex(buf);
      if (!hash.startsWith(spec.sha256Prefix)) {
        throw new Error(
          `Synthetic fixture ${key} SHA-256 drifted: expected prefix ${spec.sha256Prefix}, got ${hash}`,
        );
      }
      fs.writeFileSync(filePath, buf);
    }
    manifest[key] = { file: filePath, fileName, n: spec.n, bytes: buf.length, sha256: hash };
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  let outDir = path.join(os.tmpdir(), 'desk2d-bench-fixtures');
  let keys = DEFAULT_GATE_FIXTURES;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out' && args[i + 1]) {
      outDir = path.resolve(args[++i]);
    } else if (args[i] === '--keys' && args[i + 1]) {
      keys = args[++i].split(',').map((s) => s.trim()).filter(Boolean);
    } else if (args[i] === '--all') {
      keys = Object.keys(FIXTURE_SPECS);
    }
  }
  const manifest = ensureBenchFixtures(outDir, keys);
  console.log(JSON.stringify(manifest, null, 2));
}
