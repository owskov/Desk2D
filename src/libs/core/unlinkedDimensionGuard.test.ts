import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry,
  createBlankDocument,
  getPreExportCheck,
  isPlotPrecheckIssue,
  makeBaseProps,
  rotateEntity,
  scaleEntity,
  stretchEntity,
  translateEntity,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
} from '@core/index';
import {
  applyUnlinkedDimensionLinks,
  clearUnlinkedDimBannerSuppression,
  detectUnlinkedDimensionsAfterEdit,
  findLeftBehindDimensions,
  getLastUnlinkedDimEdit,
  isManualNonMeasurementOverride,
  markUnlinkedDimBannerSuppressed,
  shouldShowUnlinkedDimBanner,
  trackUnlinkedDimensionsInPatch,
  unlinkedDimsLinkedHistoryLine,
} from './unlinkedDimensionGuard';
import { commandHistoryLine } from './commandDisplay';
import { loadAppLanguage } from './i18n';
import { syncAssociativeDimensions } from '@parametric/associative';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { expectGrowth } from '../../test-support/growth';

const fsModule = 'node:fs';
async function readText(relPath: string): Promise<string> {
  const fs = (await import(/* @vite-ignore */ fsModule)) as { readFileSync: (p: string, enc: 'utf8') => string };
  return fs.readFileSync(relPath, 'utf8');
}
async function readBytes(relPath: string): Promise<Uint8Array> {
  const fs = (await import(/* @vite-ignore */ fsModule)) as { readFileSync: (p: string) => Uint8Array };
  return fs.readFileSync(relPath);
}

function makePlateWithUnlinkedDims(): CadDocument {
  const doc = createBlankDocument('plate-received');
  const bp = () => ({ ...makeBaseProps(doc), layer: '0' });
  const entities: CadEntity[] = [
    {
      ...bp(),
      id: 'outline',
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 160, y: 0 },
        { x: 160, y: 90 },
        { x: 0, y: 90 },
      ],
    },
    { ...bp(), id: 'hole1', type: 'circle', center: { x: 30, y: 45 }, radius: 8 },
    { ...bp(), id: 'hole2', type: 'circle', center: { x: 130, y: 45 }, radius: 8 },
    // Unlinked linear dim from (0,0) to hole1 center (30,45) -> value 30
    {
      ...bp(),
      id: 'dim_x',
      type: 'dimension',
      dimType: 'linear',
      linearDir: 'horizontal',
      p1: { x: 0, y: 0 },
      p2: { x: 30, y: 45 },
      textPos: { x: 15, y: 105 },
    },
    // Unlinked radius dim on hole2 (rounded rim coords like received DXF)
    {
      ...bp(),
      id: 'dim_r2',
      type: 'dimension',
      dimType: 'radius',
      p1: { x: 130, y: 45 },
      p2: { x: 136.928, y: 41 },
      textPos: { x: 145, y: 36 },
    },
  ];
  return { ...doc, entities };
}

const dimById = (doc: CadDocument, id: string): DimensionEntity =>
  doc.entities.find((e): e is DimensionEntity => e.type === 'dimension' && e.id === id)!;

const dimVal = (doc: CadDocument, id: string): number =>
  Number(computeDimensionGeometry(dimById(doc, id), doc).value.toFixed(3));

describe('unlinkedDimensionGuard — received drawings & link recovery', () => {
  it('detects unlinked linear dim left behind on MOVE and links via existing assocRef on user choice', () => {
    const before = makePlateWithUnlinkedDims();
    const rawAfter: CadDocument = {
      ...before,
      entities: before.entities.map((e) => (e.id === 'hole1' ? translateEntity(e, 15, 0) : e)),
    };
    const after = trackUnlinkedDimensionsInPatch(before, rawAfter, 'MOVE');

    // Never linked automatically
    expect(dimById(after, 'dim_x').assocRef1).toBeUndefined();
    expect(dimById(after, 'dim_x').assocRef2).toBeUndefined();
    expect(dimVal(after, 'dim_x')).toBe(30);

    const analysis = getLastUnlinkedDimEdit(after);
    expect(analysis).toBeDefined();
    expect(analysis!.dimIds).toEqual(['dim_x']);
    expect(analysis!.unambiguousCount).toBe(1);
    expect(analysis!.ambiguousCount).toBe(0);

    // Pre-PDF check warns before linking
    const preBeforeLink = getPreExportCheck(after).filter((c) => isPlotPrecheckIssue(c, after));
    expect(preBeforeLink.some((c) => c.key === 'unlinkedDims' && c.count === 1)).toBe(true);

    // User clicks "Link dimensions"
    const linked = applyUnlinkedDimensionLinks(after, analysis!, syncAssociativeDimensions);
    expect(linked.linkedIds).toEqual(['dim_x']);
    expect(linked.ambiguousIds).toEqual([]);
    expect(dimById(linked.doc, 'dim_x').assocRef2).toEqual({ entityId: 'hole1', pointRole: 'center' });
    expect(dimVal(linked.doc, 'dim_x')).toBe(45);

    // Pre-PDF warning clears after linking
    const preAfterLink = getPreExportCheck(linked.doc).filter((c) => isPlotPrecheckIssue(c, linked.doc));
    expect(preAfterLink.some((c) => c.key === 'unlinkedDims')).toBe(false);
  });

  it('works end-to-end through commandRunner MOVE, ROTATE, SCALE, and STRETCH', () => {
    const before = makePlateWithUnlinkedDims();

    // MOVE hole1 from x=30 to x=45 via commandRunner
    const m0 = startCommand('MOVE', before, new Set(['hole1'])).nextState!;
    const m1 = handleCommandPoint(m0, { x: 30, y: 45 }, before, 1).nextState!;
    const mRes = handleCommandPoint(m1, { x: 45, y: 45 }, before, 1);
    const afterMove = mRes.docPatch!(before);
    expect(getLastUnlinkedDimEdit(afterMove)?.dimIds).toEqual(['dim_x']);
    expect(findLeftBehindDimensions(afterMove).entityIds).toEqual(['dim_x']);

    // ROTATE hole1 by 90 deg via typed input in commandRunner
    const r0 = startCommand('ROTATE', before, new Set(['hole1'])).nextState!;
    const r1 = handleCommandPoint(r0, { x: 0, y: 0 }, before, 1).nextState!;
    const rRes = handleCommandInput(r1, '90', before, { x: 0, y: 0 }, 1);
    const afterRotate = rRes.docPatch!(before);
    expect(getLastUnlinkedDimEdit(afterRotate)?.dimIds).toEqual(['dim_x']);

    // SCALE hole2 in-place by 1.5x via typed input in commandRunner
    const sc0 = startCommand('SCALE', before, new Set(['hole2'])).nextState!;
    const sc1 = handleCommandPoint(sc0, { x: 130, y: 45 }, before, 1).nextState!;
    const scRes = handleCommandInput(sc1, '1.5', before, { x: 130, y: 45 }, 1);
    const afterScale = scRes.docPatch!(before);
    expect(getLastUnlinkedDimEdit(afterScale)?.dimIds).toEqual(['dim_r2']);
    const linkedScale = applyUnlinkedDimensionLinks(afterScale, getLastUnlinkedDimEdit(afterScale)!, syncAssociativeDimensions);
    expect(dimVal(linkedScale.doc, 'dim_r2')).toBe(12);

    // STRETCH crossing window around hole1 ALSO stretches dim_x.p2 -> NO warning
    const st0 = startCommand('STRETCH', before, new Set()).nextState!;
    const st1 = handleCommandPoint(st0, { x: 20, y: 35 }, before, 1).nextState!;
    const st2 = handleCommandPoint(st1, { x: 40, y: 55 }, before, 1).nextState!;
    const st3 = handleCommandPoint(st2, { x: 30, y: 45 }, before, 1).nextState!;
    const stRes = handleCommandPoint(st3, { x: 45, y: 45 }, before, 1);
    const afterStretch = stRes.docPatch!(before);
    expect(getLastUnlinkedDimEdit(afterStretch)).toBeUndefined();
    expect(findLeftBehindDimensions(afterStretch).entityIds).toEqual([]);
  });

  it('detects and links radius/diameter dims on MOVE, ROTATE, and SCALE (including in-place scale)', () => {
    const before = makePlateWithUnlinkedDims();

    // MOVE hole2
    const movedRaw = { ...before, entities: before.entities.map((e) => (e.id === 'hole2' ? translateEntity(e, -10, 5) : e)) };
    const moved = trackUnlinkedDimensionsInPatch(before, movedRaw, 'MOVE');
    const aMove = getLastUnlinkedDimEdit(moved)!;
    expect(aMove.dimIds).toEqual(['dim_r2']);
    const linkedMove = applyUnlinkedDimensionLinks(moved, aMove, syncAssociativeDimensions);
    expect(dimById(linkedMove.doc, 'dim_r2').p1).toEqual({ x: 120, y: 50 });
    expect(dimVal(linkedMove.doc, 'dim_r2')).toBe(8);

    // SCALE hole2 in place around its own center (center unchanged, radius 8 -> 12)
    const scaledRaw = { ...before, entities: before.entities.map((e) => (e.id === 'hole2' ? scaleEntity(e, { x: 130, y: 45 }, 1.5) : e)) };
    const scaled = trackUnlinkedDimensionsInPatch(before, scaledRaw, 'SCALE');
    const aScale = getLastUnlinkedDimEdit(scaled)!;
    expect(aScale.dimIds).toEqual(['dim_r2']);
    expect(findLeftBehindDimensions(scaled).entityIds).toEqual(['dim_r2']);
    const linkedScale = applyUnlinkedDimensionLinks(scaled, aScale, syncAssociativeDimensions);
    expect(dimVal(linkedScale.doc, 'dim_r2')).toBe(12);

    // ROTATE hole1 around origin by 90 deg -> (-45, 30)
    const rotatedRaw = { ...before, entities: before.entities.map((e) => (e.id === 'hole1' ? rotateEntity(e, { x: 0, y: 0 }, Math.PI / 2) : e)) };
    const rotated = trackUnlinkedDimensionsInPatch(before, rotatedRaw, 'ROTATE');
    const aRot = getLastUnlinkedDimEdit(rotated)!;
    expect(aRot.dimIds).toEqual(['dim_x']);
    const linkedRot = applyUnlinkedDimensionLinks(rotated, aRot, syncAssociativeDimensions);
    expect(dimVal(linkedRot.doc, 'dim_x')).toBe(45);
  });

  it('handles multi-line outline corner ownership cleanly (moves only the measured edge dim)', () => {
    const doc = createBlankDocument('flange-lines');
    const bp = () => ({ ...makeBaseProps(doc), layer: '0' });
    const before: CadDocument = {
      ...doc,
      entities: [
        { ...bp(), id: 'bottom', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 180, y: 0 } },
        { ...bp(), id: 'left', type: 'line', p1: { x: 0, y: 110 }, p2: { x: 0, y: 0 } },
        { ...bp(), id: 'dim_180', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 180, y: 0 }, textPos: { x: 90, y: -20 } },
        { ...bp(), id: 'dim_110', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 0, y: 110 }, textPos: { x: -20, y: 55 } },
      ],
    };
    // Moving ONLY the bottom line must flag dim_180 (uniquely owned by bottom) and NOT dim_110 (owned by unmoved left).
    const after = trackUnlinkedDimensionsInPatch(
      before,
      { ...before, entities: before.entities.map((e) => (e.id === 'bottom' ? translateEntity(e, 0, -10) : e)) },
      'MOVE',
    );
    const analysis = getLastUnlinkedDimEdit(after)!;
    expect(analysis.dimIds).toEqual(['dim_180']);
    expect(analysis.ambiguousCount).toBe(0);
    const linked = applyUnlinkedDimensionLinks(after, analysis, syncAssociativeDimensions);
    expect(linked.linkedIds).toEqual(['dim_180']);
    expect(dimById(linked.doc, 'dim_180').p1).toEqual({ x: 0, y: -10 });
    expect(dimById(linked.doc, 'dim_180').p2).toEqual({ x: 180, y: -10 });
  });

  it('refuses to link when two equally good possibilities match and reports ambiguity', () => {
    const doc = makePlateWithUnlinkedDims();
    const bp = () => ({ ...makeBaseProps(doc), layer: '0' });
    const withTwin: CadDocument = {
      ...doc,
      entities: [...doc.entities, { ...bp(), id: 'hole1_twin', type: 'circle', center: { x: 30, y: 45 }, radius: 8 }],
    };
    const afterRaw: CadDocument = {
      ...withTwin,
      entities: withTwin.entities.map((e) =>
        e.id === 'hole1' || e.id === 'hole1_twin' ? translateEntity(e, 15, 0) : e,
      ),
    };
    const after = trackUnlinkedDimensionsInPatch(withTwin, afterRaw, 'MOVE');
    const analysis = getLastUnlinkedDimEdit(after)!;
    expect(analysis.dimIds).toEqual(['dim_x']);
    expect(analysis.ambiguousCount).toBe(1);

    const res = applyUnlinkedDimensionLinks(after, analysis, syncAssociativeDimensions);
    expect(res.linkedIds).toEqual([]);
    expect(res.ambiguousIds).toEqual(['dim_x']);
    expect(dimById(res.doc, 'dim_x').assocRef2).toBeUndefined();
    expect(dimVal(res.doc, 'dim_x')).toBe(30);
  });

  it('produces NO notice when dim is moved along, STRETCH already moves point, dim is on locked layer, or manual non-measurement text', () => {
    const before = makePlateWithUnlinkedDims();

    // 1. Dimension selected & moved along with hole1
    const bothMoved = {
      ...before,
      entities: before.entities.map((e) => (e.id === 'hole1' || e.id === 'dim_x' ? translateEntity(e, 15, 0) : e)),
    };
    expect(detectUnlinkedDimensionsAfterEdit(before, bothMoved, 'MOVE')).toBeNull();

    // 2. STRETCH crossing window moves both hole1 and dim_x.p2
    const box = { minX: 20, minY: 35, maxX: 40, maxY: 55 };
    const stretched = {
      ...before,
      entities: before.entities.map((e) => stretchEntity(e, box, { x: 15, y: 0 })),
    };
    expect(detectUnlinkedDimensionsAfterEdit(before, stretched, 'STRETCH')).toBeNull();

    // 3. Dimension on a locked layer
    const lockedDoc: CadDocument = {
      ...before,
      layers: [
        ...before.layers,
        {
          name: 'LOCKED_DIM',
          color: '#ffffff',
          visible: true,
          frozen: false,
          locked: true,
          linetype: 'CONTINUOUS',
          lineweight: 0.25,
          printable: true,
        },
      ],
      entities: before.entities.map((e) => (e.id === 'dim_x' ? { ...e, layer: 'LOCKED_DIM' } : e)),
    };
    const afterLocked = { ...lockedDoc, entities: lockedDoc.entities.map((e) => (e.id === 'hole1' ? translateEntity(e, 15, 0) : e)) };
    expect(detectUnlinkedDimensionsAfterEdit(lockedDoc, afterLocked, 'MOVE')).toBeNull();

    // 4. Hand-written non-measurement text (no <>)
    expect(isManualNonMeasurementOverride('SEE DETAIL')).toBe(true);
    expect(isManualNonMeasurementOverride('EQ')).toBe(true);
    expect(isManualNonMeasurementOverride('<> TYP')).toBe(false);
    expect(isManualNonMeasurementOverride(undefined)).toBe(false);

    const manualDoc: CadDocument = {
      ...before,
      entities: before.entities.map((e) => (e.id === 'dim_x' ? { ...e, textOverride: 'SEE DETAIL' } : e)),
    };
    const afterManual = { ...manualDoc, entities: manualDoc.entities.map((e) => (e.id === 'hole1' ? translateEntity(e, 15, 0) : e)) };
    expect(detectUnlinkedDimensionsAfterEdit(manualDoc, afterManual, 'MOVE')).toBeNull();

    // With <> placeholder, it IS a measurement and SHOULD notify
    const templDoc: CadDocument = {
      ...before,
      entities: before.entities.map((e) => (e.id === 'dim_x' ? { ...e, textOverride: '<> TYP' } : e)),
    };
    const afterTempl = { ...templDoc, entities: templDoc.entities.map((e) => (e.id === 'hole1' ? translateEntity(e, 15, 0) : e)) };
    expect(detectUnlinkedDimensionsAfterEdit(templDoc, afterTempl, 'MOVE')?.dimIds).toEqual(['dim_x']);
  });

  it('suppresses repeated banners across consecutive ignored moves, but re-enables after user links', () => {
    const shown = new Set<string>();
    expect(shouldShowUnlinkedDimBanner(shown, 'doc-1')).toBe(true);
    markUnlinkedDimBannerSuppressed(shown, 'doc-1');
    expect(shouldShowUnlinkedDimBanner(shown, 'doc-1')).toBe(false);
    expect(shouldShowUnlinkedDimBanner(shown, 'doc-2')).toBe(true);
    clearUnlinkedDimBannerSuppression(shown, 'doc-1');
    expect(shouldShowUnlinkedDimBanner(shown, 'doc-1')).toBe(true);
  });

  it('preserves clear step-by-step Undo/Redo state (Link -> Move -> Original)', () => {
    const step0 = makePlateWithUnlinkedDims();
    const step1 = trackUnlinkedDimensionsInPatch(
      step0,
      { ...step0, entities: step0.entities.map((e) => (e.id === 'hole1' ? translateEntity(e, 15, 0) : e)) },
      'MOVE',
    );
    const step2 = applyUnlinkedDimensionLinks(step1, getLastUnlinkedDimEdit(step1)!, syncAssociativeDimensions).doc;

    // Step 2 (linked): hole at 45, dim=45, 0 preflight warnings
    expect(dimVal(step2, 'dim_x')).toBe(45);
    expect(findLeftBehindDimensions(step2).entityIds).toEqual([]);

    // Undo 1 -> step 1 (unlinked, hole still at 45, dim back to 30, preflight warning back)
    expect(dimVal(step1, 'dim_x')).toBe(30);
    expect(dimById(step1, 'dim_x').assocRef2).toBeUndefined();
    expect(findLeftBehindDimensions(step1).entityIds).toEqual(['dim_x']);

    // Undo 2 -> step 0 (original, hole at 30, dim at 30, 0 preflight warnings)
    expect(dimVal(step0, 'dim_x')).toBe(30);
    expect(findLeftBehindDimensions(step0).entityIds).toEqual([]);
  });

  it('persists identical updated values across F2D, DXF, DWG, and PDF after linking', async () => {
    const before = makePlateWithUnlinkedDims();
    const after = trackUnlinkedDimensionsInPatch(
      before,
      { ...before, entities: before.entities.map((e) => (e.id === 'hole1' ? translateEntity(e, 15, 0) : e)) },
      'MOVE',
    );
    const linked = applyUnlinkedDimensionLinks(after, getLastUnlinkedDimEdit(after)!, syncAssociativeDimensions).doc;
    expect(dimVal(linked, 'dim_x')).toBe(45);

    // F2D roundtrip
    const f2dBack = deserializeProject(serializeProject(linked));
    expect(dimVal(f2dBack, 'dim_x')).toBe(45);
    expect(dimById(f2dBack, 'dim_x').assocRef2?.pointRole).toBe('center');

    // DXF roundtrip
    const dxfBack = parseDxf(writeDxf(linked));
    const dxfLin = dxfBack.entities.find((e): e is DimensionEntity => e.type === 'dimension' && e.dimType === 'linear')!;
    expect(Number(computeDimensionGeometry(dxfLin, dxfBack).value.toFixed(3))).toBe(45);
    expect(dxfLin.assocRef2?.pointRole).toBe('center');

    // DWG roundtrip
    const dwgBack = (await parseDwg(writeDwgR2000(linked), 'plate.dwg')).doc;
    const dwgLin = dwgBack.entities.find((e): e is DimensionEntity => e.type === 'dimension' && e.dimType === 'linear')!;
    expect(Number(computeDimensionGeometry(dwgLin, dwgBack).value.toFixed(3))).toBe(45);
    expect(dwgLin.assocRef2?.pointRole).toBe('center');

    // PDF contains updated value 45
    const pdfBytes = exportDocumentToPdf(linked, {
      id: 'model',
      name: 'Model',
      paperSize: 'A4',
      orientation: 'landscape',
      scale: 1,
      showTitleBlock: false,
      monochrome: false,
      title: '',
      author: '',
      drawingNumber: '',
      revision: '',
    });
    const pdfText = new TextDecoder('latin1').decode(pdfBytes);
    expect(pdfText.length).toBeGreaterThan(500);
    expect(pdfText).toContain('45');
  });

  it('gives ZERO false unlinkedDims warnings on untouched public DXF/DWG files (at least 10)', async () => {
    const files = [
      'test-lab/corpus/public/dxf/r09-ac1004-entities.dxf',
      'test-lab/corpus/public/dxf/r10-ac1006-entities.dxf',
      'test-lab/corpus/public/dxf/r12-ac1009-sample.dxf',
      'test-lab/corpus/public/dxf/r2000-ac1015-apartment.dxf',
      'test-lab/corpus/public/dxf/r2004-ac1018-example.dxf',
      'test-lab/corpus/public/dxf/r2007-ac1021-example.dxf',
      'test-lab/corpus/public/dxf/r2010-ac1024-example.dxf',
      'test-lab/corpus/public/dxf/r2013-ac1027-flange.dxf',
      'test-lab/corpus/public/dwg/r2007-ac1021-example.dwg',
      'test-lab/corpus/public/dwg/r2010-ac1024-example.dwg',
      'test-lab/corpus/public/dwg/r2013-ac1027-example.dwg',
      'test-lab/corpus/public/dwg/r2018-ac1032-sample.dwg',
    ];
    expect(files.length).toBeGreaterThanOrEqual(10);
    for (const rel of files) {
      const doc = rel.endsWith('.dxf')
        ? parseDxf(await readText(rel))
        : (await parseDwg(await readBytes(rel), rel.split('/').pop()!)).doc;
      const cat = getPreExportCheck(doc).find((c) => c.key === 'unlinkedDims');
      expect(cat, `missing unlinkedDims category for ${rel}`).toBeDefined();
      expect(cat!.count, `false warning on untouched ${rel}`).toBe(0);
    }
  });

  it('detects and links a DXF-parsed diameter dimension (70=35) and translates history log in Danish and German', async () => {
    await Promise.all([loadAppLanguage('da'), loadAppLanguage('de')]);
    const dxfText = [
      '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'CIRCLE', '8', '0', '10', '140', '20', '50', '30', '0', '40', '10',
      '0', 'DIMENSION', '8', '0',
      '10', '132.929', '20', '57.071', '30', '0',
      '11', '158', '21', '32', '31', '0',
      '70', '35', '71', '5', '42', '20', '3', 'Standard',
      '15', '147.071', '25', '42.929', '35', '0', '40', '0',
      '0', 'ENDSEC', '0', 'EOF', '',
    ].join('\n');
    const before = parseDxf(dxfText);
    const hole = before.entities.find((e) => e.type === 'circle')!;
    const dimBefore = before.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
    expect(dimBefore.dimType).toBe('diameter');
    expect(Number(computeDimensionGeometry(dimBefore, before).value.toFixed(1))).toBe(20);

    const m0 = startCommand('MOVE', before, new Set([hole.id])).nextState!;
    const m1 = handleCommandPoint(m0, { x: 140, y: 50 }, before, 1).nextState!;
    const after = handleCommandPoint(m1, { x: 130, y: 50 }, before, 1).docPatch!(before);
    const analysis = getLastUnlinkedDimEdit(after);
    expect(analysis?.dimIds).toEqual([dimBefore.id]);
    expect(findLeftBehindDimensions(after).entityIds).toEqual([dimBefore.id]);

    const linked = applyUnlinkedDimensionLinks(after, analysis!, syncAssociativeDimensions);
    expect(linked.linkedIds).toEqual([dimBefore.id]);
    const dimAfter = linked.doc.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
    expect(dimAfter.p1.x).toBeCloseTo(130, 3);
    expect(Number(computeDimensionGeometry(dimAfter, linked.doc).value.toFixed(1))).toBe(20);
    expect(findLeftBehindDimensions(linked.doc).entityIds).toEqual([]);

    // Translated history log lines
    const line2 = unlinkedDimsLinkedHistoryLine('MOVE', 2, 0);
    expect(commandHistoryLine(line2, 'da')).toBe('MOVE: Koblede 2 mål.');
    expect(commandHistoryLine(line2, 'de')).toBe('MOVE: 2 Bemaßungen verknüpft.');
    const line1 = unlinkedDimsLinkedHistoryLine('MOVE', 1, 0);
    expect(commandHistoryLine(line1, 'da')).toBe('MOVE: Koblede 1 mål.');
  });

  it('scales linearly on MOVE up to 10,000 objects and 500 unlinked dimensions (load-independent growth check)', () => {
    const buildDoc = (n: number): CadDocument => {
      const doc = createBlankDocument(`perf-${n}`);
      const bp = () => ({ ...makeBaseProps(doc), layer: '0' });
      const dimCount = Math.round(n / 20); // 125 at 2,500; 500 at 10,000
      const lineCount = n - dimCount;
      const entities: CadEntity[] = [];
      for (let i = 0; i < lineCount; i++) {
        const x = (i % 100) * 20;
        const y = Math.floor(i / 100) * 20;
        entities.push({ ...bp(), id: `l_${i}`, type: 'line', p1: { x, y }, p2: { x: x + 10, y } });
      }
      for (let i = 0; i < dimCount; i++) {
        const x = 5000 + (i % 25) * 30;
        const y = Math.floor(i / 25) * 30;
        entities.push({ ...bp(), id: `c_${i}`, type: 'circle', center: { x, y }, radius: 8 });
      }
      for (let i = 0; i < dimCount; i++) {
        const x = 5000 + (i % 25) * 30;
        const y = Math.floor(i / 25) * 30;
        entities.push(
          i % 2 === 0
            ? { ...bp(), id: `d_${i}`, type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x, y }, textPos: { x: x / 2, y: y + 10 } }
            : { ...bp(), id: `d_${i}`, type: 'dimension', dimType: 'radius', p1: { x, y }, p2: { x: x + 8, y }, textPos: { x: x + 12, y } },
        );
      }
      return { ...doc, entities };
    };

    const docs = new Map<number, CadDocument>([
      [2500, buildDoc(2500)],
      [10000, buildDoc(10000)],
    ]);

    expectGrowth({
      label: 'MOVE 1 hole with unlinked dim guard (2,500 vs 10,000 objects, 500 dims)',
      sizes: [2500, 10000],
      prepare: (n) => docs.get(n)!,
      measure: (doc) => {
        const s0 = startCommand('MOVE', doc, new Set(['c_0'])).nextState!;
        const s1 = handleCommandPoint(s0, { x: 5000, y: 0 }, doc, 1).nextState!;
        const res = handleCommandPoint(s1, { x: 5015, y: 0 }, doc, 1);
        return res.docPatch!(doc);
      },
      check: (after) => {
        expect(getLastUnlinkedDimEdit(after)?.dimIds).toEqual(['d_0']);
      },
    });
  });
});
