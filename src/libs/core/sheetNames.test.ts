import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadEntity } from '@core/index';
import { nextSheetName, sheetNameTaken } from './paperSheet';
import { mapSpaceEntities, spaceEntities } from './spaceEntities';

const sheets = (...names: string[]) => names.map((name, i) => ({ id: `l${i}`, name }));

describe('gns-ark-01 · sheet names are used once', () => {
  it('a name another sheet has is taken, ignoring case and outer spaces; the sheet itself is not counted', () => {
    const l = sheets('Plan', 'Detalje');
    expect(sheetNameTaken(l, 'Plan')).toBe(true);
    expect(sheetNameTaken(l, '  plan ')).toBe(true);
    expect(sheetNameTaken(l, 'Plan', 'l0')).toBe(false);
    expect(sheetNameTaken(l, 'Snit')).toBe(false);
  });

  it('"Model" and the Model tab in the app language are taken', () => {
    expect(sheetNameTaken([], 'model')).toBe(true);
    expect(sheetNameTaken([], 'Modell', undefined, ['Modell'])).toBe(true);
    expect(sheetNameTaken([], 'Modell')).toBe(false);
  });

  it('the automatic name skips numbers already used (after a delete there were two "Sheet 3 (A3)")', () => {
    // Blank drawing, one sheet added ("Sheet 3"), Layout 1 deleted: two sheets left, the next was "Sheet 3" again.
    const l = sheets('Layout 2 (A4)', 'Sheet 3 (A3)');
    expect(nextSheetName(l, 'Sheet', 'A3')).toBe('Sheet 4 (A3)');
    expect(nextSheetName(sheets('Layout 1 (A3)'), 'Ark', 'A4')).toBe('Ark 2 (A4)');
  });
});

describe('gns-ark-01 · objects of the space the user works in', () => {
  const drawing = () => {
    const doc = createBlankDocument('Ark', 'mm');
    const b = makeBaseProps(doc);
    doc.entities.push({ ...b, id: 'm', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } } as CadEntity);
    doc.layouts[1].paperEntities = [{ ...b, id: 'p', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 5, y: 0 } } as CadEntity];
    return doc;
  };
  const longer = (e: CadEntity): CadEntity => (e.type === 'line' ? { ...e, p2: { x: 99, y: 0 } } : e);

  it('on a layout: the sheet\'s own objects are read and changed, Model is left alone', () => {
    const doc = { ...drawing(), activeSpace: 'layout-2' };
    expect(spaceEntities(doc).map((e) => e.id)).toEqual(['p']);
    const next = mapSpaceEntities(doc, longer);
    expect(next.entities).toBe(doc.entities);
    expect(next.layouts[0]).toBe(doc.layouts[0]);
    expect((next.layouts[1].paperEntities?.[0] as { p2: { x: number } }).p2.x).toBe(99);
  });

  it('in Model: Model objects as before; a layout id that no longer exists changes nothing', () => {
    const doc = drawing();
    expect(spaceEntities(doc).map((e) => e.id)).toEqual(['m']);
    expect((mapSpaceEntities(doc, longer).entities[0] as { p2: { x: number } }).p2.x).toBe(99);
    const gone = { ...doc, activeSpace: 'layout-x' };
    expect(spaceEntities(gone)).toEqual([]);
    expect(mapSpaceEntities(gone, longer)).toBe(gone);
  });
});
