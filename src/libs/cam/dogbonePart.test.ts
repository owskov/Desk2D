import { describe, expect, it } from 'vitest';
import {
  createBlankDocument, createId, explodeEntity, makeBaseProps, mirrorEntity, rotateEntity,
  scaleEntity, switchDocumentUnits, translateEntity, type CadDocument, type CadEntity,
} from '@core/index';
import { pt } from '@geom/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '../dwg/index';
import { handleCommandInput, startCommand } from '../../engine/commandRunner';
import { applyDogBoneFillets, exportDocumentToGcode } from './camOps';
import { nestParts2D } from './nestingEngine';

const origin = pt(0, 0);

// Synthetic L: the only circular move possible is the relief at (40, 30).
function part(loose = false) {
  const doc = createBlankDocument('L', 'mm');
  const vertices = [origin, pt(80, 0), pt(80, 30), pt(40, 30), pt(40, 60), pt(0, 60)];
  const props = { ...makeBaseProps(doc), color: '#123456', lineweight: 0.7,
    groupId: 'bracket', url: 'https://example.org/', cutListMeta: { partName: 'L', quantity: 1 } };
  doc.entities = loose
    ? vertices.map((p1, i) => ({ ...props, id: createId(), type: 'line', p1, p2: vertices[(i + 1) % vertices.length] }))
    : [{ ...props, type: 'polyline', vertices, closed: true }];
  const start = startCommand('DOGBONE', doc, new Set([doc.entities[0].id]));
  const done = handleCommandInput(start.nextState!, '6', doc, null, 2);
  return { before: doc, doc: done.docPatch!(doc), done };
}

function checkCut(doc: CadDocument, count = 1, radius = 3, ids?: string[]) {
  const cut = exportDocumentToGcode(doc, ids, { units: 'mm', cutDepth: 1, stepDown: 1 });
  expect(cut.pathCount).toBe(count);
  const paths = cut.gcode.split(/Path \d+ \(Outer Profile\)/).slice(1);
  expect(paths).toHaveLength(count);
  for (const path of paths) {
    const arcs = [...path.matchAll(/^G0?[23]\s.*?I(-?[\d.]+)\s+J(-?[\d.]+)/gm)];
    expect(arcs, path).toHaveLength(1);
    expect(Math.hypot(+arcs[0][1], +arcs[0][2])).toBeCloseTo(radius, 2);
  }
}

describe.each([false, true])('DOGBONE on the part itself (loose = %s)', loose => {
  it('keeps the outline style and part identity in one edit', () => {
    const { before, doc, done } = part(loose);
    expect(done.pushUndo).toBe(true);
    expect(doc.layers).toEqual(before.layers);
    expect(doc.entities).toHaveLength(1);
    const { id, layer, color, lineweight, groupId, url, cutListMeta } = before.entities[0];
    expect(doc.entities[0]).toMatchObject({ type: 'polyline', closed: true, layer, color, lineweight, groupId, url, cutListMeta });
    if (loose) expect(done.logs?.join(' ')).toContain('Joined 6');
    else expect(doc.entities[0].id).toBe(id);
    expect(done.selection).toEqual(new Set([doc.entities[0].id]));
    checkCut(doc);
  });

  const transforms: [string, (e: CadEntity) => CadEntity, number][] = [
    ['MOVE', e => translateEntity(e, 120, 25), 3],
    ['ROTATE', e => rotateEntity(e, origin, 0.7), 3],
    ['MIRROR', e => mirrorEntity(e, origin, pt(0, 1)), 3],
    ['SCALE', e => scaleEntity(e, origin, 2), 6],
  ];
  it.each(transforms)('%s', (_, transform, radius) => {
    const { doc } = part(loose);
    const entities = doc.entities.map(transform);
    checkCut({ ...doc, entities }, 1, radius);
    expect(entities[0].camDogbone?.bitDiameter).toBeCloseTo(radius * 2);
  });

  it('COPY cuts both parts once', () => {
    const { doc } = part(loose);
    const copies = doc.entities.map(e => ({ ...translateEntity(e, 120, 0), id: createId() }));
    checkCut({ ...doc, entities: [...doc.entities, ...copies] }, 2);
  });

  it('switches units without changing the physical radius', () => {
    const switched = switchDocumentUnits(part(loose).doc, 'in').doc;
    checkCut(switched);
    expect(switched.entities[0].camDogbone?.bitDiameter).toBeCloseTo(6 / 25.4, 6);
  });

  function checkNest(doc: CadDocument) {
    const result = nestParts2D(doc, doc.entities.map(e => e.id), {
      sheetWidth: 250, sheetHeight: 140, spacing: 5, sheetMargin: 5, origin: pt(125, 10),
    });
    expect(result.placedCount).toBe(1);
    const packed = result.doc.entities.filter(e => e.nestCopy?.role === 'part');
    checkCut(result.doc, 1, 3, packed.map(e => e.id));
    expect(packed).toHaveLength(1);
  }

  it('NEST applies a single relieved part', () => checkNest(part(loose).doc));

  it('retains the relief through a rotated block insertion and EXPLODE', () => {
    const { doc } = part(loose);
    doc.blocks.L = { name: 'L', basePoint: origin, entities: doc.entities };
    const insert = { ...makeBaseProps(doc), type: 'insert' as const, blockName: 'L',
      position: pt(100, 25), scaleX: 1, scaleY: 1, rotation: Math.PI / 2, attributes: {} };
    doc.entities = [insert];
    checkNest(doc);
    checkCut({ ...doc, entities: explodeEntity(insert, doc)! });
  });

  it('DXF round trip', () => checkCut(parseDxf(writeDxf(part(loose).doc), 'L.dxf')));
  it('DWG round trip', async () => checkCut((await parseDwg(writeDwgR2000(part(loose).doc), 'L.dwg')).doc));
});

describe('DOGBONE after a file exchange without command metadata', () => {
  it.each(['dogbone', 'tbone'] as const)('recognizes %s on a reopened outline', async style => {
    const { before } = part();
    const outline = before.entities[0];
    if (outline.type !== 'polyline') throw Error('Expected L');
    for (const x of [25, 40, 55]) {
      const vertices = outline.vertices.map((v, i) => i === 4 ? pt(x, 60) : v);
      const relief = applyDogBoneFillets({ ...outline, vertices }, 6, style);
      if (style === 'tbone' && x > 40) {
        expect(relief.blocked).toBe('acute');
        expect(relief.cornersModified).toBe(0);
        expect(relief.entity.vertices).toEqual(vertices);
        continue;
      }
      expect(relief.cornersModified).toBe(1);
      before.entities = [relief.entity];
      for (const doc of [parseDxf(writeDxf(before), 'L.dxf'), (await parseDwg(writeDwgR2000(before), 'L.dwg')).doc]) {
        const again = startCommand('DOGBONE', doc, new Set(doc.entities.map(e => e.id)));
        expect(again.logs?.join(' '), style + ' ' + x).toContain('already have reliefs');
        expect(again.nextState).toBeNull();
      }
    }
  });
});
