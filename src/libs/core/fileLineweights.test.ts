import { describe, expect, it } from 'vitest';
import { lineweightChoices, STANDARD_LINEWEIGHTS } from './colors';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { createBlankDocument, type CadDocument, type CadEntity } from '@core/index';

// linjetyper-bevares-01 (1): a lineweight from a file that is not one of the ten standard ones (0.05, 0.30, 0.40,
// 0.53 mm …) is offered in the lists in its place by size, so Properties and Layers show it, and a save keeps it.

describe('lineweightChoices', () => {
  it('is the standard list for a standard value, ByLayer, ByBlock, Default and Varies', () => {
    for (const v of [0.25, 1, -1, -2, -3, '*VARIES*', undefined, Number.NaN]) expect(lineweightChoices(v)).toBe(STANDARD_LINEWEIGHTS);
  });

  it('adds a file value in its place by size', () => {
    expect(lineweightChoices(0.3)).toEqual([0.09, 0.13, 0.18, 0.25, 0.3, 0.35, 0.5, 0.7, 1.0, 1.4, 2.0]);
    expect(lineweightChoices(0.05)[0]).toBe(0.05);
    expect(lineweightChoices(0.53)).toEqual([0.09, 0.13, 0.18, 0.25, 0.35, 0.5, 0.53, 0.7, 1.0, 1.4, 2.0]);
    expect(lineweightChoices(2.11).at(-1)).toBe(2.11);
    expect(lineweightChoices(0)[0]).toBe(0);
    // An option's value is the number itself, so the list's value String(0.4) finds it.
    expect(lineweightChoices(0.4).map(String)).toContain(String(0.4));
  });

  it('never changes the standard list', () => {
    lineweightChoices(0.4);
    expect(STANDARD_LINEWEIGHTS).toEqual([0.09, 0.13, 0.18, 0.25, 0.35, 0.5, 0.7, 1.0, 1.4, 2.0]);
  });
});

function docWith(values: number[]): CadDocument {
  const doc = createBlankDocument('lw-file', 'mm');
  doc.layers = [
    ...doc.layers,
    ...values.map((lw, i) => ({ ...doc.layers[0], name: `L${i}`, lineweight: lw })),
  ];
  doc.entities = values.map((lw, i) => ({
    id: `e${i}`, type: 'line', layer: `L${i}`, color: 'BYLAYER', linetype: 'BYLAYER', lineweight: lw, ltscale: 1,
    p1: { x: 0, y: i }, p2: { x: 10, y: i },
  }) as CadEntity);
  return doc;
}

describe('file lineweights survive a save', () => {
  const values = [0.05, 0.3, 0.4, 0.53, 0.15, 0.2, 1.06, 2.11];
  const lineAt = (doc: CadDocument, i: number) => doc.entities.find((e) => e.type === 'line' && Math.abs(e.p1.y - i) < 1e-9)!;
  it('DXF keeps them three times over', () => {
    let doc = docWith(values);
    for (let round = 0; round < 3; round++) doc = parseDxf(writeDxf(doc));
    for (let i = 0; i < values.length; i++) {
      expect(lineAt(doc, i).lineweight).toBeCloseTo(values[i], 9);
      expect(doc.layers.find((l) => l.name === `L${i}`)!.lineweight).toBeCloseTo(values[i], 9);
    }
  });

  it('DWG keeps them three times over', async () => {
    let doc = docWith(values);
    for (let round = 0; round < 3; round++) doc = (await parseDwg(writeDwgR2000(doc), 'again.dwg')).doc;
    for (let i = 0; i < values.length; i++) {
      expect(lineAt(doc, i).lineweight).toBeCloseTo(values[i], 9);
      expect(doc.layers.find((l) => l.name === `L${i}`)!.lineweight).toBeCloseTo(values[i], 9);
    }
  });
});

describe('a layer with lineweight Default (linjetyper-bevares-01)', () => {
  /** A received R2000 DXF: layer 0 and A on Default (-3), B without a 370 (Default too), C on 0.30. */
  const dxf = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '0', 'ENDSEC', '0', 'SECTION', '2', 'TABLES',
    '0', 'TABLE', '2', 'LAYER', '70', '4',
    '0', 'LAYER', '2', '0', '70', '0', '62', '7', '6', 'CONTINUOUS', '370', '-3',
    '0', 'LAYER', '2', 'A', '70', '0', '62', '1', '6', 'CONTINUOUS', '370', '-3',
    '0', 'LAYER', '2', 'B', '70', '0', '62', '2', '6', 'CONTINUOUS',
    '0', 'LAYER', '2', 'C', '70', '0', '62', '3', '6', 'CONTINUOUS', '370', '30',
    '0', 'ENDTAB', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LINE', '8', 'A', '10', '0', '20', '0', '30', '0', '11', '10', '21', '0', '31', '0', '0', 'ENDSEC', '0', 'EOF'].join('\n');
  const layer370 = (text: string, name: string) => {
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    for (let i = 0; i + 1 < lines.length; i += 2) {
      if (lines[i] !== '0' || lines[i + 1] !== 'LAYER') continue;
      let n = '';
      let w: string | undefined;
      for (let k = i + 2; k + 1 < lines.length && lines[k] !== '0'; k += 2) {
        if (lines[k] === '2') n = lines[k + 1];
        if (lines[k] === '370') w = lines[k + 1];
      }
      if (n === name) return w;
    }
    return undefined;
  };

  it('is drawn as 0.25 mm and saved as Default, in DXF and DWG, three times over', async () => {
    let doc = parseDxf(dxf, 'received.dxf');
    expect(doc.layers.find((l) => l.name === 'A')).toMatchObject({ lineweight: 0.25, lineweightDefault: true });
    expect(doc.layers.find((l) => l.name === 'C')?.lineweightDefault).toBeUndefined();
    for (let round = 1; round <= 3; round++) {
      const text = writeDxf(doc);
      expect([layer370(text, '0'), layer370(text, 'A'), layer370(text, 'B'), layer370(text, 'C')], `round ${round}`).toEqual(['-3', '-3', '-3', '30']);
      doc = (await parseDwg(writeDwgR2000(parseDxf(text, 'x.dxf')), 'x.dwg')).doc;
      expect(doc.layers.find((l) => l.name === 'A'), `DWG round ${round}`).toMatchObject({ lineweight: 0.25, lineweightDefault: true });
      expect(doc.layers.find((l) => l.name === 'C')?.lineweight).toBe(0.3);
    }
  });

  it('a value the user chooses is saved as chosen', () => {
    const doc = parseDxf(dxf, 'received.dxf');
    // What Layers does when another lineweight is chosen.
    const chosen = { ...doc, layers: doc.layers.map((l) => (l.name === 'A' ? { ...l, lineweight: 0.5, lineweightDefault: undefined } : l)) };
    expect(layer370(writeDxf(chosen), 'A')).toBe('50');
  });
});
