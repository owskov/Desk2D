import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  applyLegibleDimScale,
  checkDimLegibility,
  MAX_PRINTED_DIM_TEXT_MM,
  MIN_PRINTED_DIM_TEXT_MM,
  printedMm,
  TARGET_PRINTED_DIM_TEXT_MM,
} from './dimLegibility';
import { createEmptyFloorPlanSheetMm } from './drawingTemplates';
import { makeBaseProps } from './entityOps';
import { createFloorPlanSample } from './samples';
import { createBlankDocument, createDefaultDimStyle, createDefaultSettings, type CadDocument, type CadEntity } from './types';
import {
  adaptDrawingSizesToUnit,
  applyUnitChange,
  hasExistingDimensions,
} from './unitStyleDefaults';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { writeDwgR2000WithReport } from '@dwg/r2000Writer';
import { parseDwg } from '@dwg/reader';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { QuickSetup } from '../../components/QuickSetup';

function withLinearDim(doc: CadDocument, length: number): CadDocument {
  const base = makeBaseProps(doc);
  const dim: CadEntity = {
    ...base,
    id: 'dim-1',
    layer: 'DIMENSIONS',
    type: 'dimension',
    dimType: 'linear',
    p1: { x: 0, y: 0 },
    p2: { x: length, y: 0 },
    textPos: { x: length / 2, y: length * 0.2 },
    linearDir: 'horizontal',
  };
  const line: CadEntity = {
    ...base,
    id: 'line-1',
    layer: '0',
    type: 'line',
    p1: { x: 0, y: 0 },
    p2: { x: length, y: 0 },
  };
  return { ...doc, entities: [line, dim] };
}

describe('maal-standard-01: 2.5 mm ISO defaults, unit-matched sizes, DIMSCALE and PDF too-large check', () => {
  it('1) new blank mm drawing uses 2.5 mm ISO dimension defaults and matching TEXT/LEADER sizes', () => {
    const doc = createBlankDocument('Plate', 'mm');
    expect(doc.dimStyle).toMatchObject({
      name: 'ISO-25',
      textHeight: 2.5,
      arrowSize: 2.5,
      extOffset: 0.625,
      extExtend: 1.25,
      scale: 1,
    });
    expect(doc.settings.textHeight).toBe(3.5);

    const textStart = startCommand('TEXT', doc, new Set());
    expect(textStart.nextState?.numbers?.[0]).toBe(3.5);
    expect(textStart.nextState?.prompt).toContain('Height=3.5');

    // LEADER in blank 1:1 mm drawing uses 2.5 mm text & arrow
    let st = startCommand('LEADER', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 10, y: 10 }, doc, 2).nextState!;
    st = handleCommandPoint(st, { x: 30, y: 20 }, doc, 2).nextState!;
    st = handleCommandInput(st, 'TEXT', doc, null, 2).nextState!;
    const res = handleCommandInput(st, 'Ø8 THRU', doc, null, 2);
    const updated = res.docPatch!(doc);
    const leader = updated.entities.find((e) => e.type === 'leader');
    expect(leader?.type === 'leader' && leader.textHeight).toBeCloseTo(2.5, 6);
    expect(leader?.type === 'leader' && leader.arrowSize).toBeCloseTo(2.5, 6);
  });

  it('2) building templates keep legible 1:50 paper sizes using dimStyle.scale, including LEADER', () => {
    const emptyPlan = createEmptyFloorPlanSheetMm('Plan');
    expect(emptyPlan.dimStyle.scale).toBe(50);
    expect(emptyPlan.dimStyle.textHeight).toBe(3.2);
    expect(emptyPlan.dimStyle.arrowSize).toBe(2.0);
    const planWithDim = withLinearDim(emptyPlan, 5000);
    expect(checkDimLegibility(planWithDim, planWithDim.layouts[0])).toBeNull();

    // LEADER in 1:50 floor plan multiplies by dimStyle.scale (3.2 * 50 = 160 mm model -> 3.2 mm paper)
    let st = startCommand('LEADER', emptyPlan, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 0 }, emptyPlan, 20).nextState!;
    st = handleCommandPoint(st, { x: 500, y: 500 }, emptyPlan, 20).nextState!;
    st = handleCommandInput(st, 'TEXT', emptyPlan, null, 20).nextState!;
    const leaderDoc = handleCommandInput(st, 'WALL', emptyPlan, null, 20).docPatch!(emptyPlan);
    const leader = leaderDoc.entities.find((e) => e.type === 'leader');
    expect(leader?.type === 'leader' && leader.textHeight).toBeCloseTo(160, 4);
    expect(leader?.type === 'leader' && leader.arrowSize).toBeCloseTo(100, 4);

    // Architectural floor plan sample uses dimStyle.scale = 50 rather than hardcoded 160 mm textHeight
    const sample = createFloorPlanSample();
    expect(sample.dimStyle.scale).toBe(50);
    expect(sample.dimStyle.textHeight).toBe(3.2);
    expect(sample.dimStyle.arrowSize).toBe(2.0);
    expect(checkDimLegibility(sample, sample.layouts[0])).toBeNull();
  });

  it('3a) QuickSetup offers m and cm choices in compact welcome mode', () => {
    const html = renderToStaticMarkup(createElement(QuickSetup, {
      value: {
        drawing: 'blank-mm',
        units: 'mm',
        theme: 'dark',
        language: 'en',
        configured: false,
        welcomeConfirmed: false,
        hideWelcome: false,
      },
      manual: false,
      onChange: () => {},
      onAccept: () => {},
      onDismiss: () => {},
      onSkip: () => {},
      usageCounterEnabled: false,
      onDisableUsage: () => {},
    }));
    expect(html).toContain('value="m"');
    expect(html).toContain('value="cm"');
  });

  it('3b) m and cm blank drawings and empty-drawing unit switches adapt dims, text, grid, OFFSET, and LENGTHEN', () => {
    const mDoc = createBlankDocument('Site', 'm');
    expect(mDoc.dimStyle).toMatchObject({ name: 'ISO-M', textHeight: 0.25, arrowSize: 0.25, extOffset: 0.0625, extExtend: 0.125, scale: 1 });
    expect(mDoc.settings.textHeight).toBe(0.35);
    expect(mDoc.settings.gridSpacing).toBe(0.5);
    expect(mDoc.settings.snapSpacing).toBe(0.1);
    expect(mDoc.settings.offsetDist).toBeLessThanOrEqual(0.5);
    expect(startCommand('LENGTHEN', mDoc, new Set()).nextState?.numbers?.[0]).toBe(0.25);

    const cmDoc = createBlankDocument('Room', 'cm');
    expect(cmDoc.dimStyle).toMatchObject({ name: 'ISO-CM', textHeight: 0.25, arrowSize: 0.25, extOffset: 0.0625, extExtend: 0.125, scale: 1 });
    expect(cmDoc.settings.textHeight).toBe(0.35);
    expect(cmDoc.settings.gridSpacing).toBe(1);
    expect(cmDoc.settings.snapSpacing).toBe(0.5);
    expect(cmDoc.settings.offsetDist).toBe(1);
    expect(startCommand('LENGTHEN', cmDoc, new Set()).nextState?.numbers?.[0]).toBe(2.5);

    // Switching an empty mm drawing to m adapts dimStyle, textHeight, grid, offsetDist and camera automatically
    const emptyMm = createBlankDocument('Empty', 'mm');
    const switched = applyUnitChange(emptyMm, { units: 'm' });
    expect(switched.needsStylePrompt).toBe(false);
    expect(switched.doc.settings.units).toBe('m');
    expect(switched.doc.dimStyle.name).toBe('ISO-M');
    expect(switched.doc.dimStyle.textHeight).toBe(0.25);
    expect(switched.doc.settings.textHeight).toBe(0.35);
    expect(switched.doc.settings.gridSpacing).toBe(0.5);
    expect(switched.doc.settings.offsetDist).toBeLessThanOrEqual(0.5);
    expect(switched.doc.camera.zoom).toBe(80);
  });

  it('3c) switching units on a drawing with existing dimensions never changes them without one-click choice', () => {
    const docWithDims = withLinearDim(createBlankDocument('Part', 'mm'), 90);
    expect(hasExistingDimensions(docWithDims)).toBe(true);

    const switched = applyUnitChange(docWithDims, { units: 'm' });
    expect(switched.needsStylePrompt).toBe(true);
    expect(switched.doc.settings.units).toBe('m');
    // Existing dimStyle is preserved unchanged until the user chooses the one-click action
    expect(switched.doc.dimStyle.name).toBe('ISO-25');
    expect(switched.doc.dimStyle.textHeight).toBe(2.5);

    // One-click adaptation updates dimStyle, textHeight, grid and offsetDist cleanly
    const adapted = adaptDrawingSizesToUnit(switched.doc);
    expect(adapted.dimStyle.name).toBe('ISO-M');
    expect(adapted.dimStyle.textHeight).toBe(0.25);
    expect(adapted.settings.textHeight).toBe(0.35);
    expect(adapted.settings.gridSpacing).toBe(0.5);
    expect(adapted.settings.offsetDist).toBeLessThanOrEqual(0.5);
    // Original document was not mutated (undo safe)
    expect(docWithDims.dimStyle.textHeight).toBe(2.5);
  });

  it('3d) DIMSCALE command works on the command line', () => {
    const doc = createBlankDocument('Part', 'mm');
    const started = startCommand('DIMSCALE', doc, new Set());
    expect(started.nextState?.name).toBe('DIMSCALE');
    expect(started.nextState?.prompt).toContain('1');

    const res50 = handleCommandInput(started.nextState!, '50', doc, null, 2);
    expect(res50.nextState).toBeNull();
    expect(res50.pushUndo).toBe(true);
    const scaled = res50.docPatch!(doc);
    expect(scaled.dimStyle.scale).toBe(50);
    expect(scaled.dimStyles?.find((s) => s.name === 'ISO-25')?.scale).toBe(50);

    // Supports decimal comma and fractional scale (< 1)
    const started2 = startCommand('DIMSCALE', scaled, new Set());
    const resHalf = handleCommandInput(started2.nextState!, '0,5', scaled, null, 2);
    expect(resHalf.docPatch!(scaled).dimStyle.scale).toBe(0.5);

    // Rejects zero or negative
    const bad = handleCommandInput(started.nextState!, '0', doc, null, 2);
    expect(bad.nextState).not.toBeNull();
    expect(bad.docPatch).toBeUndefined();
  });

  it('4) PDF pre-check warns when printed dimensions are too large and fixes them in one click', () => {
    expect(MAX_PRINTED_DIM_TEXT_MM).toBe(8);
    expect(MIN_PRINTED_DIM_TEXT_MM).toBe(1.8);
    expect(TARGET_PRINTED_DIM_TEXT_MM).toBe(2.5);

    // 1:50 floor plan printed at 1:10 -> 16 mm text, 10 mm arrows -> too large!
    const plan = withLinearDim(createEmptyFloorPlanSheetMm('Plan'), 5000);
    const at10 = checkDimLegibility(plan, { ...plan.layouts[0], scale: 10 });
    expect(at10).not.toBeNull();
    expect(at10!.status).toBe('tooLarge');
    expect(at10!.tooLarge).toBe(1);
    expect(at10!.tooSmall).toBe(0);
    expect(at10!.textMm).toBeCloseTo(16, 4);
    expect(at10!.fixFactor).not.toBeNull();
    const fixedPlan = applyLegibleDimScale(plan, 10);
    expect(checkDimLegibility(fixedPlan, { ...fixedPlan.layouts[0], scale: 10 })).toBeNull();

    // Legacy 10 mm / 6 mm arrow mm-drawing printed at 1:1 -> 10 mm text -> too large -> one-click scales to 0.3 (3.0 mm text, 1.8 mm arrows)
    const legacy = withLinearDim(createBlankDocument('Legacy', 'mm'), 90);
    legacy.dimStyle = { ...legacy.dimStyle, textHeight: 10, arrowSize: 6, scale: 1 };
    legacy.dimStyles = [{ ...legacy.dimStyle }];
    const at1 = checkDimLegibility(legacy, { ...legacy.layouts[0], scale: 1 });
    expect(at1).not.toBeNull();
    expect(at1!.status).toBe('tooLarge');
    expect(at1!.textMm).toBeCloseTo(10, 4);
    expect(at1!.fixFactor).toBeCloseTo(0.3, 4);
    const fixedLegacy = applyLegibleDimScale(legacy, 1);
    expect(checkDimLegibility(fixedLegacy, { ...fixedLegacy.layouts[0], scale: 1 })).toBeNull();
    expect(printedMm(fixedLegacy.dimStyle.textHeight * fixedLegacy.dimStyle.scale, 1, 1)).toBeCloseTo(3.0, 4);
    expect(printedMm(fixedLegacy.dimStyle.arrowSize * fixedLegacy.dimStyle.scale, 1, 1)).toBeCloseTo(1.8, 4);

    // Meter site plan (20 m) passes at 1:100, warns tooSmall at 1:200, warns tooLarge at 1:20
    const site = withLinearDim(createBlankDocument('Site', 'm'), 20);
    expect(checkDimLegibility(site, { ...site.layouts[0], scale: 100 })).toBeNull();
    const siteSmall = checkDimLegibility(site, { ...site.layouts[0], scale: 200 });
    expect(siteSmall?.status).toBe('tooSmall');
    expect(siteSmall?.fixFactor).toBe(2);
    expect(checkDimLegibility(applyLegibleDimScale(site, 200), { ...site.layouts[0], scale: 200 })).toBeNull();
    const siteLarge = checkDimLegibility(site, { ...site.layouts[0], scale: 20 });
    expect(siteLarge?.status).toBe('tooLarge');
    expect(checkDimLegibility(applyLegibleDimScale(site, 20), { ...site.layouts[0], scale: 20 })).toBeNull();
  });

  it('5) existing .f2d, DXF, DWG and inch drawings open unchanged; new 2.5 mm drawings round-trip cleanly', async () => {
    // Inch drawings completely unchanged
    const inchDim = createDefaultDimStyle('in');
    const inchSet = createDefaultSettings('in');
    expect(inchDim).toMatchObject({ name: 'ANSI-IN', textHeight: 0.125, arrowSize: 0.125, extOffset: 0.0625, extExtend: 0.125, scale: 1 });
    expect(inchSet).toMatchObject({ textHeight: 0.125, gridSpacing: 1, snapSpacing: 0.5, offsetDist: 0.5 });

    // Existing .f2d saved with 10 mm opens with 10 mm
    const legacyDoc = createBlankDocument('Old', 'mm');
    legacyDoc.dimStyle = { ...legacyDoc.dimStyle, textHeight: 10, arrowSize: 6, extOffset: 3, extExtend: 4 };
    legacyDoc.settings.textHeight = 12;
    const savedLegacy = serializeProject(legacyDoc);
    const reopenedLegacy = deserializeProject(savedLegacy);
    expect(reopenedLegacy.dimStyle.textHeight).toBe(10);
    expect(reopenedLegacy.dimStyle.arrowSize).toBe(6);
    expect(reopenedLegacy.settings.textHeight).toBe(12);

    // Even a minimal legacy .f2d omitting dimStyle fields keeps legacy 10 mm fallback
    const rawObj = JSON.parse(savedLegacy);
    delete rawObj.document.dimStyle;
    delete rawObj.document.settings.textHeight;
    const reopenedMinimal = deserializeProject(JSON.stringify(rawObj));
    expect(reopenedMinimal.dimStyle.textHeight).toBe(10);
    expect(reopenedMinimal.settings.textHeight).toBe(12);

    // Existing DXF with legacy $DIMTXT 10 opens unchanged as 10 mm
    const legacyDxf = [
      '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '9', '$DIMTXT', '40', '10', '9', '$DIMASZ', '40', '6', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES', '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '100', '21', '0', '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const parsedLegacyDxf = parseDxf(legacyDxf);
    expect(parsedLegacyDxf.dimStyle.textHeight).toBe(10);
    expect(parsedLegacyDxf.dimStyle.arrowSize).toBe(6);

    // New 2.5 mm drawing exported to DXF round-trips as 2.5 mm
    const newMm = withLinearDim(createBlankDocument('NewPart', 'mm'), 90);
    const dxfOut = writeDxf(newMm);
    const parsedNewDxf = parseDxf(dxfOut);
    expect(parsedNewDxf.dimStyle.textHeight).toBeCloseTo(2.5, 4);
    expect(parsedNewDxf.dimStyle.arrowSize).toBeCloseTo(2.5, 4);

    // Existing DWG saved with legacy 10 mm / 6 mm opens unchanged as 10 mm / 6 mm
    const legacyDwgDoc = withLinearDim(legacyDoc, 90);
    legacyDwgDoc.dimStyles = [{ ...legacyDoc.dimStyle }];
    const legacyDwgBytes = writeDwgR2000WithReport(legacyDwgDoc).bytes;
    const reopenedLegacyDwg = (await parseDwg(legacyDwgBytes, 'legacy-10mm.dwg')).doc;
    expect(reopenedLegacyDwg.dimStyle.textHeight).toBeCloseTo(10, 4);
    expect(reopenedLegacyDwg.dimStyle.arrowSize).toBeCloseTo(6, 4);

    // New 2.5 mm drawing exported to DWG round-trips as 2.5 mm
    const newDwgBytes = writeDwgR2000WithReport(newMm).bytes;
    const reopenedNewDwg = (await parseDwg(newDwgBytes, 'new-2p5mm.dwg')).doc;
    expect(reopenedNewDwg.dimStyle.textHeight).toBeCloseTo(2.5, 4);
    expect(reopenedNewDwg.dimStyle.arrowSize).toBeCloseTo(2.5, 4);
  });
});
