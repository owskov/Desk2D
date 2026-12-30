/**
 * Regression tests for the internal review of preview group `advanced_annotate_gdt`
 * (Tables, GD&T, Fields & Styles). Each block names the review item it covers.
 */
import { describe, expect, it } from 'vitest';
import {
  arctextGlyphs,
  CadDocument,
  CadEntity,
  computeDimensionGeometry,
  createBlankDocument,
  createLiveWorksheet,
  entityDistanceToPoint,
  refreshLiveWorksheet,
  resolveDimensionCollisions,
  setCurrentDimStyle,
  TableEntity,
  spellCheckDocument,
} from '@core/index';
import { applyDataLinkToDocument, deserializeProject, serializeProject } from '@export/index';
import { computeCommandPreview, handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';
import { annotationLayerFor, createPlaceEntitiesCommandState, placementBlockedReason } from './annotatePlacement';
import { intersectSegments } from '@geom/index';

const base = { color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };

/** Synthetic flange plate like the review fixture: 160×80 plate, holes, dims below and left. */
function flangeDoc(): CadDocument {
  const doc = createBlankDocument();
  doc.layers.push(
    { name: 'KONTUR', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.5, visible: true, frozen: false, locked: false, printable: true },
    { name: 'MAAL', color: '#00ff00', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
  );
  const ents: CadEntity[] = [
    { ...base, id: 'l1', layer: 'KONTUR', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 160, y: 0 } },
    { ...base, id: 'l2', layer: 'KONTUR', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 0, y: 80 } },
    { ...base, id: 'c1', layer: 'KONTUR', type: 'circle', center: { x: 20, y: 20 }, radius: 5 },
    { ...base, id: 'c2', layer: 'KONTUR', type: 'circle', center: { x: 140, y: 20 }, radius: 5 },
    { ...base, id: 'c3', layer: 'KONTUR', type: 'circle', center: { x: 80, y: 40 }, radius: 20 },
    // Two horizontal dims below the plate, labels overlapping
    { ...base, id: 'd160', layer: 'MAAL', type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 0 }, p2: { x: 160, y: 0 }, textPos: { x: 80, y: -12 } },
    { ...base, id: 'd120', layer: 'MAAL', type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: 20, y: 20 }, p2: { x: 140, y: 20 }, textPos: { x: 80, y: -13 } },
    // Two vertical dims left of the plate, labels overlapping
    { ...base, id: 'd80', layer: 'MAAL', type: 'dimension', dimType: 'linear', linearDir: 'vertical', p1: { x: 0, y: 0 }, p2: { x: 0, y: 80 }, textPos: { x: -15, y: 40 } },
    { ...base, id: 'd50', layer: 'MAAL', type: 'dimension', dimType: 'linear', linearDir: 'vertical', p1: { x: 20, y: 20 }, p2: { x: 20, y: 70 }, textPos: { x: -16, y: 42 } },
  ];
  doc.entities.push(...ents);
  return doc;
}

function apply(doc: CadDocument, res: { docPatch?: (d: CadDocument) => CadDocument }): CadDocument {
  return res.docPatch ? res.docPatch(doc) : doc;
}

describe('advanced_annotate_gdt review fixes', () => {
  it('Auto Space removes extension crossings even when the labels do not overlap, on every side of a part', () => {
    for (const [horizontal, side] of [[false, -1], [false, 1], [true, -1], [true, 1]] as const) {
      const doc = createBlankDocument();
      const point = (along: number, outward: number) => horizontal ? { x: along, y: outward * side } : { x: outward * side, y: along };
      doc.entities = [
        { ...base, id: 'outer', layer: '0', type: 'dimension', dimType: 'linear', linearDir: horizontal ? 'horizontal' : 'vertical', p1: point(0, 0), p2: point(80, 0), textPos: point(40, 16) },
        { ...base, id: 'inner', layer: '0', type: 'dimension', dimType: 'linear', linearDir: horizontal ? 'horizontal' : 'vertical', p1: point(15, 0), p2: point(65, 0), textPos: point(40, 35) },
      ];
      const result = resolveDimensionCollisions(doc);
      expect(result.adjustedCount).toBe(1);
      expect(result.unresolvedCount).toBe(0);
      const [outer, inner] = result.doc.entities;
      expect(inner).toBe(doc.entities[1]);
      if (outer.type !== 'dimension' || inner.type !== 'dimension') throw new Error('Dimensions lost');
      expect((horizontal ? outer.textPos.y : outer.textPos.x) * side).toBeGreaterThan(35);
      expect(outer.p1).toEqual(doc.entities[0].type === 'dimension' && doc.entities[0].p1);
      const big = computeDimensionGeometry(outer, result.doc), small = computeDimensionGeometry(inner, result.doc);
      for (const [a, b] of [[small.ext1Start, small.ext1End], [small.ext2Start, small.ext2End]]) {
        expect(intersectSegments(big.dimLineStart, big.dimLineEnd, a!, b!)).toBeNull();
      }
      expect(resolveDimensionCollisions(result.doc).adjustedCount).toBe(0);
      expect(computeDimensionGeometry(outer, doc).value).toBe(80);
      expect(computeDimensionGeometry(inner, doc).value).toBe(50);
    }
  });

  it('2.9 DIMAUTOSPACE moves crowded labels outward, never into the part', () => {
    const doc = flangeDoc();
    const res = resolveDimensionCollisions(doc);
    expect(res.adjustedCount).toBeGreaterThan(0);
    const d160 = res.doc.entities.find((e) => e.id === 'd160');
    const d80 = res.doc.entities.find((e) => e.id === 'd80');
    expect(d160?.type === 'dimension' && d160.textPos.y).toBeLessThan(-13); // longer dimension outside
    expect(d80?.type === 'dimension' && d80.textPos.x).toBeLessThan(-16); // longer dimension outside
    // Nothing selected: ask before changing the whole drawing, with a ghost of what moves.
    const started = startCommand('DIMAUTOSPACE', doc, new Set());
    expect(started.docPatch).toBeUndefined();
    expect(started.nextState?.options?.map((o) => o.keyword)).toEqual(['ALL', 'PICK', 'CANCEL']);
    expect(computeCommandPreview(started.nextState!, null, doc).entities.length).toBeGreaterThan(0);
    const all = handleCommandInput(started.nextState!, 'ALL', doc, null, 1);
    expect(all.selection && [...all.selection]).toEqual(expect.arrayContaining(['d160', 'd80']));
  });

  it('2.10 ARCTEXT uses normal letter spacing (centred) instead of spreading over the whole arc', () => {
    const arc = { center: { x: 0, y: 0 }, radius: 220, startAngle: Math.PI / 4, endAngle: (3 * Math.PI) / 4, text: 'PUMP SIDE', height: 3.5, side: 'convex' as const, offsetFromArc: 1 };
    const fit = arctextGlyphs(arc);
    const centred = arctextGlyphs({ ...arc, align: 'center' });
    const span = (g: typeof fit) => Math.hypot(g[0].pos.x - g[g.length - 1].pos.x, g[0].pos.y - g[g.length - 1].pos.y);
    expect(span(centred)).toBeLessThan(span(fit) / 4);
    expect(span(centred)).toBeGreaterThan(3.5 * 0.85 * 6); // about 8 letter advances
    // Text longer than the arc falls back to fit
    expect(arctextGlyphs({ ...arc, radius: 5, align: 'center' })).toHaveLength(8);
  });

  it('2.11 SPELL suggests EDGES for EGDES, accepts Danish compounds, ignores P-1 and fields', () => {
    const doc = createBlankDocument();
    const t = (id: string, text: string, extra: Partial<CadEntity> = {}): CadEntity =>
      ({ ...base, id, layer: '0', type: 'text', position: { x: 0, y: 0 }, text, height: 3.5, rotation: 0, align: 'left', ...extra }) as CadEntity;
    doc.entities.push(
      t('n', 'NOTE: CHAMFER ALL EGDES'),
      t('title', 'FLANGEPLADE'),
      t('p1', 'P-1'),
      t('f', 'advanced_annotate_gdt_flangeplade.dxf', { fieldExpr: '%<\\AcVar Filename>%' } as Partial<CadEntity>),
    );
    const issues = spellCheckDocument(doc);
    expect(issues.map((i) => i.word)).toEqual(['EGDES']);
    expect(issues[0].suggestions[0]).toBe('EDGES');
    expect(issues[0].suggestions.length).toBeLessThanOrEqual(6);
  });

  it('2.3 / §4 DIMBREAK breaks the dimension whose line was clicked, not a neighbour via its extension line', () => {
    const doc = flangeDoc();
    // d120 extension line at x=20 runs from y≈20 down to y=-13; d160 line at y=-12. Click on d160's line next to x=20.
    const st = startCommand('DIMBREAK', doc, new Set()).nextState!;
    const res = handleCommandPoint(st, { x: 20.2, y: -12 }, doc, 1);
    const after = apply(doc, res);
    const d160 = after.entities.find((e) => e.id === 'd160');
    const d120 = after.entities.find((e) => e.id === 'd120');
    expect(d160?.type === 'dimension' && d160.breaks?.length).toBe(1);
    expect(d120?.type === 'dimension' && d120.breaks).toBeUndefined();
  });

  it('§4 a dimension label is clickable anywhere on its text at any zoom', () => {
    const doc = createBlankDocument();
    const dia: CadEntity = { ...base, id: 'dd', layer: '0', type: 'dimension', dimType: 'diameter', p1: { x: 80, y: 40 }, p2: { x: 100, y: 40 }, textPos: { x: 130, y: 60 } } as CadEntity;
    doc.entities.push(dia);
    const th = doc.dimStyle.textHeight;
    // A point on the label but away from its centre point and from the drawn line
    const d = entityDistanceToPoint(dia, { x: 130 + th * 0.9, y: 60 + th * 0.3 }, doc);
    expect(d).toBe(0);
  });

  it('§7.1 verb-first: the seven commands ask for objects instead of stopping', () => {
    const doc = flangeDoc();
    for (const cmd of ['DIMSPACE', 'QDIM', 'DIMINSPECT', 'MLEADERALIGN', 'TCOUNT', 'STROKEFONT']) {
      const res = startCommand(cmd, doc, new Set());
      expect(res.nextState?.name, cmd).toBe(cmd);
      expect(res.nextState?.mode, cmd).toBe('SELECT');
    }
    const arc = startCommand('ARCTEXT', doc, new Set());
    expect(arc.nextState?.name).toBe('ARCTEXT');
    expect(arc.nextState?.entityIds).toEqual([]);
  });

  it('§7.1 DIMSPACE: pick on canvas, Enter, dimensions get spaced', () => {
    const doc = flangeDoc();
    let st = startCommand('DIMSPACE', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 10, y: -12 }, doc, 0.3).nextState!; // d160 dim line (outside d120's span)
    st = handleCommandPoint(st, { x: 130, y: -13 }, doc, 0.3).nextState!; // d120 dim line
    expect(st.entityIds?.length).toBe(2);
    const done = handleCommandInput(st, '', doc, null, 1);
    expect(done.docPatch).toBeTruthy();
    expect(done.nextState).toBeNull();
  });

  it('§7.1 TCOUNT: Enter in the pick step finishes the pick (not read as numbering options)', () => {
    const doc = createBlankDocument();
    doc.entities.push({ ...base, id: 'ld', layer: '0', type: 'leader', points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], text: '', textHeight: 3.5 } as CadEntity);
    let st = startCommand('TCOUNT', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 5, y: 5 }, doc, 1).nextState!;
    const next = handleCommandInput(st, '', doc, null, 1);
    expect(next.nextState?.name).toBe('TCOUNT');
    expect(next.nextState?.mode).toBe('overwrite');
    expect(next.nextState?.options.map((o) => o.label).join(' ')).toMatch(/top → bottom/);
  });

  it('§7.2 QDIM places the chain where the user clicks, with a ghost, on the dimension layer', () => {
    const doc = flangeDoc();
    const st = startCommand('QDIM', doc, new Set(['c1', 'c2', 'c3'])).nextState!;
    expect(st.step).toBe(1);
    const ghost = computeCommandPreview(st, { x: 80, y: -30 }, doc);
    expect(ghost.entities.length).toBe(2);
    const res = handleCommandPoint(st, { x: 80, y: -30 }, doc, 1);
    const after = apply(doc, res);
    const dims = after.entities.filter((e) => e.type === 'dimension' && !['d160', 'd120', 'd80', 'd50'].includes(e.id));
    expect(dims).toHaveLength(2);
    for (const d of dims) {
      expect(d.layer).toBe('MAAL');
      expect(d.type === 'dimension' && d.textPos.y).toBeCloseTo(-30);
    }
    // Cursor beside the parts → vertical chain
    const vGhost = computeCommandPreview(st, { x: -40, y: 30 }, doc);
    expect(vGhost.entities.every((e) => e.type === 'dimension' && e.linearDir === 'vertical')).toBe(true);
  });

  it('§7.2 PLACEENTITIES: ghost follows the cursor, click places, Esc/Enter places nothing, leader optional', () => {
    const doc = flangeDoc();
    const tol: CadEntity = {
      ...base, id: 'gdt', layer: annotationLayerFor(doc, 'dim'), type: 'tolerance', position: { x: 0, y: 0 }, height: 3.5,
      symbol: 'position', diameterSymbol: true, toleranceValue: '0.05', materialCondition: '', datum1: 'A', datum2: 'B',
    } as CadEntity;
    const st = createPlaceEntitiesCommandState({ label: 'TOLERANCE', entities: [tol], anchor: { x: 0, y: 0 }, allowLeader: true, noun: 'GD&T frame' });
    const ghost = computeCommandPreview(st, { x: -88, y: -12.5 }, doc);
    expect(ghost.entities[0].type === 'tolerance' && ghost.entities[0].position).toEqual({ x: -88, y: -12.5 });
    expect(handleCommandInput(st, '', doc, null, 1).docPatch).toBeUndefined();
    const placed = apply(doc, handleCommandInput(st, '-88,-12.5', doc, null, 1));
    const t = placed.entities.find((e) => e.id === 'gdt');
    expect(t?.type === 'tolerance' && t.position).toEqual({ x: -88, y: -12.5 });
    expect(t?.layer).toBe('MAAL');
    // Leader: first click on the hole, second click where the frame goes
    let lst = handleCommandInput(st, 'LEADER', doc, null, 1).nextState!;
    lst = handleCommandPoint(lst, { x: 25, y: 20 }, doc, 1).nextState!;
    const withLeader = apply(doc, handleCommandPoint(lst, { x: 60, y: 100 }, doc, 1));
    const leader = withLeader.entities.find((e) => e.type === 'leader');
    expect(leader?.type === 'leader' && leader.points[0]).toEqual({ x: 25, y: 20 });
  });

  it('§4 DIMINSPECT asks for label, rate and shape and marks every picked dimension', () => {
    const doc = flangeDoc();
    let st = startCommand('DIMINSPECT', doc, new Set(['d160', 'd120'])).nextState!;
    st = handleCommandInput(st, 'KONTROL,25%', doc, null, 1).nextState!;
    st = handleCommandInput(st, 'ANGULAR', doc, null, 1).nextState!;
    const after = apply(doc, handleCommandInput(st, '', doc, null, 1));
    for (const id of ['d160', 'd120']) {
      const d = after.entities.find((e) => e.id === id);
      expect(d?.type === 'dimension' && d.inspection).toEqual({ shape: 'angular', label: 'KONTROL', rate: '25%' });
    }
  });

  it('§4 MLEADERALIGN aligns to the clicked line', () => {
    const doc = createBlankDocument();
    const ld = (id: string, x: number, y: number): CadEntity => ({ ...base, id, layer: '0', type: 'leader', points: [{ x: 0, y }, { x, y: y + 5 }], text: 'P', textHeight: 3.5 }) as CadEntity;
    doc.entities.push(ld('a', 30, 0), ld('b', 45, 20), ld('c', 38, 40));
    const st = startCommand('MLEADERALIGN', doc, new Set(['a', 'b', 'c'])).nextState!;
    const after = apply(doc, handleCommandPoint(st, { x: 60, y: 10 }, doc, 1));
    for (const id of ['a', 'b', 'c']) {
      const l = after.entities.find((e) => e.id === id);
      expect(l?.type === 'leader' && l.points[l.points.length - 1].x).toBe(60);
    }
  });

  it('§4 STROKEFONT asks for the font and keeps an editable copy on a hidden layer', () => {
    const doc = createBlankDocument();
    doc.entities.push({ ...base, id: 'tx', layer: '0', type: 'text', position: { x: 0, y: 0 }, text: 'PUMP', height: 5, rotation: 0, align: 'left' } as CadEntity);
    let st = startCommand('STROKEFONT', doc, new Set(['tx'])).nextState!;
    st = handleCommandInput(st, 'ROMANS', doc, null, 1).nextState!;
    expect(st.prompt).toMatch(/RomanS/);
    const after = apply(doc, handleCommandInput(st, '', doc, null, 1));
    const src = after.entities.find((e) => e.id === 'tx');
    expect(src?.layer).toBe('STROKEFONT-SOURCE');
    expect(after.layers.find((l) => l.name === 'STROKEFONT-SOURCE')?.visible).toBe(false);
    expect(after.entities.filter((e) => e.type === 'polyline').length).toBeGreaterThan(3);
  });

  it('§4 WORKSHEET lists geometry only by default, without internal IDs, placed with a ghost', () => {
    const doc = flangeDoc();
    const st = startCommand('WORKSHEET', doc, new Set()).nextState!;
    const ghost = computeCommandPreview(st, { x: 200, y: 0 }, doc);
    const tbl = ghost.entities[0];
    expect(tbl.type).toBe('table');
    if (tbl.type === 'table') {
      expect(tbl.cells[0]).not.toContain('ID');
      expect(tbl.rows - 1).toBe(5); // 2 lines + 3 circles, no dimensions
    }
    const all = handleCommandInput(st, 'ALLOBJECTS', doc, null, 1).nextState!;
    const allTbl = computeCommandPreview(all, { x: 0, y: 0 }, doc).entities[0];
    expect(allTbl.type === 'table' && allTbl.rows - 1).toBe(9);
  });

  it('§4 annotation layer follows the drawing (dimensions → MAAL), not layer 0', () => {
    const doc = flangeDoc();
    expect(annotationLayerFor(doc, 'dim')).toBe('MAAL');
    const st = startCommand('DIMJOGGED', doc, new Set()).nextState!;
    const s1 = handleCommandPoint(st, { x: 100, y: 40 }, doc, 1).nextState!;
    const s2 = handleCommandPoint(s1, { x: 110, y: 50 }, doc, 1).nextState!;
    const after = apply(doc, handleCommandPoint(s2, { x: 120, y: 60 }, doc, 1));
    const jog = after.entities.find((e) => e.type === 'dimension' && e.dimType === 'jogged');
    expect(jog?.layer).toBe('MAAL');
  });
});

describe('advanced_annotate_gdt council round 1 fixes', () => {
  it('never puts new annotation on a hidden layer (STROKEFONT-SOURCE can be the most used text layer)', () => {
    const doc = createBlankDocument();
    doc.layers.push({ name: 'STROKEFONT-SOURCE', color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: false });
    for (let i = 0; i < 3; i++) {
      doc.entities.push({ ...base, id: `t${i}`, layer: 'STROKEFONT-SOURCE', type: 'text', position: { x: i, y: 0 }, text: 'X', height: 3, rotation: 0, align: 'left' } as CadEntity);
    }
    expect(annotationLayerFor(doc, 'text')).not.toBe('STROKEFONT-SOURCE');
    expect(doc.layers.find((l) => l.name === annotationLayerFor(doc, 'text'))?.visible).not.toBe(false);
  });

  it('WORKSHEET Refresh keeps engraving strokes out, like the first insert', () => {
    const doc = flangeDoc();
    doc.entities.push({ ...base, id: 'tx', layer: '0', type: 'text', position: { x: 0, y: 100 }, text: 'PUMP', height: 5, rotation: 0, align: 'left' } as CadEntity);
    let st = startCommand('STROKEFONT', doc, new Set(['tx'])).nextState!;
    st = handleCommandInput(st, 'CONVERT', doc, null, 1).nextState ?? st;
    const engraved = apply(doc, handleCommandInput(st, '', doc, null, 1));
    const ws = handleCommandPoint(startCommand('WORKSHEET', engraved, new Set()).nextState!, { x: 300, y: 0 }, engraved, 1);
    const withWs = apply(engraved, ws);
    const tbl = withWs.entities.find((e) => e.type === 'table' && e.worksheetBinding)!;
    const refreshed = refreshLiveWorksheet(withWs, tbl.id).entities.find((e) => e.id === tbl.id)!;
    expect(tbl.type === 'table' && tbl.rows).toBe(6); // header + 2 lines + 3 circles
    expect(refreshed.type === 'table' && refreshed.rows).toBe(6);
  });

  it('DIMSPACE does not report success for dimensions that cannot be spaced', () => {
    const doc = flangeDoc();
    const res = startCommand('DIMSPACE', doc, new Set(['d160', 'd80'])); // horizontal + vertical
    expect(res.docPatch).toBeUndefined();
    expect(res.nextState?.mode).toBe('SELECT');
    expect(res.logs?.join(' ')).toMatch(/not parallel/);
    expect(res.nextState?.entityIds).toEqual(['d160']);
  });

  it('verb-first keeps a partial selection and follows pick order', () => {
    const doc = flangeDoc();
    const res = startCommand('DIMSPACE', doc, new Set(['d120']));
    expect(res.nextState?.entityIds).toEqual(['d120']);
    expect([...(res.selection ?? [])]).toEqual(['d120']);
    const spaced = apply(doc, startCommand('DIMSPACE', doc, new Set(['d120', 'd160'])));
    const before = doc.entities.find((e) => e.id === 'd120');
    expect(spaced.entities.find((e) => e.id === 'd120')).toBe(before); // first picked stays put
  });

  it('PLACEENTITIES: Back/Cancel returns to the dialog; placing clears its stashed values', () => {
    const doc = createBlankDocument();
    const ent = { ...base, id: 'f1', layer: '0', type: 'text', position: { x: 0, y: 0 }, text: 'F', height: 3, rotation: 0, align: 'left' } as CadEntity;
    const st = createPlaceEntitiesCommandState({ label: 'FIELD', entities: [ent], anchor: { x: 0, y: 0 }, returnTo: { dialog: 'field', draftKey: 'FIELD' } });
    expect(st.options?.some((o) => o.keyword === 'BACK')).toBe(true);
    const back = handleCommandInput(st, 'BACK', doc, null, 1);
    expect(back.openDialog).toBe('field');
    expect(back.docPatch).toBeUndefined();
    const placed = handleCommandPoint(st, { x: 5, y: 5 }, doc, 1);
    expect(placed.clearDialogDraft).toBe('FIELD');
  });

  it('TOLERANCE leader tip pick shows no frame over the OSNAP target', () => {
    const doc = createBlankDocument();
    const ent = { ...base, id: 'g1', layer: '0', type: 'text', position: { x: 0, y: 0 }, text: 'G', height: 3, rotation: 0, align: 'left' } as CadEntity;
    const st = createPlaceEntitiesCommandState({ label: 'TOLERANCE', entities: [ent], anchor: { x: 0, y: 0 }, allowLeader: true, startWithLeader: true });
    expect(computeCommandPreview(st, { x: 10, y: 10 }, doc).entities).toHaveLength(0);
    const s1 = handleCommandPoint(st, { x: 10, y: 10 }, doc, 1).nextState!;
    expect(computeCommandPreview(s1, { x: 40, y: 40 }, doc).entities.length).toBeGreaterThan(0);
  });

  it('ARCTEXT option ghost stays without a cursor (mouse on the command-line chips)', () => {
    const doc = createBlankDocument();
    doc.entities.push({ ...base, id: 'a1', layer: '0', type: 'arc', center: { x: 0, y: 0 }, radius: 50, startAngle: 0, endAngle: Math.PI } as CadEntity);
    let st = startCommand('ARCTEXT', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 50 }, doc, 1).nextState!;
    st = handleCommandInput(st, 'PUMP', doc, null, 1).nextState!;
    expect(computeCommandPreview(st, null, doc).entities.length).toBeGreaterThan(0);
  });

  it('typed numbers: DIMINSPECT "25" is a rate, MLEADERALIGN "12,5" is X = 12.5', () => {
    const doc = flangeDoc();
    let st = startCommand('DIMINSPECT', doc, new Set(['d160'])).nextState!;
    st = handleCommandInput(st, '25', doc, null, 1).nextState!;
    expect(st.prompt).toMatch(/25%/);
    const ld = (id: string, x: number, y: number): CadEntity => ({ ...base, id, layer: '0', type: 'leader', points: [{ x: 0, y }, { x, y: y + 5 }], text: 'P', textHeight: 3.5 }) as CadEntity;
    const d2 = createBlankDocument();
    d2.entities.push(ld('a', 30, 0), ld('b', 45, 20));
    const al = startCommand('MLEADERALIGN', d2, new Set(['a', 'b'])).nextState!;
    const after = apply(d2, handleCommandInput(al, '12,5', d2, null, 1));
    const a = after.entities.find((e) => e.id === 'a');
    expect(a?.type === 'leader' && a.points[a.points.length - 1].x).toBe(12.5);
  });

  it('SPELL: a missing space is not accepted as a compound word', () => {
    const doc = createBlankDocument();
    doc.entities.push({ ...base, id: 's1', layer: '0', type: 'text', position: { x: 0, y: 0 }, text: 'WITHTHE FLANGEPLADE', height: 3, rotation: 0, align: 'left' } as CadEntity);
    const words = spellCheckDocument(doc, []).map((i) => i.word);
    expect(words).toContain('WITHTHE');
    expect(words).not.toContain('FLANGEPLADE');
  });
});

describe('advanced_annotate_gdt QDIM with nothing to chain', () => {
  it('one circle selected: keeps it and asks for more instead of a placement that cannot succeed', () => {
    const doc = flangeDoc();
    const res = startCommand('QDIM', doc, new Set(['c3']));
    expect(res.nextState?.mode).toBe('SELECT');
    expect(res.nextState?.entityIds).toEqual(['c3']);
    expect(res.logs?.join(' ')).toMatch(/fewer than 2 positions/);
    expect(startCommand('QDIM', doc, new Set(['c1', 'c2'])).nextState?.step).toBe(1);
  });
});

describe('advanced_annotate_gdt council round 2 fixes', () => {
  it('DIMAUTOSPACE with a selection moves only the selected dimensions; locked layers never move', () => {
    const doc = flangeDoc();
    const res = startCommand('DIMAUTOSPACE', doc, new Set(['d80']));
    const after = apply(doc, res);
    expect(after.entities.find((e) => e.id === 'd120')).toBe(doc.entities.find((e) => e.id === 'd120'));
    expect(after.entities.find((e) => e.id === 'd80')).not.toBe(doc.entities.find((e) => e.id === 'd80'));
    expect(after.entities.find((e) => e.id === 'd50')).toBe(doc.entities.find((e) => e.id === 'd50'));
    const shortOnly = startCommand('DIMAUTOSPACE', doc, new Set(['d50']));
    expect(shortOnly.docPatch).toBeUndefined();
    expect(shortOnly.logs?.join(' ')).toMatch(/select both dimensions/i);
    const locked = flangeDoc();
    locked.layers = locked.layers.map((l) => (l.name === 'MAAL' ? { ...l, locked: true } : l));
    const none = startCommand('DIMAUTOSPACE', locked, new Set());
    expect(none.docPatch).toBeUndefined();
    expect(none.nextState).toBeNull();
  });

  it('DIMBREAK breaks the preselected dimension, even where another dimension line is closer', () => {
    const doc = flangeDoc();
    const st = startCommand('DIMBREAK', doc, new Set(['d120'])).nextState!;
    expect(st.entityIds).toEqual(['d120']);
    const res = apply(doc, handleCommandPoint(st, { x: 30, y: -12.5 }, doc, 1));
    const d120 = res.entities.find((e) => e.id === 'd120');
    const d160 = res.entities.find((e) => e.id === 'd160');
    expect(d120?.type === 'dimension' && d120.breaks?.length).toBe(1);
    expect(d160?.type === 'dimension' && (d160.breaks ?? []).length).toBe(0);
  });

  it('placement: Cancel closes and forgets the dialog values, Back returns to the dialog', () => {
    const doc = createBlankDocument();
    const ent = { ...base, id: 'f1', layer: '0', type: 'text', position: { x: 0, y: 0 }, text: 'F', height: 3, rotation: 0, align: 'left' } as CadEntity;
    const st = createPlaceEntitiesCommandState({ label: 'TABLE', entities: [ent], anchor: { x: 0, y: 0 }, returnTo: { dialog: 'table', draftKey: 'TABLE' } });
    const cancel = handleCommandInput(st, 'CANCEL', doc, null, 1);
    expect(cancel.openDialog).toBeUndefined();
    expect(cancel.clearDialogDraft).toBe('TABLE');
    expect(handleCommandInput(st, 'BACK', doc, null, 1).openDialog).toBe('table');
  });

  it('annotation layer falls back to a visible layer when 0 and the current layer are hidden', () => {
    const doc = createBlankDocument();
    doc.layers = doc.layers.map((l) => ({ ...l, visible: false }));
    doc.layers.push({ name: 'NOTES2', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
    expect(annotationLayerFor(doc, 'text')).toBe('NOTES2');
  });

  it('QDIM Auto uses the only direction that gives a chain (holes on one horizontal line)', () => {
    const doc = flangeDoc();
    const st = startCommand('QDIM', doc, new Set(['c1', 'c2'])).nextState!;
    // Cursor to the side would normally mean vertical; there is nothing to chain vertically.
    const ghost = computeCommandPreview(st, { x: 200, y: 20 }, doc);
    expect(ghost.entities.length).toBeGreaterThan(0);
  });
});

describe('advanced_annotate_gdt council round 3 fixes', () => {
  it('DIMAUTOSPACE: empty Enter moves nothing; the ghost is computed once and shown without a cursor', () => {
    const doc = flangeDoc();
    const st = startCommand('DIMAUTOSPACE', doc, new Set()).nextState!;
    expect(st.pendingEntities?.length).toBeGreaterThan(0);
    expect(computeCommandPreview(st, null, doc).entities.length).toBe(st.pendingEntities!.length);
    const enter = handleCommandInput(st, '', doc, null, 1);
    expect(enter.docPatch).toBeUndefined();
    expect(enter.nextState).toBe(st);
  });

  it('DIMAUTOSPACE: a selection without dimensions says so before offering the whole drawing', () => {
    const res = startCommand('DIMAUTOSPACE', flangeDoc(), new Set(['c1']));
    expect(res.logs?.join(' ')).toMatch(/no dimensions/i);
    expect(res.nextState?.options?.map((o) => o.keyword)).toEqual(['ALL', 'PICK', 'CANCEL']);
  });

  it('DIMAUTOSPACE: dimensions on hidden layers are neither moved nor obstacles', () => {
    const doc = flangeDoc();
    doc.layers.push({ name: 'OLD', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
    doc.entities = doc.entities.map((e) => (e.id === 'd120' || e.id === 'd50' ? { ...e, layer: 'OLD' } : e));
    const res = resolveDimensionCollisions(doc);
    expect(res.adjustedCount).toBe(0);
  });

  it('placement is refused, not saved, when the target layer is hidden or locked', () => {
    const doc = createBlankDocument();
    doc.layers = doc.layers.map((l) => (l.name === '0' ? { ...l, locked: true } : l));
    const ent = { ...base, id: 'f1', layer: '0', type: 'text', position: { x: 0, y: 0 }, text: 'F', height: 3, rotation: 0, align: 'left' } as CadEntity;
    const st = createPlaceEntitiesCommandState({ label: 'TABLE', entities: [ent], anchor: { x: 0, y: 0 }, returnTo: { dialog: 'table', draftKey: 'TABLE' } });
    const res = handleCommandPoint(st, { x: 10, y: 10 }, doc, 1);
    expect(res.docPatch).toBeUndefined();
    expect(res.openDialog).toBe('table');
    expect(res.logs?.[0]).toMatch(/Not placed — layer "0"/);
  });

  it('DIMBREAK prompt says which of several selected dimensions it breaks', () => {
    const st = startCommand('DIMBREAK', flangeDoc(), new Set(['d120', 'd160'])).nextState!;
    expect(st.prompt).toMatch(/2 selected.*first dimension line/);
  });
});

describe('advanced_annotate_gdt council round 4 fixes', () => {
  const hideAll = (doc: CadDocument) => {
    doc.layers = doc.layers.map((l) => ({ ...l, visible: false }));
    doc.currentLayer = '0';
    return doc;
  };

  it('WORKSHEET, QDIM and DIMJOGGED refuse to save onto a hidden layer when no layer is usable', () => {
    const ws = hideAll(flangeDoc());
    const wsState = startCommand('WORKSHEET', ws, new Set()).nextState!;
    const wsRes = handleCommandPoint(wsState, { x: 300, y: 0 }, ws, 1);
    expect(wsRes.docPatch).toBeUndefined();
    expect(wsRes.logs?.[0]).toMatch(/Not placed — layer "0"/);

    const q = hideAll(flangeDoc());
    const qState = startCommand('QDIM', q, new Set(['c1', 'c2'])).nextState!;
    const qRes = handleCommandPoint(qState, { x: 80, y: -30 }, q, 1);
    expect(qRes.docPatch).toBeUndefined();
    expect(qRes.logs?.[0]).toMatch(/Not placed/);

    // The circle stays visible (on a locked layer) so it can be picked; every usable layer is gone.
    const j = hideAll(flangeDoc());
    j.layers = j.layers.map((l) => (l.name === 'KONTUR' ? { ...l, visible: true, locked: true } : l));
    let st = startCommand('DIMJOGGED', j, new Set()).nextState!;
    for (const p of [{ x: 100, y: 40 }, { x: 120, y: 60 }, { x: 110, y: 70 }]) st = handleCommandPoint(st, p, j, 1).nextState ?? st;
    expect(st.step).toBe(2);
    const jRes = handleCommandPoint(st, { x: 115, y: 75 }, j, 1);
    expect(jRes.docPatch).toBeUndefined();
    expect(jRes.logs?.[0]).toMatch(/Not placed/);
  });

  it('DIMAUTOSPACE explains when every selected dimension is on a locked layer', () => {
    const doc = flangeDoc();
    doc.layers = doc.layers.map((l) => (l.name === 'MAAL' ? { ...l, locked: true } : l));
    const res = startCommand('DIMAUTOSPACE', doc, new Set(['d50']));
    expect(res.docPatch).toBeUndefined();
    expect(res.logs?.[0]).toMatch(/locked/);
  });
});

describe('advanced_annotate_gdt council round 5 fixes', () => {
  it('DIMJOGGED noun-first dimensions the preselected circle, not a closer one', () => {
    const doc = flangeDoc();
    const st = startCommand('DIMJOGGED', doc, new Set(['c3'])).nextState!;
    expect(st.entityIds).toEqual(['c3']);
    // Click near c1's rim: without the preselection c1 would be hit; with it, the click is too far from c3.
    expect(handleCommandPoint(st, { x: 25, y: 20 }, doc, 1).nextState?.step).toBe(0);
    const ok = handleCommandPoint(st, { x: 100, y: 40 }, doc, 1).nextState!;
    expect(ok.step).toBe(1);
    expect(ok.entityIds).toEqual(['c3']);
  });

  it('ARCTEXT keeps the options open when the text cannot fit (inside a tiny arc)', () => {
    const doc = createBlankDocument();
    doc.entities.push({ ...base, id: 'a1', layer: '0', type: 'arc', center: { x: 0, y: 0 }, radius: 2, startAngle: 0, endAngle: Math.PI } as CadEntity);
    let st = startCommand('ARCTEXT', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 2 }, doc, 1).nextState!;
    st = handleCommandInput(st, 'HELLO', doc, null, 1).nextState!;
    st = handleCommandInput(st, 'INSIDE', doc, null, 1).nextState!;
    st = handleCommandInput(st, '10', doc, null, 1).nextState!;
    const res = handleCommandInput(st, 'PLACE', doc, null, 1);
    expect(res.docPatch).toBeUndefined();
    expect(res.nextState).toBe(st);
    expect(res.logs?.[0]).toMatch(/does not fit/);
  });
});

describe('advanced_annotate_gdt council round 6 fixes', () => {
  const txt = (id: string, text: string) =>
    ({ ...base, id, layer: '0', type: 'text', position: { x: 0, y: 0 }, text, height: 5, rotation: 0, align: 'left' }) as CadEntity;

  it('STROKEFONT never removes a text it cannot turn into strokes', () => {
    const doc = createBlankDocument();
    doc.entities.push(txt('sym', '©'), txt('ok', 'PUMP'));
    const st = startCommand('STROKEFONT', doc, new Set(['sym', 'ok'])).nextState!;
    const res = handleCommandInput(st, '', doc, null, 1);
    const after = apply(doc, res);
    expect(after.entities.find((e) => e.id === 'sym')?.layer).toBe('0');
    expect(after.entities.find((e) => e.id === 'ok')?.layer).toBe('STROKEFONT-SOURCE');
    expect(res.logs?.[0]).toMatch(/1 text\(s\) left unchanged/);

    const only = createBlankDocument();
    only.entities.push(txt('sym', '©'));
    const st2 = startCommand('STROKEFONT', only, new Set(['sym'])).nextState!;
    const res2 = handleCommandInput(st2, '', only, null, 1);
    expect(res2.docPatch).toBeUndefined();
    expect(res2.logs?.[0]).toMatch(/Nothing converted/);
  });
});

describe('advanced_annotate_gdt council round 7 fixes', () => {
  it('STROKEFONT leaves a mixed label with an undrawable character unchanged and names the character', () => {
    const doc = createBlankDocument();
    doc.entities.push({ ...base, id: 'mix', layer: '0', type: 'text', position: { x: 0, y: 0 }, text: 'PUMP ©', height: 5, rotation: 0, align: 'left' } as CadEntity);
    const st = startCommand('STROKEFONT', doc, new Set(['mix'])).nextState!;
    const res = handleCommandInput(st, 'COPY', doc, null, 1); // no copy: the original would be deleted
    const res2 = handleCommandInput(res.nextState!, '', doc, null, 1);
    expect(res2.docPatch).toBeUndefined();
    expect(res2.logs?.[0]).toMatch(/"©"/);
  });
});

describe('advanced_annotate_gdt council round 8 fixes', () => {
  it('placement in a layout returns to the dialog and places nothing', () => {
    const doc = createBlankDocument();
    doc.activeSpace = 'paper' as CadDocument['activeSpace'];
    const ent = { ...base, id: 'f1', layer: '0', type: 'text', position: { x: 0, y: 0 }, text: 'F', height: 3, rotation: 0, align: 'left' } as CadEntity;
    const st = createPlaceEntitiesCommandState({ label: 'FIELD', entities: [ent], anchor: { x: 0, y: 0 }, returnTo: { dialog: 'field', draftKey: 'FIELD' } });
    const res = handleCommandPoint(st, { x: 5, y: 5 }, doc, 1);
    expect(res.docPatch).toBeUndefined();
    expect(res.openDialog).toBe('field');
  });

  it('STROKEFONT ghost matches Convert: no strokes for a text that stays unchanged', () => {
    const doc = createBlankDocument();
    doc.entities.push({ ...base, id: 'mix', layer: '0', type: 'text', position: { x: 0, y: 0 }, text: 'PUMP ©', height: 5, rotation: 0, align: 'left' } as CadEntity);
    const st = startCommand('STROKEFONT', doc, new Set(['mix'])).nextState!;
    expect(computeCommandPreview(st, null, doc).entities.length).toBe(0);
  });
});

describe('advanced_annotate_gdt council round 9 fixes', () => {
  it('dialogs can tell before closing that placement is blocked (layout or TRACE)', () => {
    const doc = createBlankDocument();
    expect(placementBlockedReason(doc)).toBeNull();
    expect(placementBlockedReason({ ...doc, activeSpace: 'layout1' })).toMatch(/Model tab/);
    expect(placementBlockedReason({ ...doc, activeTraceId: 't1' } as CadDocument)).toMatch(/Trace/);
  });
});

describe('advanced_annotate_gdt council round 10 fixes', () => {
  it('CANNOSCALE refuses a scale the project loader would reject; MAKEANNO only offers text', () => {
    const doc = flangeDoc();
    const st = startCommand('CANNOSCALE', doc, new Set()).nextState!;
    const big = handleCommandInput(st, '1:1000001', doc, null, 1);
    expect(big.docPatch).toBeUndefined();
    expect(big.logs?.[0]).toMatch(/1:1000000/);
    expect(apply(doc, handleCommandInput(st, '1:1000000', doc, null, 1)).settings.annotativeScale).toBe(1e6);

    doc.entities.push({ ...base, id: 't1', layer: '0', type: 'text', position: { x: 0, y: 0 }, text: 'A', height: 3, rotation: 0, align: 'left' } as CadEntity);
    const sel = startCommand('CANNOSCALE', doc, new Set(['t1', 'd160'])).nextState!;
    expect(sel.options?.find((o) => o.keyword === 'MAKEANNO')?.label).toMatch(/Make 1 selected/);
  });
});

describe('advanced_annotate_gdt control film round 2', () => {
  it('CANNOSCALE marks chosen text on Done and immediately offers scales', () => {
    const doc = flangeDoc();
    doc.entities.push({ ...base, id: 'note', layer: '0', type: 'text', position: { x: 0, y: 100 }, text: 'Flange', height: 3, rotation: 0, align: 'left' });
    const command = startCommand('CANNOSCALE', doc, new Set()).nextState!;
    const pick = handleCommandInput(command, 'MAKEANNO', doc, null, 1).nextState!;
    const rejected = handleCommandInput({ ...pick, entityIds: ['d160'] }, 'DONE', doc, null, 1);
    expect(rejected.docPatch).toBeUndefined();
    expect(rejected.nextState?.mode).toBe('SELECT');

    const done = handleCommandInput({ ...pick, entityIds: ['note', 'd160'] }, 'DONE', doc, null, 1);
    const marked = apply(doc, done);
    expect(done.pushUndo).toBe(true);
    expect(done.selection).toEqual(new Set(['note']));
    expect(marked.entities.find((e) => e.id === 'note')?.annotative).toBe(true);
    expect(marked.entities.find((e) => e.id === 'd160')?.annotative).toBeUndefined();
    expect(done.nextState?.prompt).toContain('Fixed paper height: 0. Text following 1:1: 1.');
    expect(apply(marked, handleCommandInput(done.nextState!, '1:2', marked, null, 1)).settings.annotativeScale).toBe(2);
  });

  it('omits empty worksheet labels and retains labels when they describe a part', () => {
    const doc = flangeDoc();
    const options = { columns: ['Type', 'Layer', 'Label', 'Length', 'Area'], omitEmptyLabel: true };
    expect(createLiveWorksheet(doc, { x: 0, y: 0 }, options).cells[0]).toEqual(['Type', 'Layer', 'Length', 'Area']);
    doc.entities.push({ ...base, id: 'label', layer: '0', type: 'text', position: { x: 0, y: 0 }, text: 'Flange', height: 3, rotation: 0, align: 'left' });
    const labeled = createLiveWorksheet(doc, { x: 0, y: 0 }, options);
    expect(labeled.cells[0]).toEqual(options.columns);
    expect(labeled.cells.at(-1)?.[2]).toBe('Flange');
  });

  it('reveals worksheet labels on refresh without moving existing columns', () => {
    const doc = flangeDoc();
    const columns = ['Type', 'Layer', 'Label', 'Length', 'Area'];
    const table = createLiveWorksheet(doc, { x: 0, y: 0 }, { columns, omitEmptyLabel: true });
    table.colWidths[2] = 123;
    expect(table.cells[0]).toEqual(['Type', 'Layer', 'Length', 'Area']);
    const linked = { ...doc, entities: [...doc.entities, table] };
    const emptyRefresh = refreshLiveWorksheet(linked, table.id);
    expect(emptyRefresh.entities.find((e) => e.id === table.id)).toMatchObject({ cells: table.cells });
    const withPartName = {
      ...linked,
      entities: linked.entities.map((entity) =>
        entity.id === 'c1' ? { ...entity, cutListMeta: { partName: 'Flange' } } : entity),
    };
    const refreshedTable = refreshLiveWorksheet(withPartName, table.id).entities.find((e) => e.id === table.id);
    expect(refreshedTable).toMatchObject({
      cells: expect.arrayContaining([['Type', 'Layer', 'Length', 'Area', 'Label'], expect.arrayContaining(['Flange'])]),
      colWidths: expect.arrayContaining([123]),
    });
    if (refreshedTable?.type !== 'table') throw new Error('Expected the refreshed worksheet');
    expect(refreshedTable.colWidths.slice(0, 4)).toEqual(table.colWidths);
  });

  it.each(['LIVE WORKSHEET — GEOMETRY', 'LIVE WORKSHEET ? GEOMETRY', 'Renamed geometry worksheet'])(
    'reveals labels in a previously saved four-column worksheet named %s',
    (title) => {
      const doc = flangeDoc();
      const table = createLiveWorksheet(doc, { x: 0, y: 0 }, {
        title, columns: ['Type', 'Layer', 'Length', 'Area'],
      });
      const project = deserializeProject(serializeProject({ ...doc, entities: [...doc.entities, table] }));
      project.entities = project.entities.map((entity) =>
        entity.id === 'c1' ? { ...entity, cutListMeta: { partName: 'Flange' } } : entity);
      const refreshed = refreshLiveWorksheet(project, table.id).entities.find((e) => e.id === table.id);
      expect(refreshed).toMatchObject({
        title,
        cells: expect.arrayContaining([['Type', 'Layer', 'Length', 'Area', 'Label'], expect.arrayContaining(['Flange'])]),
      });
    },
  );

  it('checks drawing text and leaves data imported into tables out of SPELL', () => {
    const doc = createBlankDocument();
    doc.entities.push({ ...base, id: 'note', layer: '0', type: 'text', position: { x: 0, y: 0 }, text: 'EGDES', height: 3, rotation: 0, align: 'left' });
    const linked = applyDataLinkToDocument(doc, 'PART,QTY\nZZPARTTOKEN,4', { sourceName: 'parts.csv' });
    expect(spellCheckDocument(linked.doc).map((issue) => issue.word)).toEqual(['EGDES']);
  });

  it('uses dimension precision without rounding away tolerance or limit values', () => {
    const doc = flangeDoc();
    const dim = doc.entities.find((e) => e.type === 'dimension')!;
    doc.dimStyle = { ...doc.dimStyle, precision: 1, toleranceMode: 'symmetrical', toleranceUpper: 0.1 };
    doc.dimStyles = [doc.dimStyle];
    expect(computeDimensionGeometry(dim, doc).label).toMatch(/±0\.1$/);
    doc.dimStyle.toleranceUpper = 0.004;
    expect(computeDimensionGeometry(dim, doc).label).toMatch(/±0\.004$/);
    doc.dimStyle.toleranceUpper = 0.05;
    expect(computeDimensionGeometry(dim, doc).label).toMatch(/±0\.05$/);
    doc.dimStyle.toleranceUpper = 0.15;
    expect(computeDimensionGeometry(dim, doc).label).toMatch(/±0\.15$/);
    doc.dimStyle.precision = 0;
    doc.dimStyle.toleranceUpper = 0.25;
    expect(computeDimensionGeometry(dim, doc).label).toMatch(/±0\.25$/);
    doc.dimStyle.toleranceUpper = 0.5;
    expect(computeDimensionGeometry(dim, doc).label).toMatch(/±0\.5$/);
    doc.dimStyle.precision = 1;
    doc.dimStyle.toleranceMode = 'deviation';
    doc.dimStyle.toleranceUpper = 0.05;
    doc.dimStyle.toleranceLower = 0.1;
    expect(computeDimensionGeometry(dim, doc).label).toMatch(/\+0\.05\/-0\.10$/);
    doc.dimStyle.toleranceMode = 'limits';
    doc.dimStyle.toleranceLower = 0.05;
    expect(computeDimensionGeometry(dim, doc).label).toBe('160.05/159.95');
  });

  it('rounds computed limit values at the precision required by the entered tolerance', () => {
    const doc = createBlankDocument();
    const dim = {
      ...base, id: 'limits', layer: '0', type: 'dimension' as const, dimType: 'aligned' as const,
      p1: { x: 0, y: 0 }, p2: { x: 100, y: 100 }, textPos: { x: 30, y: 70 },
    };
    doc.dimStyle = { ...doc.dimStyle, precision: 1, toleranceMode: 'limits', toleranceUpper: 0.05, toleranceLower: 0.05 };
    expect(computeDimensionGeometry(dim, doc).label).toBe('141.47/141.37');
    doc.dimStyle.linearFactor = 1 / 25.4;
    expect(computeDimensionGeometry({ ...dim, p2: { x: 10, y: 0 } }, doc).label).toBe('0.44/0.34');
    doc.dimStyle.linearFactor = 1;
    doc.dimStyle.toleranceUpper = doc.dimStyle.toleranceLower = 0.2;
    expect(computeDimensionGeometry({ ...dim, p2: { x: 0.3, y: 0 } }, doc).label).toBe('0.5/0.1');
  });

  it('keeps the entered interval width when displaying limits for fractional nominal measurements', () => {
    const doc = createBlankDocument();
    const dim = {
      ...base, id: 'limits', layer: '0', type: 'dimension' as const, dimType: 'aligned' as const,
      p1: { x: 0, y: 0 }, p2: { x: 25.25, y: 0 }, textPos: { x: 10, y: 5 },
    };
    doc.dimStyle = { ...doc.dimStyle, precision: 1, toleranceMode: 'limits', toleranceUpper: 0.1, toleranceLower: 0.1 };
    expect(computeDimensionGeometry(dim, doc).label).toBe('25.35/25.15');
    expect(computeDimensionGeometry({ ...dim, p2: { x: 25.125, y: 0 } }, doc).label).toBe('25.23/25.03');
    doc.dimStyle.toleranceUpper = 0.002;
    doc.dimStyle.toleranceLower = 0.003;
    expect(computeDimensionGeometry({ ...dim, p2: { x: 25.2537, y: 0 } }, doc).label).toBe('25.256/25.251');
  });

  it('keeps new and existing dimensions separate when setting a current style, including unstyled imports', () => {
    const doc = flangeDoc();
    const dim = doc.entities.find((e) => e.type === 'dimension')!;
    doc.entities = doc.entities.map((e) => e.id === dim.id ? { ...dim, styleName: undefined } : e);
    const before = computeDimensionGeometry(dim, doc).label;
    const updated = setCurrentDimStyle(doc, { ...doc.dimStyle, name: 'Toleranced', toleranceMode: 'symmetrical', toleranceUpper: 0.1 });
    const existing = updated.entities.find((e) => e.type === 'dimension')!;
    expect(updated.dimStyle.name).toBe('Toleranced');
    expect(existing.styleName).toBe(doc.dimStyle.name);
    expect(computeDimensionGeometry(existing, updated).label).toBe(before);
  });

  it('keeps the active fallback and a divergent named library style intact after switching styles', () => {
    const doc = flangeDoc();
    const named = { ...doc.dimStyle, precision: 2 };
    doc.dimStyles = [named];
    doc.dimStyle = { ...named, precision: 1 };
    doc.entities = doc.entities.map((e) => {
      if (e.type !== 'dimension') return e;
      return { ...e, styleName: e.id === 'd160' ? undefined : named.name };
    });
    const updated = setCurrentDimStyle(doc, { ...named, name: 'New dimension style', precision: 3 });
    const previousLabels = doc.entities.filter((e) => e.type === 'dimension').map((dim) => computeDimensionGeometry(dim, doc).label);
    const currentLabels = updated.entities.filter((e) => e.type === 'dimension').map((dim) => computeDimensionGeometry(dim, updated).label);
    expect(updated.dimStyle.name).toBe('New dimension style');
    expect(updated.dimStyles?.find((style) => style.name === named.name)).toBe(named);
    expect(currentLabels).toEqual(previousLabels);
  });

  it('keeps fallback dimensions on layouts and in block definitions visually unchanged', () => {
    const doc = flangeDoc();
    const dim = doc.entities.find((e) => e.type === 'dimension')!;
    const named = { ...doc.dimStyle, precision: 2 };
    doc.dimStyles = [named];
    doc.dimStyle = { ...named, precision: 1 };
    doc.entities = [];
    doc.layouts[0] = { ...doc.layouts[0], paperEntities: [dim] };
    doc.blocks.Fixture = { name: 'Fixture', basePoint: { x: 0, y: 0 }, entities: [dim] };
    const before = computeDimensionGeometry(dim, doc).label;
    const updated = setCurrentDimStyle(doc, { ...named, name: 'New style', precision: 3 });
    const [paperDim] = updated.layouts[0].paperEntities ?? [];
    const [blockDim] = updated.blocks.Fixture.entities;
    if (paperDim?.type !== 'dimension' || blockDim?.type !== 'dimension') throw new Error('Expected both legacy dimensions');
    expect(computeDimensionGeometry(paperDim, updated).label).toBe(before);
    expect(computeDimensionGeometry(blockDim, updated).label).toBe(before);
  });

  it('keeps linked table position and proportions when refreshing or setting a different text height', () => {
    const doc = flangeDoc();
    const first = applyDataLinkToDocument(doc, 'PART,QTY\nBOLT,4', { sourceName: 'parts.csv', textHeight: 2, position: { x: 8, y: 9 } });
    const table = first.doc.entities.find((e): e is TableEntity => e.id === first.tableId && e.type === 'table')!;
    const refreshed = applyDataLinkToDocument(first.doc, 'PART,QTY\nNUT,6', { sourceName: 'parts.csv', targetTableId: table.id });
    const next = refreshed.doc.entities.find((e): e is TableEntity => e.id === table.id && e.type === 'table')!;
    expect(next).toMatchObject({ textHeight: 2, position: table.position, cells: [['PART', 'QTY'], ['NUT', '6']] });
    expect(next.colWidths).toEqual(table.colWidths);
    const resized = applyDataLinkToDocument(refreshed.doc, 'PART,QTY\nNUT,6', { sourceName: 'parts.csv', targetTableId: table.id, textHeight: 3 });
    expect(resized.doc.entities.find((e) => e.id === table.id)).toMatchObject({
      textHeight: 3, colWidths: table.colWidths.map((width) => width * 1.5),
    });
  });
});
