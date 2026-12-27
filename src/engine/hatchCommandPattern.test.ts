import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type HatchEntity } from '@core/index';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

function docWithBox(): CadDocument {
  const doc = createBlankDocument('HatchPatCli', 'mm');
  doc.settings.hatchPattern = 'ANSI31';
  doc.entities = [
    {
      ...makeBaseProps(doc),
      id: 'box-1',
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 0, y: 0, bulge: 0 },
        { x: 100, y: 0, bulge: 0 },
        { x: 100, y: 80, bulge: 0 },
        { x: 0, y: 80, bulge: 0 },
      ],
    },
  ];
  return doc;
}

describe('pdf-fyld-visning-01 (Point C): HATCH -> P -> pattern name on CLI', () => {
  it.each(['SOLID', 'solid', 'Solid'])('sets built-in SOLID fill (no customPatternName) for "%s"', (typed) => {
    let doc = docWithBox();
    let st = startCommand('HATCH', doc, new Set()).nextState!;

    const pRes = handleCommandInput(st, 'P', doc, null, 2);
    st = pRes.nextState!;
    expect(st.mode).toBe('WAIT_PAT');

    const patRes = handleCommandInput(st, typed, doc, null, 2);
    if (patRes.docPatch) doc = patRes.docPatch(doc);
    st = patRes.nextState!;
    expect(st.mode).toBeUndefined();
    expect(st.pendingText).toBeUndefined();
    expect(doc.settings.hatchPattern).toBe('SOLID');

    const clickRes = handleCommandPoint(st, { x: 50, y: 40 }, doc, 2);
    expect(clickRes.docPatch).toBeDefined();
    doc = clickRes.docPatch!(doc);
    const hatch = doc.entities.find((e): e is HatchEntity => e.type === 'hatch');
    expect(hatch).toBeDefined();
    expect(hatch!.pattern).toBe('SOLID');
    expect(hatch!.customPatternName).toBeUndefined();
  });

  it.each([
    ['cross', 'CROSS'],
    ['ansi37', 'ANSI37'],
    ['ar-brick', 'AR-BRICK'],
  ] as const)('sets built-in pattern "%s" -> %s (case-insensitive) without customPatternName', (typed, canonical) => {
    let doc = docWithBox();
    doc.settings.hatchPattern = 'SOLID';
    let st = startCommand('HATCH', doc, new Set()).nextState!;
    st = handleCommandInput(st, 'PATTERN', doc, null, 2).nextState!;
    const patRes = handleCommandInput(st, typed, doc, null, 2);
    if (patRes.docPatch) doc = patRes.docPatch(doc);
    st = patRes.nextState!;
    expect(doc.settings.hatchPattern).toBe(canonical);
    expect(st.pendingText).toBeUndefined();

    const clickRes = handleCommandPoint(st, { x: 50, y: 40 }, doc, 2);
    doc = clickRes.docPatch!(doc);
    const hatch = doc.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(hatch.pattern).toBe(canonical);
    expect(hatch.customPatternName).toBeUndefined();
  });

  it('selects a loaded custom .PAT pattern (case-insensitive) even when current hatchPattern was SOLID', () => {
    let doc = docWithBox();
    doc.settings.hatchPattern = 'SOLID';
    doc.customHatchPatterns = [
      { name: 'MYDIAG', description: '45 deg', lines: [{ angleDeg: 45, originX: 0, originY: 0, deltaX: 0, deltaY: 5, dashes: [] }] },
    ];
    let st = startCommand('HATCH', doc, new Set()).nextState!;
    st = handleCommandInput(st, 'P', doc, null, 2).nextState!;
    const patRes = handleCommandInput(st, 'mydiag', doc, null, 2);
    if (patRes.docPatch) doc = patRes.docPatch(doc);
    st = patRes.nextState!;
    expect(st.mode).toBe('WAIT_PAT_SCALE');
    expect(st.pendingText).toBe('MYDIAG');

    const clickRes = handleCommandPoint(st, { x: 50, y: 40 }, doc, 2);
    doc = clickRes.docPatch!(doc);
    const hatch = doc.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(hatch.customPatternName).toBe('MYDIAG');
    expect(hatch.pattern).not.toBe('SOLID');
  });

  it('rejects an unknown pattern name with a clear message instead of creating an invisible custom hatch', () => {
    const doc = docWithBox();
    let st = startCommand('HATCH', doc, new Set()).nextState!;
    st = handleCommandInput(st, 'P', doc, null, 2).nextState!;

    const badRes = handleCommandInput(st, 'DOESNOTEXIST', doc, null, 2);
    expect(badRes.nextState?.mode).toBe('WAIT_PAT');
    expect(badRes.nextState?.pendingText).toBeUndefined();
    expect(badRes.logs?.some((l) => /DOESNOTEXIST/i.test(l) && /SOLID/i.test(l))).toBe(true);
    expect(badRes.docPatch).toBeUndefined();
  });
});
