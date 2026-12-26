import { describe, expect, it } from 'vitest';
import {
  burstBlockInsert,
  cloneEntity,
  cloneEntitySetWithRemap,
  copyNestedBlockEntity,
  createBlankDocument,
  createPathArray,
  createPolarArray,
  createRectangularArray,
  explodeEntity,
  explodeInsertOneLevel,
  findCornerFilletArcs,
  findFilletArcOtherLine,
  linkedEntityIds,
  makeBaseProps,
  offsetEntityDetailed,
  offsetEntitySymmetricDetailed,
  restoreFilletOrChamferCorner,
  smartChamferTwoLines,
  smartFilletTwoLines,
  updateSmartFilletRadius,
  type ArcEntity,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
  type HatchEntity,
  type InsertEntity,
  type LineEntity,
} from '@core/index';
import { commandHistoryLine } from '@core/commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage } from '@core/i18n';
import { cloneDocumentForDuplicateTab } from '@export/batchFileOps';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { parseDwg } from '@dwg/reader';
import { parseDxfBytesWithStats } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { syncAssociativeDimensions, syncAssociativeHatches } from '@parametric/index';
import { AgentSessionManager, executeAgentTool } from '@agent/index';
import { handleCommandInput, handleCommandPoint, startCommand, type CommandActionResult } from './commandRunner';

const near = (a: number, b: number, tol = 1e-4) => Math.abs(a - b) <= tol;

/** Two lines (0,0)-(100,0) and (100,0)-(100,60) filleted with R=10 -> line1 ends at (90,0), arc center (90,10). */
function filletedCornerDoc(radius = 10): CadDocument {
  const doc = createBlankDocument('Angle', 'mm');
  const base = makeBaseProps(doc);
  const l1: LineEntity = { ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } };
  const l2: LineEntity = { ...base, id: 'l2', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 60 } };
  const res = smartFilletTwoLines(l1, l2, radius, { x: 20, y: 0 }, { x: 100, y: 40 }, doc)!;
  doc.entities = [res.line1, res.line2, res.arc!];
  return doc;
}

/** Two lines (0,0)-(100,0) and (100,0)-(100,60) chamfered with 10x10. */
function chamferedCornerDoc(d1 = 10, d2 = 10): CadDocument {
  const doc = createBlankDocument('AngleChamfer', 'mm');
  const base = makeBaseProps(doc);
  const l1: LineEntity = { ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } };
  const l2: LineEntity = { ...base, id: 'l2', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 60 } };
  const res = smartChamferTwoLines(l1, l2, d1, d2, { x: 20, y: 0 }, { x: 100, y: 40 }, doc)!;
  doc.entities = [res.line1, res.line2, res.chamferLine!];
  return doc;
}

/** Run COPY on `ids` by `(dx, dy)` through the command runner. */
function runCopy(doc: CadDocument, ids: string[], dx: number, dy: number): CadDocument {
  const s0 = startCommand('COPY', doc, new Set(ids)).nextState!;
  const s1 = handleCommandPoint(s0, { x: 0, y: 0 }, doc, 2).nextState!;
  const r = handleCommandPoint(s1, { x: dx, y: dy }, doc, 2);
  return r.docPatch!(doc);
}

/** Run FILLETRAD noun-first on `arcId` with new radius `newR`. */
function runFilletRadNounFirst(doc: CadDocument, arcId: string, newR: number): { result: CommandActionResult; doc: CadDocument } {
  const started = startCommand('FILLETRAD', doc, new Set([arcId]));
  if (!started.nextState || started.nextState.step !== 1) return { result: started, doc };
  const result = handleCommandInput(started.nextState, String(newR), doc, null, 2);
  return { result, doc: result.docPatch ? result.docPatch(doc) : doc };
}

/** Run FILLETRAD verb-first by clicking `pickPt` and typing `newR`. */
function runFilletRadVerbFirst(doc: CadDocument, pickPt: { x: number; y: number }, newR: number): {
  pick: CommandActionResult;
  result?: CommandActionResult;
  doc: CadDocument;
} {
  const s0 = startCommand('FILLETRAD', doc, new Set()).nextState!;
  const pick = handleCommandPoint(s0, pickPt, doc, 2);
  if (!pick.nextState || pick.nextState.step !== 1) return { pick, doc };
  const result = handleCommandInput(pick.nextState, String(newR), doc, null, 2);
  return { pick, result, doc: result.docPatch ? result.docPatch(doc) : doc };
}

/** Build a synthetic beta.38-style drawing where the copied arc still carries the original lines' IDs. */
function beta38BrokenCopyDoc(): CadDocument {
  const doc = filletedCornerDoc(10);
  const [l1, l2, arc] = doc.entities as [LineEntity, LineEntity, ArcEntity];
  const copyL1: LineEntity = { ...cloneEntity(l1, true), p1: { x: 150, y: 0 }, p2: { x: 240, y: 0 } };
  const copyL2: LineEntity = { ...cloneEntity(l2, true), p1: { x: 250, y: 10 }, p2: { x: 250, y: 60 } };
  const copyArc: ArcEntity = {
    ...cloneEntity(arc, true),
    center: { x: 240, y: 10 },
    filletMemory: {
      kind: 'fillet',
      line1Id: l1.id, // Stale beta.38 reference pointing to original l1!
      line2Id: l2.id, // Stale beta.38 reference pointing to original l2!
      corner: { x: 250, y: 0 },
      line1End: 1,
      line2End: 0,
      value1: 10,
    },
  };
  doc.entities.push(copyL1, copyL2, copyArc);
  return deserializeProject(serializeProject(doc));
}

describe('Finding 3: FILLETRAD on a copied fillet never alters the original', () => {
  it('COPY +150 then FILLETRAD 15 keeps original line1 at X=90 and moves copy arc center to (235, 15)', () => {
    const doc0 = filletedCornerDoc(10);
    const copied = runCopy(doc0, doc0.entities.map((e) => e.id), 150, 0);
    expect(copied.entities).toHaveLength(6);
    const copyArc = copied.entities[5] as ArcEntity;
    expect(copyArc.type).toBe('arc');
    expect(copyArc.filletMemory?.line1Id).toBe(copied.entities[3].id);
    expect(copyArc.filletMemory?.line2Id).toBe(copied.entities[4].id);

    // Noun-first
    const noun = runFilletRadNounFirst(copied, copyArc.id, 15);
    expect(noun.result.pushUndo).toBe(true);
    const origL1 = noun.doc.entities.find((e) => e.id === 'l1') as LineEntity;
    const origL2 = noun.doc.entities.find((e) => e.id === 'l2') as LineEntity;
    const origArc = noun.doc.entities.find((e) => e.id === doc0.entities[2].id) as ArcEntity;
    const nextCopyL1 = noun.doc.entities.find((e) => e.id === copied.entities[3].id) as LineEntity;
    const nextCopyL2 = noun.doc.entities.find((e) => e.id === copied.entities[4].id) as LineEntity;
    const nextCopyArc = noun.doc.entities.find((e) => e.id === copyArc.id) as ArcEntity;

    expect(origL1.p2.x).toBeCloseTo(90, 6);
    expect(origL1.p2.y).toBeCloseTo(0, 6);
    expect(origL2.p1.x).toBeCloseTo(100, 6);
    expect(origL2.p1.y).toBeCloseTo(10, 6);
    expect(origArc.center.x).toBeCloseTo(90, 6);
    expect(origArc.center.y).toBeCloseTo(10, 6);
    expect(origArc.radius).toBeCloseTo(10, 6);

    expect(nextCopyL1.p2.x).toBeCloseTo(235, 6);
    expect(nextCopyL2.p1.y).toBeCloseTo(15, 6);
    expect(nextCopyArc.center.x).toBeCloseTo(235, 6);
    expect(nextCopyArc.center.y).toBeCloseTo(15, 6);
    expect(nextCopyArc.radius).toBeCloseTo(15, 6);

    // Verb-first mouse pick on copy arc midpoint (240 + 10*cos(-pi/4), 10 + 10*sin(-pi/4))
    const pickPt = { x: 240 + 10 * Math.SQRT1_2, y: 10 - 10 * Math.SQRT1_2 };
    const verb = runFilletRadVerbFirst(copied, pickPt, 15);
    expect(verb.result?.pushUndo).toBe(true);
    expect((verb.doc.entities.find((e) => e.id === 'l1') as LineEntity).p2.x).toBeCloseTo(90, 6);
    const verbCopyArc = verb.doc.entities.find((e) => e.id === copyArc.id) as ArcEntity;
    expect(verbCopyArc.center.x).toBeCloseTo(235, 6);
    expect(verbCopyArc.center.y).toBeCloseTo(15, 6);
  });

  it.each(['F2D', 'DXF', 'DWG'] as const)('round-trips COPY + FILLETRAD 15 accurately in %s', async (fmt) => {
    const doc0 = filletedCornerDoc(10);
    const copied = runCopy(doc0, doc0.entities.map((e) => e.id), 150, 0);
    const { doc: edited } = runFilletRadNounFirst(copied, copied.entities[5].id, 15);
    const reopened =
      fmt === 'F2D'
        ? deserializeProject(serializeProject(edited))
        : fmt === 'DXF'
          ? parseDxfBytesWithStats(new TextEncoder().encode(writeDxf(edited)), 'fillet.dxf').doc
          : (await parseDwg(serializeDrawingDwg(edited).bytes, 'fillet.dwg')).doc;

    const lines = reopened.entities.filter((e): e is LineEntity => e.type === 'line');
    const arcs = reopened.entities.filter((e): e is ArcEntity => e.type === 'arc');
    expect(lines).toHaveLength(4);
    expect(arcs).toHaveLength(2);
    const origHoriz = lines.find((l) => near(l.p1.x, 0) && near(l.p1.y, 0))!;
    expect(origHoriz.p2.x).toBeCloseTo(90, 4);
    const copyArc = arcs.find((a) => a.center.x > 150)!;
    expect(copyArc.center.x).toBeCloseTo(235, 4);
    expect(copyArc.center.y).toBeCloseTo(15, 4);
    expect(copyArc.radius).toBeCloseTo(15, 4);
  });

  it('drops filletMemory when only the arc (or arc + 1 line) is copied and gives the existing message', () => {
    const doc0 = filletedCornerDoc(10);
    const arcId = doc0.entities[2].id;
    const copiedArcOnly = runCopy(doc0, [arcId], 150, 0);
    const soloArc = copiedArcOnly.entities[3] as ArcEntity;
    expect(soloArc.filletMemory).toBeUndefined();

    const pickPt = { x: 240 + 10 * Math.SQRT1_2, y: 10 - 10 * Math.SQRT1_2 };
    const verb = runFilletRadVerbFirst(copiedArcOnly, pickPt, 15);
    expect(verb.pick.logs).toEqual(['FILLETRAD: Pick a remembered smart fillet arc.']);
    expect((verb.doc.entities.find((e) => e.id === 'l1') as LineEntity).p2.x).toBeCloseTo(90, 6);

    const copiedPartial = runCopy(doc0, ['l1', arcId], 150, 0);
    const partialArc = copiedPartial.entities.find((e): e is ArcEntity => e.type === 'arc' && e.id !== arcId)!;
    expect(partialArc.filletMemory).toBeUndefined();
  });

  it('remaps filletMemory on MIRROR (keep original), ROTATE Copy, SCALE Copy, ARRAY, Clipboard, Duplicate Tab, Block/Explode/Burst/NCOPY, OFFSET, and AI copy', async () => {
    // 1. MIRROR (keep original)
    {
      const doc = filletedCornerDoc(10);
      const s0 = startCommand('MIRROR', doc, new Set(doc.entities.map((e) => e.id))).nextState!;
      const s1 = handleCommandPoint(s0, { x: 130, y: 0 }, doc, 2).nextState!;
      const s2 = handleCommandPoint(s1, { x: 130, y: 60 }, doc, 2).nextState!;
      const mirrored = handleCommandInput(s2, 'N', doc, null, 2).docPatch!(doc);
      const copyArc = mirrored.entities[5] as ArcEntity;
      expect(copyArc.filletMemory?.line1Id).toBe(mirrored.entities[3].id);
      const { doc: after } = runFilletRadNounFirst(mirrored, copyArc.id, 15);
      expect((after.entities.find((e) => e.id === 'l1') as LineEntity).p2.x).toBeCloseTo(90, 6);
      const updatedCopyArc = after.entities.find((e) => e.id === copyArc.id) as ArcEntity;
      expect(updatedCopyArc.center.x).toBeCloseTo(175, 5);
      expect(updatedCopyArc.center.y).toBeCloseTo(15, 5);
    }

    // 2. ROTATE with Copy
    {
      const doc = filletedCornerDoc(10);
      const s0 = startCommand('ROTATE', doc, new Set(doc.entities.map((e) => e.id))).nextState!;
      const s1 = handleCommandPoint(s0, { x: 0, y: 0 }, doc, 2).nextState!;
      const s2 = handleCommandInput(s1, 'C', doc, null, 2).nextState!;
      const rotated = handleCommandInput(s2, '90', doc, null, 2).docPatch!(doc);
      const copyArc = rotated.entities[5] as ArcEntity;
      expect(copyArc.filletMemory?.line1Id).toBe(rotated.entities[3].id);
      const { doc: after } = runFilletRadNounFirst(rotated, copyArc.id, 15);
      expect((after.entities.find((e) => e.id === 'l1') as LineEntity).p2.x).toBeCloseTo(90, 6);
      expect((after.entities.find((e) => e.id === copyArc.id) as ArcEntity).radius).toBeCloseTo(15, 6);
    }

    // 3. SCALE with Copy
    {
      const doc = filletedCornerDoc(10);
      const s0 = startCommand('SCALE', doc, new Set(doc.entities.map((e) => e.id))).nextState!;
      const s1 = handleCommandPoint(s0, { x: 0, y: 0 }, doc, 2).nextState!;
      const s2 = handleCommandInput(s1, 'C', doc, null, 2).nextState!;
      const scaled = handleCommandInput(s2, '2', doc, null, 2).docPatch!(doc);
      const copyArc = scaled.entities[5] as ArcEntity;
      expect(copyArc.filletMemory?.line1Id).toBe(scaled.entities[3].id);
      const { doc: after } = runFilletRadNounFirst(scaled, copyArc.id, 30);
      expect((after.entities.find((e) => e.id === 'l1') as LineEntity).p2.x).toBeCloseTo(90, 6);
      expect((after.entities.find((e) => e.id === copyArc.id) as ArcEntity).radius).toBeCloseTo(30, 6);
    }

    // 4. ARRAY (rect, polar, path)
    {
      const doc = filletedCornerDoc(10);
      const rectCopies = createRectangularArray(doc.entities, 1, 2, 0, 150);
      const rectDoc = { ...doc, entities: [...doc.entities, ...rectCopies] };
      const rectArc = rectCopies[2] as ArcEntity;
      expect(rectArc.filletMemory?.line1Id).toBe(rectCopies[0].id);
      const { doc: afterRect } = runFilletRadNounFirst(rectDoc, rectArc.id, 15);
      expect((afterRect.entities.find((e) => e.id === 'l1') as LineEntity).p2.x).toBeCloseTo(90, 6);
      expect((afterRect.entities.find((e) => e.id === rectArc.id) as ArcEntity).center.x).toBeCloseTo(235, 5);

      const polarCopies = createPolarArray(doc.entities, { x: 0, y: 0 }, 2, 180, true, doc);
      expect((polarCopies[2] as ArcEntity).filletMemory?.line1Id).toBe(polarCopies[0].id);

      const pathLine: LineEntity = { ...makeBaseProps(doc), id: 'path', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 200, y: 0 } };
      const pathCopies = createPathArray(doc.entities, pathLine, doc, 'count', 2, false);
      expect((pathCopies[2] as ArcEntity).filletMemory?.line1Id).toBe(pathCopies[0].id);
    }

    // 5. Clipboard between tabs (cloneEntitySetWithRemap) & Duplicate Tab
    {
      const doc = filletedCornerDoc(10);
      const pasted = cloneEntitySetWithRemap(doc.entities, (e) => cloneEntity(e, false));
      expect((pasted[2] as ArcEntity).filletMemory?.line1Id).toBe(pasted[0].id);
      expect((pasted[2] as ArcEntity).filletMemory?.line2Id).toBe(pasted[1].id);

      const dup = cloneDocumentForDuplicateTab(doc, [doc.name]);
      const { doc: editedDup } = runFilletRadNounFirst(dup, dup.entities[2].id, 15);
      expect((editedDup.entities[2] as ArcEntity).radius).toBeCloseTo(15, 6);
      expect((doc.entities[0] as LineEntity).p2.x).toBeCloseTo(90, 6);
    }

    // 6. Block + EXPLODE (1-level & full) + BURST + NCOPY
    {
      const doc = filletedCornerDoc(10);
      const blkEnts = cloneEntitySetWithRemap(doc.entities, (e) => cloneEntity(e, false));
      expect((blkEnts[2] as ArcEntity).filletMemory?.line1Id).toBe(blkEnts[0].id);
      doc.blocks.CORNER = { name: 'CORNER', basePoint: { x: 0, y: 0 }, entities: blkEnts };
      const ins: InsertEntity = {
        ...makeBaseProps(doc),
        id: 'ins1',
        type: 'insert',
        blockName: 'CORNER',
        position: { x: 150, y: 0 },
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
      };
      doc.entities.push(ins);

      const oneLevel = explodeInsertOneLevel(ins, doc).entities;
      const expArc1 = oneLevel.find((e): e is ArcEntity => e.type === 'arc')!;
      const expLines1 = oneLevel.filter((e): e is LineEntity => e.type === 'line');
      expect(expArc1.filletMemory?.line1Id).toBe(expLines1[0].id);
      expect(expArc1.filletMemory?.line2Id).toBe(expLines1[1].id);
      const docAfterExp = { ...doc, entities: [...doc.entities.filter((e) => e.id !== 'ins1'), ...oneLevel] };
      const { doc: afterExpEdit } = runFilletRadNounFirst(docAfterExp, expArc1.id, 15);
      expect((afterExpEdit.entities.find((e) => e.id === 'l1') as LineEntity).p2.x).toBeCloseTo(90, 6);
      expect((afterExpEdit.entities.find((e) => e.id === expArc1.id) as ArcEntity).center.x).toBeCloseTo(235, 5);

      const fullExploded = explodeEntity(ins, doc)!;
      const expArcFull = fullExploded.find((e): e is ArcEntity => e.type === 'arc')!;
      const expLinesFull = fullExploded.filter((e): e is LineEntity => e.type === 'line');
      expect(expArcFull.filletMemory?.line1Id).toBe(expLinesFull[0].id);

      const bursted = burstBlockInsert(ins, doc);
      const burstArc = bursted.find((e): e is ArcEntity => e.type === 'arc')!;
      const burstLines = bursted.filter((e): e is LineEntity => e.type === 'line');
      expect(burstArc.filletMemory?.line1Id).toBe(burstLines[0].id);

      // Single nested child copy must NOT keep filletMemory
      const singleNested = copyNestedBlockEntity(ins, blkEnts[2].id, doc) as ArcEntity;
      expect(singleNested.filletMemory).toBeUndefined();
    }

    // 7. OFFSET & SYMOFFSET strip filletMemory
    {
      const doc = filletedCornerDoc(10);
      const offArc = offsetEntityDetailed(doc.entities[2], 3, { x: 90, y: 10 }).entities[0] as ArcEntity;
      expect(offArc.filletMemory).toBeUndefined();

      const chDoc = chamferedCornerDoc(10, 10);
      const offChamfer = offsetEntityDetailed(chDoc.entities[2], 3, { x: 0, y: 0 }).entities[0] as LineEntity;
      expect(offChamfer.filletMemory).toBeUndefined();
      const symChamfer = offsetEntitySymmetricDetailed(chDoc.entities[2], 3, 'none', chDoc).entities as LineEntity[];
      for (const s of symChamfer) expect(s.filletMemory).toBeUndefined();
    }

    // 8. AI agent copy (cad_modify_entities copy: true)
    {
      const doc = filletedCornerDoc(10);
      const mgr = new AgentSessionManager(doc);
      const res = await executeAgentTool(mgr, 'cad_modify_entities', {
        action: 'move',
        ids: doc.entities.map((e) => e.id),
        copy: true,
        dx: 150,
        dy: 0,
      });
      expect(res.ok, res.error).toBe(true);
      const afterCopy = mgr.getDocument();
      const aiArc = afterCopy.entities[5] as ArcEntity;
      expect(aiArc.filletMemory?.line1Id).toBe(afterCopy.entities[3].id);
      const { doc: edited } = runFilletRadNounFirst(afterCopy, aiArc.id, 15);
      expect((edited.entities.find((e) => e.id === 'l1') as LineEntity).p2.x).toBeCloseTo(90, 6);
      expect((edited.entities.find((e) => e.id === aiArc.id) as ArcEntity).center.x).toBeCloseTo(235, 5);
    }

    // 9. Chamfer COPY + RESTORECORNER only restores the copy, never the original
    {
      const chDoc = chamferedCornerDoc(10, 10);
      const copied = runCopy(chDoc, chDoc.entities.map((e) => e.id), 150, 0);
      const copyChamfer = copied.entities[5] as LineEntity;
      expect(copyChamfer.filletMemory?.line1Id).toBe(copied.entities[3].id);
      const restored = restoreFilletOrChamferCorner(copied, copyChamfer.id);
      expect(restored.restored).toBe(true);
      expect((restored.doc.entities.find((e) => e.id === 'l1') as LineEntity).p2.x).toBeCloseTo(90, 6);
      expect((restored.doc.entities.find((e) => e.id === copied.entities[3].id) as LineEntity).p2.x).toBeCloseTo(250, 6);
    }
  });
});

describe('Requirements 2 & 3: Stale beta.38 filletMemory is rejected safely everywhere', () => {
  it('FILLETRAD on a beta.38 broken copy changes nothing and guides user to delete arc and use FILLET', () => {
    const doc = beta38BrokenCopyDoc();
    const copyArc = doc.entities[5] as ArcEntity;

    // Noun-first
    const noun = runFilletRadNounFirst(doc, copyArc.id, 15);
    expect(noun.result.docPatch).toBeUndefined();
    expect(noun.result.logs?.[0]).toMatch(/FILLETRAD:/);
    expect(noun.result.logs?.[0]).toMatch(/FILLET/);
    expect((noun.doc.entities.find((e) => e.id === 'l1') as LineEntity).p2.x).toBeCloseTo(90, 6);
    expect((noun.doc.entities.find((e) => e.id === copyArc.id) as ArcEntity).radius).toBeCloseTo(10, 6);

    // Verb-first mouse click
    const pickPt = { x: 240 + 10 * Math.SQRT1_2, y: 10 - 10 * Math.SQRT1_2 };
    const verb = runFilletRadVerbFirst(doc, pickPt, 15);
    expect(verb.pick.docPatch).toBeUndefined();
    expect(verb.pick.nextState?.step).not.toBe(1);
    expect(verb.pick.logs?.[0]).toMatch(/FILLETRAD:/);
    expect(verb.pick.logs?.[0]).toMatch(/FILLET/);

    // Direct core API
    const direct = updateSmartFilletRadius(doc, copyArc.id, 15);
    expect(direct.updated).toBe(false);
    expect((direct.doc.entities.find((e) => e.id === 'l1') as LineEntity).p2.x).toBeCloseTo(90, 6);
  });

  it('RESTORECORNER and other filletMemory consumers follow the same geometric validation', () => {
    const doc = beta38BrokenCopyDoc();
    const copyArc = doc.entities[5] as ArcEntity;

    // Noun-first RESTORECORNER
    const noun = startCommand('RESTORECORNER', doc, new Set([copyArc.id]));
    expect(noun.docPatch).toBeUndefined();
    expect(noun.logs?.[0]).toMatch(/RESTORECORNER:/);
    expect(noun.logs?.[0]).toMatch(/FILLET/);

    // Verb-first RESTORECORNER
    const s0 = startCommand('RESTORECORNER', doc, new Set()).nextState!;
    const pickPt = { x: 240 + 10 * Math.SQRT1_2, y: 10 - 10 * Math.SQRT1_2 };
    const verb = handleCommandPoint(s0, pickPt, doc, 2);
    expect(verb.docPatch).toBeUndefined();
    expect(verb.logs?.[0]).toMatch(/RESTORECORNER:/);
    expect(verb.logs?.[0]).toMatch(/FILLET/);

    // Direct restoreFilletOrChamferCorner
    const direct = restoreFilletOrChamferCorner(doc, copyArc.id);
    expect(direct.restored).toBe(false);

    // linkedEntityIds does not treat broken copyArc as linked to original lines
    const docOnlyBroken: CadDocument = { ...doc, entities: [doc.entities[0], doc.entities[1], copyArc] };
    const linked = linkedEntityIds(docOnlyBroken);
    expect(linked.has(copyArc.id)).toBe(false);
    expect(linked.has('l1')).toBe(false);

    // findCornerFilletArcs / findFilletArcOtherLine never match the stale copyArc to original lines
    const l1 = doc.entities[0] as LineEntity;
    const l2 = doc.entities[1] as LineEntity;
    expect(findCornerFilletArcs(doc, l1, l2).some((a) => a.id === copyArc.id)).toBe(false);
    expect(findFilletArcOtherLine(doc, l1, copyArc)).toBeNull();
  });
});

describe('Requirement 4: FILLETRAD and RESTORECORNER respect locked layers and never move the arc layer', () => {
  function mixedLayerDoc(lockSteel: boolean): CadDocument {
    const doc = filletedCornerDoc(10);
    doc.layers.push({
      ...doc.layers[0],
      name: 'Steel',
      locked: lockSteel,
    });
    doc.currentLayer = 'Steel';
    doc.entities[0] = { ...doc.entities[0], layer: 'Steel' };
    doc.entities[1] = { ...doc.entities[1], layer: '0' };
    doc.entities[2] = { ...doc.entities[2], layer: '0' };
    return doc;
  }

  it('refuses FILLETRAD and RESTORECORNER when a linked corner line is on a locked layer, with FILLET message', () => {
    const doc = mixedLayerDoc(true);
    const arcId = doc.entities[2].id;
    const pickPt = { x: 90 + 10 * Math.SQRT1_2, y: 10 - 10 * Math.SQRT1_2 };

    // FILLETRAD noun-first
    const noun = runFilletRadNounFirst(doc, arcId, 15);
    expect(noun.result.docPatch).toBeUndefined();
    expect(noun.result.logs).toEqual(['FILLETRAD: The object is on the locked layer "Steel" (read-only). Unlock the layer to edit it.']);
    expect(noun.result.outcome?.lockedLayers).toEqual(['Steel']);
    expect((noun.doc.entities[0] as LineEntity).p2.x).toBeCloseTo(90, 6);
    expect(noun.doc.entities[2].layer).toBe('0');

    // FILLETRAD verb-first
    const verb = runFilletRadVerbFirst(doc, pickPt, 15);
    expect(verb.pick.logs).toEqual(['FILLETRAD: The object is on the locked layer "Steel" (read-only). Unlock the layer to edit it.']);
    expect(verb.pick.outcome?.lockedLayers).toEqual(['Steel']);

    // Direct API
    const direct = updateSmartFilletRadius(doc, arcId, 15);
    expect(direct.updated).toBe(false);
    expect((direct.doc.entities[0] as LineEntity).p2.x).toBeCloseTo(90, 6);

    // RESTORECORNER noun-first & verb-first
    const rcNoun = startCommand('RESTORECORNER', doc, new Set([arcId]));
    expect(rcNoun.docPatch).toBeUndefined();
    expect(rcNoun.logs).toEqual(['RESTORECORNER: The object is on the locked layer "Steel" (read-only). Unlock the layer to edit it.']);
    expect(rcNoun.outcome?.lockedLayers).toEqual(['Steel']);

    const rcVerb0 = startCommand('RESTORECORNER', doc, new Set()).nextState!;
    const rcVerb = handleCommandPoint(rcVerb0, pickPt, doc, 2);
    expect(rcVerb.docPatch).toBeUndefined();
    expect(rcVerb.logs).toEqual(['RESTORECORNER: The object is on the locked layer "Steel" (read-only). Unlock the layer to edit it.']);
  });

  it('never moves the arc to another layer when updating radius on unlocked mixed layers', () => {
    const doc = mixedLayerDoc(false);
    const arcId = doc.entities[2].id;
    const { doc: after } = runFilletRadNounFirst(doc, arcId, 15);
    const nextArc = after.entities.find((e) => e.id === arcId) as ArcEntity;
    expect(nextArc.radius).toBeCloseTo(15, 6);
    expect(nextArc.layer).toBe('0');
    expect((after.entities.find((e) => e.id === 'l1') as LineEntity).layer).toBe('Steel');
  });
});

describe('Requirement 5: Associative dimensions, hatches, constraints, and 1-step Undo/Redo', () => {
  it('updates copy associative radial dim, linear dim, and hatch without disturbing the original', () => {
    const doc = filletedCornerDoc(10);
    const base = makeBaseProps(doc);
    const [l1, l2, arc] = doc.entities as [LineEntity, LineEntity, ArcEntity];
    // Close the corner into a 4-sided + fillet loop so an associative hatch can track it
    const l3: LineEntity = { ...base, id: 'l3', type: 'line', p1: { x: 100, y: 60 }, p2: { x: 0, y: 60 } };
    const l4: LineEntity = { ...base, id: 'l4', type: 'line', p1: { x: 0, y: 60 }, p2: { x: 0, y: 0 } };
    const radDim: DimensionEntity = {
      ...base,
      id: 'rdim',
      type: 'dimension',
      dimType: 'radius',
      p1: { ...arc.center },
      p2: { x: 90 + 10 * Math.SQRT1_2, y: 10 - 10 * Math.SQRT1_2 },
      textPos: { x: 110, y: -10 },
      assocRef1: { entityId: arc.id, pointRole: 'center' },
      assocRef2: { entityId: arc.id, pointRole: 'rim' },
    };
    const linDim: DimensionEntity = {
      ...base,
      id: 'ldim',
      type: 'dimension',
      dimType: 'aligned',
      p1: { x: 0, y: 0 },
      p2: { x: 90, y: 0 },
      textPos: { x: 45, y: -12 },
      assocRef1: { entityId: l1.id, pointRole: 'p1' },
      assocRef2: { entityId: l1.id, pointRole: 'p2' },
    };
    const hatch: HatchEntity = {
      ...base,
      id: 'h1',
      type: 'hatch',
      pattern: 'ANSI31',
      scale: 1,
      angle: 0,
      loops: [[{ x: 0, y: 0 }, { x: 90, y: 0 }, { x: 100, y: 10 }, { x: 100, y: 60 }, { x: 0, y: 60 }]],
      associativeLoopGroups: [[l1.id, arc.id, l2.id, l3.id, l4.id]],
    };
    doc.entities.push(l3, l4, radDim, linDim, hatch);

    const copied = runCopy(doc, doc.entities.map((e) => e.id), 150, 0);
    const copyEntities = copied.entities.slice(doc.entities.length);
    const copyArc = copyEntities.find((e): e is ArcEntity => e.type === 'arc')!;
    const copyRadDim = copyEntities.find((e): e is DimensionEntity => e.type === 'dimension' && e.dimType === 'radius')!;
    const copyLinDim = copyEntities.find((e): e is DimensionEntity => e.type === 'dimension' && e.dimType === 'aligned')!;
    const copyHatch = copyEntities.find((e): e is HatchEntity => e.type === 'hatch')!;

    const { result, doc: editedRaw } = runFilletRadNounFirst(copied, copyArc.id, 15);
    expect(result.pushUndo).toBe(true);
    const edited = syncAssociativeHatches(syncAssociativeDimensions(editedRaw), copied);

    // Original untouched
    expect((edited.entities.find((e) => e.id === 'l1') as LineEntity).p2.x).toBeCloseTo(90, 5);
    const oRad = edited.entities.find((e) => e.id === 'rdim') as DimensionEntity;
    expect(Math.hypot(oRad.p2.x - oRad.p1.x, oRad.p2.y - oRad.p1.y)).toBeCloseTo(10, 4);
    const oLin = edited.entities.find((e) => e.id === 'ldim') as DimensionEntity;
    expect(Math.hypot(oLin.p2.x - oLin.p1.x, oLin.p2.y - oLin.p1.y)).toBeCloseTo(90, 4);

    // Copy updated
    const cRad = edited.entities.find((e) => e.id === copyRadDim.id) as DimensionEntity;
    expect(Math.hypot(cRad.p2.x - cRad.p1.x, cRad.p2.y - cRad.p1.y)).toBeCloseTo(15, 4);
    const cLin = edited.entities.find((e) => e.id === copyLinDim.id) as DimensionEntity;
    expect(Math.hypot(cLin.p2.x - cLin.p1.x, cLin.p2.y - cLin.p1.y)).toBeCloseTo(85, 4);
    const cHatch = edited.entities.find((e) => e.id === copyHatch.id) as HatchEntity;
    expect(cHatch.loops[0].some((p) => near(p.x, 235, 1e-2) && near(p.y, 0, 1e-2))).toBe(true);
  });

  it('translates the stale filletMemory guidance in all 13 UI languages', async () => {
    const msgs = [
      'FILLETRAD: The remembered lines no longer meet this arc at that corner — nothing changed. Delete the arc and use FILLET to round the corner again.',
      'RESTORECORNER: The remembered lines no longer meet this corner — nothing changed. Delete the arc or chamfer and use FILLET with radius 0.',
    ];
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      for (const msg of msgs) {
        const tr = commandHistoryLine(msg, lang);
        if (lang === 'en') expect(tr).toBe(msg);
        else expect(tr, `${lang}: ${msg}`).not.toBe(msg);
      }
    }
  });
});
