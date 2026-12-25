import { describe, expect, it } from 'vitest';
import {
  applyLegibleDimScale,
  checkDimLegibility,
  legibleDimScaleFactor,
  MIN_PRINTED_DIM_ARROW_MM,
  MIN_PRINTED_DIM_TEXT_MM,
  parsePlotScaleText,
  plotScalesForLayout,
  printedMm,
  TARGET_PRINTED_DIM_TEXT_MM,
} from './dimLegibility';
import { makeBaseProps, resolveDimStyle } from './entityOps';
import { autoLayoutNameForPaper, clearDemoTitleFields, isPristineDefaultLayout } from './paperSheet';
import { type CadDocument, type CadEntity, createBlankDocument, type LayoutConfig } from './types';
import { exportDocumentToPdf } from '@export/pdfExporter';

type Dim = Extract<CadEntity, { type: 'dimension' }>;

/** A 4 × 3 m room with two default (ISO-25) dimensions, as a user would draw it. */
function roomDoc(units: 'mm' | 'in' = 'mm'): CadDocument {
  const doc = createBlankDocument('Room', units);
  const size = units === 'mm' ? { w: 4000, h: 3000 } : { w: 160, h: 120 };
  const dim = (id: string, p1: { x: number; y: number }, p2: { x: number; y: number }, textPos: { x: number; y: number }) =>
    ({ ...makeBaseProps(doc), id, type: 'dimension', dimType: 'linear', p1, p2, textPos }) as CadEntity;
  const line = (id: string, a: { x: number; y: number }, b: { x: number; y: number }) =>
    ({ ...makeBaseProps(doc), id, type: 'line', p1: a, p2: b }) as CadEntity;
  return {
    ...doc,
    entities: [
      line('L1', { x: 0, y: 0 }, { x: size.w, y: 0 }),
      line('L2', { x: size.w, y: 0 }, { x: size.w, y: size.h }),
      line('L3', { x: size.w, y: size.h }, { x: 0, y: size.h }),
      line('L4', { x: 0, y: size.h }, { x: 0, y: 0 }),
      dim('D1', { x: 0, y: 0 }, { x: size.w, y: 0 }, { x: size.w / 2, y: -size.h / 6 }),
      dim('D2', { x: 0, y: 0 }, { x: 0, y: size.h }, { x: -size.w / 6, y: size.h / 2 }),
    ],
  };
}

const a4 = (doc: CadDocument, scale: number, extra: Partial<LayoutConfig> = {}): LayoutConfig => ({
  ...doc.layouts[0],
  paperSize: 'A4',
  orientation: 'landscape',
  scale,
  ...extra,
});

describe('dimension legibility on paper (plot pre-check)', () => {
  it('uses the documented ISO limits', () => {
    expect(MIN_PRINTED_DIM_TEXT_MM).toBe(1.8); // ISO 3098-1 smallest nominal lettering height
    expect(MIN_PRINTED_DIM_ARROW_MM).toBe(1.8);
    expect(TARGET_PRINTED_DIM_TEXT_MM).toBe(2.5);
  });

  it('computes the printed size of the default ISO-25 style at 1:1, 1:50 and 1:100', () => {
    const doc = roomDoc();
    const style = doc.dimStyle;
    expect(style).toMatchObject({ name: 'ISO-25', textHeight: 2.5, arrowSize: 2.5, scale: 1 });
    // 1:1 — 2.5 mm text, 2.5 mm arrows (ISO 3098-1 / ISO 129-1)
    expect(printedMm(style.textHeight * style.scale, 1, 1)).toBeCloseTo(2.5, 9);
    expect(printedMm(style.arrowSize * style.scale, 1, 1)).toBeCloseTo(2.5, 9);
    // 1:50 — 2.5 mm becomes 0.05 mm, arrows 0.05 mm
    expect(printedMm(style.textHeight * style.scale, 1, 50)).toBeCloseTo(0.05, 9);
    expect(printedMm(style.arrowSize * style.scale, 1, 50)).toBeCloseTo(0.05, 9);
    // 1:100 — 0.025 mm text, 0.025 mm arrows
    expect(printedMm(style.textHeight * style.scale, 1, 100)).toBeCloseTo(0.025, 9);
    expect(printedMm(style.arrowSize * style.scale, 1, 100)).toBeCloseTo(0.025, 9);
  });

  it('passes at 1:1 and warns at 1:50 and 1:100', () => {
    const doc = roomDoc();
    expect(checkDimLegibility(doc, a4(doc, 1))).toBeNull();

    const at50 = checkDimLegibility(doc, a4(doc, 50));
    expect(at50).not.toBeNull();
    expect(at50!).toMatchObject({ scale: 50, estimated: false, checked: 2, tooSmall: 2, fixFactor: 50 });
    expect(at50!.textMm).toBeCloseTo(0.05, 9);
    expect(at50!.arrowMm).toBeCloseTo(0.05, 9);

    const at100 = checkDimLegibility(doc, a4(doc, 100));
    expect(at100!).toMatchObject({ scale: 100, tooSmall: 2, fixFactor: 100 });
    expect(at100!.textMm).toBeCloseTo(0.025, 9);
  });

  it('warns exactly below 1.8 mm, not at it', () => {
    const doc = roomDoc();
    // text 2.5 × 36 / 50 = 1.8 mm; arrows 2.5 × 36 / 50 = 1.8 mm → legible
    const at = (textScale: number, arrowSize: number) =>
      checkDimLegibility({ ...doc, dimStyle: { ...doc.dimStyle, scale: textScale, arrowSize } }, a4(doc, 50));
    expect(at(36, 2.5)).toBeNull();
    expect(at(35.99, 2.5)).not.toBeNull(); // text 1.7995 mm
    expect(at(45, 2)).toBeNull(); // text 2.25 mm, arrows 1.8 mm
    expect(at(44.99, 2)).not.toBeNull(); // arrows 1.7996 mm
  });

  it('finds the smallest whole overall scale for 2.5 mm text and 1.8 mm arrows', () => {
    const iso = { textHeight: 10, arrowSize: 6 };
    expect(legibleDimScaleFactor(iso, 1, 1)).toBe(1);
    expect(legibleDimScaleFactor(iso, 1, 50)).toBe(15); // text 3.0 mm, arrows 1.8 mm
    expect(legibleDimScaleFactor(iso, 1, 100)).toBe(30);
    expect(legibleDimScaleFactor({ textHeight: 2.5, arrowSize: 2.5 }, 1, 50)).toBe(50); // classic DIMSCALE = plot scale
    expect(legibleDimScaleFactor({ textHeight: 0, arrowSize: 0 }, 1, 50)).toBeNull();
    expect(legibleDimScaleFactor(iso, 1, 0)).toBeNull();
  });

  it('one-click fix sets the overall scale, prints legibly and is a single document change', () => {
    for (const scale of [50, 100]) {
      const doc = roomDoc();
      const fixed = applyLegibleDimScale(doc, scale);
      expect(fixed).not.toBe(doc);
      expect(fixed.dimStyle.scale).toBe(scale);
      // The library entry with the same name and definition is the same style.
      expect(fixed.dimStyles!.find((s) => s.name === 'ISO-25')!.scale).toBe(fixed.dimStyle.scale);
      // Other styles are untouched.
      expect(fixed.dimStyles!.find((s) => s.name === 'ARCH-TICK')!.scale).toBe(1);
      expect(checkDimLegibility(fixed, a4(fixed, scale))).toBeNull();
      const d = fixed.entities.find((e) => e.id === 'D1') as Dim;
      const s = resolveDimStyle(d, fixed);
      expect(printedMm(s.textHeight * s.scale, 1, scale)).toBeCloseTo(2.5, 9);
      expect(printedMm(s.arrowSize * s.scale, 1, scale)).toBeCloseTo(2.5, 9);
      // Undo restores the previous document as a whole: the original is not mutated.
      expect(doc.dimStyle.scale).toBe(1);
      // Nothing to fix → unchanged reference (no empty undo step).
      expect(applyLegibleDimScale(fixed, scale)).toBe(fixed);
    }
    const doc = roomDoc();
    expect(applyLegibleDimScale(doc, 1)).toBe(doc);
  });

  it('fixes a named style and a dimension with its own scale override', () => {
    const doc = roomDoc();
    const entities = doc.entities.map((e) =>
      e.id === 'D1' ? ({ ...e, styleName: 'ARCH-TICK' } as CadEntity) : e.id === 'D2' ? ({ ...e, dimScale: 2 } as CadEntity) : e,
    );
    const fixed = applyLegibleDimScale({ ...doc, entities }, 50);
    const arch = fixed.dimStyles!.find((s) => s.name === 'ARCH-TICK')!;
    // ARCH-TICK: text 3, tick 2.125 → max(2.5·50/3, 1.8·50/2.125) = ceil(42.35) = 43
    expect(arch.scale).toBe(43);
    expect((fixed.entities.find((e) => e.id === 'D2') as Dim).dimScale).toBe(50);
    expect(fixed.dimStyle.scale).toBe(1); // no dimension used the current style directly
    expect(checkDimLegibility(fixed, a4(fixed, 50))).toBeNull();
  });

  it('ignores dimensions on hidden or non-printing layers', () => {
    const doc = roomDoc();
    expect(doc.layers.find((l) => l.name === 'DEFPOINTS')!.printable).toBe(false);
    const onDefpoints = { ...doc, entities: doc.entities.map((e) => (e.type === 'dimension' ? { ...e, layer: 'DEFPOINTS' } : e)) };
    expect(checkDimLegibility(onDefpoints, a4(doc, 50))).toBeNull();
    const hidden = { ...doc, entities: doc.entities.map((e) => (e.type === 'dimension' ? { ...e, visible: false } : e)) };
    expect(checkDimLegibility(hidden, a4(doc, 50))).toBeNull();
  });

  it('converts drawing units: inch drawing at 1:48', () => {
    const doc = roomDoc('in');
    // ANSI-IN text 0.125 in = 3.175 mm at 1:1 → 0.066 mm at 1:48
    const r = checkDimLegibility(doc, a4(doc, 48));
    expect(r!.textMm).toBeCloseTo((0.125 * 25.4) / 48, 9);
    expect(r!.fixFactor).toBe(Math.ceil((2.5 * 48) / (0.125 * 25.4)));
  });

  it('estimates Fit to paper and checks viewports and tiled prints by their own scales', () => {
    const doc = roomDoc();
    const fit = plotScalesForLayout(doc, a4(doc, 0));
    expect(fit).toHaveLength(1);
    expect(fit[0].estimated).toBe(true);
    // A 4.67 m extent on the ~274 mm wide A4 drawing window is roughly 1:19.
    expect(fit[0].scale).toBeGreaterThan(15);
    expect(fit[0].scale).toBeLessThan(30);
    expect(checkDimLegibility(doc, a4(doc, 0))!.estimated).toBe(true);

    expect(plotScalesForLayout(doc, a4(doc, 50, { tiledPrint: true, tileScale: 1 }))).toEqual([{ scale: 1, estimated: false }]);
    const vps = plotScalesForLayout(doc, a4(doc, 0, {
      viewports: [
        { id: 'v1', x: 10, y: 10, width: 100, height: 80, camera: { x: 0, y: 0, zoom: 1 }, scale: 20, locked: false, frozenLayers: [] },
        { id: 'v2', x: 120, y: 10, width: 100, height: 80, camera: { x: 0, y: 0, zoom: 1 }, scale: 100, locked: false, frozenLayers: [] },
      ],
    }));
    expect(vps.map((s) => s.scale)).toEqual([20, 100]);
    expect(checkDimLegibility(doc, a4(doc, 0, { viewports: [{ id: 'v', x: 10, y: 10, width: 100, height: 80, camera: { x: 0, y: 0, zoom: 1 }, scale: 100, locked: false, frozenLayers: [] }] }))!.scale).toBe(100);
  });

  it('uses viewport transform and docUnitToMm for too-large warnings on rotated 1:50 and inch viewports', () => {
    // 1) Rotated viewport at 1:50 in mm: legible at scale 50 (2.5 mm on paper), tooLarge at scale 200 (10 mm on paper).
    const mmDoc = roomDoc();
    const rot50Vp = {
      id: 'vp-rot-50',
      x: 20,
      y: 20,
      width: 240,
      height: 150,
      camera: { x: 2335, y: 1500, zoom: 1 },
      scale: 50,
      viewTwistAngle: 30,
      locked: false,
      frozenLayers: [],
    };
    const mmOk = { ...mmDoc, dimStyle: { ...mmDoc.dimStyle, textHeight: 2.5, arrowSize: 2.5, scale: 50 } };
    expect(checkDimLegibility(mmOk, a4(mmOk, 0, { viewports: [rot50Vp] }))).toBeNull();

    const mmHuge = { ...mmDoc, dimStyle: { ...mmDoc.dimStyle, textHeight: 2.5, arrowSize: 2.5, scale: 200 } };
    const hugeRes = checkDimLegibility(mmHuge, a4(mmHuge, 0, { viewports: [rot50Vp] }));
    expect(hugeRes).not.toBeNull();
    expect(hugeRes!.status).toBe('tooLarge');
    expect(hugeRes!.textMm).toBeCloseTo(10, 4);
    expect(hugeRes!.fixFactor).toBe(50);
    const mmFixed = applyLegibleDimScale(mmHuge, hugeRes!.scale);
    expect(checkDimLegibility(mmFixed, a4(mmFixed, 0, { viewports: [rot50Vp] }))).toBeNull();

    // 2) Rotated Fit viewport in inches (exercises computeViewportModelTransform + fitPlotViewport + docUnitToMm):
    //    4 x 3 in plate in a 150 x 120 mm rotated viewport -> ~1:1.1 fit scale.
    const baseIn = createBlankDocument('InchPlate', 'in');
    const inEntities = [
      { ...makeBaseProps(baseIn), id: 'w1', type: 'line' as const, layer: '0', p1: { x: 0, y: 0 }, p2: { x: 4, y: 0 } },
      { ...makeBaseProps(baseIn), id: 'w2', type: 'line' as const, layer: '0', p1: { x: 4, y: 0 }, p2: { x: 4, y: 3 } },
      { ...makeBaseProps(baseIn), id: 'w3', type: 'line' as const, layer: '0', p1: { x: 4, y: 3 }, p2: { x: 0, y: 3 } },
      { ...makeBaseProps(baseIn), id: 'w4', type: 'line' as const, layer: '0', p1: { x: 0, y: 3 }, p2: { x: 0, y: 0 } },
      {
        ...makeBaseProps(baseIn),
        id: 'd1',
        type: 'dimension' as const,
        layer: 'DIMENSIONS',
        dimType: 'linear' as const,
        p1: { x: 0, y: 0 },
        p2: { x: 4, y: 0 },
        textPos: { x: 2, y: -0.5 },
        linearDir: 'horizontal' as const,
      },
    ];
    const rotInVp = {
      id: 'vp-rot-in',
      x: 20,
      y: 20,
      width: 150,
      height: 120,
      camera: { x: 2, y: 1.5, zoom: 1 },
      scale: 0,
      viewTwistAngle: 35,
      locked: false,
      frozenLayers: [],
    };
    // Default ANSI-IN (0.125 in = 3.175 mm) at ~1:1.3 fit -> ~2.4 mm on paper -> NO warning
    const inOk: CadDocument = { ...baseIn, entities: inEntities };
    expect(checkDimLegibility(inOk, a4(inOk, 0, { viewports: [rotInVp] }))).toBeNull();

    // Oversized inch dim scale (scale 5 -> 0.625 in = 15.875 mm -> >10 mm on paper) -> warns tooLarge and fixes cleanly
    const inHuge: CadDocument = {
      ...baseIn,
      dimStyle: { ...baseIn.dimStyle, scale: 5 },
      dimStyles: [{ ...baseIn.dimStyle, scale: 5 }],
      entities: inEntities,
    };
    const inHugeRes = checkDimLegibility(inHuge, a4(inHuge, 0, { viewports: [rotInVp] }));
    expect(inHugeRes).not.toBeNull();
    expect(inHugeRes!.status).toBe('tooLarge');
    expect(inHugeRes!.estimated).toBe(true);
    expect(inHugeRes!.textMm).toBeGreaterThan(8);
    expect(inHugeRes!.fixFactor).not.toBeNull();
    const inFixed = applyLegibleDimScale(inHuge, inHugeRes!.scale);
    expect(checkDimLegibility(inFixed, a4(inFixed, 0, { viewports: [rotInVp] }))).toBeNull();
  });
});

describe('plot title block and sheet name', () => {
  it('new sheets carry no demo title-block text', () => {
    for (const units of ['mm', 'in'] as const) {
      for (const layout of createBlankDocument('A', units).layouts) {
        expect(layout.author).toBe('');
        expect(layout.drawingNumber).toBe('');
        expect(layout.revision).toBe('');
        expect(isPristineDefaultLayout(layout)).toBe(true);
      }
    }
  });

  it('clears the old demo author/number/revision but keeps what the user typed', () => {
    expect(clearDemoTitleFields({ author: 'Desk2D User', drawingNumber: 'DWG-001', revision: 'A' })).toEqual({ author: '', drawingNumber: '', revision: '' });
    expect(clearDemoTitleFields({ author: 'Desk2D', drawingNumber: 'DWG-003', revision: 'A' })).toEqual({ author: '', drawingNumber: '', revision: '' });
    expect(clearDemoTitleFields({ author: 'Desk2D User', drawingNumber: 'K-17', revision: 'C' })).toEqual({ author: '', drawingNumber: 'K-17', revision: 'C' });
    const own = { author: 'Ole', drawingNumber: 'DWG-001', revision: 'A' };
    expect(clearDemoTitleFields(own)).toBe(own);
  });

  it('an auto sheet name follows its paper size; a typed name never changes', () => {
    expect(autoLayoutNameForPaper('Layout 1 (A3)', 'A4')).toBe('Layout 1 (A4)');
    expect(autoLayoutNameForPaper('Layout 2 (A4)', 'Letter')).toBe('Layout 2 (Letter)');
    expect(autoLayoutNameForPaper('Layout 1 (A3)', 'A3')).toBe('Layout 1 (A3)');
    expect(autoLayoutNameForPaper('Ground floor (A3)', 'A4')).toBe('Ground floor (A3)');
    expect(autoLayoutNameForPaper('Layout 1 (plan)', 'A4')).toBe('Layout 1 (plan)');
    const renamed = { ...createBlankDocument('A', 'mm').layouts[0], paperSize: 'A4' as const, name: 'Layout 1 (A4)' };
    // A resized auto sheet is still the user's sheet, even after its name followed the paper.
    expect(isPristineDefaultLayout(renamed)).toBe(false);
  });

  it('reads the plot scale as 50 or 1:50 and flags anything else', () => {
    expect(parsePlotScaleText('50')).toBe(50);
    expect(parsePlotScaleText('1:50')).toBe(50);
    expect(parsePlotScaleText(' 1 : 100 ')).toBe(100);
    expect(parsePlotScaleText('1/20')).toBe(20);
    expect(parsePlotScaleText('12,5')).toBe(12.5);
    expect(parsePlotScaleText('0')).toBe(0);
    for (const bad of ['', '1:', 'abc', '2:50', '-5', '1:50:2']) expect(parsePlotScaleText(bad)).toBeNull();
  });

  it('the A4 PDF footer names the A4 sheet and prints no demo title-block text', () => {
    const doc = roomDoc();
    const legacy: LayoutConfig = { ...a4(doc, 50), name: 'Layout 1 (A3)', author: 'Desk2D User', drawingNumber: 'DWG-001', revision: 'A' };
    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, legacy));
    expect(pdf).toMatch(/Layout 1 \\?\(A4\\?\)/);
    expect(pdf).not.toMatch(/Layout 1 \\?\(A3\\?\)/);
    expect(pdf).not.toContain('Desk2D User');
    expect(pdf).not.toContain('DWG-001');
    expect(pdf).not.toContain('REV A');
  });
});
