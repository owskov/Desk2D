import { describe, expect, it } from 'vitest';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { nextEraseBuffer, restoreErased, type EraseBuffer } from '../../engine/eraseBuffer';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { syncAssociativeHatches } from '@parametric/index';
import { runCadScript } from '../scripting/index';
import { cloneEntity, getEntityMetrics, makeBaseProps, translateEntity } from './entityOps';
import { cloneEntitySetWithRemap, createRectangularArray } from './modifyOps';
import { createBlankDocument, type CadDocument, type CadEntity, type HatchEntity } from './types';

const center = { x: 75, y: 40 };
const origin = { x: 0, y: 0 };
const plateArea = 150 * 80 - Math.PI * 12 ** 2;
const hatch = (d: CadDocument) => d.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
const area = (d: CadDocument) => getEntityMetrics(hatch(d), d).area!;
const reopen = (d: CadDocument) => deserializeProject(serializeProject(d));

function drawing(shape: string, outer: boolean) {
  const d = createBlankDocument('Plate', 'mm');
  const base = makeBaseProps(d);
  const r = outer ? 36 : 12;
  const point = (x: number, y: number) => ({ x: center.x + x * r, y: center.y + y * r });
  const corners = [point(-1, 1), point(1, 1), point(1, -1), point(-1, -1)];
  const arc = (startAngle: number, endAngle: number): CadEntity =>
    ({ ...base, type: 'arc', center, radius: r, startAngle, endAngle, clockwise: false });
  const parts: CadEntity[] = shape === 'circle' ? [{ ...base, type: 'circle', center, radius: r }]
    : shape === 'arcs' ? [arc(0, Math.PI), arc(Math.PI, 2 * Math.PI)]
    : shape === 'mixed' ? [arc(0, Math.PI), ...[point(1, 0), corners[2], corners[3]].map((p1, i): CadEntity =>
        ({ ...base, type: 'line', p1, p2: [corners[2], corners[3], point(-1, 0)][i] }))]
    : corners.map((p1, i) => ({ ...base, type: 'line', p1, p2: corners[(i + 1) % 4] }));
  const other: CadEntity = outer ? { ...base, id: 'other', type: 'circle', center, radius: 8 }
    : { ...base, id: 'other', type: 'polyline', closed: true,
        vertices: [origin, { x: 150, y: 0 }, { x: 150, y: 80 }, { x: 0, y: 80 }] };
  d.entities = [other, ...parts.map((e, i) => ({ ...e, id: 'part' + i }))];
  const state = startCommand('HATCH', d, new Set()).nextState!;
  const doc = handleCommandPoint(state, { x: 51, y: 40 }, d, 0.1).docPatch!(d);
  expect(hatch(doc).loops).toHaveLength(2);
  return doc;
}

function follow(d: CadDocument, index: number) {
  const h = hatch(d);
  const ids = h.associativeLoopGroups?.[index] ?? [h.associativeIds?.[index]];
  expect(ids.every((id) => d.entities.some((e) => e.id === id))).toBe(true);
  const moved = syncAssociativeHatches({
    ...d, entities: d.entities.map((e) => ids.includes(e.id) ? translateEntity(e, 2, 0) : e),
  }, d);
  const left = (doc: CadDocument, i: number) => Math.min(...hatch(doc).loops[i].map((p) => p.x));
  expect(left(moved, index)).toBeCloseTo(left(d, index) + 2, 5);
  expect(left(moved, 1 - index)).toBeCloseTo(left(d, 1 - index), 5);
}

function roundTrip(d: CadDocument, expected: number) {
  expect(hatch(d).loops).toHaveLength(2);
  expect(area(d)).toBeCloseTo(expected, 5);
  const f2d = reopen(d);
  expect(area(f2d)).toBeCloseTo(expected, 5);
  const dxf = parseDxf(writeDxf(d));
  expect(hatch(dxf).loops).toHaveLength(2);
  // DXF writes sampled polyline boundaries.
  expect(Math.abs(area(dxf) - expected)).toBeLessThan(expected * 0.003);
  return f2d;
}

function copy(d: CadDocument, op: string, partial: boolean) {
  const src = d.entities.filter((e) => !partial || e.id !== 'part0');
  if (op === 'BLOCK') {
    const entities = cloneEntitySetWithRemap(src, (e) => cloneEntity(e, false));
    const block = { name: 'Plate', basePoint: origin, entities };
    const result = syncAssociativeHatches({ ...d, blocks: { Plate: block } }, d);
    return { ...d, entities: result.blocks.Plate.entities };
  }
  if (op === 'ARRAY' || op === 'PASTECLIP') {
    const entities = op === 'ARRAY' ? createRectangularArray(src, 1, 2, 0, 170)
      : cloneEntitySetWithRemap(src, (e) => translateEntity(cloneEntity(e, false), 170, 0));
    return syncAssociativeHatches({ ...d, entities }, d);
  }
  let action = startCommand(op as 'COPY' | 'MIRROR' | 'ROTATE' | 'SCALE', d, new Set(src.map((e) => e.id)));
  const args = op === 'COPY' ? [origin, { x: 170, y: 0 }] : op === 'MIRROR' ? [origin, { x: 0, y: 1 }, 'N']
    : [origin, 'Copy', op === 'ROTATE' ? '90' : '2'];
  for (const arg of args) action = typeof arg === 'string'
    ? handleCommandInput(action.nextState!, arg, d, null, 0.1)
    : handleCommandPoint(action.nextState!, arg, d, 0.1);
  const result = syncAssociativeHatches(action.docPatch!(d), d);
  return { ...d, entities: result.entities.filter((e) => !d.entities.some((orig) => orig.id === e.id)) };
}

it('reconnects both individually picked arcs in one ERASE through the script command path', () => {
  const result = runCadScript('ERASE 75,52 75,28 \nPURGE\nOOPS\n', drawing('arcs', false));
  expect(result.error).toBeFalsy();
  expect(result.logs.some((s) => s.startsWith('OOPS: Restored 2 erased object'))).toBe(true);
  follow(roundTrip(result.doc, plateArea), 1);
});

it('does not reattach to an edited survivor, a moved hatch or a reused source ID', () => {
  const doc = drawing('arcs', false);
  const erase = startCommand('ERASE', doc, new Set(['part0']));
  const buffer = nextEraseBuffer(doc, null, erase)!;
  const cut = syncAssociativeHatches(erase.docPatch!(doc), doc);
  for (const id of ['part1', hatch(cut).id, 'part0']) {
    const entities = cut.entities.map((e) => e.id === id ? translateEntity(e, 0, 3) : e);
    if (id === 'part0') entities.push({ ...makeBaseProps(doc), id, type: 'circle', center, radius: 5 });
    const changed = syncAssociativeHatches({ ...cut, entities }, cut);
    const after = syncAssociativeHatches(restoreErased(changed, buffer).doc, changed);
    expect(hatch(after).associativeLoopGroups?.[1]).toBeFalsy();
    expect(hatch(after).loops).toEqual(hatch(changed).loops);
  }
});

for (const outer of [false, true]) describe(outer ? 'outer boundary' : 'hole', () => {
  const slot = outer ? 0 : 1;
  for (const shape of ['arcs', 'lines', 'mixed', 'circle']) describe(shape, () => {
    it.each(['one', 'all', 'successive picks'])('ERASE %s, PURGE, OOPS', (mode) => {
      let doc = drawing(shape, outer);
      const expected = !outer && shape === 'arcs' ? plateArea : area(doc);
      const ids = doc.entities.filter((e) => e.id.startsWith('part')).map((e) => e.id);
      let buffer: EraseBuffer | null = null;
      for (const batch of mode === 'one' ? [[ids[0]]] : mode === 'all' ? [ids] : ids.map((id) => [id])) {
        const erase = startCommand('ERASE', doc, new Set(batch));
        buffer = nextEraseBuffer(doc, buffer, { ...erase, appendErased: !!buffer });
        doc = syncAssociativeHatches(erase.docPatch!(doc), doc);
        const detached = roundTrip(doc, expected);
        expect(hatch(detached).associativeLoopGroups?.[slot]).toBeFalsy();
        follow(detached, 1 - slot);
      }
      const purged = startCommand('PURGE', doc, new Set()).docPatch!(doc);
      const restored = syncAssociativeHatches(restoreErased(purged, buffer!).doc, purged);
      const opened = roundTrip(restored, expected);
      follow(opened, slot);
      follow(opened, 1 - slot);
    });

    it.each(['COPY', 'MIRROR', 'ROTATE', 'SCALE', 'PASTECLIP', 'BLOCK', 'ARRAY'])('%s part or whole', (op) => {
      const d = drawing(shape, outer);
      for (const partial of [true, false]) {
        const result = copy(d, op, partial);
        const opened = roundTrip(result, area(d) * (op === 'SCALE' ? 4 : 1));
        follow(opened, 1 - slot);
        if (partial) {
          expect(hatch(opened).associativeLoopGroups?.[slot]).toBeFalsy();
          expect(hatch(opened).associativeIds?.[slot]).toBeFalsy();
        } else follow(opened, slot);
      }
      follow(d, slot);
    });

    it('TRIM keeps the shape when the boundary opens', () => {
      const d = drawing(shape, outer);
      const r = outer ? 36 : 12;
      const cutters = [-3, 3].map((dx): CadEntity => ({ ...makeBaseProps(d), type: 'line',
        p1: { x: center.x + dx, y: center.y + r - 4 }, p2: { x: center.x + dx, y: center.y + r + 4 } }));
      d.entities.push(...cutters);
      const trim = handleCommandPoint(startCommand('TRIM', d, new Set()).nextState!,
        { x: center.x, y: center.y + r }, d, 0.1);
      const trimmed = syncAssociativeHatches(trim.docPatch!(d), d);
      expect(trimmed.entities.find((e) => e.id === 'part0')).not.toEqual(d.entities.find((e) => e.id === 'part0'));
      const opened = roundTrip(trimmed, area(d));
      expect(hatch(opened).associativeLoopGroups?.[slot]).toBeFalsy();
      follow(opened, 1 - slot);
    });
  });
});
