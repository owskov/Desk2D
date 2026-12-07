import { describe, expect, it } from 'vitest';
import {
  applyPreflightFix,
  auditDrawing,
  bomToCsv,
  bomToTable,
  buildBom,
  CadDocument,
  CadEntity,
  compareDrawings,
  countDrawingObjects,
  createBlankDocument,
  createCountTableEntity,
  importCompareEntitiesSafe,
  InsertEntity,
  makeBaseProps,
  pickDefaultCompareTarget,
  runPreExportCheck,
} from '@core/index';
import { compareResultToCsv, filterCompareResult } from '@export/index';
import { parseDxf } from '@dxf/index';
import { renderCadScene, RenderOverlayState } from '@renderer/index';
import { exportShareableRedlineHtml, importRedlinesToTrace } from '@niche/index';
import {
  createDialogPickCommandState,
  createPlaceTableCommandState,
  computeCommandPreview,
  handleCommandInput,
  handleCommandPoint,
  startCommand,
} from '../../engine/commandRunner';

// ---------------------------------------------------------------------------------------------
// Fixture: a small meeting room in two revisions (synthetic, mirrors the internal review drawing)
// ---------------------------------------------------------------------------------------------

function line(doc: CadDocument, id: string, x1: number, y1: number, x2: number, y2: number, layer = '0'): CadEntity {
  return { ...makeBaseProps(doc), id, layer, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } };
}

function chair(doc: CadDocument, id: string, x: number, y: number, varenr = 'ST-100'): InsertEntity {
  return {
    ...makeBaseProps(doc),
    id,
    type: 'insert',
    blockName: 'STOL',
    position: { x, y },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    attributes: { VARENR: varenr, BESKRIVELSE: 'Mødestol' },
  } as InsertEntity;
}

function plant(doc: CadDocument, id: string, x: number, y: number): InsertEntity {
  return { ...makeBaseProps(doc), id, type: 'insert', blockName: 'PLANTE', position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0 } as InsertEntity;
}

function withBlocks(doc: CadDocument): CadDocument {
  doc.blocks.STOL = {
    name: 'STOL',
    basePoint: { x: 0, y: 0 },
    entities: [{ id: 's1', type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 0, y: 0 }, radius: 250 } as CadEntity],
    attDefs: [
      { tag: 'VARENR', prompt: 'Item no.', defaultValue: '', position: { x: 0, y: 0 }, height: 50, invisible: true },
      { tag: 'BESKRIVELSE', prompt: 'Description', defaultValue: '', position: { x: 0, y: 0 }, height: 50, invisible: true },
    ],
  };
  doc.blocks.PLANTE = {
    name: 'PLANTE',
    basePoint: { x: 0, y: 0 },
    entities: [{ id: 'p1', type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 0, y: 0 }, radius: 300 } as CadEntity],
  };
  return doc;
}

function revA(): CadDocument {
  const d = withBlocks(createBlankDocument('Moedelokale_rev_A', 'mm'));
  d.entities.push(line(d, 'w1', 0, 0, 6000, 0), line(d, 'w2', 6000, 0, 6000, 4000));
  for (let i = 0; i < 8; i++) d.entities.push(chair(d, `c${i}`, 1500 + i * 400, 1500));
  d.entities.push(plant(d, 'pl', 500, 3500));
  return d;
}

function revB(): CadDocument {
  const d = withBlocks(createBlankDocument('Moedelokale_rev_B', 'mm'));
  d.layers.push({ name: 'HJAELP', color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
  d.entities.push(line(d, 'w1b', 0, 0, 6000, 0), line(d, 'w2b', 6000, 0, 6000, 4000));
  for (let i = 0; i < 8; i++) d.entities.push(chair(d, `cb${i}`, 1500 + i * 400, 1500));
  d.entities.push(chair(d, 'end1', 1000, 2000), chair(d, 'end2', 5000, 2000));
  d.entities.push(chair(d, 'dup', 1500, 1500)); // accidental copy on top of an existing chair
  d.entities.push(plant(d, 'plb', 5500, 3500)); // plant moved
  d.entities.push(line(d, 'zero', 100, 100, 100, 100)); // zero length
  d.entities.push(line(d, 'aux', 0, 2000, 6000, 2000, 'HJAELP')); // helper line on a hidden layer
  return d;
}

// ---------------------------------------------------------------------------------------------

describe('DWG Compare (RAPPORT 2.1, 2.9, §4)', () => {
  it('reports a moved block as "moved" instead of removed + added, and ignores hidden layers', () => {
    const res = compareDrawings(revA(), revB(), 1e-6, { skipHiddenLayers: true, detectMoves: true });
    expect(res.moved).toHaveLength(1);
    expect(res.moved![0].to.type === 'insert' && res.moved![0].to.blockName).toBe('PLANTE');
    expect(res.onlyInA).toHaveLength(0);
    // 2 end chairs + stacked copy + zero-length line (hidden helper line is ignored)
    expect(res.onlyInB).toHaveLength(4);
    expect(res.skippedHidden).toBe(1);
    expect(res.onlyInB.some((e) => e.layer === 'HJAELP')).toBe(false);
    expect(res.summary).toContain('1 moved');
    // Without the options the old behaviour is unchanged (API compatibility).
    const legacy = compareDrawings(revA(), revB());
    expect(legacy.moved).toBeUndefined();
    expect(legacy.onlyInA).toHaveLength(1);
  });

  it('keeps the filter working for moved objects and writes readable CSV (block names, DXF handles, no internal ids)', () => {
    const b = revB();
    (b.entities.find((e) => e.id === 'end1') as InsertEntity).dxfHandle = '2A';
    const res = compareDrawings(revA(), b, 1e-6, { skipHiddenLayers: true, detectMoves: true });
    expect(filterCompareResult(res, 'text').moved).toHaveLength(0);
    expect(filterCompareResult(res, 'geometry').moved).toHaveLength(1);
    const csv = compareResultToCsv(res, { current: 'rev A', compared: 'rev B' });
    expect(csv.split('\r\n')[0]).toBe('Status,Type,Block / text,Layer,X,Y,Handle,Details');
    expect(csv).toContain('ADDED,insert,STOL,0,1000,2000,2A,only in rev B');
    expect(csv).toContain('MOVED,insert,PLANTE');
    expect(csv).not.toContain('end1');
  });

  it('detects a moved block whose imported attributes carry absolute positions (DXF ATTRIB overrides)', () => {
    const a = revA(), b = revB();
    const pa = a.entities.find((e) => e.id === 'pl') as InsertEntity;
    const pb = b.entities.find((e) => e.id === 'plb') as InsertEntity;
    pa.attributeOverrides = { VARENR: { position: { x: 500, y: 3500 }, height: 60, invisible: true } };
    pb.attributeOverrides = { VARENR: { position: { x: 5500, y: 3500 }, height: 60, invisible: true } };
    const res = compareDrawings(a, b, 1e-6, { skipHiddenLayers: true, detectMoves: true });
    expect(res.moved).toHaveLength(1);
    expect(res.onlyInA).toHaveLength(0);
  });

  it('ignores DXF handles when matching unchanged objects', () => {
    const a = revA();
    const b = revA();
    b.entities = b.entities.map((e, i) => ({ ...e, id: `x${i}`, dxfHandle: (100 + i).toString(16).toUpperCase() }));
    const res = compareDrawings(a, b);
    expect(res.onlyInA).toHaveLength(0);
    expect(res.onlyInB).toHaveLength(0);
  });

  it('picks the other revision, not the bundled sample, as default compare target (2.1)', () => {
    const a = revA();
    const sample = createBlankDocument('Studio_FloorPlan', 'mm');
    const b = revB();
    expect(pickDefaultCompareTarget(a, [sample, b], ['Studio_FloorPlan'])).toBe(b.id);
    expect(pickDefaultCompareTarget(a, [b, sample], ['Studio_FloorPlan'])).toBe(b.id);
  });

  it('imports added objects without duplicates and zero-length junk (§4 Import button)', () => {
    const a = revA();
    const b = revB();
    const res = compareDrawings(a, b, 1e-6, { skipHiddenLayers: true, detectMoves: true });
    const imp = importCompareEntitiesSafe(a, b, res.onlyInB);
    expect(imp.imported).toBe(2); // the two end chairs
    expect(imp.skippedDuplicates).toBe(1); // stacked copy of an existing chair
    expect(imp.skippedEmpty).toBe(1);
    expect(imp.doc.entities).toHaveLength(a.entities.length + 2);
  });
});

describe('Renderer: DWG Compare colours blocks (RAPPORT 2.8)', () => {
  function recordingCtx() {
    const strokes: string[] = [];
    const state: Record<string, unknown> = { strokeStyle: '', fillStyle: '', lineWidth: 1, globalAlpha: 1, font: '12px sans-serif' };
    const stack: Record<string, unknown>[] = [];
    const ctx = new Proxy(state, {
      get(target, prop: string) {
        if (prop in target) return target[prop];
        if (prop === 'save') return () => stack.push({ ...target });
        if (prop === 'restore') return () => Object.assign(target, stack.pop() ?? {});
        if (prop === 'stroke') return () => strokes.push(String(target.strokeStyle));
        if (prop === 'measureText') return (t: string) => ({ width: t.length * 6 });
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => ({ addColorStop: () => undefined });
        if (prop === 'getLineDash') return () => [];
        return () => undefined;
      },
      set(target, prop: string, value) {
        target[prop] = value;
        return true;
      },
    });
    return { ctx: ctx as unknown as CanvasRenderingContext2D, strokes };
  }

  it('draws removed/added block children in red/green, not in their layer colour', () => {
    const doc = revA();
    doc.entities = [];
    doc.camera = { x: 0, y: 0, zoom: 0.1 };
    // Block children with their own explicit colour: without the fix they kept it and only got a cloud.
    doc.blocks.PLANTE.entities = doc.blocks.PLANTE.entities.map((e) => ({ ...e, color: '#abcdef' }));
    doc.blocks.STOL.entities = doc.blocks.STOL.entities.map((e) => ({ ...e, color: '#abcdef' }));
    const removed = plant(doc, 'old', 0, 0);
    const added = chair(doc, 'new', 1000, 0);
    const overlay: RenderOverlayState = {
      selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [], rubberBands: [],
      selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null, basePoint: null, activeCommand: null,
      theme: 'dark', showCrosshair: false,
      compareOverlay: { onlyInA: [removed], onlyInB: [added], revClouds: [] },
    };
    const { ctx, strokes } = recordingCtx();
    renderCadScene(ctx, 800, 600, doc, overlay);
    expect(strokes).toContain('#ef4444');
    expect(strokes).toContain('#22c55e');
    expect(strokes).not.toContain('#abcdef');
  });
});

describe('COUNT (RAPPORT §3 7.3, §4)', () => {
  it('names stacked copies with block name and position, counts the selection, and uses plain words', () => {
    const b = revB();
    const report = countDrawingObjects(b);
    expect(report.duplicates).toHaveLength(1);
    expect(report.duplicates[0].blockName).toBe('STOL');
    expect(report.duplicates[0].extraIds).toEqual(['dup']);
    expect(report.warnings.join(' ')).toMatch(/2 × block STOL .*\(1500, 1500\)/);
    expect(report.warnings.join(' ')).not.toMatch(/e_|cb0/);
    const sel = countDrawingObjects(b, { ids: new Set(['end1', 'end2']) });
    expect(sel.totalObjects).toBe(2);
    const tbl = createCountTableEntity(b, { x: 0, y: 0 });
    expect(tbl.cells[0]).toEqual(['Item', 'Kind', 'Qty']);
    expect(tbl.cells.flat()).not.toContain('entityType');
    expect(tbl.cells.flat()).toContain('Line');
  });
});

describe('DATAEXTRACTION parts list (RAPPORT 2.10, §3 7.1, §4 BOM)', () => {
  it('groups blocks with quantities and one column per attribute, skipping hidden/empty geometry', () => {
    const bom = buildBom(revB());
    expect(bom.hasBlocks).toBe(true);
    const stol = bom.rows.find((r) => r.values.name === 'STOL');
    expect(stol?.values.qty).toBe(11);
    expect(stol?.values['attr:VARENR']).toBe('ST-100');
    expect(bom.columns.some((c) => c.key === 'attr:BESKRIVELSE')).toBe(true);
    expect(bom.rows.some((r) => r.values.name === 'Line')).toBe(false); // blocks only by default
    expect(bom.skipped.hidden).toBe(1);
  });

  it('uses the selection when given (noun-first) and agrees with COUNT on what is visible', () => {
    const b = revB();
    const bom = buildBom(b, { ids: new Set(['end1', 'end2', 'zero']) });
    expect(bom.rows).toHaveLength(1);
    expect(bom.rows[0].values.qty).toBe(2);
    const all = buildBom(b, { blocksOnly: false, groupBy: 'none' });
    const count = countDrawingObjects(b);
    // COUNT counts every visible object; the parts list leaves out only the zero-length line.
    expect(all.rows.length).toBe(count.totalObjects - 1);
  });

  it('exports Excel-friendly CSV with chosen columns and builds a table without internal ids', () => {
    const bom = buildBom(revB());
    const csv = bomToCsv(bom, ['item', 'name', 'qty', 'attr:VARENR'], ';');
    const lines = csv.replace('﻿', '').split('\r\n');
    expect(lines[0]).toBe('Item;Block;Qty;VARENR');
    expect(lines).toContain('1;PLANTE;1;');
    expect(lines).toContain('2;STOL;11;ST-100');
    expect(csv).not.toContain('{');
    const tbl = bomToTable(bom, ['name', 'qty', 'attr:VARENR'], revB(), { x: 0, y: 0 });
    expect(tbl.cells[0]).toEqual(['Block', 'Qty', 'VARENR']);
    expect(tbl.cells.flat().join(' ')).not.toMatch(/BYLAYER|cb0|end1/);
  });
});

describe('AUDIT and PREEXPORTAUDIT (RAPPORT 2.11, 2.12, §3 7.3, §4)', () => {
  it('AUDIT asks before deleting and describes objects in plain words; Enter deletes, undo-able', () => {
    const b = revB();
    const report = auditDrawing(b);
    expect(report.deletions).toHaveLength(1);
    expect(report.deletions[0].text).toMatch(/^Line on layer "0" at \(100, 100\) has zero length/);
    const start = startCommand('AUDIT', b, new Set());
    expect(start.nextState?.name).toBe('AUDIT');
    expect(start.nextState?.mode).toBe('CONFIRM_DELETE');
    expect(start.docPatch).toBeUndefined(); // nothing deleted yet
    const show = handleCommandInput(start.nextState!, 'SHOW', b, null, 1);
    expect(show.selection && [...show.selection]).toEqual(['zero']);
    expect(show.docPatch).toBeUndefined();
    const del = handleCommandInput(start.nextState!, '', b, null, 1);
    expect(del.pushUndo).toBe(true);
    expect(del.docPatch!(b).entities.some((e) => e.id === 'zero')).toBe(false);
    // A clean drawing keeps the old one-line summary.
    const clean = startCommand('AUDIT', revA(), new Set());
    expect(clean.nextState).toBeNull();
    expect(clean.logs?.[0]).toMatch(/0 error\(s\) found, 0 repaired/);
  });

  it('AUDIT confirm prompt hands other typed commands on instead of swallowing them (scripts)', () => {
    const b = revB();
    const start = startCommand('AUDIT', b, new Set());
    const next = handleCommandInput(start.nextState!, 'TRACE', b, null, 1);
    expect(next.openDialog).toBe('trace');
    expect(next.docPatch).toBeUndefined();
  });

  it('PREEXPORTAUDIT names the objects behind every finding and can fix them', () => {
    const b = revB();
    const cats = runPreExportCheck(b);
    const zero = cats.find((c) => c.key === 'zeroLength')!;
    expect(zero.entityIds).toEqual(['zero']);
    const stacked = cats.find((c) => c.key === 'stackedBlocks')!;
    expect(stacked.entityIds).toEqual(['dup']);
    const hidden = cats.find((c) => c.key === 'hidden')!;
    expect(hidden.explanation).toContain('"HJAELP"');
    const fixed = applyPreflightFix(b, 'deleteStackedCopies');
    expect(fixed.changed).toBe(1);
    expect(fixed.doc.entities.some((e) => e.id === 'dup')).toBe(false);
    const start = startCommand('PREEXPORTAUDIT', b, new Set());
    expect(start.openDialog).toBe('preflight');
    expect(start.logs?.[0]).not.toMatch(/DB issue|open cut endpoint|Z-drift coord/);
  });

  it('DXF import remembers flattened Z so the check is not blind for DXF files (2.12)', () => {
    const dxf = ['0', 'SECTION', '2', 'ENTITIES',
      '0', 'LINE', '8', '0', '10', '0', '20', '0', '30', '0.4', '11', '100', '21', '0', '31', '0.4',
      '0', 'LINE', '8', '0', '10', '0', '20', '10', '30', '0', '11', '100', '21', '10', '31', '0',
      '0', 'ENDSEC', '0', 'EOF'].join('\n');
    const doc = parseDxf(dxf, 'zdrift');
    const z = runPreExportCheck(doc).find((c) => c.key === 'zDrift')!;
    expect(z.count).toBe(1);
    const flat = applyPreflightFix(doc, 'flattenZ');
    expect(runPreExportCheck(flat.doc).find((c) => c.key === 'zDrift')!.count).toBe(0);
  });
});

describe('Tables are placed on the canvas with a ghost (RAPPORT §3 7.2)', () => {
  it('PLACETABLE shows a ghost at the cursor and commits at the clicked (snapped) point', () => {
    const b = revB();
    const tbl = createCountTableEntity(b, { x: 0, y: 0 });
    const state = createPlaceTableCommandState(tbl, 'Count table');
    const preview = computeCommandPreview(state, { x: 700, y: 800 }, b);
    expect(preview.entities).toHaveLength(1);
    expect(preview.entities[0].type === 'table' && preview.entities[0].position).toEqual({ x: 700, y: 800 });
    const res = handleCommandPoint(state, { x: 7000, y: 500 }, b, 1);
    expect(res.nextState).toBeNull();
    expect(res.pushUndo).toBe(true);
    const placed = res.docPatch!(b).entities.at(-1)!;
    expect(placed.type === 'table' && placed.position).toEqual({ x: 7000, y: 500 });
    const cancelled = handleCommandInput(state, '', b, null, 1);
    expect(cancelled.nextState).toBeNull();
    expect(cancelled.docPatch).toBeUndefined();
  });

  it('pick-on-canvas for the parts list reopens the dialog with the picked objects (verb-first)', () => {
    const b = revB();
    const state = { ...createDialogPickCommandState('extract'), entityIds: ['end1', 'end2'] };
    const res = handleCommandInput(state, '', b, null, 1);
    expect(res.openDialog).toBe('extract');
    expect(res.selection && [...res.selection]).toEqual(['end1', 'end2']);
  });
});

describe('Client review page and markup import (§4 SHAREVIEWER / IMPORTREDLINES)', () => {
  it('review page is offline, localized, asks for a name, avoids prompt() and includes visible trace layers', () => {
    const a = revA();
    a.traces = [{ id: 't1', name: 'Review 1', author: 'Reviewer', createdAt: '2026-12-07T00:00:00Z', visible: true, entities: [line(a, 'tr1', 0, 0, 10, 10)] }];
    const html = exportShareableRedlineHtml(a, a.name);
    expect(html).toContain("connect-src 'none'");
    expect(html).not.toContain('prompt(');
    expect(html).toContain('Gem mine kommentarer');
    expect(html).toContain('_redlines_');
    expect(html).toContain('#f43f5e'); // trace layer exported in markup red
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
  });

  it('import keeps the user in their own layer, warns about another drawing and explains bad files', () => {
    const a = revA();
    const other = JSON.stringify({ format: 'Desk2D-Redlines', version: 1, drawingId: 'someOtherDrawing', drawingName: 'Kitchen', author: 'Kunde', createdAt: '2026-12-07T00:00:00Z', notes: [{ x: 1, y: 2, text: 'Flyt døren' }], strokes: [] });
    const res = importRedlinesToTrace(a, other, 'kunde');
    expect(res.doc.activeTraceId ?? null).toBeNull();
    expect(res.drawingMismatch).toBe(true);
    expect(res.sourceDrawingName).toBe('Kitchen');
    expect(res.trace?.author).toBe('Kunde');
    const same = JSON.stringify({ format: 'Desk2D-Redlines', version: 1, drawingId: 'reimported', drawingName: a.name, author: 'Kunde', createdAt: '', notes: [], strokes: [] });
    expect(importRedlinesToTrace(a, same).drawingMismatch).toBeUndefined();
    const bad = importRedlinesToTrace(a, JSON.stringify({ format: 'Something', version: 3 }));
    expect(bad.trace).toBeNull();
    expect(bad.error).toMatch(/not a Desk2D markup file/);
  });
});
