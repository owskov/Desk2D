import { describe, expect, it } from 'vitest';
import { autoDimensionDocument } from './partDimensions';
import {
  applyPreflightFix,
  cloneEntitySetWithRemap,
  computeDimensionGeometry,
  createBlankDocument,
  createHoleCalloutDimensions,
  createPolarArray,
  createRectangularArray,
  explodeInsertOneLevel,
  getPreExportCheck,
  isPlotPrecheckIssue,
  makeBaseProps,
  mirrorEntity,
  scaleEntity,
  translateEntity,
  type CadDocument,
  type CadEntity,
  type CircleEntity,
  type DimensionEntity,
  type HoleCountNotice,
} from './index';
import { syncAssociativeDimensions } from '../parametric/associative';
import { serializeProject, deserializeProject } from '../export/projectIO';
import { writeDxf, parseDxf } from '../dxf/index';
import { writeDwgR2000 } from '../dwg/r2000Writer';
import { exportDocumentToPdf } from '../export/pdfExporter';
import { importPdfToCadDocument } from '../export/pdfImporter';

function makePlate(holes: Array<{ id: string; x: number; y: number; r: number }>, offsetX = 0): CadDocument {
  const doc = createBlankDocument();
  doc.entities = [
    {
      ...makeBaseProps(doc),
      id: `plate_${offsetX}`,
      type: 'polyline',
      closed: true,
      vertices: [
        { x: offsetX, y: 0 },
        { x: offsetX + 120, y: 0 },
        { x: offsetX + 120, y: 80 },
        { x: offsetX, y: 80 },
      ],
    },
    ...holes.map((h): CircleEntity => ({
      ...makeBaseProps(doc),
      id: h.id,
      type: 'circle',
      center: { x: offsetX + h.x, y: h.y },
      radius: h.r,
    })),
  ];
  return doc;
}

const diameterDims = (doc: CadDocument): DimensionEntity[] =>
  doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension' && e.dimType === 'diameter');

const diameterLabels = (doc: CadDocument): string[] =>
  diameterDims(doc).map((d) => computeDimensionGeometry(d, doc).label);

describe('Associative hole-count callouts (hulantal-foraeldet-01)', () => {
  it('updates 2x Ø12 to Ø12 (no 1x) when one hole is enlarged, emits 1-click notice, and reflects in PDF, DXF and DWG', async () => {
    const base = makePlate([
      { id: 'h1', x: 30, y: 40, r: 6 },
      { id: 'h2', x: 90, y: 40, r: 6 },
    ]);
    const smart = autoDimensionDocument(base, { strategy: 'auto' });
    const withDims = smart.doc;
    expect(diameterLabels(withDims)).toEqual(['2x Ø12.00']);

    // Enlarge one hole from Ø12 (r=6) to Ø18 (r=9)
    const edited: CadDocument = {
      ...withDims,
      entities: withDims.entities.map((e) =>
        e.id === 'h2' && e.type === 'circle' ? { ...e, radius: 9 } : e,
      ),
    };
    const notices: HoleCountNotice[] = [];
    const synced = syncAssociativeDimensions(edited, withDims, (n) => notices.push(n));
    expect(diameterDims(synced)[0].textOverride).toBeUndefined();
    expect(diameterLabels(synced)).toEqual(['Ø12.00']);
    // Requirement 2: resized hole does not go undimensioned silently; 1-click remediation adds Ø18.00
    expect(notices).toHaveLength(1);
    expect(notices[0].kind).toBe('resized');
    expect(notices[0].holeIds).toEqual(['h2']);
    expect(notices[0].diameter).toBeCloseTo(18, 4);

    const remedied = createHoleCalloutDimensions(synced, notices[0]);
    expect(remedied.addedIds).toHaveLength(1);
    expect(diameterLabels(remedied.doc).sort()).toEqual(['Ø12.00', 'Ø18.00']);

    // PDF export matches immediately (both before and after 1-click Ø18)
    const pdf = exportDocumentToPdf(synced, { ...synced.layouts[0], paperSize: 'A4', orientation: 'landscape', scale: 0 });
    const importedPdf = await importPdfToCadDocument(pdf);
    const pdfTexts = importedPdf.doc.entities.flatMap((e) => (e.type === 'text' ? [e.text] : []));
    expect(pdfTexts.some((t) => /2x/.test(t))).toBe(false);
    expect(pdfTexts.some((t) => /12\.00/.test(t))).toBe(true);

    // DXF export matches immediately (and reopened DXF has no live Desk2D link)
    const dxf = writeDxf(synced);
    expect(dxf).not.toContain('2x <>');
    const reopenedDxf = parseDxf(dxf);
    const dxfDim = diameterDims(reopenedDxf)[0];
    expect(computeDimensionGeometry(dxfDim, reopenedDxf).label).toBe('Ø12.00');
    expect(dxfDim.textOverride).toBeUndefined();
    expect(dxfDim.holeCountRefs).toBeUndefined();

    // DWG R2000 export produces valid bytes without stale "2x <>"
    const dwg = writeDwgR2000(synced);
    expect(dwg.byteLength).toBeGreaterThan(200);
    expect(new TextDecoder('latin1').decode(dwg)).not.toContain('2x <>');
  });

  it('re-anchors and updates count cleanly when the anchor hole itself is deleted or enlarged (4x -> 3x -> 2x -> 1 -> 0)', () => {
    const base = makePlate([
      { id: 'h1', x: 25, y: 20, r: 6 },
      { id: 'h2', x: 95, y: 20, r: 6 },
      { id: 'h3', x: 25, y: 60, r: 6 },
      { id: 'h4', x: 95, y: 60, r: 6 }, // top-right-most anchor
    ]);
    const step0 = autoDimensionDocument(base, { strategy: 'auto' }).doc;
    expect(diameterLabels(step0)).toEqual(['4x Ø12.00']);

    // Enlarge the anchor hole h4 itself: remaining 3 holes stay 3x Ø12
    const notices: HoleCountNotice[] = [];
    const step1 = syncAssociativeDimensions(
      { ...step0, entities: step0.entities.map((e) => (e.id === 'h4' && e.type === 'circle' ? { ...e, radius: 9 } : e)) },
      step0,
      (n) => notices.push(n),
    );
    expect(diameterLabels(step1)).toEqual(['3x Ø12.00']);
    expect(notices.map((n) => n.holeIds)).toEqual([['h4']]);

    // Delete the new anchor hole: remaining 2 holes become 2x Ø12
    const anchorAfterStep1 = diameterDims(step1)[0].assocRef1?.entityId;
    expect(anchorAfterStep1).toBeTruthy();
    const step2 = syncAssociativeDimensions(
      { ...step1, entities: step1.entities.filter((e) => e.id !== anchorAfterStep1) },
      step1,
    );
    expect(diameterLabels(step2)).toEqual(['2x Ø12.00']);

    // Delete one more: 1 hole left -> Ø12.00 without "1x"
    const remainingAnchor = diameterDims(step2)[0].assocRef1?.entityId;
    const step3 = syncAssociativeDimensions(
      { ...step2, entities: step2.entities.filter((e) => e.id !== remainingAnchor) },
      step2,
    );
    expect(diameterDims(step3)[0].textOverride).toBeUndefined();
    expect(diameterLabels(step3)).toEqual(['Ø12.00']);

    // Delete the final remaining hole: marks lost value "Ø?" and flags in Pre-Export Check
    const lastAnchor = diameterDims(step3)[0].assocRef1?.entityId;
    const step4 = syncAssociativeDimensions(
      { ...step3, entities: step3.entities.filter((e) => e.id !== lastAnchor) },
      step3,
    );
    expect(diameterLabels(step4)).toEqual(['Ø?']);
    expect(getPreExportCheck(step4, 'en').find((c) => c.key === 'holeCountMismatch')?.count).toBe(1);
  });

  it('drops a hole moved outside the part, auto-counts a new identical hole inside, and notifies on a new different-size hole', () => {
    const base = makePlate([
      { id: 'h1', x: 30, y: 40, r: 6 },
      { id: 'h2', x: 90, y: 40, r: 6 },
    ]);
    const step0 = autoDimensionDocument(base, { strategy: 'auto' }).doc;
    expect(diameterLabels(step0)).toEqual(['2x Ø12.00']);

    // Move h2 outside the plate
    const movedNotices: HoleCountNotice[] = [];
    const movedOut = syncAssociativeDimensions(
      { ...step0, entities: step0.entities.map((e) => (e.id === 'h2' ? translateEntity(e, 200, 0) : e)) },
      step0,
      (n) => movedNotices.push(n),
    );
    expect(diameterLabels(movedOut)).toEqual(['Ø12.00']);
    expect(movedNotices).toHaveLength(1);
    expect(movedNotices[0].kind).toBe('movedOut');

    // Add a new identical Ø12 hole inside the plate (e.g. COPY or CIRCLE)
    const addedCircle: CircleEntity = {
      ...makeBaseProps(movedOut),
      id: 'h3',
      type: 'circle',
      center: { x: 60, y: 40 },
      radius: 6,
    };
    const withThird = syncAssociativeDimensions(
      { ...movedOut, entities: [...movedOut.entities, addedCircle] },
      movedOut,
    );
    expect(diameterLabels(withThird)).toEqual(['2x Ø12.00']);

    // Add a new Ø20 hole inside the plate -> notifies with 1-click option
    const newSizeNotices: HoleCountNotice[] = [];
    const addedBig: CircleEntity = {
      ...makeBaseProps(withThird),
      id: 'h4',
      type: 'circle',
      center: { x: 90, y: 40 },
      radius: 10,
    };
    syncAssociativeDimensions(
      { ...withThird, entities: [...withThird.entities, addedBig] },
      withThird,
      (n) => newSizeNotices.push(n),
    );
    expect(newSizeNotices).toHaveLength(1);
    expect(newSizeNotices[0].kind).toBe('newSize');
    expect(newSizeNotices[0].diameter).toBeCloseTo(20, 4);
  });

  it('scales all holes together without splitting or losing the count', () => {
    const base = makePlate([
      { id: 'h1', x: 30, y: 40, r: 6 },
      { id: 'h2', x: 90, y: 40, r: 6 },
    ]);
    const step0 = autoDimensionDocument(base, { strategy: 'auto' }).doc;
    const scaled = syncAssociativeDimensions(
      { ...step0, entities: step0.entities.map((e) => scaleEntity(e, { x: 0, y: 0 }, 2)) },
      step0,
    );
    expect(diameterLabels(scaled)).toEqual(['2x Ø24.00']);
  });

  it('never silently changes user-edited or imported counts, flags clear mismatches in Pre-Export Check, and avoids multi-part false positives', () => {
    const base = makePlate([
      { id: 'h1', x: 30, y: 40, r: 6 },
      { id: 'h2', x: 90, y: 40, r: 6 },
    ]);
    const step0 = autoDimensionDocument(base, { strategy: 'auto' }).doc;

    // 1. User manually edits Override to "3x <>" -> Desk2D must stop managing it
    const userEdited: CadDocument = {
      ...step0,
      entities: step0.entities.map((e) =>
        e.type === 'dimension' && e.dimType === 'diameter' ? { ...e, textOverride: '3x <>' } : e,
      ),
    };
    const afterUserEdit = syncAssociativeDimensions(userEdited, step0);
    expect(diameterDims(afterUserEdit)[0].textOverride).toBe('3x <>');
    expect(diameterDims(afterUserEdit)[0].holeCountRefs).toBeUndefined();

    // Deleting a hole must NOT silently alter the user's manual "3x <>"
    const afterDelete = syncAssociativeDimensions(
      { ...afterUserEdit, entities: afterUserEdit.entities.filter((e) => e.id !== 'h1') },
      afterUserEdit,
    );
    expect(diameterDims(afterDelete)[0].textOverride).toBe('3x <>');

    // Pre-Export Check flags the clear mismatch (3x declared vs 1 hole)
    const checks = getPreExportCheck(afterDelete, 'en');
    const holeCheck = checks.find((c) => c.key === 'holeCountMismatch');
    expect(holeCheck).toBeDefined();
    expect(holeCheck!.count).toBe(1);
    expect(isPlotPrecheckIssue(holeCheck!, afterDelete)).toBe(true);

    // Explicit user-triggered fix updates "3x <>" to plain Ø12 (undefined override)
    const fixed = applyPreflightFix(afterDelete, 'fixHoleCounts');
    expect(fixed.changed).toBe(1);
    expect(diameterDims(fixed.doc)[0].textOverride).toBeUndefined();
    expect(getPreExportCheck(fixed.doc, 'en').find((c) => c.key === 'holeCountMismatch')?.count).toBe(0);

    // 2. Reopened DXF without live link: enlarging a hole does NOT silently mutate textOverride,
    //    but Pre-Export Check warns before PDF/export.
    const dxfDoc = parseDxf(writeDxf(step0));
    const dxfEnlarged: CadDocument = {
      ...dxfDoc,
      entities: dxfDoc.entities.map((e) =>
        e.type === 'circle' && Math.abs(e.center.x - 30) < 1 ? { ...e, radius: 9 } : e,
      ),
    };
    const dxfSynced = syncAssociativeDimensions(dxfEnlarged, dxfDoc);
    expect(diameterDims(dxfSynced)[0].textOverride).toBe('2x <>');
    const dxfCheck = getPreExportCheck(dxfSynced, 'en').find((c) => c.key === 'holeCountMismatch');
    expect(dxfCheck?.count).toBe(1);

    // 3. Multi-part drawing: two identical plates side by side, each with "2x Ø12" -> zero false positives!
    const plateB = cloneEntitySetWithRemap(step0.entities, (e) => translateEntity(e, 250, 0));
    const twoPlates: CadDocument = { ...step0, entities: [...step0.entities, ...plateB] };
    expect(getPreExportCheck(twoPlates, 'en').find((c) => c.key === 'holeCountMismatch')?.count).toBe(0);
  });

  it('survives .f2d save/reopen, COPY, MIRROR, ARRAY, BLOCK/EXPLODE, and cross-drawing paste; old fixed-text files open unchanged', () => {
    const base = makePlate([
      { id: 'h1', x: 30, y: 40, r: 6 },
      { id: 'h2', x: 90, y: 40, r: 6 },
    ]);
    const step0 = autoDimensionDocument(base, { strategy: 'auto' }).doc;

    // .f2d round-trip preserves live hole count link
    const reopened = deserializeProject(serializeProject(step0));
    const afterF2dDelete = syncAssociativeDimensions(
      { ...reopened, entities: reopened.entities.filter((e) => e.id !== 'h1') },
      reopened,
    );
    expect(diameterLabels(afterF2dDelete)).toEqual(['Ø12.00']);

    // COPY (cloneEntitySetWithRemap)
    const copied = cloneEntitySetWithRemap(step0.entities, (e) => translateEntity(e, 200, 0));
    const copiedDoc: CadDocument = { ...step0, entities: [...step0.entities, ...copied] };
    const copiedCircle = copied.find((e) => e.type === 'circle')!;
    const afterCopyDelete = syncAssociativeDimensions(
      { ...copiedDoc, entities: copiedDoc.entities.filter((e) => e.id !== copiedCircle.id) },
      copiedDoc,
    );
    expect(diameterLabels(afterCopyDelete).sort()).toEqual(['2x Ø12.00', 'Ø12.00']);

    // MIRROR keep-source
    const mirrored = cloneEntitySetWithRemap(step0.entities, (e) => mirrorEntity(e, { x: 200, y: 0 }, { x: 200, y: 100 }));
    const mirrorDoc: CadDocument = { ...step0, entities: mirrored };
    const mCircle = mirrored.find((e) => e.type === 'circle')!;
    const afterMirrorDelete = syncAssociativeDimensions(
      { ...mirrorDoc, entities: mirrorDoc.entities.filter((e) => e.id !== mCircle.id) },
      mirrorDoc,
    );
    expect(diameterLabels(afterMirrorDelete)).toEqual(['Ø12.00']);

    // Rectangular & Polar ARRAY
    const rectArr = createRectangularArray(step0.entities, 1, 2, 0, 200);
    const rectDoc: CadDocument = { ...step0, entities: rectArr };
    const rCircle = rectArr.find((e) => e.type === 'circle')!;
    expect(diameterLabels(syncAssociativeDimensions({ ...rectDoc, entities: rectDoc.entities.filter((e) => e.id !== rCircle.id) }, rectDoc))).toEqual(['Ø12.00']);

    const polarArr = createPolarArray(step0.entities, { x: 300, y: 0 }, 2, 180, false, step0);
    const polarDoc: CadDocument = { ...step0, entities: polarArr };
    const pCircle = polarArr.find((e) => e.type === 'circle')!;
    expect(diameterLabels(syncAssociativeDimensions({ ...polarDoc, entities: polarDoc.entities.filter((e) => e.id !== pCircle.id) }, polarDoc))).toEqual(['Ø12.00']);

    // BLOCK + EXPLODE preserves link
    const blockEnts = cloneEntitySetWithRemap(step0.entities, (e) => ({ ...e }) as CadEntity);
    const blkDoc: CadDocument = {
      ...step0,
      blocks: {
        ...step0.blocks,
        PLATEBLK: { name: 'PLATEBLK', basePoint: { x: 0, y: 0 }, entities: blockEnts },
      },
      entities: [
        {
          ...makeBaseProps(step0),
          id: 'ins1',
          type: 'insert',
          blockName: 'PLATEBLK',
          position: { x: 0, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
        },
      ],
    };
    const exploded = explodeInsertOneLevel(blkDoc.entities[0] as Extract<CadEntity, { type: 'insert' }>, blkDoc).entities;
    const expDoc: CadDocument = { ...blkDoc, entities: exploded };
    const eCircle = exploded.find((e) => e.type === 'circle')!;
    expect(diameterLabels(syncAssociativeDimensions({ ...expDoc, entities: expDoc.entities.filter((e) => e.id !== eCircle.id) }, expDoc))).toEqual(['Ø12.00']);

    // Cross-drawing paste (fresh blank target doc)
    const targetDoc = createBlankDocument();
    const pasted = cloneEntitySetWithRemap(step0.entities, (e) => translateEntity(e, 10, 10));
    const pastedDoc: CadDocument = { ...targetDoc, entities: pasted };
    const pastedCircle = pasted.find((e) => e.type === 'circle')!;
    expect(diameterLabels(syncAssociativeDimensions({ ...pastedDoc, entities: pastedDoc.entities.filter((e) => e.id !== pastedCircle.id) }, pastedDoc))).toEqual(['Ø12.00']);

    // Legacy .f2d drawing with fixed "2x <>" and no holeCountRefs opens unchanged
    const legacy = structuredClone(step0);
    for (const e of legacy.entities) {
      if (e.type === 'dimension') {
        delete e.assocRef1;
        delete e.assocRef2;
        delete e.holeCountRefs;
        delete e.holePartIds;
      }
    }
    const legacyReopened = deserializeProject(serializeProject(legacy));
    expect(diameterDims(legacyReopened)[0].textOverride).toBe('2x <>');
  });

  it('fast-exits without reallocating entities when unrelated geometry changes (Requirement 6)', () => {
    const base = makePlate([
      { id: 'h1', x: 30, y: 40, r: 6 },
      { id: 'h2', x: 90, y: 40, r: 6 },
    ]);
    const step0 = autoDimensionDocument(base, { strategy: 'auto' }).doc;
    const withNote: CadDocument = {
      ...step0,
      entities: [
        ...step0.entities,
        {
          ...makeBaseProps(step0),
          id: 'note1',
          type: 'line',
          p1: { x: 200, y: 0 },
          p2: { x: 250, y: 0 },
        },
      ],
    };
    const synced = syncAssociativeDimensions(withNote, step0);
    expect(synced.entities).toBe(withNote.entities);
  });
});
