import { beforeEach, describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createId,
  makeBaseProps,
  withTypedCommaMode,
  type CadDocument,
  type CadUnit,
  type PolylineEntity,
} from '@core/index';
import {
  applyDogBoneFillets,
  applyKerfToolpathPlan,
  clearRememberedCamBit,
  describeLeftOutOutlines,
  exportDocumentToGcode,
  fitBitForOutlines,
  getContourDepths,
  getRememberedCamBit,
  leftOutHeaderText,
  makeCustomRouterTool,
  parseCamBitDiameter,
  planKerfToolpaths,
  rememberCamBitDiameter,
  resolveSelectionAfterKerfReplace,
  simulateGcodeToolpath,
  type CamPostProcessor,
} from './index';
import { tryHandleCamCommandInput, tryStartCamCommand } from '../../engine/camCommands';

function rectPoly(doc: CadDocument, x0: number, y0: number, x1: number, y1: number): PolylineEntity {
  return {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'polyline',
    closed: true,
    vertices: [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ],
  };
}

function makePlateWithCutout(units: CadUnit = 'mm', k = 1): {
  doc: CadDocument;
  outer: PolylineEntity;
  cutout: PolylineEntity;
} {
  const doc = createBlankDocument(`cnc-plate-${units}`);
  doc.settings.units = units;
  const outer = rectPoly(doc, 0, 0, 200 * k, 120 * k);
  const cutout = rectPoly(doc, 50 * k, 35 * k, 150 * k, 85 * k);
  doc.entities.push(outer, cutout);
  return { doc, outer, cutout };
}

const POSTS: readonly CamPostProcessor[] = ['grbl', 'marlin', 'linuxcnc', 'mach3', 'fanuc'];
const PAREN_POSTS = new Set<CamPostProcessor>(['linuxcnc', 'mach3', 'fanuc']);

describe('fokus-cnc-01 K1: custom router bit diameter, memory across DOGBONE/KERFCOMP/Studio, and safe Re-apply step 3', () => {
  beforeEach(() => {
    clearRememberedCamBit();
  });

  it('parses custom bit diameters in mm and inches (plain numbers, comma decimals in decimal mode, fractions, explicit units)', () => {
    expect(parseCamBitDiameter('4', 'mm')).toEqual({ diaDoc: 4, diaMm: 4, explicitUnit: null });
    expect(withTypedCommaMode('decimal', () => parseCamBitDiameter('6,35', 'mm')).result).toEqual({
      diaDoc: 6.35,
      diaMm: 6.35,
      explicitUnit: null,
    });
    expect(withTypedCommaMode('separator', () => parseCamBitDiameter('6,35', 'mm')).result).toBeNull();
    expect(parseCamBitDiameter('0.1875', 'in')?.diaDoc).toBeCloseTo(0.1875, 5);
    expect(parseCamBitDiameter('0.1875', 'in')?.diaMm).toBeCloseTo(4.7625, 4);
    expect(parseCamBitDiameter('3/16"', 'mm')?.diaMm).toBeCloseTo(4.7625, 4);
    expect(parseCamBitDiameter('3/16 in', 'mm')?.diaDoc).toBeCloseTo(4.7625, 4);
    expect(parseCamBitDiameter('1/4"', 'in')?.diaDoc).toBeCloseTo(0.25, 5);
    expect(parseCamBitDiameter('4 mm', 'in')?.diaMm).toBeCloseTo(4, 5);
    expect(parseCamBitDiameter('4 mm', 'in')?.diaDoc).toBeCloseTo(4 / 25.4, 5);
    expect(parseCamBitDiameter('0', 'mm')).toBeNull();
    expect(parseCamBitDiameter('-4', 'mm')).toBeNull();
    expect(parseCamBitDiameter('abc', 'mm')).toBeNull();
  });

  it('builds a valid ASCII custom router tool descriptor for mm and inch diameters', () => {
    const t4 = makeCustomRouterTool(4, 'mm');
    expect(t4.toolNumber).toBe(9);
    expect(t4.diameterMm).toBeCloseTo(4, 4);
    expect(t4.name).toMatch(/^[\x20-\x7E]+$/);
    expect(t4.name).toContain('4mm');
    expect(t4.stepDownMm).toBeGreaterThan(0);
    expect(t4.feedRateMmMin).toBeGreaterThan(0);
    expect(t4.spindleRpm).toBeGreaterThan(0);

    const tIn = makeCustomRouterTool(4.7625, 'in');
    expect(tIn.diameterMm).toBeCloseTo(4.7625, 4);
    expect(tIn.name).toMatch(/^[\x20-\x7E]+$/);
    expect(tIn.name).toContain('0.1875in');
  });

  it('remembers a custom 4 mm bit from DOGBONE into KERFCOMP (Enter uses it) and does not overwrite with 0.15 mm laser kerf', () => {
    const { doc, cutout } = makePlateWithCutout('mm');
    const startDb = tryStartCamCommand('DOGBONE', doc, new Set([cutout.id]))!;
    expect(startDb.nextState?.name).toBe('DOGBONE');
    const resDb = tryHandleCamCommandInput(startDb.nextState!, '4', doc)!;
    expect(resDb.docPatch).toBeDefined();
    expect(getRememberedCamBit()?.diameterMm).toBeCloseTo(4, 4);

    const docAfterDb = resDb.docPatch!(doc);
    const startKerf = tryStartCamCommand('KERFCOMP', docAfterDb, new Set())!;
    expect(startKerf.nextState?.prompt).toContain('<4>');
    // Pressing Enter uses the remembered 4 mm bit
    const resKerf = tryHandleCamCommandInput(startKerf.nextState!, '', docAfterDb)!;
    expect(resKerf.docPatch).toBeDefined();
    const docAfterKerf = resKerf.docPatch!(docAfterDb);
    const kerfPaths = docAfterKerf.entities.filter((e) => e.camKerf);
    expect(kerfPaths.length).toBe(2);
    expect(kerfPaths.every((e) => Math.abs((e.camKerf?.width ?? 0) - 4) < 1e-6)).toBe(true);

    // Running laser kerf (0.15 mm) must NOT overwrite the remembered 4 mm router bit
    const startLaser = tryStartCamCommand('KERFCOMP', docAfterKerf, new Set())!;
    tryHandleCamCommandInput(startLaser.nextState!, '0.15', docAfterKerf);
    expect(getRememberedCamBit()?.diameterMm).toBeCloseTo(4, 4);
  });

  it('remembers an inch bit from KERFCOMP into DOGBONE (Enter uses it)', () => {
    const { doc, cutout } = makePlateWithCutout('in', 1 / 25.4);
    const startKerf = tryStartCamCommand('KERFCOMP', doc, new Set())!;
    const resKerf = tryHandleCamCommandInput(startKerf.nextState!, '3/16"', doc)!;
    expect(resKerf.docPatch).toBeDefined();
    expect(getRememberedCamBit()?.diameterMm).toBeCloseTo(4.7625, 3);

    const startDb = tryStartCamCommand('DOGBONE', doc, new Set([cutout.id]))!;
    expect(startDb.nextState?.prompt).toContain('<0.1875>');
    const resDb = tryHandleCamCommandInput(startDb.nextState!, '', doc)!;
    expect(resDb.docPatch).toBeDefined();
  });

  it('preserves selection when replacing CAM_KERF toolpaths (never empties selection to 0 outlines)', () => {
    const { doc, outer, cutout } = makePlateWithCutout('mm');
    const plan4 = planKerfToolpaths(doc, [outer.id, cutout.id], 4);
    const doc4 = applyKerfToolpathPlan(doc, plan4);
    // Simulate standalone KERFCOMP which selects the created CAM_KERF entities
    const selectedKerfIds = new Set(plan4.result.createdIds);
    const plan3 = planKerfToolpaths(doc4, [outer.id, cutout.id], 3);
    const nextSel = resolveSelectionAfterKerfReplace(doc4, selectedKerfIds, plan3);
    expect(nextSel).toBeDefined();
    expect(nextSel!.has(outer.id)).toBe(true);
    expect(nextSel!.has(cutout.id)).toBe(true);
    expect(nextSel!.size).toBe(2);
    // And when original source outlines were already selected, no unnecessary rewrite is needed
    expect(resolveSelectionAfterKerfReplace(doc4, new Set([outer.id, cutout.id]), plan3)).toBeUndefined();
  });
});

describe('fokus-cnc-01 K2: skipped shapes report exact shape, true dog-bone reason, and 1-click fitting bit', () => {
  it('identifies a 100x50 cutout with Ø6 mm dog-bones skipped under Ø6.35 mm bit (both with metadata and after DXF round-trip)', () => {
    const { doc, outer, cutout } = makePlateWithCutout('mm');
    const db = applyDogBoneFillets(cutout, 6, 'dogbone', 'convex');
    expect(db.cornersModified).toBe(4);
    expect(db.entity.camDogbone?.bitDiameter).toBeCloseTo(6, 4);

    const docWithDb: CadDocument = {
      ...doc,
      entities: [outer, db.entity],
    };
    const plan635 = planKerfToolpaths(docWithDb, [outer.id, db.entity.id], 6.35);
    expect(plan635.result.collapsedIds).toEqual([db.entity.id]);

    // 1) With camDogbone metadata
    const details = describeLeftOutOutlines(docWithDb, plan635.result.collapsedIds, 6.35, 'mm');
    expect(details.length).toBe(1);
    expect(details[0].reason).toBe('dogbone_bit_too_large');
    expect(details[0].dogboneBitDia).toBeCloseTo(6, 2);
    expect(details[0].width).toBeCloseTo(100, 0);
    expect(details[0].height).toBeCloseTo(50, 0);
    expect(details[0].isHole).toBe(true);

    // 2) After DXF round-trip (camDogbone metadata stripped)
    const strippedCutout: PolylineEntity = { ...db.entity };
    delete strippedCutout.camDogbone;
    const docStripped: CadDocument = { ...doc, entities: [outer, strippedCutout] };
    const detailsStripped = describeLeftOutOutlines(docStripped, [strippedCutout.id], 6.35, 'mm');
    expect(detailsStripped.length).toBe(1);
    expect(detailsStripped[0].reason).toBe('dogbone_bit_too_large');
    expect(detailsStripped[0].dogboneBitDia).toBeGreaterThan(5.8);
    expect(detailsStripped[0].dogboneBitDia).toBeLessThan(6.2);

    // 3) Fitting bit finds Ø6 mm
    const fit = fitBitForOutlines(docWithDb, [db.entity.id], 6.35);
    expect(fit).not.toBeNull();
    expect(fit!.diameterMm).toBeCloseTo(6, 3);

    // 4) Custom Ø4 mm dog-bone cutout skipped under Ø6 mm bit suggests Ø4 mm custom bit
    const db4 = applyDogBoneFillets(cutout, 4, 'dogbone', 'convex');
    const doc4: CadDocument = { ...doc, entities: [outer, db4.entity] };
    const fit4 = fitBitForOutlines(doc4, [db4.entity.id], 6);
    expect(fit4).not.toBeNull();
    expect(fit4!.diameterMm).toBeCloseTo(4, 3);

    // 5) Header text names the 100x50 cutout & dog-bone reason in pure ASCII
    const hdr = leftOutHeaderText([], 1, 'mm', details);
    expect(hdr).toContain('100');
    expect(hdr).toContain('50');
    expect(hdr.toLowerCase()).toContain('dog-bone');
    expect(/^[\x20-\x7E]+$/.test(hdr)).toBe(true);
  });
});

describe('fokus-cnc-01 K3: Z0 surface comment, bit diameter, controller-exact G4 spindle dwell, and math check', () => {
  it('writes Z0 surface comment, exact bit diameter, and controller-specific G4 dwell for all 5 post-processors', () => {
    const { doc } = makePlateWithCutout('mm');
    const custom4 = makeCustomRouterTool(4, 'mm');
    const expectedDwell: Record<CamPostProcessor, RegExp> = {
      grbl: /^G4 P3 ; /,
      marlin: /^G4 S3 ; /,
      linuxcnc: /^G4 P3 \(/,
      mach3: /^G4 P3\.0 \(/,
      fanuc: /^G4 P3000 \(/,
    };

    for (const post of POSTS) {
      const res = exportDocumentToGcode(doc, undefined, {
        cutDepth: 12.3,
        stepDown: 3,
        spindleRpm: 16000,
        units: 'mm',
        postProcessor: post,
        toolNumber: custom4.toolNumber,
        toolName: custom4.name,
        toolDiameter: 4,
      });
      expect(res.error, post).toBeUndefined();
      const lines = res.gcode.split(/\r?\n/);

      // Z0 comment must be in header, pure ASCII, matching controller comment syntax
      const z0Line = lines.find((l) => /Z0:/i.test(l));
      expect(z0Line, `${post}: missing Z0 comment`).toBeDefined();
      expect(z0Line!, `${post}: Z0 mentions top surface`).toMatch(/top surface/i);
      expect(/^[\x20-\x7E]+$/.test(z0Line!), `${post}: ASCII Z0 comment`).toBe(true);
      if (PAREN_POSTS.has(post)) {
        expect(z0Line!.startsWith('(') && z0Line!.endsWith(')'), `${post}: (...) comment`).toBe(true);
        expect(z0Line!.slice(1, -1), `${post}: no nested parens`).not.toMatch(/[()]/);
      } else {
        expect(z0Line!.startsWith('; '), `${post}: ; comment`).toBe(true);
      }

      // Bit diameter in header
      expect(lines.some((l) => /diameter 4 mm/.test(l)), `${post}: 4 mm diameter in header`).toBe(true);

      // Exact G4 dwell right after M3 S16000
      const m3Idx = lines.findIndex((l) => /^M3 S16000\b/.test(l));
      expect(m3Idx, `${post}: M3 S16000 present`).toBeGreaterThan(0);
      const dwellLine = lines[m3Idx + 1];
      expect(dwellLine, `${post}: dwell immediately after M3`).toMatch(expectedDwell[post]);
      // Fanuc MUST NOT have a decimal point on P
      if (post === 'fanuc') {
        expect(dwellLine).not.toMatch(/P\d+\./);
      }

      // Z0 unchanged: safeZ > 0 and cuts go negative to -12.3
      expect(lines.some((l) => /^G0 Z5\.?$/.test(l)), `${post}: safeZ positive`).toBe(true);
      expect(lines.some((l) => /^G1 Z-12\.3\b/.test(l)), `${post}: cuts to Z-12.3`).toBe(true);

      // Simulator handles G4 cleanly with zero error
      const sim = simulateGcodeToolpath(res.gcode);
      expect(sim.segments.length, post).toBeGreaterThan(0);
    }

    // No G4 dwell when spindleRpm === 0
    const noSpin = exportDocumentToGcode(doc, undefined, {
      cutDepth: 6,
      stepDown: 3,
      spindleRpm: 0,
      units: 'mm',
      postProcessor: 'grbl',
      toolDiameter: 4,
    });
    expect(noSpin.gcode).not.toMatch(/^G4\b/m);
  });

  it('verifies mathematical path dimensions, depth, side (outer +R / inner -R), and shape count for custom Ø4 mm bit', () => {
    const { doc, outer, cutout } = makePlateWithCutout('mm');
    const hole = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'circle' as const,
      center: { x: 25, y: 60 },
      radius: 4, // Ø8 mm hole
    };
    const fullDoc: CadDocument = { ...doc, entities: [outer, cutout, hole] };
    const plan = planKerfToolpaths(fullDoc, [outer.id, cutout.id, hole.id], 4);
    expect(plan.result.collapsedIds).toEqual([]);
    const kerfDoc = applyKerfToolpathPlan(fullDoc, plan);
    const depths = getContourDepths(fullDoc);
    const depthById = new Map<string, number>();
    plan.result.createdIds.forEach((kid, idx) => depthById.set(kid, depths.get(plan.result.sourceIdsOfCreated[idx]) ?? 0));

    const res = exportDocumentToGcode(kerfDoc, plan.result.createdIds, {
      cutDepth: 12.3,
      stepDown: 3,
      holdingTabs: 2,
      units: 'mm',
      postProcessor: 'grbl',
      toolNumber: 9,
      toolName: 'Custom 4mm Endmill',
      toolDiameter: 4,
      depthById,
    });
    expect(res.error).toBeUndefined();
    expect(res.pathCount).toBe(3); // 1 outer + 1 rectangular cutout + 1 round hole
    expect(res.passCount).toBe(5); // ceil(12.3 / 3) = 5 passes
    expect(res.skippedCount).toBe(0);

    const sim = simulateGcodeToolpath(res.gcode);
    // Outer 200x120 offset +2 mm => X: -2..202, Y: -2..122
    expect(sim.bbox.minX).toBeCloseTo(-2, 2);
    expect(sim.bbox.maxX).toBeCloseTo(202, 2);
    expect(sim.bbox.minY).toBeCloseTo(-2, 2);
    expect(sim.bbox.maxY).toBeCloseTo(122, 2);
    // Deepest cut Z is -12.3
    const minZ = Math.min(...sim.segments.map((s) => Math.min(s.zFrom, s.zTo)));
    expect(minZ).toBeCloseTo(-12.3, 3);
  });

  it('preserves 4-decimal inch bit diameters (3/16" = 0.1875 in) in G-code header and translates DOGBONE/KERFCOMP chips & Studio labels in DA/DE', async () => {
    const { loadAppLanguage, trUi } = await import('@core/index');
    const { commandChoiceLabel } = await import('@core/commandDisplay');
    const { camSimMoveLabel, camThroughDepthHintText } = await import('../../components/camStudioText');
    await Promise.all([loadAppLanguage('da'), loadAppLanguage('de')]);

    // DE Bug 5: 0.1875 in stays exact 0.1875 in (not 0.187 in) in G-code header
    const { doc } = makePlateWithCutout('in', 1 / 25.4);
    const t316 = makeCustomRouterTool(4.7625, 'in');
    const res = exportDocumentToGcode(doc, undefined, {
      cutDepth: 0.51,
      stepDown: 0.1,
      units: 'in',
      postProcessor: 'mach3',
      toolNumber: t316.toolNumber,
      toolName: t316.name,
      toolDiameter: 0.1875,
    });
    expect(res.error).toBeUndefined();
    expect(res.gcode).toContain('Custom 0.1875in Endmill, diameter 0.1875 in');

    // DA/DE Bug 1: DOGBONE & KERFCOMP option chips translate cleanly
    expect(commandChoiceLabel({ label: 'Router bit Ø6 mm', keyword: '6' }, 'DOGBONE', 'da')).toBe('Fræser Ø6 mm');
    expect(commandChoiceLabel({ label: 'Router bit Ø0.1875 in', keyword: '0.1875' }, 'DOGBONE', 'de')).toBe('Fräser Ø0.1875 in');
    expect(commandChoiceLabel({ label: 'Auto corners (recommended)', keyword: 'AUTO' }, 'DOGBONE', 'da')).toContain('Auto-hjørner');
    expect(commandChoiceLabel({ label: 'Auto corners (recommended)', keyword: 'AUTO' }, 'DOGBONE', 'de')).toContain('Automatische Ecken');

    // DA/DE Bug 2: preset tool names translate in UI dropdown
    expect(trUi('6.0mm 2F Flat Endmill (Plywood/MDF)', 'da')).toContain('planfræser');
    expect(trUi('6.0mm 2F Flat Endmill (Plywood/MDF)', 'de')).toContain('Schaftfräser');

    // DE Bug 3 & Bug 4: German word order in through-cut hint and 'Bewegung' (not 'verschieben') in simulation scrubber
    expect(camThroughDepthHintText('0,01 in', 'de')).toBe('Zum Durchschneiden die Schnitttiefe auf die Materialdicke plus ca. 0,01 in einstellen.');
    expect(camSimMoveLabel('de')).toBe('Bewegung');
    expect(camSimMoveLabel('da')).toBe('bevægelse');
  });
});
