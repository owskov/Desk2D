import { describe, expect, it } from 'vitest';
import { auditAndRecoverDocument, createBlankDocument, getLayer, type CadDocument, type CadEntity } from '@core/index';
import { parseDxf } from '../dxf/parser';
import { writeDxf } from '../dxf/writer';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { startCommand } from '../../engine/commandRunner';

/**
 * laymrg-retning-01 (K3): a DXF may name an object's layer in another letter case than its LAYER table
 * ("Walls" under the layer WALLS). The drawing showed the line under WALLS and froze it with WALLS, but Properties
 * showed "Layer 0" and exact comparisons (LAYISO, AUDIT …) missed it. Layer references now get the table's spelling
 * when a drawing is read, and the commands look layers up without regard to case.
 */

const pairs = (...items: Array<string | number>): string => {
  const out: string[] = [];
  for (let i = 0; i < items.length; i += 2) out.push(String(items[i]), String(items[i + 1]));
  return out.join('\n');
};

/** LAYER table WALLS; a line on "Walls", a block line on "walls", an attribute default on "Walls". */
const MIXED_CASE_DXF = [
  pairs(0, 'SECTION', 2, 'HEADER', 9, '$CLAYER', 8, 'walls', 0, 'ENDSEC'),
  pairs(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, 2,
    0, 'LAYER', 2, '0', 70, 0, 62, 7, 6, 'CONTINUOUS',
    0, 'LAYER', 2, 'WALLS', 70, 0, 62, 1, 6, 'CONTINUOUS',
    0, 'ENDTAB', 0, 'ENDSEC'),
  pairs(0, 'SECTION', 2, 'BLOCKS',
    0, 'BLOCK', 8, '0', 2, 'DOOR', 70, 0, 10, 0, 20, 0, 30, 0, 3, 'DOOR',
    0, 'LINE', 8, 'walls', 10, 0, 20, 0, 30, 0, 11, 900, 21, 0, 31, 0,
    0, 'ENDBLK', 8, '0',
    0, 'ENDSEC'),
  pairs(0, 'SECTION', 2, 'ENTITIES',
    0, 'LINE', 8, 'Walls', 10, 300, 20, 300, 30, 0, 11, 300, 21, 13700, 31, 0,
    0, 'INSERT', 8, '0', 2, 'DOOR', 10, 5000, 20, 0, 30, 0,
    0, 'ENDSEC'),
  pairs(0, 'EOF'),
].join('\n');

const line = (id: string, layer: string): CadEntity => ({
  id, type: 'line', layer, color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true,
  p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 },
});

const docWithWalls = (entityLayer: string): CadDocument => {
  const doc = createBlankDocument('LayerCase', 'mm');
  doc.layers.push({ name: 'WALLS', color: '#ff3b30', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
  doc.entities.push(line('w1', entityLayer));
  return doc;
};

describe('layer names keep the spelling of the layer table', () => {
  it('DXF import gives a line on "Walls" the layer WALLS, also inside blocks and for $CLAYER', () => {
    const doc = parseDxf(MIXED_CASE_DXF, 'mixed-case');
    expect(doc.layers.filter((l) => l.name.toUpperCase() === 'WALLS').map((l) => l.name)).toEqual(['WALLS']);
    const wall = doc.entities.find((e) => e.type === 'line');
    expect(wall?.layer).toBe('WALLS');
    expect(doc.blocks.DOOR.entities[0].layer).toBe('WALLS');
    expect(doc.currentLayer).toBe('WALLS');
  });

  it('DXF export writes the layer table spelling for the line', () => {
    const out = writeDxf(parseDxf(MIXED_CASE_DXF, 'mixed-case'));
    const lines = out.split(/\r?\n/).map((s) => s.trim());
    const at = lines.findIndex((s, i) => s === 'LINE' && lines[i - 1] === '0' && lines.slice(i, i + 40).includes('13700'));
    expect(at).toBeGreaterThan(0);
    const layerAt = lines.findIndex((s, i) => i > at && s === '8');
    expect(lines[layerAt + 1]).toBe('WALLS');
  });

  it('opening a .f2d saved with another spelling corrects it', () => {
    const saved = docWithWalls('Walls');
    saved.currentLayer = 'walls';
    const opened = deserializeProject(serializeProject(saved), 'old');
    expect(opened.entities[0].layer).toBe('WALLS');
    expect(opened.currentLayer).toBe('WALLS');
  });

  it('keeps two layers whose names differ only in case apart', () => {
    const doc = docWithWalls('Walls');
    doc.layers.push({ ...doc.layers[1], name: 'Walls' });
    const opened = deserializeProject(serializeProject(doc), 'two');
    expect(opened.entities[0].layer).toBe('Walls');
  });

  it('uses the shared name key of RENAME: the Turkish ı and Unicode composition do not split a layer', () => {
    const doc = docWithWalls('Walls');
    doc.layers.push({ ...doc.layers[1], name: 'KAPI' }, { ...doc.layers[1], name: 'Dør' });
    doc.entities.push(line('k1', 'kapı'), line('d1', 'dør'), line('e1', 'Cafe\u0301'));
    doc.layers.push({ ...doc.layers[1], name: 'CAFÉ' });
    const opened = deserializeProject(serializeProject(doc), 'keys');
    expect(opened.entities.map((e) => e.layer)).toEqual(['WALLS', 'KAPI', 'Dør', 'CAFÉ']);
  });

  it('AUDIT corrects the spelling instead of moving the object to layer 0', () => {
    const res = auditAndRecoverDocument(docWithWalls('Walls'), true);
    expect(res.doc.entities[0].layer).toBe('WALLS');
  });

  it('getLayer finds the layer whatever the case (what Properties and the Ribbon show)', () => {
    expect(getLayer(docWithWalls('Walls'), 'Walls').name).toBe('WALLS');
  });

  it('LAYISO isolates WALLS when the selected line says "Walls"', () => {
    const doc = docWithWalls('Walls');
    const res = startCommand('LAYISO', doc, new Set(['w1']));
    const next = res.docPatch!(doc);
    expect(next.layers.find((l) => l.name === 'WALLS')?.visible).toBe(true);
    expect(next.currentLayer).toBe('WALLS');
  });

  it('LAYOFF and LAYLCK act on WALLS when the selected line says "Walls"', () => {
    const doc = docWithWalls('Walls');
    const off = startCommand('LAYOFF', doc, new Set(['w1'])).docPatch!(doc);
    expect(off.layers.find((l) => l.name === 'WALLS')?.visible).toBe(false);
    const lock = startCommand('LAYLCK', doc, new Set(['w1'])).docPatch!(doc);
    expect(lock.layers.find((l) => l.name === 'WALLS')?.locked).toBe(true);
  });
});
