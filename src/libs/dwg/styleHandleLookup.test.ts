import { describe, expect, it } from 'vitest';
import { applyTextStyleToDoc, createBlankDocument, makeBaseProps, type TextEntity } from '@core/index';
import { writeDwgR2000 } from './r2000Writer';
import { extractDwgAcadStyleXdata, parseDwg, resolveDwgStyleExtra } from './reader';

describe('DWG R2000 STYLE extras handle lookup & ACAD XDATA normalization', () => {
  it('matches hex H:<handle> entry when rawTs.handle is decimal number or bigint (e.g. 34 -> H:22)', () => {
    const map = new Map([
      ['H:22', { textSize: 6, fontFile: 'consola.ttf' }],
      ['H:A', { textSize: 0, fontFile: 'georgia.ttf' }],
    ]);
    // No N: entry in map — lookup MUST succeed via H: hex handle!
    const fromNum = resolveDwgStyleExtra(34, 'TechMono', map);
    expect(fromNum).toEqual({ textSize: 6, fontFile: 'consola.ttf' });

    const fromBigInt = resolveDwgStyleExtra(34n, 'TechMono', map);
    expect(fromBigInt).toEqual({ textSize: 6, fontFile: 'consola.ttf' });

    const fromTen = resolveDwgStyleExtra(10, 'SerifStyle', map);
    expect(fromTen).toEqual({ textSize: 0, fontFile: 'georgia.ttf' });

    const fromPaddedHex = resolveDwgStyleExtra('0022', 'TechMono', map);
    expect(fromPaddedHex).toEqual({ textSize: 6, fontFile: 'consola.ttf' });
  });

  it('extracts ACAD TrueType family and flags even when LibreDWG decodes appName as wide UTF-16 pairs', () => {
    // Little-endian UTF-16 pairs of ASCII "ACAD": (0x41,0x43)->0x4341, (0x41,0x44)->0x4441
    const garbledAcad = String.fromCharCode(0x4341, 0x4441);
    const res = extractDwgAcadStyleXdata(
      [{ appName: garbledAcad, value: [{ code: 1000, value: 'Consolas' }, { code: 1071, value: 0x03000031 }] }],
      '',
    );
    expect(res.ttFamily).toBe('Consolas');
    expect(res.ttFlags).toBe(0x03000031);
  });

  it('preserves TechMono fontFamily, widthFactor, obliqueDeg, bold and italic across DWG R2000 round-trip', async () => {
    let doc = createBlankDocument('DwgStyleRoundTrip', 'mm');
    doc = applyTextStyleToDoc(
      doc,
      {
        name: 'TechMono',
        fontFamily: 'mono',
        height: 0,
        widthFactor: 0.85,
        obliqueDeg: 10,
        bold: true,
        italic: true,
      },
      true,
    );
    const txt: TextEntity = {
      ...makeBaseProps(doc),
      type: 'text',
      position: { x: 0, y: 0 },
      text: 'Units: mm',
      height: 5,
      rotation: 0,
      align: 'left',
      styleName: 'TechMono',
      fontFamily: 'mono',
      widthFactor: 0.85,
      obliqueDeg: 10,
      bold: true,
      italic: true,
    };
    doc = { ...doc, entities: [txt] };
    const { doc: reopened } = await parseDwg(writeDwgR2000(doc));
    const st = reopened.textStyles?.find((s) => s.name === 'TechMono');
    expect(st).toBeDefined();
    expect(st!.fontFamily).toBe('mono');
    expect(st!.widthFactor).toBeCloseTo(0.85, 4);
    expect(st!.obliqueDeg).toBeCloseTo(10, 2);
    expect(st!.bold).toBe(true);
    expect(st!.italic).toBe(true);
  });
});
