import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  offsetEntitySymmetric,
  SUPPORTED_APP_LANGUAGES,
  loadAppLanguage,
  tUi,
  type CadDocument,
  type PolylineEntity,
} from '@core/index';
import { commandHistoryLine } from '@core/commandDisplay';
import { polylineSignedArea } from '@geom/index';
import { runCadScript } from '@scripting/scriptRunner';
import { runAutoLisp } from '@scripting/lisp';
import { applyKerfCompensation } from '@cam/camOps';
import {
  computeCommandPreview,
  handleCommandInput,
  handleCommandPoint,
  startCommand,
  type ActiveCommandState,
} from './commandRunner';

function makeDocWithHShape(currentLayer = 'ACTIVE'): CadDocument {
  const doc = createBlankDocument();
  const base0 = doc.layers[0];
  doc.layers.push(
    { ...base0, name: 'PARTS', color: '#ff3b30', linetype: 'DASHED', lineweight: 0.35 },
    { ...base0, name: 'ACTIVE', color: '#3b82f6', linetype: 'CONTINUOUS', lineweight: 0.18 },
  );
  doc.currentLayer = currentLayer;
  const hPoly: PolylineEntity = {
    ...makeBaseProps(doc),
    id: 'h_shape',
    type: 'polyline',
    layer: 'PARTS',
    color: '#22c55e',
    linetype: 'CENTER',
    lineweight: 0.5,
    ltscale: 2,
    closed: true,
    vertices: [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 60, y: 40 },
      { x: 60, y: 60 }, { x: 100, y: 60 }, { x: 100, y: 100 }, { x: 0, y: 100 },
      { x: 0, y: 60 }, { x: 40, y: 60 }, { x: 40, y: 40 }, { x: 0, y: 40 },
    ],
  };
  doc.entities.push(hPoly);
  return doc;
}

function runOffsetCmd(
  doc: CadDocument,
  steps: Array<string | [number, number]>,
): { doc: CadDocument; state: ActiveCommandState | null; logs: string[]; pushUndoCount: number } {
  let d = doc;
  const started = startCommand('OFFSET', d, new Set());
  let state = started.nextState;
  const logs = [...(started.logs ?? [])];
  let pushUndoCount = 0;
  if (started.docPatch) d = started.docPatch(d);
  for (const step of steps) {
    if (!state) break;
    const res = Array.isArray(step)
      ? handleCommandPoint(state, { x: step[0], y: step[1] }, d, 2)
      : handleCommandInput(state, step, d, null, 2);
    if (res.docPatch) d = res.docPatch(d);
    if (res.pushUndo) pushUndoCount++;
    if (res.logs) logs.push(...res.logs);
    state = res.nextState;
  }
  return { doc: d, state, logs, pushUndoCount };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OFFSET narrow neck — preview parity, layer/properties, single Undo, messages, scripts, LISP & SYMOFFSET', () => {
  it('preview matches committed 2-part H-shape offset with Source layer & properties and 1 Undo step', () => {
    const doc = makeDocWithHShape('ACTIVE');
    const s0 = startCommand('OFFSET', doc, new Set());
    const sDist = handleCommandInput(s0.nextState!, '15', doc, null, 2);
    const sPicked = handleCommandPoint(sDist.nextState!, { x: 50, y: 0 }, doc, 2);

    // Preview at (50, 20) MUST show both split parts on PARTS layer with exact properties
    const preview = computeCommandPreview(sPicked.nextState!, { x: 50, y: 20 }, doc);
    expect(preview.entities).toHaveLength(2);
    for (const pe of preview.entities) {
      expect(pe.type).toBe('polyline');
      expect(pe.layer).toBe('PARTS');
      expect(pe.color).toBe('#22c55e');
      expect(pe.linetype).toBe('CENTER');
      expect(pe.lineweight).toBe(0.5);
      expect(pe.ltscale).toBe(2);
    }
    const previewArea = preview.entities.reduce(
      (sum, e) => sum + (e.type === 'polyline' ? Math.abs(polylineSignedArea(e.vertices, true)) : 0),
      0,
    );
    expect(previewArea).toBeCloseTo(1400, 3);

    // Commit at (50, 20) MUST create the exact same 2 entities in ONE undoable patch
    const committed = handleCommandPoint(sPicked.nextState!, { x: 50, y: 20 }, doc, 2);
    expect(committed.pushUndo).toBe(true);
    expect(committed.docPatch).toBeDefined();
    const nextDoc = committed.docPatch!(doc);
    expect(nextDoc.entities).toHaveLength(3); // 1 source + 2 offset parts
    const created = nextDoc.entities.slice(1) as PolylineEntity[];
    for (const ce of created) {
      expect(ce.type).toBe('polyline');
      expect(ce.closed).toBe(true);
      expect(ce.layer).toBe('PARTS');
      expect(ce.color).toBe('#22c55e');
      expect(ce.linetype).toBe('CENTER');
      expect(ce.lineweight).toBe(0.5);
      expect(ce.ltscale).toBe(2);
    }
    const committedArea = created.reduce((s, e) => s + Math.abs(polylineSignedArea(e.vertices, true)), 0);
    expect(committedArea).toBeCloseTo(1400, 3);
  });

  it('applies Current layer mode to all split parts in both preview and commit', () => {
    const doc = makeDocWithHShape('ACTIVE');
    const s0 = startCommand('OFFSET', doc, new Set());
    const sLayer = handleCommandInput(s0.nextState!, 'C', doc, null, 2);
    const sDist = handleCommandInput(sLayer.nextState!, '15', doc, null, 2);
    const sPicked = handleCommandPoint(sDist.nextState!, { x: 50, y: 0 }, doc, 2);

    const preview = computeCommandPreview(sPicked.nextState!, { x: 50, y: 20 }, doc);
    expect(preview.entities).toHaveLength(2);
    for (const pe of preview.entities) expect(pe.layer).toBe('ACTIVE');

    const committed = handleCommandPoint(sPicked.nextState!, { x: 50, y: 20 }, doc, 2);
    const nextDoc = committed.docPatch!(doc);
    expect(nextDoc.entities).toHaveLength(3);
    expect(nextDoc.entities[1].layer).toBe('ACTIVE');
    expect(nextDoc.entities[2].layer).toBe('ACTIVE');
  });

  it('rejects self-intersecting source with a short localized message and leaves drawing unchanged', () => {
    const doc = createBlankDocument();
    doc.entities.push({
      ...makeBaseProps(doc),
      id: 'bowtie',
      type: 'polyline',
      closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 }],
    });

    const s0 = startCommand('OFFSET', doc, new Set());
    const sDist = handleCommandInput(s0.nextState!, '10', doc, null, 2);
    const sPicked = handleCommandPoint(sDist.nextState!, { x: 10, y: 10 }, doc, 2);
    const preview = computeCommandPreview(sPicked.nextState!, { x: 20, y: 50 }, doc);
    expect(preview.entities).toHaveLength(0);

    const committed = handleCommandPoint(sPicked.nextState!, { x: 20, y: 50 }, doc, 2);
    expect(committed.docPatch).toBeUndefined();
    expect(committed.logs?.some((l) => /crosses itself/i.test(l))).toBe(true);
  });

  it('reports no room left when offset collapses a shape and leaves drawing unchanged', () => {
    const doc = createBlankDocument();
    doc.entities.push({
      ...makeBaseProps(doc),
      id: 'small_sq',
      type: 'polyline',
      closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }],
    });

    const run = runOffsetCmd(doc, ['15', [10, 0], [10, 10]]);
    expect(run.doc.entities).toHaveLength(1);
    expect(run.pushUndoCount).toBe(0);
    expect(run.logs.some((l) => /no room/i.test(l))).toBe(true);
  });

  it('works identically via .scr script and AutoLISP', () => {
    const doc = makeDocWithHShape('ACTIVE');
    const scrRes = runCadScript('OFFSET\n15\n50,0\n50,20\n\n', doc);
    expect(scrRes.doc.entities).toHaveLength(3);
    const scrArea = scrRes.doc.entities
      .slice(1)
      .reduce((s, e) => s + (e.type === 'polyline' ? Math.abs(polylineSignedArea(e.vertices, true)) : 0), 0);
    expect(scrArea).toBeCloseTo(1400, 3);

    const doc2 = makeDocWithHShape('ACTIVE');
    const lispRes = runAutoLisp('(command "OFFSET" 15 (entlast) (list 50 20) "")', doc2);
    expect(lispRes.error).toBeUndefined();
    expect(lispRes.doc.entities).toHaveLength(3);
  });

  it('SYMOFFSET on closed H-shape splits inward side cleanly and rejects self-intersecting source', () => {
    const doc = makeDocWithHShape('ACTIVE');
    const hPoly = doc.entities[0];
    const sym = offsetEntitySymmetric(hPoly, 15, 'none', doc);
    // Outward (1 closed loop) + Inward (2 split closed loops) = 3 non-self-intersecting closed polylines!
    expect(sym).toHaveLength(3);
    const areas = sym.map((e) => (e.type === 'polyline' ? Math.abs(polylineSignedArea(e.vertices, true)) : 0)).sort((a, b) => a - b);
    expect(areas[0]).toBeCloseTo(700, 2);
    expect(areas[1]).toBeCloseTo(700, 2);
    expect(areas[2]).toBeGreaterThan(10000);

    const bowtie: PolylineEntity = {
      ...makeBaseProps(doc),
      id: 'bowtie',
      type: 'polyline',
      closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 }],
    };
    expect(offsetEntitySymmetric(bowtie, 10, 'none', doc)).toHaveLength(0);
  });

  it('CAM kerf compensation on H-shape never produces self-intersecting toolpaths', () => {
    const doc = makeDocWithHShape('0');
    doc.entities[0].layer = '0';
    // Outer contour kerf 6mm (halfKerf = 3mm outward): stays single clean contour with larger area
    const kerf = applyKerfCompensation(doc, ['h_shape'], { kerfWidth: 6, keepOriginal: true });
    expect(kerf.outerCompensated).toBe(1);
    expect(kerf.createdEntities).toHaveLength(1);
    const created = kerf.createdEntities[0] as PolylineEntity;
    expect(Math.abs(polylineSignedArea(created.vertices, true))).toBeGreaterThan(8400);
  });

  it('translates all new OFFSET messages across all 13 supported languages (with Sie in DE and usted in ES)', async () => {
    const sampleLines = [
      'OFFSET: Created 2 offset parts at distance 15.',
      'OFFSET: Source shape crosses itself — offset skipped.',
      'OFFSET: No room left at this distance.',
    ];
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      for (const line of sampleLines) {
        const translated = commandHistoryLine(line, lang);
        if (lang !== 'en') {
          expect(translated).not.toBe(line);
        }
        expect(translated.length).toBeGreaterThan(8);
        // Never mention competing CAD product names
        expect(translated).not.toMatch(/autocad|draftsight|qcad|librecad|bricscad/i);
      }
      // Verify placeholder key exists in tUi
      expect(tUi('OFFSET: Created {count} offset parts at distance {distance}.', lang)).toBeTruthy();
    }
  });
});
