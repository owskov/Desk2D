import { describe, expect, it } from 'vitest';
import {
  ARIAL_CAP_EM,
  createBlankDocument,
  createId,
  makeBaseProps,
  type CadUnit,
  type MTextEntity,
  type TextEntity,
} from '@core/index';
import { exportDocumentToSvg } from './svgExporter';
import { importSvgToCadDocument } from './svgImporter';

/** Room labels as web floor-plan editors export them: style on the group, name and area as two tspan lines. */
const PLAN_SVG = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
  <g id="labels" font-family="Arial" font-size="24" text-anchor="middle">
    <text x="100" y="100">Living room<tspan x="100" dy="28">43.7 m²</tspan></text>
    <text x="300" y="100"><tspan x="300" y="100">Bedroom</tspan><tspan x="300" dy="1.25em">28.9 m²</tspan></text>
    <text x="50" y="250" font-size="12" text-anchor="start">Area 72.6 m<tspan baseline-shift="super">2</tspan></text>
  </g>
</svg>`;

const PX = 25.4 / 96;

describe('SVG text import', () => {
  const texts = () =>
    importSvgToCadDocument(PLAN_SVG, 'plan', { targetUnits: 'mm' }).doc.entities.filter(
      (e): e is TextEntity => e.type === 'text',
    );

  it('keeps tspan lines apart and places each line at its own position', () => {
    const t = texts();
    expect(t.map((e) => e.text)).toEqual(['Living room', '43.7 m²', 'Bedroom', '28.9 m²', 'Area 72.6 m2']);
    const [living, livingArea, bed, bedArea] = t;
    expect(livingArea.position.x).toBeCloseTo(living.position.x, 6);
    expect(living.position.y - livingArea.position.y).toBeCloseTo(28 * PX, 6);
    expect(bed.position.y - bedArea.position.y).toBeCloseTo(1.25 * 24 * PX, 6);
  });

  it('converts foreign SVG em font-size to CAD cap height and inherits from enclosing group', () => {
    const t = texts();
    expect(t[0].height).toBeCloseTo(24 * PX * ARIAL_CAP_EM, 6);
    expect(t[0].align).toBe('center');
    // The text's own attributes still win.
    expect(t[4].height).toBeCloseTo(12 * PX * ARIAL_CAP_EM, 6);
    expect(t[4].align).toBe('left');
  });

  it.each<[CadUnit, number, number]>([
    ['mm', 6, 3],
    ['cm', 0.6, 3],
    ['m', 0.006, 4],
    ['in', 0.25, 3],
  ])('keeps Desk2D SVGOUT -> SVGIMPORT text height stable over 3 roundtrips in %s', (units, height, digits) => {
    let doc = createBlankDocument('rt', units);
    const span = units === 'm' ? 0.1 : units === 'in' ? 4 : units === 'cm' ? 10 : 100;
    doc.entities.push(
      { ...makeBaseProps(doc), id: createId(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: span, y: 0 } },
      {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'text',
        position: { x: span * 0.1, y: span * 0.2 },
        text: 'CAP6MM',
        height,
        rotation: 0,
        align: 'left',
      },
    );
    for (let round = 0; round < 3; round++) {
      const svg = exportDocumentToSvg(doc, { padding: 0 });
      doc = importSvgToCadDocument(svg, 'rt', { targetUnits: units }).doc;
      const t = doc.entities.find((e): e is TextEntity => e.type === 'text' && e.text === 'CAP6MM');
      expect(t).toBeDefined();
      expect(t!.height).toBeCloseTo(height, digits);
    }
  });

  it('preserves height for Desk2D serif, mono, rotated, oblique, widthFactor and multi-line MTEXT roundtrips', () => {
    const doc = createBlankDocument('styles', 'mm');
    const base = makeBaseProps(doc);
    doc.entities.push(
      { ...base, id: createId(), type: 'text', position: { x: 0, y: 0 }, text: 'SERIF', height: 6, rotation: 0, align: 'left', fontFamily: 'serif' },
      { ...base, id: createId(), type: 'text', position: { x: 0, y: 20 }, text: 'MONO', height: 6, rotation: 0, align: 'left', fontFamily: 'mono' },
      { ...base, id: createId(), type: 'text', position: { x: 0, y: 40 }, text: 'ROT30', height: 6, rotation: Math.PI / 6, align: 'left' },
      { ...base, id: createId(), type: 'text', position: { x: 0, y: 60 }, text: 'OBLWF', height: 6, rotation: Math.PI / 4, align: 'left', widthFactor: 1.4, obliqueDeg: 15 },
      {
        ...base,
        id: createId(),
        type: 'mtext',
        position: { x: 0, y: 100 },
        text: 'FIRST\nSECOND',
        height: 5,
        width: 80,
        rotation: 0,
      } as MTextEntity,
    );
    const svg = exportDocumentToSvg(doc, { padding: 5 });
    const imported = importSvgToCadDocument(svg, 'styles', { targetUnits: 'mm' }).doc.entities.filter(
      (e): e is TextEntity => e.type === 'text',
    );
    const byText = (s: string) => imported.find((e) => e.text === s)!;
    expect(byText('SERIF').height).toBeCloseTo(6, 3);
    expect(byText('MONO').height).toBeCloseTo(6, 3);
    expect(byText('ROT30').height).toBeCloseTo(6, 3);
    expect(byText('ROT30').rotation).toBeCloseTo(Math.PI / 6, 4);
    expect(byText('OBLWF').height).toBeCloseTo(6, 3);
    expect(byText('OBLWF').rotation).toBeCloseTo(Math.PI / 4, 4);
    expect(byText('FIRST').height).toBeCloseTo(5, 3);
    expect(byText('SECOND').height).toBeCloseTo(5, 3);
    expect(byText('FIRST').position.y - byText('SECOND').position.y).toBeGreaterThan(byText('FIRST').height * 1.4);
  });

  it('does not inflate inch or meter tspan lines to 0.5 drawing units (no overlap)', () => {
    const inchSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="2in" viewBox="0 0 400 200">
  <text x="100" y="100" font-size="20"><tspan x="100" dy="0">LINE1</tspan><tspan x="100" dy="24">LINE2</tspan></text>
</svg>`;
    const inTexts = importSvgToCadDocument(inchSvg, 'ext-in', { targetUnits: 'in' }).doc.entities.filter(
      (e): e is TextEntity => e.type === 'text',
    );
    expect(inTexts).toHaveLength(2);
    const expectedIn = 0.2 * ARIAL_CAP_EM;
    expect(inTexts[0].height).toBeCloseTo(expectedIn, 4);
    expect(inTexts[1].height).toBeCloseTo(expectedIn, 4);
    const gap = inTexts[0].position.y - inTexts[1].position.y;
    expect(gap).toBeCloseTo(0.24, 4);
    expect(gap).toBeGreaterThan(inTexts[0].height);
  });

  it('scales text height inside scaled and rotated groups and guards zero in mm', () => {
    const scaledSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="200mm" height="200mm" viewBox="0 0 200 200">
  <g transform="scale(2)">
    <text x="10" y="20" font-size="10">BIG</text>
  </g>
  <g transform="scale(0.5)">
    <text x="20" y="40" font-size="20"><tspan x="20" dy="0">HALF1</tspan><tspan x="20" dy="24">HALF2</tspan></text>
  </g>
  <g transform="translate(50,50) rotate(-30) scale(1.5)">
    <text x="0" y="0" font-size="10">ROTSCL</text>
  </g>
  <g transform="scale(0)">
    <text x="0" y="0" font-size="10">ZERO</text>
  </g>
</svg>`;
    const mmTexts = importSvgToCadDocument(scaledSvg, 'scaled', { targetUnits: 'mm' }).doc.entities.filter(
      (e): e is TextEntity => e.type === 'text',
    );
    const byText = (s: string) => mmTexts.find((e) => e.text === s)!;
    expect(byText('BIG').height).toBeCloseTo(20 * ARIAL_CAP_EM, 4);
    expect(byText('HALF1').height).toBeCloseTo(10 * ARIAL_CAP_EM, 4);
    expect(byText('HALF2').height).toBeCloseTo(10 * ARIAL_CAP_EM, 4);
    const halfGap = byText('HALF1').position.y - byText('HALF2').position.y;
    expect(halfGap).toBeCloseTo(12, 4);
    expect(halfGap).toBeGreaterThan(byText('HALF1').height);
    expect(byText('ROTSCL').height).toBeCloseTo(15 * ARIAL_CAP_EM, 4);
    expect(byText('ROTSCL').rotation).toBeCloseTo(Math.PI / 6, 4);
    expect(byText('ZERO').height).toBeGreaterThan(0);
    expect(byText('ZERO').height).toBeLessThan(0.05);

    // Same zero guard in inches must be in mm (<= 0.01 mm ≈ 0.0004 in), never 0.5 in.
    const inZero = importSvgToCadDocument(scaledSvg, 'scaled-in', { targetUnits: 'in' }).doc.entities.find(
      (e): e is TextEntity => e.type === 'text' && e.text === 'ZERO',
    )!;
    expect(inZero.height).toBeGreaterThan(0);
    expect(inZero.height).toBeLessThan(0.002);
  });
});
