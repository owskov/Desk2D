import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, resolveInsertEntities, type CadDocument, type InsertEntity } from '@core/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { syncAssociativeDimensions, syncAssociativeHatches } from '@parametric/index';
import { startCommand } from '../../engine/commandRunner';
import { nextEraseBuffer, restoreErased } from '../../engine/eraseBuffer';
import { runAutoLisp, runCadScript } from './index';

function drawing() {
  const d = createBlankDocument('Test');
  const base = makeBaseProps(d);
  const origin = { x: 0, y: 0 };
  for (const name of ['Case', 'Parts', 'Tags', 'Values', 'Unused']) d.layers.push({ ...d.layers[0], name });
  d.blocks.Part = {
    name: 'Part', basePoint: origin,
    entities: [{ ...base, type: 'line', id: 'edge', layer: 'Parts', p1: origin, p2: { x: 42, y: 0 } }],
    attDefs: [{ tag: 'ID', prompt: 'ID', defaultValue: '?', layer: 'Tags', position: origin, height: 2 }],
  };
  const insert: InsertEntity = {
    ...base, id: 'copy', type: 'insert', blockName: 'Case', layer: 'Case', position: origin,
    scaleX: 1, scaleY: 1, rotation: 0,
  };
  d.blocks.Case = {
    name: 'Case', basePoint: origin,
    entities: [{ ...insert, id: 'child', blockName: 'Part', layer: '0',
      attributes: { ID: '37' }, attributeOverrides: { ID: { layer: 'Values' } } }],
  };
  d.entities = [insert];
  return d;
}

function checkGeometry(d: CadDocument) {
  const copy = d.entities.find((e): e is InsertEntity => e.type === 'insert')!;
  expect(copy).toBeDefined();
  const child = d.blocks[copy.blockName]?.entities.find((e): e is InsertEntity => e.type === 'insert')!;
  expect(child).toBeDefined();
  expect(d.blocks[child.blockName]?.entities).toContainEqual(expect.objectContaining({ type: 'line', p2: { x: 42, y: 0 } }));
  expect(resolveInsertEntities(copy, d).some((e) => e.type === 'line')).toBe(true);
}

function eraseAndPurge(d: CadDocument) {
  const erase = startCommand('ERASE', d, new Set(d.entities.map((e) => e.id)));
  const buffer = nextEraseBuffer(d, null, erase)!;
  const erased = erase.docPatch!(d);
  const purged = startCommand('PURGE', erased, new Set()).docPatch!(erased);
  return { buffer, purged };
}

const sequence = 'ERASE L \nPURGE\nOOPS\n';
describe('OOPS after PURGE', () => {
  it('restores nested geometry, attributes and just the required layers in a script and LISP', () => {
    const scr = runCadScript(sequence, drawing());
    expect(scr.error).toBeFalsy();
    const lisp = runAutoLisp('(command "ERASE" "L" "")(command "PURGE")(command "OOPS")', drawing(), new Map());
    expect(lisp.error).toBeFalsy();
    for (const d of [scr.doc, lisp.doc]) {
      checkGeometry(d);
      expect(d.blocks.Case.entities[0]).toMatchObject({ attributes: { ID: '37' }, attributeOverrides: { ID: { layer: 'Values' } } });
      const names = d.layers.map((l) => l.name);
      expect(names).toEqual(expect.arrayContaining(['Case', 'Parts', 'Tags', 'Values']));
      expect(names).not.toContain('Unused');
    }
  });

  it('keeps new definitions even if a nested name was reused in another case', () => {
    const d = drawing();
    const { purged, buffer } = eraseAndPurge(d);
    const newPart = { ...d.blocks.Part, name: 'PART', entities: [{ ...makeBaseProps(d), type: 'circle' as const,
      center: { x: 1, y: 1 }, radius: 5 }] };
    const newCase = { ...d.blocks.Case, entities: [{ ...d.blocks.Case.entities[0] as InsertEntity, blockName: 'PART' }] };
    purged.blocks = { PART: newPart, Case: newCase };
    const restored = restoreErased(purged, buffer).doc;
    expect(restored.blocks.PART).toBe(newPart);
    expect(restored.blocks.Case).toBe(newCase);
    expect(restored.entities[0]).toMatchObject({ blockName: 'Case (2)' });
    checkGeometry(restored);
    checkGeometry(parseDxf(writeDxf(restored)));
  });

  it('restores host references in an XREF without importing its private layers', () => {
    const d = drawing();
    d.entities = [{ ...makeBaseProps(d), type: 'xref', name: 'Plan', fileName: 'plan.f2d', layer: 'Parts',
      position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, loaded: true, opacity: 1,
      layers: [{ ...d.layers[0], name: 'Case', color: '#ff0000' }], entities: d.entities }];
    const { purged, buffer } = eraseAndPurge(d);
    const restored = restoreErased(purged, buffer).doc;
    expect(restored.layers.some((l) => l.name === 'Case')).toBe(false);
    expect(restored.entities[0]).toEqual(d.entities[0]);
    expect(restored.blocks.Part.entities[0].type).toBe('line');
  });

  it('retains the links to the restored boundary and restores missing styles and dashes', () => {
    const d = drawing();
    const base = makeBaseProps(d);
    const vertices = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }];
    const style = { ...d.dimStyle, name: 'Detail' };
    const font = { ...d.textStyles![0], name: 'Label' };
    d.dimStyles = [style];
    d.textStyles = [font];
    d.blocks.Part.attDefs![0].styleName = 'Label';
    d.settings.linetypePatterns = { DASHED: [2, -1] };
    d.entities.push(
      { ...base, id: 'dim', type: 'dimension', dimType: 'linear', styleName: 'Detail', p1: vertices[0], p2: vertices[1],
        textPos: { x: 0, y: -3 }, assocRef2: { entityId: 'boundary', pointRole: 'vertex', vertexIndex: 1 } },
      { ...base, id: 'fill', type: 'hatch', pattern: 'SOLID', scale: 1, angle: 0, loops: [vertices], associativeIds: ['boundary'] },
      { ...base, id: 'boundary', type: 'polyline', layer: 'Parts', linetype: 'DASHED', closed: true, vertices },
    );
    const res = runCadScript(sequence, d);
    expect(res.error).toBeFalsy();
    const moved = { ...res.doc, entities: res.doc.entities.map((e) => e.type === 'polyline'
      ? { ...e, vertices: [vertices[0], { x: 9, y: 0 }, vertices[2]] } : e) };
    const synced = syncAssociativeHatches(syncAssociativeDimensions(moved), res.doc);
    expect(synced.entities[1]).toMatchObject({ p2: { x: 9 } });
    expect(synced.entities[2]).toMatchObject({ loops: [[vertices[0], { x: 9, y: 0 }, vertices[2], vertices[0]]] });
    const { purged, buffer } = eraseAndPurge(d);
    const restored = restoreErased({ ...purged, settings: { ...purged.settings, linetypePatterns: {} },
      textStyles: [], dimStyles: [] }, buffer).doc;
    expect(restored.textStyles).toContainEqual(font);
    expect(restored.dimStyles).toContainEqual(style);
    expect(restored.settings.linetypePatterns).toEqual({ DASHED: [2, -1] });
  });

  it('only restores the latest erase and never retains the buffer in F2D', () => {
    const d = drawing();
    d.entities.push({ ...makeBaseProps(d), type: 'circle', center: { x: 0, y: 0 }, radius: 4 });
    const restored = runCadScript('ERASE L \n' + sequence, d).doc;
    expect(restored.entities).toHaveLength(1);
    checkGeometry(restored);
    const { purged } = eraseAndPurge(d);
    const opened = deserializeProject(serializeProject(purged));
    expect(runCadScript('OOPS\n', opened).doc.entities).toEqual([]);
  });

  it.each(['F2D', 'DXF', 'DWG'])('reopens %s with both block definitions and the original geometry', async (format) => {
    const d = runCadScript(sequence, drawing()).doc;
    checkGeometry(format === 'F2D' ? deserializeProject(serializeProject(d))
      : format === 'DXF' ? parseDxf(writeDxf(d))
      : (await parseDwg(writeDwgR2000(d), 'test.dwg')).doc);
  });
});
