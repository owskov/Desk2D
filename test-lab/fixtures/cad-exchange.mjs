// Synthetic exchange fixtures. No user drawings or external files are read.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createBlankDocument } from '../../src/libs/core/types';
import { parseDwg } from '../../src/libs/dwg/reader';
import { parseDxfWithStats } from '../../src/libs/dxf/parser';
import { writeDxfBlobAsync } from '../../src/libs/dxf/writer';
import { serializeDrawingDwg } from '../../src/libs/export/drawingDwg';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
const marker = { ...base, id: 'check', type: 'circle', center: { x: 12345.25, y: 5678.125 }, radius: 12.34567 };
const output = process.argv[2];
const large = process.argv.includes('--large');

function drawing(count, length, lines) {
  const d = createBlankDocument('Exchange', 'mm');
  d.layers = Array.from({ length: count }, (_, i) => ({
    ...d.layers[0], name: d.layers[i]?.name ?? 'L' + i, visible: i !== 1, color: '#0000ff',
  }));
  // A second layout adds a block control entry. Vary both tables across 256.
  d.layouts = d.layouts.slice(0, 1);
  for (let i = 0; i < count; i++) {
    const name = i < 2 ? ['*X1', '*U2'][i] : 'Part' + i;
    d.blocks[name] = { name, basePoint: { x: 0, y: 0 }, entities: [
      { ...base, id: 'ln' + i, type: 'line', p1: { x: i, y: 0 }, p2: { x: i + 1, y: 5 } },
    ] };
    d.entities.push({ ...base, type: 'insert', blockName: name, id: name,
      position: { x: i * 3, y: 8 }, scaleX: 1, scaleY: 1, rotation: 0 });
  }
  for (let i = 0; i < lines; i++) {
    d.entities.push({ ...base, id: 'grid' + i, type: 'line', p1: { x: i, y: 1 }, p2: { x: i, y: 2 } });
  }
  d.entities.push({ ...base, id: 'curve', type: 'polyline', closed: false,
    vertices: Array.from({ length }, (_, x) => ({ x, y: x % 23, bulge: x === 19999 ? 0.25 : 0 })),
  });
  return d;
}

function check(d, count, length, lines) {
  assert.equal(d.layers.length, count);
  assert.equal(d.layers.find(l => l.name === 'DIMENSIONS')?.visible, false);
  assert.equal(d.layers.find(l => l.name === 'DIMENSIONS')?.color.toLowerCase(), '#0000ff');
  const inserts = d.entities.filter(e => e.type === 'insert');
  assert.equal(inserts.length, count);
  const positions = new Set();
  for (const e of inserts) {
    const i = e.position.x / 3;
    assert(Number.isInteger(i) && i >= 0 && i < count && !positions.has(i));
    positions.add(i);
    assert.equal(e.position.y, 8);
    const block = d.blocks[e.blockName];
    assert.equal(block?.entities.length, 1, 'Expected exactly one line for insert ' + i);
    const line = block.entities[0];
    assert.equal(line.type, 'line');
    assert.deepEqual([line.p1.x, line.p1.y, line.p2.x, line.p2.y], [i, 0, i + 1, 5]);
  }
  const grid = d.entities.filter(e => e.type === 'line');
  assert.equal(grid.length, lines);
  assert(grid.every((e, i) => e.p1.x === i && e.p1.y === 1 && e.p2.x === i && e.p2.y === 2));
  let index = 0;
  for (const e of d.entities.filter(e => e.type === 'polyline')) {
    assert(!e.closed);
    assert(e.vertices.length > 1);
    for (const [j, v] of e.vertices.entries()) {
      const i = index + j;
      assert.equal(v.x, i);
      assert.equal(v.y, i % 23);
      if (j < e.vertices.length - 1) assert.equal(v.bulge ?? 0, i === 19999 ? 0.25 : 0);
    }
    index += e.vertices.length - 1;
  }
  assert.equal(index, length - 1);
}

async function exchange(doc, name, format) {
  const dwg = format === 'DWG';
  const file = name + (dwg ? '.dwg' : '.dxf');
  const input = { ...doc, entities: [...doc.entities, marker] };
  let result;
  if (dwg) {
    const { bytes, notices } = serializeDrawingDwg(input);
    assert(!notices.some(n => n.startsWith('Objects omitted')));
    writeFileSync(resolve(output, file), bytes);
    const read = await parseDwg(bytes, file, resolve('public/wasm'));
    assert.equal(read.unknownEntityCount, 0);
    assert(!read.recoveredWithError);
    result = read.doc;
  } else {
    const blob = await writeDxfBlobAsync(input, { version: format });
    const text = await blob.text();
    writeFileSync(resolve(output, file), text);
    // Simulate the legacy solid-fill defect on input only. The second pass
    // must write a valid file even if the first import was malformed.
    const read = parseDxfWithStats(text, file);
    assert.equal(read.skippedCount, 0);
    result = read.doc;
    if (name === format + '-1') {
      const solid = '\n75\n0\n76\n1\n98\n0\n';
      const legacyText = text.replaceAll(solid, '\n75\n0\n76\n1\n52\n0\n41\n1\n77\n0\n78\n0\n98\n0\n');
      assert(legacyText !== text, 'Missing solid hatch fixture');
      const legacy = parseDxfWithStats(legacyText, file);
      assert.equal(legacy.skippedCount, 0);
      assert.deepEqual(legacy.doc.entities.map(e => e.type), result.entities.map(e => e.type));
      result = legacy.doc;
    }
  }
  const last = result.entities.pop();
  assert.equal(last?.type, 'circle');
  assert.equal(last.center.x, marker.center.x);
  assert.equal(last.center.y, marker.center.y);
  assert.equal(last.radius, marker.radius);
  console.log('Desk2D readback', file);
  return result;
}

async function main() {
  const loops = [[{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 4 }]];
  for (const version of ['AC1015', 'AC1024', 'AC1032']) {
    let d = createBlankDocument('Fills', 'mm');
    d.entities.push(
      { ...base, id: 'g', type: 'gradient', loops, gradientStyle: 'linear', color1: '#ff0000', color2: '#0000ff', angle: 36 },
      { ...base, id: 'r', type: 'region', loops },
      { ...base, id: 'h', type: 'hatch', loops, pattern: 'ANSI31', scale: 2, angle: 30 },
      { ...base, id: 'a', type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
        p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 }, textPos: { x: 25, y: -10 } },
    );
    for (const pass of [1, 2]) {
      d = await exchange(d, version + '-' + pass, version);
      assert.deepEqual(d.entities.map(e => e.type).sort(), ['dimension', 'gradient', 'hatch', 'region']);
      const dim = d.entities.find(e => e.type === 'dimension');
      assert.deepEqual([dim.p1.x, dim.p2.x], [0, 50]);
    }
  }
  const cases = [[255, 19999, 0], [256, 20000, 0], [257, 20001, 0]];
  if (large) cases.push([480, 40001, 100000]);
  for (const [count, length, lines] of cases) {
    const d = drawing(count, length, lines);
    for (const first of ['AC1032', 'DWG']) {
      const name = 'tables-' + count + '-' + first;
      const saved = await exchange(d, name, first);
      check(saved, count, length, lines);
      const again = await exchange(saved, name + '-cross', first === 'DWG' ? 'AC1032' : 'DWG');
      check(again, count, length, lines);
    }
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
