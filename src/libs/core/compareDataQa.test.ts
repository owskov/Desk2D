import { loadAppLanguage } from './i18n';
import { describe, expect, it } from 'vitest';
import { expectGrowth } from '../../test-support/growth';
import {
  applyAuditPlan,
  applyPreflightFix,
  auditDrawing,
  BOM_TABLE_MAX_ROWS,
  planAudit,
  refreshGroupedPartsLists,
  bomToCsv,
  bomToTable,
  buildBom,
  CadDocument,
  CadEntity,
  compareDrawings,
  computeDimensionGeometry,
  countDrawingObjects,
  createBlankDocument,
  createCountTableEntity,
  csvFormulaGuard,
  findZDriftEntityIds,
  getPreExportCheck,
  hideBlockPartsOnLayers,
  importCompareEntitiesSafe,
  InsertEntity,
  isEntityVisible,
  makeBaseProps,
  pickDefaultCompareIndex,
  pickDefaultCompareTarget,
  resolveDynamicInsertEntities,
  suggestCompareOrder,
  runPreExportCheck,
  isPlotPrecheckIssue,
  isPreExportIssue,
  plotPrecheckQuietLaser,
} from '@core/index';
import { compareResultToCsv, deserializeProject, filterCompareResult, serializeProject } from '@export/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { dwgRawElevation } from '@dwg/index';
import { renderCadScene, RenderOverlayState } from '@renderer/index';
import { exportShareableRedlineHtml, importRedlinesToTrace } from '@niche/index';
import {
  createDialogPickCommandState,
  createPlaceTableCommandState,
  computeCommandPreview,
  handleCommandInput,
  handleCommandPoint,
  isObjectPickStep,
  startCommand,
} from '../../engine/commandRunner';

// ---------------------------------------------------------------------------------------------
// Fixture: a small synthetic meeting room in two revisions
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

describe('DWG Compare: moved objects, hidden layers, CSV, default target, safe import', () => {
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
    const a = revA();
    const b = revB();
    (b.entities.find((e) => e.id === 'end1') as InsertEntity).dxfHandle = '2A';
    for (const doc of [a, b]) {
      (doc.entities.find((e) => e.type === 'insert' && e.blockName === 'PLANTE') as InsertEntity).dxfHandle = '2B';
    }
    const res = compareDrawings(a, b, 1e-6, { skipHiddenLayers: true, detectMoves: true });
    expect(filterCompareResult(res, 'text').moved).toHaveLength(0);
    expect(filterCompareResult(res, 'geometry').moved).toHaveLength(1);
    const csv = compareResultToCsv(res, { current: 'rev A', compared: 'rev B' });
    expect(csv.split('\r\n')[0]).toBe('Status,Type,Block / text,Layer,X,Y,Handle,Details');
    expect(csv).toContain('ADDED,Block,STOL,0,1000,2000,2A,only in rev B');
    expect(csv).toContain('MOVED,Block,PLANTE');
    expect(csv).not.toContain('end1');
    // When the open drawing is the newer one, the statuses follow the real direction.
    const flipped = compareResultToCsv(res, { current: 'rev A', compared: 'rev B', currentIsNewer: true });
    expect(flipped).toContain('REMOVED,Block,STOL,0,1000,2000,2A,only in rev B');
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

  it('picks the other revision, not the bundled sample, as default compare target', () => {
    const a = revA();
    const sample = createBlankDocument('Studio_FloorPlan', 'mm');
    const b = revB();
    expect(pickDefaultCompareTarget(a, [sample, b], ['Studio_FloorPlan'])).toBe(b.id);
    expect(pickDefaultCompareTarget(a, [b, sample], ['Studio_FloorPlan'])).toBe(b.id);
  });

  it('imports added objects without duplicates and zero-length junk', () => {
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

describe('Renderer: DWG Compare colours blocks', () => {
  function recordingCtx() {
    const strokes: string[] = [];
    const textFills: Array<{ text: string; color: string }> = [];
    const state: Record<string, unknown> = { strokeStyle: '', fillStyle: '', lineWidth: 1, globalAlpha: 1, font: '12px sans-serif' };
    const stack: Record<string, unknown>[] = [];
    const ctx = new Proxy(state, {
      get(target, prop: string) {
        if (prop in target) return target[prop];
        if (prop === 'save') return () => stack.push({ ...target });
        if (prop === 'restore') return () => Object.assign(target, stack.pop() ?? {});
        if (prop === 'stroke') return () => strokes.push(String(target.strokeStyle));
        if (prop === 'fillText') return (text: string) => textFills.push({ text, color: String(target.fillStyle) });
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
    return { ctx: ctx as unknown as CanvasRenderingContext2D, strokes, textFills };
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

  it('uses the revision colour for rich MTEXT runs while retaining ordinary inline formatting', () => {
    const doc = createBlankDocument('Text', 'mm');
    const rich: CadEntity = {
      ...makeBaseProps(doc), id: 'rich', type: 'mtext', position: { x: 0, y: 0 },
      text: '\\C1;Changed', height: 12, width: 120, rotation: 0, lineSpacing: 1,
    };
    doc.entities = [{ ...rich, id: 'plain', position: { x: 0, y: 30 }, text: '\\C1;Original' }];
    const overlay: RenderOverlayState = {
      selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [], rubberBands: [],
      selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null, basePoint: null, activeCommand: null,
      theme: 'dark', showCrosshair: false,
      compareOverlay: { onlyInA: [], onlyInB: [rich], revClouds: [] },
    };
    const { ctx, textFills } = recordingCtx();
    renderCadScene(ctx, 800, 600, doc, overlay);
    expect(textFills).toContainEqual({ text: 'Changed', color: '#22c55e' });
    expect(textFills).toContainEqual({ text: 'Original', color: '#ff3b30' });
  });

  it('omits ignored ATTDEF and ATTRIB layers from the overlay in either comparison direction', () => {
    const visible = createBlankDocument('Visible attributes', 'mm');
    visible.layers.push({ ...visible.layers[0], name: 'HELPER' });
    const attDef = (tag: string, layer: string, x: number) => ({
      tag, layer, prompt: tag, defaultValue: tag, position: { x, y: 0 }, height: 12,
    });
    visible.blocks.STOL = {
      name: 'STOL', basePoint: { x: 0, y: 0 }, entities: [line(visible, 'seat', 0, 0, 40, 0)],
      attDefs: [attDef('Hide-def', 'HELPER', 0), attDef('Hide-override', '0', 40), attDef('Keep', '0', 80)],
    };
    visible.entities = [{ ...chair(visible, 'insert', 0, 0), attributeOverrides: { 'Hide-override': { layer: 'HELPER' } } }];
    const hidden = createBlankDocument('Hidden attributes', 'mm');
    hidden.layers.push({ ...hidden.layers[0], name: 'HELPER', visible: false });
    for (const [a, b, color] of [[visible, hidden, '#ef4444'], [hidden, visible, '#22c55e']] as const) {
      const { ctx, textFills } = recordingCtx();
      const compareOverlay = compareDrawings(a, b, 1e-6, { skipHiddenLayers: true });
      renderCadScene(ctx, 800, 600, { ...a, entities: [] }, {
        selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [], rubberBands: [],
        selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null, basePoint: null, activeCommand: null,
        theme: 'dark', showCrosshair: false, compareOverlay,
      });
      expect(textFills.filter(({ text }) => /^(Keep|Hide-)/.test(text))).toEqual([{ text: 'Keep', color }]);
    }
  });
});

describe('COUNT: stacked copies, selection scope, plain names', () => {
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

describe('DATAEXTRACTION parts list: grouping, quantities, attribute columns, CSV', () => {
  function valves(pressures = ['PN16', 'PN25', 'PN16', 'PN25', 'PN40']) {
    const doc = withBlocks(createBlankDocument('Valves', 'mm'));
    doc.blocks.DN50 = { ...doc.blocks.STOL, name: 'DN50', attDefs: ['PN', 'ID'].map((tag, i) => ({ ...doc.blocks.STOL.attDefs![i], tag })) };
    doc.entities = pressures.map((PN, i) => ({
      ...chair(doc, String(i), i * 600, 0), blockName: 'DN50', attributes: { PN, ID: 'V-' + (101 + i) },
    }));
    return doc;
  }
  const keys = ['name', 'qty', 'attr:PN', 'attr:ID'];

  it('counts variants and lists every individual mark in the preview, drawing and CSV', () => {
    const d = valves();
    const bom = buildBom(d, { groupBy: 'block' });
    const rows = [
      ['DN50', '2', 'PN16', 'V-101 / V-103'],
      ['DN50', '2', 'PN25', 'V-102 / V-104'],
      ['DN50', '1', 'PN40', 'V-105'],
    ];
    expect(bomToCsv(bom, keys, ';')).toBe('\uFEFFBlock;Qty;PN;ID\r\n' + rows.map(row => row.join(';')).join('\r\n'));
    expect(bomToTable(bom, keys, d, { x: 0, y: 0 }).cells.slice(1)).toEqual(rows);
    expect(bom.rows.map(r => r.entityIds)).toEqual([['0', '2'], ['1', '3'], ['4']]);
    expect(buildBom(d, { groupBy: 'none' }).rows.map(r => r.values.qty)).toEqual([1, 1, 1, 1, 1]);
  });

  it('keeps error-like part attributes literal during PDF preflight after reopening', () => {
    const doc = valves(['#ERR!', '#VALUE!', '=Z99', '#ERR!']);
    const parts = bomToTable(buildBom(doc, { groupBy: 'block' }), keys, doc, { x: 0, y: 0 });
    doc.entities.push(parts);
    const reopened = deserializeProject(serializeProject(doc));
    expect(reopened.entities.at(-1)).toMatchObject({ cells: parts.cells });
    expect(parts.cells.flat()).toEqual(expect.arrayContaining(['#ERR!', '#VALUE!', '=Z99']));
    expect(getPreExportCheck(reopened).find(c => c.key === 'tableErrors')?.count).toBe(0);
  });

  it('keeps long lists of marks intact, even beyond the drawing limit for static tables', () => {
    const d = valves(Array(600).fill('PN16'));
    const bom = buildBom(d, { groupBy: 'block' });
    const marks = d.entities.map((_, i) => 'V-' + (101 + i)).join(' / ');
    expect(bom.rows).toHaveLength(1);
    expect(bomToCsv(bom, keys).endsWith(marks)).toBe(true);
    expect(bomToTable(bom, keys, d, { x: 0, y: 0 }).cells[1][3] === marks).toBe(true);
  });

  it('round-trips more variants than the static table caps without dropping rows', () => {
    const d = valves(['repeat', 'repeat', ...Array.from({ length: 5000 }, (_, i) => String(i))]);
    const bom = buildBom(d, { groupBy: 'block' });
    const table = bomToTable(bom, keys, d, { x: 0, y: 0 });
    expect(table.rows).toBe(5002);
    d.entities.push(table);
    const saved = deserializeProject(serializeProject(d)).entities.at(-1);
    expect(saved?.type === 'table' && saved.cells.at(-1)).toEqual(table.cells.at(-1));
  });

  it('keeps literal fields, case, quotes, decimals and line breaks with either Excel separator', () => {
    const values = ['a', 'A', 'a', '', '1,25', '1.25', 'æøå;İı"阀\n水', '=2+2', ' +2', '@SUM', '-2+3'];
    const bom = buildBom(valves(values), { groupBy: 'block' });
    expect(bom.rows).toHaveLength(values.length - 1);
    expect(bom.rows.find(r => r.values['attr:PN'] === 'a')?.values.qty).toBe(2);
    for (const sep of [';', ','] as const) {
      const csv = bomToCsv(bom, ['qty', 'attr:PN'], sep);
      expect(csv.startsWith('\uFEFFQty' + sep + 'PN\r\n')).toBe(true);
      for (const field of ['"æøå;İı""阀\n水"', "'=2+2", "' +2", "'@SUM", "'-2+3", '1.25', sep === ',' ? '"1,25"' : '1,25']) {
        expect(csv).toContain('1' + sep + field);
      }
    }
  });

  it('refreshes placed groups after save and reopen, keeping selection, columns, position and the undo snapshot', () => {
    const d = valves();
    const bom = buildBom(d, { groupBy: 'block', ids: new Set(['0', '1', '2', '3']), nested: false });
    const pos = { x: 25, y: 40 };
    d.entities.push(bomToTable(bom, keys, d, pos));
    const saved = deserializeProject(serializeProject(d));
    const next = refreshGroupedPartsLists({ ...saved, entities: saved.entities.map(e =>
      e.type === 'insert' && e.id === '1' ? { ...e, attributes: { PN: 'PN16', ID: 'V-102' } } : e) });
    expect(next.entities.at(-1)).toMatchObject({ position: pos, cells: [
      ['Block', 'Qty', 'PN', 'ID'], ['DN50', '3', 'PN16', 'V-101 / V-102 / V-103'], ['DN50', '1', 'PN25', 'V-104'],
    ] });
    expect(saved.entities.at(-1)).toEqual(d.entities.at(-1));
    expect(refreshGroupedPartsLists(next)).toBe(next);
  });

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

describe('AUDIT and PREEXPORTAUDIT: confirmed deletion, locatable findings, DXF height', () => {
  it('localizes repair and deletion details without changing the audit targets', async () => {
    const doc = revB();
    doc.entities[0].layer = 'Missing';
    const en = planAudit(doc);
    for (const lang of ['da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'] as const) {
      await loadAppLanguage(lang);
      const localized = planAudit(doc, lang);
      for (const kind of ['repairs', 'deletions'] as const) {
        expect(localized[kind].map(i => i.entityId)).toEqual(en[kind].map(i => i.entityId));
        expect(localized[kind][0].text, lang).not.toMatch(/Missing layer|Zero length|on layer|has zero length/i);
      }
    }
  });

  it('AUDIT asks before deleting and describes objects in plain words; Enter only shows, Delete is undo-able', () => {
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
    const enter = handleCommandInput(start.nextState!, '', b, null, 1);
    expect(enter.docPatch).toBeUndefined(); // Enter = Show: pressing Enter twice never deletes
    expect(enter.selection && [...enter.selection]).toEqual(['zero']);
    const del = handleCommandInput(start.nextState!, 'DELETE', b, null, 1);
    expect(del.pushUndo).toBe(true);
    expect(del.selection).toEqual(new Set());
    expect(del.docPatch!(b).entities.some((e) => e.id === 'zero')).toBe(false);
    // A clean drawing keeps the old one-line summary.
    const clean = startCommand('AUDIT', revA(), new Set());
    expect(clean.nextState).toBeNull();
    expect(clean.logs?.[0]).toContain('Found 0 errors, repaired 0.');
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

  it('DXF import remembers flattened Z so the check is not blind for DXF files', () => {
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

describe('Tables are placed on the canvas with a ghost', () => {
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

describe('Client review page and markup import', () => {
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
    // Same name but another id: still confirmed, flagged as "maybe another copy" (no comments → explained error).
    expect(importRedlinesToTrace(a, same).error).toMatch(/no comments/);
    const sameWithNote = JSON.stringify({ format: 'Desk2D-Redlines', version: 1, drawingId: 'reimported', drawingName: a.name, author: 'Kunde', createdAt: '', notes: [{ x: 0, y: 0, text: 'ok' }], strokes: [] });
    const sameRes = importRedlinesToTrace(a, sameWithNote);
    expect(sameRes.drawingMismatch).toBe(true);
    expect(sameRes.sameNameOtherId).toBe(true);
    const ownId = JSON.stringify({ format: 'Desk2D-Redlines', version: 1, drawingId: a.id.replace(/[^a-zA-Z0-9_-]/g, ''), author: 'Kunde', notes: [{ x: 0, y: 0, text: 'ok' }], strokes: [] });
    expect(importRedlinesToTrace(a, ownId).drawingMismatch).toBeUndefined();
    const bad = importRedlinesToTrace(a, JSON.stringify({ format: 'Something', version: 3 }));
    expect(bad.trace).toBeNull();
    expect(bad.error).toMatch(/not a Desk2D markup file/);
  });
});

describe('Council round 1 regressions', () => {
  it('filtered compare views only keep the clouds of the changes that are still shown', () => {
    const res = compareDrawings(revA(), revB(), 1e-6, { skipHiddenLayers: true, detectMoves: true });
    expect(res.revClouds.length).toBeGreaterThan(0);
    const dims = filterCompareResult(res, 'dimensions');
    expect(dims.onlyInA.length + dims.onlyInB.length + (dims.moved?.length ?? 0)).toBe(0);
    expect(dims.revClouds).toHaveLength(0);
  });

  it('draws objects of the other drawing with ITS block definitions, and swaps colours when this drawing is newer', () => {
    const doc = revA();
    doc.entities = [];
    doc.camera = { x: 0, y: 0, zoom: 0.1 };
    const other = revB();
    // A block that was edited in the other revision: 1 line here, 3 separate lines there.
    doc.blocks.TAVLE = { name: 'TAVLE', basePoint: { x: 0, y: 0 }, entities: [line(doc, 't0', -900, 0, 900, 0)] };
    other.blocks.TAVLE = { name: 'TAVLE', basePoint: { x: 0, y: 0 }, entities: [line(other, 't1', -900, 0, 900, 0), line(other, 't2', -900, 300, 900, 300), line(other, 't3', -900, 600, 900, 600)] };
    const board: InsertEntity = { ...makeBaseProps(other), id: 'board', type: 'insert', blockName: 'TAVLE', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as InsertEntity;
    const base: RenderOverlayState = {
      selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [], rubberBands: [],
      selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null, basePoint: null, activeCommand: null,
      theme: 'dark', showCrosshair: false,
    };
    const strokesFor = (compareOverlay: RenderOverlayState['compareOverlay']) => {
      const strokes: string[] = [];
      const state: Record<string, unknown> = { strokeStyle: '', fillStyle: '', lineWidth: 1, globalAlpha: 1, font: '12px sans-serif' };
      const stack: Record<string, unknown>[] = [];
      const ctx = new Proxy(state, {
        get(t, p: string) {
          if (p in t) return t[p];
          if (p === 'save') return () => stack.push({ ...t });
          if (p === 'restore') return () => Object.assign(t, stack.pop() ?? {});
          if (p === 'stroke') return () => strokes.push(String(t.strokeStyle));
          if (p === 'measureText') return (x: string) => ({ width: x.length * 6 });
          if (p === 'createLinearGradient' || p === 'createRadialGradient') return () => ({ addColorStop: () => undefined });
          if (p === 'getLineDash') return () => [];
          return () => undefined;
        },
        set(t, p: string, v) { t[p] = v; return true; },
      });
      renderCadScene(ctx as unknown as CanvasRenderingContext2D, 800, 600, doc, { ...base, compareOverlay });
      return strokes;
    };
    const greens = (s: string[]) => s.filter((c) => c === '#22c55e').length;
    const withOwnDefs = greens(strokesFor({ onlyInA: [], onlyInB: [board], revClouds: [], comparedBlocks: other.blocks, comparedLayers: other.layers }));
    const withLocalDefs = greens(strokesFor({ onlyInA: [], onlyInB: [board], revClouds: [] }));
    expect(withOwnDefs).toBeGreaterThan(withLocalDefs); // drawn with the other drawing's (edited) definition
    // This drawing is the newer one: its own objects are "added" (green), the other's "removed" (red).
    const mine = chair(doc, 'mine', 0, 0);
    const reds = (s: string[]) => s.filter((c) => c === '#ef4444').length;
    const normal = strokesFor({ onlyInA: [mine], onlyInB: [], revClouds: [] });
    const flipped = strokesFor({ onlyInA: [mine], onlyInB: [], revClouds: [], currentIsNewer: true });

    expect(greens(flipped)).toBeGreaterThan(greens(normal));
    expect(reds(flipped)).toBeLessThan(reds(normal));
  });

  it('copying from the other drawing brings nested blocks along and never overwrites a different local block', () => {
    const target = revA();
    const source = revB();
    // Same name STOL but different geometry in the source, plus a nested block only the source has.
    source.blocks.STOL = { ...source.blocks.STOL, entities: [line(source, 's2', 0, 0, 20, 0), { ...makeBaseProps(source), id: 'nest', type: 'insert', blockName: 'LEG', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity] };
    source.blocks.LEG = { name: 'LEG', basePoint: { x: 0, y: 0 }, entities: [line(source, 'l1', 0, 0, 0, 5)] };
    const added = chair(source, 'newchair', 9000, 9000);
    const res = importCompareEntitiesSafe(target, source, [added]);
    expect(res.imported).toBe(1);
    expect(res.renamedBlocks).toEqual([{ from: 'STOL', to: 'STOL_REV2' }]);
    expect(res.doc.blocks.STOL).toBe(target.blocks.STOL); // local definition untouched
    expect(res.doc.blocks.STOL_REV2.entities).toHaveLength(2);
    expect(res.doc.blocks.LEG).toBeDefined();
    const copied = res.doc.entities[res.doc.entities.length - 1] as InsertEntity;
    expect(copied.blockName).toBe('STOL_REV2');
    // An identical definition is simply reused.
    const same = importCompareEntitiesSafe(revA(), revB(), [chair(revB(), 'x', 9000, 9000)]);
    expect(same.renamedBlocks).toEqual([]);
  });

  it('only identical blocks on the same spot count as stacked copies (a rotated variant or other item number is kept)', () => {
    const d = revA();
    const rotated = { ...chair(d, 'rot', 1500, 1500), rotation: Math.PI / 2 };
    const otherItem = chair(d, 'other', 1900, 1500, 'ST-200');
    const exact = chair(d, 'exact', 2300, 1500);
    d.entities.push(rotated, otherItem, exact);
    const dups = countDrawingObjects(d).duplicates;
    expect(dups.flatMap((g) => g.extraIds)).toEqual(['exact']);
    const fixed = applyPreflightFix(d, 'deleteStackedCopies').doc;
    expect(fixed.entities.some((e) => e.id === 'rot')).toBe(true);
    expect(fixed.entities.some((e) => e.id === 'other')).toBe(true);
    expect(fixed.entities.some((e) => e.id === 'exact')).toBe(false);
  });

  it('AUDIT deletes exactly the objects it listed, after the safe repairs', () => {
    const b = revB();
    // A repairable error (bad number) next to the zero-length line.
    b.entities.push({ ...line(b, 'nan', 0, 0, Number.NaN, 5) });
    const plan = planAudit(b);
    expect(plan.repairs.length).toBeGreaterThan(0);
    // After the repair the NaN line becomes zero-length → it is listed too, so the list matches what is deleted.
    const listed = new Set(plan.deletions.map((d) => d.entityId));
    const res = applyAuditPlan(plan);
    expect(res.deleted).toBe(listed.size);
    for (const id of listed) expect(res.doc.entities.some((e) => e.id === id)).toBe(false);
    expect(res.doc.entities.length).toBe(b.entities.length - listed.size);
    // The AUDIT command's confirm deletes the same ids and nothing else.
    const start = startCommand('AUDIT', b, new Set());
    expect(new Set(start.nextState!.entityIds)).toEqual(listed);
    const repaired = start.docPatch ? start.docPatch(b) : b;
    const del = handleCommandInput(start.nextState!, 'DELETE', repaired, null, 1);
    expect(del.docPatch!(repaired).entities.length).toBe(repaired.entities.length - listed.size);
  });

  it('parts list: default attribute values join the same row, "one row per block" keeps attribute values, big lists say so', () => {
    const d = revA();
    d.blocks.STOL.attDefs = d.blocks.STOL.attDefs!.map((a) => (a.tag === 'VARENR' ? { ...a, defaultValue: 'ST-100' } : a));
    const implicit = { ...chair(d, 'implicit', 100, 100), attributes: { BESKRIVELSE: 'Mødestol' } } as InsertEntity;
    d.entities.push(implicit);
    const bom = buildBom(d);
    const stol = bom.rows.filter((r) => r.values.name === 'STOL');
    expect(stol).toHaveLength(1);
    expect(stol[0].values.qty).toBe(9);
    expect(stol[0].values['attr:VARENR']).toBe('ST-100');
    d.entities.push(chair(d, 'variant', 5000, 100, 'ST-200'));
    const byBlock = buildBom(d, { groupBy: 'block' }).rows.filter((r) => r.values.name === 'STOL');
    expect(byBlock.map(r => [r.values['attr:VARENR'], r.values.qty])).toEqual([['ST-100', 9], ['ST-200', 1]]);
    expect(byBlock[0].values['attr:BESKRIVELSE']).toBe('Mødestol');
    // Stacked copies are flagged in the parts list too.
    expect(buildBom(revB()).stackedCopyIds).toEqual(['dup']);
    // Very long lists: the drawing table is capped (and the dialog says so); the CSV keeps every row.
    const big = revA();
    for (let i = 0; i < BOM_TABLE_MAX_ROWS + 5; i++) big.entities.push(chair(big, `c${i}x`, i * 600, 9000, `ST-${i}`));
    const bigBom = buildBom(big);
    expect(bigBom.rows.length).toBeGreaterThan(BOM_TABLE_MAX_ROWS);
    expect(bomToTable(bigBom, ['name', 'qty'], big, { x: 0, y: 0 }).rows).toBe(BOM_TABLE_MAX_ROWS + 1);
    expect(bomToCsv(bigBom, ['name', 'qty']).split('\r\n')).toHaveLength(bigBom.rows.length + 1);
  });

  it('pre-export check finds DXF height on MTEXT and classic POLYLINE vertices, and does not double count zero-length lines', () => {
    const dxf = ['0', 'SECTION', '2', 'ENTITIES',
      '0', 'MTEXT', '8', '0', '10', '0', '20', '0', '30', '2.5', '40', '10', '1', 'Note', '11', '1', '21', '0', '31', '0',
      '0', 'POLYLINE', '8', '0', '66', '1', '10', '0', '20', '0', '30', '0', '70', '0',
      '0', 'VERTEX', '8', '0', '10', '0', '20', '0', '30', '3',
      '0', 'VERTEX', '8', '0', '10', '50', '20', '0', '30', '3',
      '0', 'SEQEND', '8', '0',
      '0', 'LINE', '8', '0', '10', '5', '20', '5', '30', '0', '11', '5', '21', '5', '31', '0',
      '0', 'ENDSEC', '0', 'EOF'].join('\n');
    const doc = parseDxf(dxf, 'zcases');
    const cats = runPreExportCheck(doc);
    const z = cats.find((c) => c.key === 'zDrift')!;
    expect(z.count).toBe(2);
    expect(z.fixLabel).toBe('Mark as checked'); // already flat in Desk2D: the button only clears the note
    expect(cats.find((c) => c.key === 'zeroLength')!.count).toBe(1);
    expect(cats.find((c) => c.key === 'database')!.count).toBe(0);
  });

  it('markup import refuses files without usable comments and reports skipped ones', () => {
    const a = revA();
    const junk = JSON.stringify({ format: 'Desk2D-Redlines', version: 1, author: 'Kunde', strokes: [{ points: [{ x: 1, y: 1 }] }], notes: [] });
    const r1 = importRedlinesToTrace(a, junk);
    expect(r1.trace).toBeNull();
    expect(r1.error).toMatch(/could be used/);
    const mixed = JSON.stringify({ format: 'Desk2D-Redlines', version: 1, author: 'Kunde', strokes: [{ points: [{ x: 1, y: 1 }] }], notes: [{ x: 0, y: 0, text: 'ok' }, { x: 0, y: 0, text: '  ' }] });
    const r2 = importRedlinesToTrace(a, mixed);
    expect(r2.importedCount).toBe(1);
    expect(r2.skipped).toBe(2);
  });
});

describe('Canvas picking for a dialog: dragging a box selects like plain selection', () => {
  it('window (left→right) takes only enclosed objects, crossing (right→left) also touched ones', () => {
    const doc = createBlankDocument('pick', 'mm');
    doc.entities = [line(doc, 'in', 10, 10, 20, 10), line(doc, 'half', 15, 20, 60, 20), line(doc, 'out', 100, 100, 110, 100)];
    const pick = createDialogPickCommandState('extract');
    const win = handleCommandPoint(pick, { x: 0, y: 0 }, doc, 1, { selectBoxTo: { x: 30, y: 30 }, selectBoxCrossing: false });
    expect(win.nextState?.entityIds).toEqual(['in']);
    expect(win.nextState?.mode).toBe('SELECT');
    const cross = handleCommandPoint(pick, { x: 30, y: 30 }, doc, 1, { selectBoxTo: { x: 0, y: 0 }, selectBoxCrossing: true });
    expect([...(cross.nextState?.entityIds ?? [])].sort()).toEqual(['half', 'in']);
    // A plain click on empty space still just explains, and selects nothing.
    const miss = handleCommandPoint(pick, { x: 500, y: 500 }, doc, 1);
    expect(miss.nextState?.entityIds).toEqual([]);
  });
});

describe('Council round 2 regressions', () => {
  it('drag-box crossing needs the real geometry to touch, groups come along, and Window/Crossing chips work with clicks', () => {
    const doc = createBlankDocument('pick2', 'mm');
    const rect: CadEntity = { ...makeBaseProps(doc), id: 'room', type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] } as CadEntity;
    const diag = line(doc, 'diag', 0, 0, 100, 100);
    const g1 = { ...line(doc, 'g1', 40, 60, 45, 60), groupId: 'G' } as CadEntity;
    const g2 = { ...line(doc, 'g2', 90, 10, 95, 10), groupId: 'G' } as CadEntity;
    doc.entities = [rect, diag, g1, g2];
    const pick = createDialogPickCommandState('count');
    // Small crossing box in the empty upper-left area: touches only the grouped line, not the room or the diagonal.
    const cross = handleCommandPoint(pick, { x: 50, y: 70 }, doc, 1, { selectBoxTo: { x: 30, y: 55 }, selectBoxCrossing: true });
    expect([...(cross.nextState?.entityIds ?? [])].sort()).toEqual(['g1', 'g2']);
    // The "Window" chip, then two clicks on the canvas.
    const w = handleCommandInput(pick, 'W', doc, null, 1).nextState!;
    expect(w.mode).toBe('SELECT_W');
    const first = handleCommandPoint(w, { x: -10, y: -10 }, doc, 1).nextState!;
    expect(first.points).toHaveLength(1);
    const done = handleCommandPoint(first, { x: 60, y: 110 }, doc, 1);
    expect(done.nextState?.mode).toBe('SELECT');
    expect([...(done.nextState?.entityIds ?? [])].sort()).toEqual(['g1', 'g2']); // only g1 lies completely inside; its group comes along
    const all = handleCommandPoint(first, { x: 110, y: 110 }, doc, 1);
    expect([...(all.nextState?.entityIds ?? [])].sort()).toEqual(['diag', 'g1', 'g2', 'room']);
  });

  it('revisions that share object ids (Save As) keep the cloud around the old position of a moved object', () => {
    const a = createBlankDocument('Plan', 'mm');
    a.entities = [line(a, 'keep', 0, 0, 100, 0), line(a, 'mv', 0, 500, 100, 500)];
    const b = structuredClone(a);
    b.name = 'Plan_rev2';
    b.entities = [line(b, 'keep', 0, 0, 100, 0), line(b, 'mv', 5000, 500, 5100, 500)];
    const raw = compareDrawings(a, b, 1e-6, { detectMoves: true });
    expect(raw.moved).toHaveLength(1);
    const clouds = filterCompareResult(raw, 'all').revClouds;
    const covers = (x: number) => clouds.some((c) => {
      const xs = c.map((p) => p.x);
      return Math.min(...xs) <= x && Math.max(...xs) >= x;
    });
    expect(covers(50)).toBe(true); // old position
    expect(covers(5050)).toBe(true); // new position
  });

  it('copying blocks never gives two different blocks the same new name', () => {
    const target = withBlocks(createBlankDocument('t', 'mm'));
    const source = withBlocks(createBlankDocument('s', 'mm'));
    // STOL differs here → needs a new name; the source also has its own STOL_REV2 that is needed too.
    source.blocks.STOL = { ...source.blocks.STOL, entities: [line(source, 'x', 0, 0, 10, 10)] };
    source.blocks.STOL_REV2 = { name: 'STOL_REV2', basePoint: { x: 0, y: 0 }, entities: [line(source, 'y', 0, 0, 20, 0)] };
    const i1 = chair(source, 'i1', 0, 0);
    const i2 = { ...chair(source, 'i2', 1000, 0), blockName: 'STOL_REV2' } as InsertEntity;
    source.entities = [i1, i2];
    const res = importCompareEntitiesSafe(target, source, [i1, i2]);
    const names = res.doc.entities.filter((e): e is InsertEntity => e.type === 'insert').map((e) => e.blockName);
    expect(new Set(names).size).toBe(2);
    expect(res.doc.blocks[names[0]].entities[0]).toMatchObject({ p2: { x: 10, y: 10 } });
    expect(res.doc.blocks[names[1]].entities[0]).toMatchObject({ p2: { x: 20, y: 0 } });
  });

  it('parts list: a deliberately blank attribute is not replaced by the block default', () => {
    const d = revA();
    d.blocks.STOL.attDefs = d.blocks.STOL.attDefs!.map((a) => (a.tag === 'VARENR' ? { ...a, defaultValue: 'ST-100' } : a));
    d.entities.push({ ...chair(d, 'blank', 100, 100), attributes: { VARENR: '', BESKRIVELSE: 'Mødestol' } } as InsertEntity);
    const stol = buildBom(d).rows.filter((r) => r.values.name === 'STOL');
    expect(stol).toHaveLength(2);
    expect(stol.find((r) => r.values['attr:VARENR'] === 'ST-100')?.values.qty).toBe(8);
    expect(stol.find((r) => !r.values['attr:VARENR'])?.values.qty).toBe(1);
  });

  it('older/newer guess understands old/new words; height inside blocks is found; DWG Z is read', () => {
    const blank = createBlankDocument('n', 'mm');
    const newer = (a: string, b: string) => suggestCompareOrder({ name: a, doc: blank }, { name: b, doc: blank }).currentIsNewer;
    expect(newer('Plan', 'Plan_old')).toBe(true);
    expect(newer('Plan_draft', 'Plan_final')).toBe(false);
    expect(newer('rev B', 'rev A')).toBe(true);
    // No hint in the names: ask, never sort the alphabet (sammenlign-retning-01).
    expect(newer('from-supplier', 'revA')).toBeNull();
    const d = withBlocks(createBlankDocument('z', 'mm'));
    d.blocks.PLANTE = { ...d.blocks.PLANTE, entities: [{ ...d.blocks.PLANTE.entities[0], importedZ: 120 } as CadEntity] };
    d.entities = [plant(d, 'pz', 0, 0), chair(d, 'flat', 1000, 0)];
    expect(findZDriftEntityIds(d)).toEqual(['pz']);
    const fixed = applyPreflightFix(d, 'flattenZ').doc;
    expect(findZDriftEntityIds(fixed)).toEqual([]);
    expect(dwgRawElevation({ startPoint: { x: 0, y: 0, z: 0 }, endPoint: { x: 1, y: 1, z: -0.4 } })).toBeCloseTo(0.4);
    expect(dwgRawElevation({ vertices: [{ x: 0, y: 0 }], elevation: 0 })).toBe(0);
  });
});

describe('Council round 3 regressions', () => {
  it('compare CSV works in Danish Excel: ";" with decimal commas, negative numbers stay numbers, formulas are still guarded', () => {
    const a = createBlankDocument('A', 'mm');
    const b = createBlankDocument('B', 'mm');
    b.entities = [line(b, 'n', -1500.25, -20, 0, 0)];
    const text = { ...makeBaseProps(b), id: 't', type: 'text', position: { x: 1, y: 1 }, text: '=SUM(A1)', height: 10, rotation: 0 } as CadEntity;
    b.entities.push(text);
    const csv = compareResultToCsv(compareDrawings(a, b), { current: 'A', compared: 'B' }, ';');
    expect(csv.split('\r\n')[0]).toBe('Status;Type;Block / text;Layer;X;Y;Handle;Details');
    expect(csv).toContain(';-1500,25;-20;');
    expect(csv).not.toContain("'-1500");
    expect(csv).toContain("'=SUM(A1)");
    expect(csvFormulaGuard('-3')).toBe('-3');
  });

  it('a layer that is off in only one drawing is ignored on both sides', () => {
    const a = createBlankDocument('A', 'mm');
    a.layers = [...a.layers, { ...a.layers[0], name: 'FURNITURE', visible: false }];
    a.entities = [line(a, 'f', 0, 0, 10, 0, 'FURNITURE'), line(a, 'w', 0, 100, 10, 100)];
    const b = structuredClone(a);
    b.layers = b.layers.map((l) => (l.name === 'FURNITURE' ? { ...l, visible: true } : l));
    b.entities = [line(b, 'f', 0, 0, 10, 0, 'FURNITURE'), line(b, 'f2', 50, 0, 60, 0, 'FURNITURE'), line(b, 'w', 0, 100, 10, 100)];
    const res = compareDrawings(a, b, 1e-6, { skipHiddenLayers: true });
    expect(res.onlyInB).toHaveLength(0);
    expect(res.onlyInA).toHaveLength(0);
  });

  it('copied dimensions never re-link to an old object with the same id; a changed attribute default is a different block', () => {
    const target = withBlocks(createBlankDocument('t', 'mm'));
    target.entities = [line(target, 'L', 0, 0, 20, 0)];
    const source = withBlocks(createBlankDocument('s', 'mm'));
    const srcLine = line(source, 'L', 0, 0, 40, 0);
    const dim = { ...makeBaseProps(source), id: 'D', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 }, textPos: { x: 20, y: 10 }, assocRef1: { entityId: 'L', pointRole: 'p1' }, assocRef2: { entityId: 'L', pointRole: 'p2' } } as CadEntity;
    source.entities = [srcLine, dim];
    const res = importCompareEntitiesSafe(target, source, [srcLine, dim]);
    const newLine = res.doc.entities.find((e) => e.type === 'line' && e.id !== 'L')!;
    const newDim = res.doc.entities.find((e) => e.type === 'dimension') as Extract<CadEntity, { type: 'dimension' }>;
    expect(newDim.assocRef1?.entityId).toBe(newLine.id);
    expect(newDim.assocRef2?.entityId).toBe(newLine.id);
    // Dimension copied alone: the reference to the old id is dropped, never pointed at the local line 'L'.
    const alone = importCompareEntitiesSafe(target, source, [dim]).doc.entities.find((e) => e.type === 'dimension') as Extract<CadEntity, { type: 'dimension' }>;
    expect(alone.assocRef1).toBeUndefined();
    // Same block geometry, other default item number → copied under a new name.
    source.blocks.STOL = { ...source.blocks.STOL, attDefs: source.blocks.STOL.attDefs!.map((d) => (d.tag === 'VARENR' ? { ...d, defaultValue: 'B-200' } : d)) };
    const ch = chair(source, 'c', 0, 0);
    const blk = importCompareEntitiesSafe(target, source, [ch]);
    expect(blk.renamedBlocks).toEqual([{ from: 'STOL', to: 'STOL_REV2' }]);
  });

  it('default compare target is chosen by position when open copies share an id; DWG spline Z is read', () => {
    const me = createBlankDocument('Plan_rev_B', 'mm');
    const sample = createBlankDocument('Other', 'mm');
    const copy1 = createBlankDocument('Zzz', 'mm');
    const copy2 = { ...createBlankDocument('Plan_rev_A', 'mm'), id: copy1.id };
    expect(pickDefaultCompareIndex(me, [sample, copy1, copy2])).toBe(2);
    expect(dwgRawElevation({ controlPoints: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 0.4 }] })).toBeCloseTo(0.4);
    expect(dwgRawElevation({ fitPoints: [{ x: 0, y: 0, z: -2 }] })).toBe(2);
  });

  it('grouped parts lists count blanks separately; Window chip shows a box preview', () => {
    const d = revA();
    d.entities.push({ ...chair(d, 'blank', 100, 100), attributes: { VARENR: '', BESKRIVELSE: 'Mødestol' } } as InsertEntity);
    const rows = buildBom(d, { groupBy: 'block' }).rows.filter((r) => r.values.name === 'STOL');
    expect(rows.map(r => [r.values['attr:VARENR'], r.values.qty])).toEqual(expect.arrayContaining([['', 1], ['ST-100', 8]]));
    const w = handleCommandInput(createDialogPickCommandState('count'), 'W', d, null, 1).nextState!;
    const first = handleCommandPoint(w, { x: 0, y: 0 }, d, 1).nextState!;
    expect(computeCommandPreview(first, { x: 100, y: 50 }, d).rubberBands).toHaveLength(4);
  });
});

describe('Council round 4 regressions', () => {
  it('blocks compare by what they show: a changed layer colour of a child counts, a child on a hidden layer does not', () => {
    const mk = (name: string) => {
      const d = createBlankDocument(name, 'mm');
      d.layers = [...d.layers, { ...d.layers[0], name: 'DETAIL', color: '#ff0000' }];
      d.blocks.B = { name: 'B', basePoint: { x: 0, y: 0 }, entities: [{ ...line(d, 'k', 0, 0, 10, 0, 'DETAIL'), color: 'BYLAYER' } as CadEntity] };
      d.entities = [{ ...makeBaseProps(d), id: 'i', type: 'insert', blockName: 'B', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity];
      return d;
    };
    const a = mk('A');
    const b = mk('B');
    b.layers = b.layers.map((l) => (l.name === 'DETAIL' ? { ...l, color: '#00ff00' } : l));
    expect(compareDrawings(a, b).unchanged).toHaveLength(0);
    // Child geometry changed, but its layer is off in one drawing and hidden layers are ignored → no change.
    const c = mk('C');
    c.blocks.B = { ...c.blocks.B, entities: [{ ...line(c, 'k', 0, 0, 99, 0, 'DETAIL'), color: 'BYLAYER' } as CadEntity] };
    c.layers = c.layers.map((l) => (l.name === 'DETAIL' ? { ...l, visible: false } : l));
    expect(compareDrawings(a, c, 1e-6, { skipHiddenLayers: true }).unchanged).toHaveLength(1);
  });

  it('pre-export fixes leave locked layers alone; loose ends inside a block point at the block; block Z is flattened', () => {
    const d = revB();
    d.layers = d.layers.map((l) => ({ ...l, locked: true }));
    const cats = runPreExportCheck(d);
    expect(cats.find((c) => c.key === 'stackedBlocks')!.explanation).toMatch(/locked layers/);
    const res = applyPreflightFix(d, 'deleteStackedCopies');
    expect(res.doc.entities.length).toBe(d.entities.length);
    // An open line inside a block: the finding names the insert.
    const e = withBlocks(createBlankDocument('ends', 'mm'));
    e.blocks.OPEN = { name: 'OPEN', basePoint: { x: 0, y: 0 }, entities: [line(e, 'o', 0, 0, 100, 0)] };
    e.entities = [{ ...makeBaseProps(e), id: 'ins', type: 'insert', blockName: 'OPEN', position: { x: 500, y: 500 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity];
    const ends = runPreExportCheck(e).find((c) => c.key === 'openEnds')!;
    expect(ends.count).toBeGreaterThan(0);
    expect(ends.entityIds).toContain('ins');
    // Stored Z inside a block is flattened by the fix.
    const z = withBlocks(createBlankDocument('z2', 'mm'));
    z.blocks.ZB = { name: 'ZB', basePoint: { x: 0, y: 0 }, entities: [{ ...line(z, 'zl', 0, 0, 10, 0), p1: { x: 0, y: 0, z: 5 } } as unknown as CadEntity] };
    z.entities = [{ ...makeBaseProps(z), id: 'zi', type: 'insert', blockName: 'ZB', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity];
    expect(findZDriftEntityIds(z)).toEqual(['zi']);
    expect(findZDriftEntityIds(applyPreflightFix(z, 'flattenZ').doc)).toEqual([]);
    expect(dwgRawElevation({ corner1: { x: 0, y: 0, z: 20 }, corner2: { x: 1, y: 0, z: 20 }, corner3: { x: 1, y: 1, z: 20 } })).toBe(20);
  });

  it('Window/Crossing corners are raw picks (no ORTHO / OSNAP squashing the box)', () => {
    const d = createBlankDocument('w', 'mm');
    const w = handleCommandInput(createDialogPickCommandState('count'), 'W', d, null, 1).nextState!;
    expect(isObjectPickStep(w)).toBe(true);
    const first = handleCommandPoint(w, { x: 0, y: 0 }, d, 1).nextState!;
    expect(first.basePoint ?? null).toBeNull();
  });
});

describe('Council round 5 regressions', () => {
  const ins = (d: CadDocument, id: string, blockName: string, x: number, y: number, layer = '0') =>
    ({ ...makeBaseProps(d), id, layer, type: 'insert', blockName, position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0 }) as CadEntity;

  it('loose-end check stays fast on big drawings and names the inner block, not the one around it', () => {
    // n separate short lines: every one has two loose ends. Pairing each end with every other end grows with the square
    // of the lines; the check must grow near-linearly (#203: a ratio, not a time limit).
    const looseLines = (n: number) => {
      const big = createBlankDocument('big', 'mm');
      for (let i = 0; i < n; i++) big.entities.push(line(big, `l${i}`, i * 50, 0, i * 50 + 10, 0));
      return big;
    };
    const openEnds = (doc: CadDocument) => runPreExportCheck(doc).find((c) => c.key === 'openEnds')?.count;
    expect(openEnds(looseLines(20_000))).toBe(40_000);
    expectGrowth({
      label: 'loose-end check on separate lines',
      sizes: [625, 2_500],
      prepare: looseLines,
      measure: openEnds,
      check: (count, n) => expect(count).toBe(2 * n),
    });
    const d = createBlankDocument('nested', 'mm');
    d.blocks.RING = { name: 'RING', basePoint: { x: 0, y: 0 }, entities: [{ ...makeBaseProps(d), id: 'c', type: 'circle', center: { x: 0, y: 0 }, radius: 1000 } as CadEntity] };
    d.blocks.OPEN = { name: 'OPEN', basePoint: { x: 0, y: 0 }, entities: [line(d, 'o', 0, 0, 100, 0)] };
    d.entities = [ins(d, 'ring', 'RING', 0, 0), ins(d, 'open', 'OPEN', -50, 0)];
    const ends = runPreExportCheck(d).find((c) => c.key === 'openEnds')!;
    expect(ends.count).toBeGreaterThan(0);
    expect(ends.entityIds).toEqual(['open']);
  });

  it('a moved block whose only other difference is on a hidden layer is "moved"; its cloud ignores the hidden part', () => {
    const mk = (name: string, x: number, hiddenLen: number, hidden: boolean) => {
      const d = createBlankDocument(name, 'mm');
      d.layers = [...d.layers, { ...d.layers[0], name: 'HELP', visible: !hidden }];
      d.blocks.B = { name: 'B', basePoint: { x: 0, y: 0 }, entities: [line(d, 'v', 0, 0, 10, 0), line(d, 'h', 0, 0, hiddenLen, 0, 'HELP')] };
      d.entities = [ins(d, 'i', 'B', x, 0)];
      return d;
    };
    const a = mk('A', 0, 5, false);
    const b = mk('B', 500, 9999, true);
    const res = compareDrawings(a, b, 1e-6, { skipHiddenLayers: true, detectMoves: true });
    expect(res.moved).toHaveLength(1);
    const box = res.changeBoxes!['B:i'];
    expect(box.maxX - box.minX).toBeLessThan(20);
  });

  it('copy renames a parent block when a nested block (or its wipeout setting) differs', () => {
    const target = createBlankDocument('t', 'mm');
    const source = createBlankDocument('s', 'mm');
    for (const d of [target, source]) {
      d.blocks.INNER = { name: 'INNER', basePoint: { x: 0, y: 0 }, entities: [line(d, 'n', 0, 0, 10, 0)] };
      d.blocks.OUTER = { name: 'OUTER', basePoint: { x: 0, y: 0 }, entities: [ins(d, 'nest', 'INNER', 0, 0)] };
    }
    source.blocks.INNER = { ...source.blocks.INNER, entities: [line(source, 'n', 0, 0, 77, 0)] };
    const o = ins(source, 'o', 'OUTER', 0, 0);
    source.entities = [o];
    const res = importCompareEntitiesSafe(target, source, [o]);
    const names = (res.renamedBlocks ?? []).map((r) => r.from).sort();
    expect(names).toEqual(['INNER', 'OUTER']);
    const copied = res.doc.entities.find((e) => e.type === 'insert') as InsertEntity;
    const outer = res.doc.blocks[copied.blockName];
    expect((outer.entities[0] as InsertEntity).blockName).toBe('INNER_REV2');
    // A block that only differs in a non-geometry setting is also a different block.
    const s2 = createBlankDocument('s2', 'mm');
    s2.blocks.INNER = { ...target.blocks.INNER, autoWipeout: true } as typeof target.blocks.INNER;
    const i2 = ins(s2, 'i2', 'INNER', 0, 0);
    s2.entities = [i2];
    expect(importCompareEntitiesSafe(target, s2, [i2]).renamedBlocks).toEqual([{ from: 'INNER', to: 'INNER_REV2' }]);
  });

  it('AUDIT never deletes on locked layers; a typed relative corner follows a clicked first corner', () => {
    const d = revB();
    d.layers = d.layers.map((l) => ({ ...l, locked: true }));
    const plan = planAudit(d);
    expect(plan.deletions).toHaveLength(0);
    expect((plan.locked ?? []).length).toBeGreaterThan(0);
    const start = startCommand('AUDIT', d, new Set());
    expect((start.logs ?? []).join(' ')).toMatch(/locked layers/);
    const pick = handleCommandInput(createDialogPickCommandState('count'), 'W', d, null, 1).nextState!;
    const first = handleCommandPoint(pick, { x: 100, y: 100 }, d, 1).nextState!;
    const res = handleCommandInput(first, '@8,5', d, null, 1);
    expect(res.nextState?.mode).toBe('SELECT');
    const e = createBlankDocument('w', 'mm');
    e.entities = [line(e, 'in', 102, 101, 106, 103), line(e, 'far', 5, 2, 6, 3)];
    const pickE = handleCommandPoint(handleCommandInput(createDialogPickCommandState('count'), 'W', e, null, 1).nextState!, { x: 100, y: 100 }, e, 1).nextState!;
    expect(handleCommandInput(pickE, '@8,5', e, null, 1).nextState?.entityIds).toEqual(['in']);
  });
});

describe('Council round 6 regressions', () => {
  const ins = (d: CadDocument, id: string, blockName: string, x: number, y: number, layer = '0') =>
    ({ ...makeBaseProps(d), id, layer, type: 'insert', blockName, position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0 }) as CadEntity;

  it('a nested block placed on a hidden layer is ignored with all its content', () => {
    const mk = (name: string, innerLen: number, hidden: boolean) => {
      const d = createBlankDocument(name, 'mm');
      d.layers = [...d.layers, { ...d.layers[0], name: 'HELP', visible: !hidden }];
      d.blocks.INNER = { name: 'INNER', basePoint: { x: 0, y: 0 }, entities: [line(d, 'n', 0, 0, innerLen, 0)] };
      d.blocks.OUTER = { name: 'OUTER', basePoint: { x: 0, y: 0 }, entities: [line(d, 'v', 0, 0, 10, 0), ins(d, 'nest', 'INNER', 0, 5, 'HELP')] };
      d.entities = [ins(d, 'o', 'OUTER', 0, 0)];
      return d;
    };
    const res = compareDrawings(mk('A', 5, false), mk('B', 9999, true), 1e-6, { skipHiddenLayers: true });
    expect(res.onlyInA).toHaveLength(0);
    expect(res.onlyInB).toHaveLength(0);
    // Without "ignore hidden layers" the hidden nested change is still found.
    expect(compareDrawings(mk('A', 5, false), mk('B', 9999, true)).onlyInB).toHaveLength(1);
  });

  it('copy renames every parent of a changed nested block, whatever order the parent lists them in', () => {
    const target = createBlankDocument('t', 'mm');
    const source = createBlankDocument('s', 'mm');
    for (const d of [target, source]) {
      d.blocks.LEAF = { name: 'LEAF', basePoint: { x: 0, y: 0 }, entities: [line(d, 'n', 0, 0, 10, 0)] };
      d.blocks.MID = { name: 'MID', basePoint: { x: 0, y: 0 }, entities: [ins(d, 'm', 'LEAF', 0, 0)] };
      // LEAF is listed before MID, so a pre-order walk would check MID before LEAF was renamed.
      d.blocks.TOP = { name: 'TOP', basePoint: { x: 0, y: 0 }, entities: [ins(d, 't1', 'LEAF', 0, 0), ins(d, 't2', 'MID', 50, 0)] };
    }
    source.blocks.LEAF = { ...source.blocks.LEAF, entities: [line(source, 'n', 0, 0, 33, 0)] };
    const top = ins(source, 'top', 'TOP', 0, 0);
    source.entities = [top];
    const res = importCompareEntitiesSafe(target, source, [top]);
    expect((res.renamedBlocks ?? []).map((r) => r.from).sort()).toEqual(['LEAF', 'MID', 'TOP']);
    expect((res.doc.blocks.MID_REV2.entities[0] as InsertEntity).blockName).toBe('LEAF_REV2');
  });

  it('a block saved with another key order is still the same block (no _REV copy)', () => {
    const target = createBlankDocument('t', 'mm');
    const source = createBlankDocument('s', 'mm');
    target.blocks.K = { name: 'K', basePoint: { x: 0, y: 0 }, entities: [line(target, 'k', 0, 0, 1, 0)], description: 'Chair', autoWipeout: false } as typeof target.blocks.K;
    source.blocks.K = { autoWipeout: false, description: 'Chair', entities: [line(source, 'k', 0, 0, 1, 0)], basePoint: { x: 0, y: 0 }, name: 'K' } as typeof source.blocks.K;
    const k = ins(source, 'ik', 'K', 0, 0);
    source.entities = [k];
    expect(importCompareEntitiesSafe(target, source, [k]).renamedBlocks ?? []).toEqual([]);
  });

  it('Pre-Export counts broken objects on locked layers and says to unlock; AUDIT counts them as found', () => {
    const d = revB();
    d.entities.push(ins(d, 'ghost', 'NO_SUCH_BLOCK', 0, 0));
    const open = runPreExportCheck(d).find((c) => c.key === 'database')!;
    d.layers = d.layers.map((l) => ({ ...l, locked: true }));
    const db = runPreExportCheck(d).find((c) => c.key === 'database')!;
    expect(db.count).toBe(open.count);
    expect(db.count).toBeGreaterThan(0);
    expect(db.explanation).toMatch(/locked layers.*unlock/);
    const logs = (startCommand('AUDIT', d, new Set()).logs ?? []).join(' ');
    expect(logs).not.toMatch(/ 0 error\(s\) found/);
  });

  it('AUDIT delete makes no undo step when every listed object got locked meanwhile', () => {
    const d = revB();
    const start = startCommand('AUDIT', d, new Set());
    expect(start.nextState?.mode).toBe('CONFIRM_DELETE');
    const locked = { ...d, layers: d.layers.map((l) => ({ ...l, locked: true })) };
    const res = handleCommandInput(start.nextState!, 'DELETE', locked, null, 1);
    expect(res.pushUndo).toBe(false);
    expect(res.docPatch).toBeUndefined();
    expect(res.selection).toBeUndefined();
    expect(handleCommandInput(start.nextState!, 'DELETE', d, null, 1).pushUndo).toBe(true);
  });

  it('markups from a renamed revision that kept the drawing id ask for confirmation', () => {
    const a = revA();
    const ownId = a.id.replace(/[^a-zA-Z0-9_-]/g, '');
    const file = (drawingName?: string) => JSON.stringify({ format: 'Desk2D-Redlines', version: 1, drawingId: ownId, ...(drawingName ? { drawingName } : {}), author: 'Kunde', notes: [{ x: 0, y: 0, text: 'ok' }], strokes: [] });
    const other = importRedlinesToTrace(a, file('Meeting room rev C'));
    expect(other.drawingMismatch).toBe(true);
    expect(other.sameIdOtherName).toBe(true);
    expect(importRedlinesToTrace(a, file(a.name)).drawingMismatch).toBeUndefined();
    expect(importRedlinesToTrace(a, file()).drawingMismatch).toBeUndefined();
  });
});

describe('Council round 7 regressions', () => {
  const ins = (d: CadDocument, id: string, blockName: string, x: number, y: number, layer = '0') =>
    ({ ...makeBaseProps(d), id, layer, type: 'insert', blockName, position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0 }) as CadEntity;
  type Dim = Extract<CadEntity, { type: 'dimension' }>;

  it('block parts on layer "0" follow the insert layer: turning layer 0 off does not hide a visible block edit', () => {
    const mk = (name: string, len: number, zeroOff: boolean) => {
      const d = createBlankDocument(name, 'mm');
      d.layers = [...d.layers.map((l) => (l.name === '0' ? { ...l, visible: !zeroOff } : l)), { ...d.layers[0], name: 'FURN', visible: true }];
      d.blocks.T = { name: 'T', basePoint: { x: 0, y: 0 }, entities: [line(d, 'x', 0, 0, len, 0)] };
      d.entities = [ins(d, 't', 'T', 0, 0, 'FURN')];
      return d;
    };
    const res = compareDrawings(mk('A', 10, false), mk('B', 20, true), 1e-6, { skipHiddenLayers: true });
    expect(res.unchanged).toHaveLength(0);
    expect(res.onlyInB).toHaveLength(1);
  });

  it('the overlay draws B blocks without the parts on ignored layers', () => {
    const mk = (name: string, hidden: boolean) => {
      const d = createBlankDocument(name, 'mm');
      d.layers = [...d.layers, { ...d.layers[0], name: 'GUIDE', visible: !hidden }];
      d.blocks.B = { name: 'B', basePoint: { x: 0, y: 0 }, entities: [line(d, 'v', 0, 0, 10, 0), line(d, 'g', 0, 0, 120, 0, 'GUIDE')] };
      return d;
    };
    const a = mk('A', true);
    const b = mk('B', false);
    b.entities = [ins(b, 'new', 'B', 0, 0)];
    const res = compareDrawings(a, b, 1e-6, { skipHiddenLayers: true });
    expect(res.comparedBlocks).toBe(b.blocks);
    const guide = res.shownBlocks!.B.entities.find((c) => c.id === 'g')!;
    expect(guide.visible).toBe(false);
    expect(res.shownBlocks!.B.entities).toHaveLength(2); // hidden, not removed: dynamic visibility indices stay valid
    expect(compareDrawings(a, b).shownBlocks).toBeUndefined();
  });

  it('copy never stacks an exact duplicate when the revision only differed in layer colour', () => {
    const target = createBlankDocument('t', 'mm');
    const source = createBlankDocument('s', 'mm');
    target.layers = [...target.layers, { ...target.layers[0], name: 'WALL', color: '#ff0000' }];
    source.layers = [...source.layers, { ...source.layers[0], name: 'WALL', color: '#00ff00' }];
    target.entities = [line(target, 'w', 0, 0, 100, 0, 'WALL')];
    const copy = line(source, 'w', 0, 0, 100, 0, 'WALL');
    source.entities = [copy];
    expect(compareDrawings(target, source).onlyInB).toHaveLength(1);
    const res = importCompareEntitiesSafe(target, source, [copy]);
    expect(res.imported).toBe(0);
    expect(res.skippedDuplicates).toBe(1);
  });

  it('spacing dimensions never moves a dimension on a locked layer', () => {
    const d = createBlankDocument('dims', 'mm');
    d.layers = [...d.layers, { ...d.layers[0], name: 'LOCKED', locked: true }];
    const dim = (id: string, layer: string) => ({ ...makeBaseProps(d), id, layer, type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 }, textPos: { x: 10, y: 8 } }) as CadEntity;
    d.entities = [dim('free', '0'), dim('fixed', 'LOCKED')];
    const res = applyPreflightFix(d, 'spaceDims');
    const fixed = res.doc.entities.find((e) => e.id === 'fixed') as Dim;
    const free = res.doc.entities.find((e) => e.id === 'free') as Dim;
    expect(fixed.textPos).toEqual({ x: 10, y: 8 });
    expect(free.textPos).not.toEqual({ x: 10, y: 8 });
    expect(res.changed).toBe(1);
  });

  it('an explicitly selected trace comment is exported even when its CAD layer was turned off', () => {
    const a = revA();
    // The file also holds the drawing's random id (doc-<8 letters and digits>), which now and then contains 777, so
    // the test looks for the mark's own line, never for three loose digits. The id is fixed to one with 777 in it.
    a.id = 'doc-a777b777';
    a.layers = [...a.layers, { ...a.layers[0], name: 'NOTES', visible: false }];
    const mark = { ...line(a, 'mk', -777, -777, -555, -555, 'NOTES') };
    a.traces = [{ id: 'tr', name: 'Review', author: 'x', createdAt: '', visible: true, entities: [mark] }];
    // SVG turns y around: the mark from (-777, -777) to (-555, -555) is drawn from (-777, 777) to (-555, 555).
    const markLine = /x1="-777" y1="777" x2="-555" y2="555"/;
    expect(exportShareableRedlineHtml(a, a.name, 'en')).not.toMatch(markLine);
    const html = exportShareableRedlineHtml(a, a.name, 'en', new Set([mark]));
    expect(html).toContain('doc-a777b777');
    expect(html).toMatch(markLine);
    a.traces = [{ ...a.traces[0], visible: false }];
    const hidden = exportShareableRedlineHtml(a, a.name);
    expect(hidden).not.toMatch(markLine);
    // Nor any other drawn form of the mark: no SVG value of -777, 777, -555 or 555.
    expect(hidden).not.toMatch(/="-?(777|555)"|[ ,M L](-?777|-?555)[ ,]/);
  });

  it('markups with no drawing id but another drawing name get the generic question', () => {
    const a = revA();
    const res = importRedlinesToTrace(a, JSON.stringify({ format: 'Desk2D-Redlines', version: 1, drawingName: 'Other plan', author: 'K', notes: [{ x: 0, y: 0, text: 'ok' }], strokes: [] }));
    expect(res.drawingMismatch).toBe(true);
    expect(res.sameIdOtherName).toBeUndefined();
    expect(res.sameNameOtherId).toBeUndefined();
  });
});

describe('Council round 8 regressions', () => {
  const ins = (d: CadDocument, id: string, blockName: string, x: number, y: number, layer = '0') =>
    ({ ...makeBaseProps(d), id, layer, type: 'insert', blockName, position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0 }) as CadEntity;

  it('a layer recoloured between revisions never stacks block copies or invents NAME_REV2', () => {
    for (const partLayer of ['0', 'FURN']) {
      const mk = (name: string, color: string) => {
        const d = createBlankDocument(name, 'mm');
        d.layers = [...d.layers, { ...d.layers[0], name: 'FURN', color }];
        d.blocks.STOL = { name: 'STOL', basePoint: { x: 0, y: 0 }, entities: [line(d, 's', 0, 0, 5, 0, partLayer)] };
        d.entities = [ins(d, 'c', 'STOL', 10, 10, 'FURN')];
        return d;
      };
      const target = mk('t', '#ffffff');
      const source = mk('s', '#00ff00');
      const res = compareDrawings(target, source);
      expect(res.onlyInB).toHaveLength(1);
      const copy = importCompareEntitiesSafe(target, source, res.onlyInB);
      expect(copy.imported).toBe(0);
      expect(copy.renamedBlocks ?? []).toEqual([]);
      expect(Object.keys(copy.doc.blocks)).toEqual(['STOL']);
    }
  });

  it('Pre-Export reports overlapping dimensions that are all on locked layers and says to unlock', () => {
    const d = createBlankDocument('dims', 'mm');
    d.layers = [...d.layers, { ...d.layers[0], name: 'DIMS', locked: true }];
    const dim = (id: string) => ({ ...makeBaseProps(d), id, layer: 'DIMS', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 }, textPos: { x: 10, y: 8 } }) as CadEntity;
    d.entities = [dim('a'), dim('b')];
    const cat = runPreExportCheck(d).find((c) => c.key === 'dimOverlap')!;
    expect(cat.count).toBe(1);
    expect(cat.explanation).toMatch(/locked layers.*unlock/i);
    expect(applyPreflightFix(d, 'spaceDims').changed).toBe(0);
  });

  it('the overlay hides ignored block parts on this drawing\'s side as well', () => {
    const mk = (name: string, hidden: boolean) => {
      const d = createBlankDocument(name, 'mm');
      d.layers = [...d.layers, { ...d.layers[0], name: 'GUIDE', visible: !hidden }];
      d.blocks.B = { name: 'B', basePoint: { x: 0, y: 0 }, entities: [line(d, 'v', 0, 0, 10, 0), line(d, 'g', 0, 0, 120, 0, 'GUIDE')] };
      return d;
    };
    const a = mk('A', false);
    a.entities = [ins(a, 'only', 'B', 0, 0)];
    const res = compareDrawings(a, mk('B', true), 1e-6, { skipHiddenLayers: true });
    expect(res.ignoredLayers).toEqual(['guide']);
    const shownA = hideBlockPartsOnLayers(a, new Set(res.ignoredLayers));
    expect(shownA.blocks.B.entities.find((c) => c.id === 'g')!.visible).toBe(false);
    expect(shownA.blocks.B.entities.find((c) => c.id === 'v')!.visible).not.toBe(false);
    expect(hideBlockPartsOnLayers(a, new Set())).toBe(a);
  });
});

describe('Council round 9 regressions', () => {
  const ins = (d: CadDocument, id: string, blockName: string, x: number, y: number, layer = '0') =>
    ({ ...makeBaseProps(d), id, layer, type: 'insert', blockName, position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0 }) as CadEntity;
  const hdim = (d: CadDocument, id: string, x: number, textPos: { x: number; y: number }) =>
    ({ ...makeBaseProps(d), id, type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x, y: 0 }, p2: { x: x + 40, y: 0 }, textPos }) as CadEntity;

  it('dimension overlap is checked where the text is drawn, not at the stored text point', () => {
    // Same drawn text (both centred on the same dimension line), different stored text points → overlap.
    const d = createBlankDocument('d', 'mm');
    d.entities = [hdim(d, 'a', 0, { x: 2, y: 10 }), hdim(d, 'b', 0, { x: 38, y: 10 })];
    expect(runPreExportCheck(d).find((c) => c.key === 'dimOverlap')!.count).toBe(1);
    // Far apart dimension lines whose stored text points coincide → no overlap, nothing moved.
    const e = createBlankDocument('e', 'mm');
    e.entities = [hdim(e, 'a', 0, { x: 100, y: 10 }), hdim(e, 'b', 200, { x: 100, y: 10 })];
    expect(runPreExportCheck(e).find((c) => c.key === 'dimOverlap')!.count).toBe(0);
    expect(applyPreflightFix(e, 'spaceDims').changed).toBe(0);
  });

  it('a changed value of an invisible attribute (item number) is a change', () => {
    const mk = (name: string, def: string) => {
      const d = createBlankDocument(name, 'mm');
      d.blocks.STOL = { name: 'STOL', basePoint: { x: 0, y: 0 }, entities: [line(d, 's', 0, 0, 5, 0)], attDefs: [{ tag: 'VARENR', prompt: 'Item', defaultValue: def, position: { x: 0, y: 0 }, height: 1, invisible: true }] };
      d.entities = [ins(d, 'c', 'STOL', 0, 0)];
      return d;
    };
    const res = compareDrawings(mk('A', 'A100'), mk('B', 'B200'));
    expect(res.unchanged).toHaveLength(0);
    expect(compareDrawings(mk('A', 'A100'), mk('B', 'A100')).unchanged).toHaveLength(1);
  });

  it('copying the same changed block again (second Compare) reuses NAME_REV2 and never stacks it', () => {
    const target = createBlankDocument('t', 'mm');
    const source = createBlankDocument('s', 'mm');
    target.blocks.CHAIR = { name: 'CHAIR', basePoint: { x: 0, y: 0 }, entities: [line(target, 'n', 0, 0, 10, 0)] };
    source.blocks.CHAIR = { name: 'CHAIR', basePoint: { x: 0, y: 0 }, entities: [line(source, 'n', 0, 0, 25, 0)] };
    const c1 = ins(source, 'c1', 'CHAIR', 50, 50);
    source.entities = [c1];
    const first = importCompareEntitiesSafe(target, source, [c1]);
    expect(first.renamedBlocks).toEqual([{ from: 'CHAIR', to: 'CHAIR_REV2' }]);
    const again = importCompareEntitiesSafe(first.doc, source, [c1]);
    expect(again.imported).toBe(0);
    expect(again.skippedDuplicates).toBe(1);
    expect(Object.keys(again.doc.blocks).sort()).toEqual(['CHAIR', 'CHAIR_REV2']);
    // Another place: copied, reusing CHAIR_REV2 (no CHAIR_REV3).
    const c2 = ins(source, 'c2', 'CHAIR', 300, 50);
    const elsewhere = importCompareEntitiesSafe(first.doc, source, [c2]);
    expect(elsewhere.imported).toBe(1);
    expect(Object.keys(elsewhere.doc.blocks).sort()).toEqual(['CHAIR', 'CHAIR_REV2']);
    expect((elsewhere.doc.entities.at(-1) as InsertEntity).blockName).toBe('CHAIR_REV2');
  });
});

describe('Post round 10 fixes', () => {
  const ins = (d: CadDocument, id: string, blockName: string, x: number, y: number, layer = '0') =>
    ({ ...makeBaseProps(d), id, layer, type: 'insert', blockName, position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0 }) as CadEntity;
  type Dim = Extract<CadEntity, { type: 'dimension' }>;

  it('keeps unresolved dimension overlaps selectable after exhausting automatic spacing', () => {
    const doc = createBlankDocument('Overlapping dimensions', 'mm');
    doc.entities = Array.from({ length: 34 }, (_, i): Dim => ({
      ...makeBaseProps(doc), id: `dim-${i}`, type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
      p1: { x: 0, y: 0 }, p2: { x: 1000, y: 0 }, textPos: { x: 500, y: 100 },
    }));
    const findings = (input: CadDocument) => getPreExportCheck(input).find((c) => c.key === 'dimOverlap')!;
    expect(getPreExportCheck(doc)).toBe(getPreExportCheck(doc));
    expect(findings(doc)).toMatchObject({ count: 33, fix: 'spaceDims' });
    const spaced = applyPreflightFix(doc, 'spaceDims');
    expect(spaced.changed).toBe(32);
    expect(findings(spaced.doc)).toMatchObject({ count: 1, entityIds: ['dim-33'] });
    expect(findings(spaced.doc).fix).toBeUndefined();
    expect(findings(spaced.doc).explanation).toContain('move the remaining labels with their grips');
  });

  it('describes imported height inside nested blocks as already flattened', () => {
    const doc = createBlankDocument('Height in nested part', 'mm');
    doc.blocks.SEAT = { name: 'SEAT', basePoint: { x: 0, y: 0 }, entities: [{ ...line(doc, 'seat', 0, 0, 10, 0), importedZ: 2 }] };
    doc.blocks.CHAIR = { name: 'CHAIR', basePoint: { x: 0, y: 0 }, entities: [ins(doc, 'nested', 'SEAT', 0, 0)] };
    doc.entities = [ins(doc, 'chair', 'CHAIR', 100, 100)];
    expect(runPreExportCheck(doc).find((c) => c.key === 'zDrift')).toMatchObject({
      count: 1, entityIds: ['chair'], fixLabel: 'Mark as checked', explanation: expect.stringContaining('flattened them on import'),
    });
  });

  it('copies displayed nested block parts, keeping ignored children hidden at their original indices', () => {
    const target = createBlankDocument('A', 'mm');
    const source = createBlankDocument('B', 'mm');
    target.layers.push({ ...target.layers[0], name: 'HELPER' });
    source.layers.push({ ...source.layers[0], name: 'HELPER', visible: false });
    source.blocks.SEAT = {
      name: 'SEAT', basePoint: { x: 0, y: 0 },
      entities: [line(source, 'seat', 0, 0, 10, 0), line(source, 'helper', 0, 0, 999, 0, 'HELPER'), line(source, 'leg', 0, 0, 0, 10)],
      dynamicParams: [{ id: 'state', name: 'Shape', kind: 'visibility', position: { x: 0, y: 0 }, states: { Full: [0, 1, 2], Legs: [2] } }],
    };
    source.blocks.CHAIR = { name: 'CHAIR', basePoint: { x: 0, y: 0 }, entities: [ins(source, 'nested', 'SEAT', 0, 0)] };
    source.entities = [ins(source, 'chair', 'CHAIR', 100, 100)];
    const result = compareDrawings(target, source, 1e-6, { skipHiddenLayers: true });
    const copied = importCompareEntitiesSafe(target, source, result.onlyInB, result.ignoredLayers);
    expect(copied.imported).toBe(1);
    expect(copied.doc.layers.find((l) => l.name === 'HELPER')?.visible).toBe(true);
    expect(copied.doc.blocks.SEAT.entities.map((part) => part.visible !== false)).toEqual([true, false, true]);
    expect(copied.doc.blocks.SEAT.dynamicParams).toEqual(source.blocks.SEAT.dynamicParams);
    const shown = resolveDynamicInsertEntities(copied.doc.entities[0] as InsertEntity, copied.doc);
    expect(shown.filter((part) => part.visible !== false)).toHaveLength(2);
    expect(importCompareEntitiesSafe(copied.doc, source, result.onlyInB, result.ignoredLayers).skippedDuplicates).toBe(1);
  });

  it.each(['HELPER', 'Helper'])('reuses the same block for the parts list when destination layer %s already hides its helper', (targetLayer) => {
    const target = createBlankDocument('A', 'mm');
    const source = createBlankDocument('B', 'mm');
    for (const [doc, visible] of [[target, false], [source, true]] as const) {
      const layer = visible ? 'HELPER' : targetLayer;
      doc.layers.push({ ...doc.layers[0], name: layer, visible });
      doc.blocks.SEAT = {
        name: 'SEAT', basePoint: { x: 0, y: 0 },
        entities: [line(doc, 'v', 0, 0, 10, 0), line(doc, 'h', 0, 0, 10, 10, layer)],
        attDefs: [{ tag: 'Item', prompt: 'Item', defaultValue: 'Seat', position: { x: 0, y: 0 }, height: 2, layer }],
      };
      doc.blocks.CHAIR = { name: 'CHAIR', basePoint: { x: 0, y: 0 }, entities: [ins(doc, 'nest', 'SEAT', 0, 0)] };
      doc.entities.push(ins(doc, 'original', 'CHAIR', 100, 100));
    }
    source.entities.push(ins(source, 'extra', 'CHAIR', 200, 200));
    const res = compareDrawings(target, source, 1e-6, { skipHiddenLayers: true });
    const copied = importCompareEntitiesSafe(target, source, res.onlyInB, res.ignoredLayers);
    expect(copied.imported).toBe(1);
    expect(copied.renamedBlocks).toEqual([]);
    expect(copied.doc.blocks).toBe(target.blocks);
    expect(copied.doc.layers).toBe(target.layers);
    expect(copied.doc.blocks.SEAT.entities[1].visible).not.toBe(false);
    // The SEAT inside each CHAIR is counted too (count-blokke-i-blokke-01); one shared CHAIR block, no renamed copy.
    expect(buildBom(copied.doc).rows.map((row) => [row.values.name, row.values.qty])).toEqual([['CHAIR', 2], ['SEAT', 2]]);
  });

  it.each([true, false])('hides copied nested attributes by effective layer when the layer already exists in target: %s', (targetHasLayer) => {
    const target = createBlankDocument('A', 'mm');
    const source = createBlankDocument('B', 'mm');
    if (targetHasLayer) target.layers.push({ ...target.layers[0], name: 'HELPER' });
    source.layers.push({ ...source.layers[0], name: 'HELPER', visible: false });
    const def = (tag: string, layer: string, x: number) => ({
      tag, layer, prompt: tag, defaultValue: tag, position: { x, y: 0 }, height: 2,
    });
    source.blocks.INNER = { name: 'INNER', basePoint: { x: 0, y: 0 },
      entities: [line(source, 'child', 0, 0, 10, 0)],
      attDefs: [def('FROM_DEF', 'HELPER', 0), def('FROM_OVERRIDE', '0', 10), def('SHOWN_OVERRIDE', 'HELPER', 20)],
    };
    const nested = {
      ...(ins(source, 'inside', 'INNER', 0, 0) as InsertEntity),
      attributes: { FROM_DEF: 'Part-A', FROM_OVERRIDE: 'Part-B', SHOWN_OVERRIDE: 'Part-C' },
      attributeOverrides: {
        FROM_OVERRIDE: { layer: 'HELPER', invisible: false, height: 4 },
        SHOWN_OVERRIDE: { layer: '0' },
      },
    };
    source.blocks.OUTER = { name: 'OUTER', basePoint: { x: 0, y: 0 }, entities: [nested] };
    source.entities = [ins(source, 'outer', 'OUTER', 100, 100)];
    const res = compareDrawings(target, source, 1e-6, { skipHiddenLayers: true });
    const copied = importCompareEntitiesSafe(target, source, res.onlyInB, res.ignoredLayers);
    const visibleText = resolveDynamicInsertEntities(copied.doc.entities[0] as InsertEntity, copied.doc)
      .filter((entity) => entity.type === 'text' && isEntityVisible(entity, copied.doc));
    expect(visibleText).toMatchObject([{ text: 'Part-C' }]);
    expect(copied.doc.layers.find((l) => l.name === 'HELPER')?.visible).toBe(targetHasLayer);
    expect(copied.doc.blocks.OUTER.entities[0]).toMatchObject({ attributes: nested.attributes });
    if (targetHasLayer) {
      expect(copied.doc.blocks.OUTER.entities[0]).toMatchObject({
        attributeOverrides: { FROM_DEF: { invisible: true }, FROM_OVERRIDE: { layer: 'HELPER', invisible: true, height: 4 } },
      });
    }
    expect(importCompareEntitiesSafe(copied.doc, source, res.onlyInB, res.ignoredLayers).skippedDuplicates).toBe(1);
  });

  it('does not turn a stacked insert into a new block when applying the copy visibility mask', () => {
    const a = createBlankDocument('A', 'mm');
    const b = createBlankDocument('B', 'mm');
    for (const [doc, visible] of [[a, true], [b, false]] as const) {
      doc.layers.push({ ...doc.layers[0], name: 'HELPER', visible });
      doc.blocks.CHAIR = { name: 'CHAIR', basePoint: { x: 0, y: 0 }, entities: [line(doc, 'v', 0, 0, 10, 0), line(doc, 'h', 0, 0, 10, 10, 'HELPER')] };
      doc.entities.push(ins(doc, 'original', 'CHAIR', 100, 100));
    }
    b.entities.push(ins(b, 'extra', 'CHAIR', 100, 100));
    const res = compareDrawings(a, b, 1e-6, { skipHiddenLayers: true });
    expect(res.onlyInB).toHaveLength(1);
    const copied = importCompareEntitiesSafe(a, b, res.onlyInB, res.ignoredLayers);
    expect(copied).toMatchObject({ imported: 0, skippedDuplicates: 1 });
    expect(copied.doc).toEqual(a);
  });

  it('pairs reordered identical inserts by unique DXF handle, even when a move lands at another old position', () => {
    const a = withBlocks(createBlankDocument('A', 'mm'));
    const b = withBlocks(createBlankDocument('B', 'mm'));
    a.entities = [{ ...chair(a, 'a', 0, 0), dxfHandle: 'A0' }, { ...chair(a, 'b', 100, 0), dxfHandle: 'B0' }];
    b.entities = [{ ...chair(b, 'b2', 101, 0), dxfHandle: 'b0' }, { ...chair(b, 'a2', 1, 0), dxfHandle: 'a0' }];
    const compare = () => compareDrawings(a, b, 1e-6, { detectMoves: true });
    const result = compare();
    expect(result.moved?.map(({ to, dx }) => [to.id, dx])).toEqual([['a2', 1], ['b2', 1]]);
    expect(compareResultToCsv(result).match(/moved by X 1 \/ Y 0/g)).toHaveLength(2);
    b.entities = [{ ...chair(b, 'b2', 200, 0), dxfHandle: 'B0' }, { ...chair(b, 'a2', 100, 0), dxfHandle: 'A0' }];
    expect(compare().needsDxfIdentityChoice).toBe(true);
    const withHandles = compareDrawings(a, b, 1e-6, { detectMoves: true, dxfIdentity: 'handles' });
    expect(withHandles.moved?.map(({ dx }) => dx)).toEqual([100, 100]);
    expect(withHandles.unchanged).toHaveLength(0);
    b.entities = [{ ...chair(b, 'b2', 101, 0), dxfHandle: 'A0' }, { ...chair(b, 'a2', 1, 0), dxfHandle: 'A0' }];
    expect(compare().moved?.map(({ to, dx }) => [to.id, dx])).toEqual([['a2', 1], ['b2', 1]]);
  });

  it('keeps positions unchanged when a DXF re-export merely permutes the handles', () => {
    const original = createBlankDocument('A', 'mm');
    const objects = [line(original, 'a', 0, 0, 10, 0), line(original, 'b', 100, 0, 110, 0)];
    original.entities = [...objects, line(original, 'other', 0, 50, 20, 50)];
    const reordered = { ...original, entities: [objects[1], objects[0], line(original, 'other', 0, 70, 20, 70)] };
    const [a, b] = [original, reordered].map((doc) => parseDxf(writeDxf(doc), doc.name));
    expect(a.entities[0].dxfHandle).toBe(b.entities[0].dxfHandle);
    const result = compareDrawings(a, b, 1e-6, { detectMoves: true });
    expect(result.unchanged).toHaveLength(2);
    expect(result.moved?.map(({ dx, dy }) => [dx, dy])).toEqual([[0, 20]]);
  });

  it('keeps a true addition copyable when DXF re-export renumbers matching handles', () => {
    const original = createBlankDocument('A', 'mm');
    original.entities = [0, 100, 200].map((x) => line(original, `at-${x}`, x, 0, x + 10, 0));
    const expanded = { ...original, entities: [line(original, 'new', 300, 0, 310, 0), ...original.entities] };
    const [a, b] = [original, expanded].map((doc) => parseDxf(writeDxf(doc), doc.name));
    expect(a.entities[0].dxfHandle).toBe(b.entities[0].dxfHandle);
    const compare = (first: CadDocument, second: CadDocument) => compareDrawings(first, second, 1e-6, { detectMoves: true });
    const addition = compare(a, b);
    expect(addition).toMatchObject({ moved: [], onlyInA: [], onlyInB: [{ p1: { x: 300, y: 0 } }] });
    expect(addition.unchanged).toHaveLength(3);
    expect(importCompareEntitiesSafe(a, b, addition.onlyInB).imported).toBe(1);
    const deletion = compare(b, a);
    expect(deletion).toMatchObject({ moved: [], onlyInB: [], onlyInA: [{ p1: { x: 300, y: 0 } }] });
    expect(deletion.unchanged).toHaveLength(3);
  });

  it.each([
    { old: [0, 100, 200, 300], next: [0, 200, 300, 400], unchanged: 3, moves: [], added: [400], removed: [100] },
    { old: [0, 200, 300], next: [0, 100, 200, 350], unchanged: 2, moves: [], added: [100, 350], removed: [300] },
    { old: [0, 100, 200], next: [300, 0, 100, 250], unchanged: 2, moves: [], added: [300, 250], removed: [200] },
    { old: [0, 100, 200, 300], next: [0, 200, 350], unchanged: 2, moves: [], added: [350], removed: [100, 300] },
  ])('does not let freshly allocated DXF handles hide additions or displace in-place matches: $old → $next', (entry) => {
    const make = (name: string, positions: number[]) => {
      const doc = createBlankDocument(name, 'mm');
      doc.entities = positions.map((x) => line(doc, `at-${x}`, x, 0, x + 10, 0));
      return parseDxf(writeDxf(doc), name);
    };
    const a = make('A', entry.old), b = make('B', entry.next);
    const result = compareDrawings(a, b, 1e-6, { detectMoves: true });
    const x = (entity: CadEntity) => entity.type === 'line' ? entity.p1.x : NaN;
    expect(result.unchanged).toHaveLength(entry.unchanged);
    expect(result.moved?.map(({ from, to }) => [x(from), x(to)])).toEqual(entry.moves);
    expect(result.onlyInB.map(x)).toEqual(entry.added);
    expect(result.onlyInA.map(x)).toEqual(entry.removed);
    const copied = importCompareEntitiesSafe(a, b, result.onlyInB);
    expect(copied.doc.entities.slice(a.entities.length).map(x)).toEqual(entry.added);
  });

  it.each([true, false])('tracks a moved handle when its old position is reused and keeps the separate add/delete: %s', (addition) => {
    const make = (name: string, objects: [string, number][]) => {
      const doc = createBlankDocument(name, 'mm');
      doc.entities = objects.map(([dxfHandle, x]) => ({ ...line(doc, dxfHandle, x, 0, x + 10, 0), dxfHandle }));
      return parseDxf(writeDxf(doc), name);
    };
    const a = make('A', [['20', 0], ['21', 100], ['22', 400]]);
    const b = make('B', addition ? [['20', 100], ['21', 200], ['22', 400], ['23', 0]] : [['20', 100], ['22', 400]]);
    expect(compareDrawings(a, b, 1e-6, { detectMoves: true }).needsDxfIdentityChoice).toBe(true);
    const result = compareDrawings(a, b, 1e-6, { detectMoves: true, dxfIdentity: 'handles' });
    const x = (entity: CadEntity) => entity.type === 'line' ? entity.p1.x : NaN;
    expect(result.moved?.map(({ from, to }) => [x(from), x(to)])).toEqual(addition ? [[0, 100], [100, 200]] : [[0, 100]]);
    expect(result.unchanged.map(x)).toEqual([400]);
    expect(result.onlyInA.map(x)).toEqual(addition ? [] : [100]);
    expect(result.onlyInB.map(x)).toEqual(addition ? [0] : []);
    const copied = importCompareEntitiesSafe(a, b, result.onlyInB);
    // Copy does not move the old line, so the exact copy at X=0 is skipped while the old line is still there.
    expect(copied).toMatchObject({ imported: 0, skippedDuplicates: addition ? 1 : 0 });
    if (addition) {
      const afterMoves = { ...a, entities: b.entities.filter((e) => x(e) !== 0) };
      expect(importCompareEntitiesSafe(afterMoves, b, result.onlyInB).doc.entities.slice(afterMoves.entities.length).map(x)).toEqual([0]);
    }
  });

  it.each(['hidden line', 'attributed blocks', 'title block'])(
    'keeps the real DXF additions when handles have gaps from %s',
    (content) => {
      const make = (name: string, positions: number[]) => {
        const doc = withBlocks(createBlankDocument(name, 'mm'));
        const entityAt = (x: number) => content === 'attributed blocks'
          ? chair(doc, `at-${x}`, x, 0)
          : line(doc, `at-${x}`, x, 0, x + 10, 0);
        const [first, ...rest] = positions;
        const extra: CadEntity[] = [];
        if (content === 'hidden line') {
          doc.layers.push({ ...doc.layers[0], name: 'HELPER', visible: false });
          extra.push(line(doc, 'guide', -1000, 0, -990, 0, 'HELPER'));
        }
        if (content === 'title block') extra.push(chair(doc, 'title', -1000, 0));
        doc.entities = [entityAt(first), ...extra, ...rest.map(entityAt)];
        return parseDxf(writeDxf(doc), name);
      };
      const x = (entity: CadEntity) => entity.type === 'insert' ? entity.position.x : entity.type === 'line' ? entity.p1.x : NaN;
      const scenarios = [
        { a: [0, 100, 200, 300], b: [0, 200, 300, 400], added: [400] },
        { a: [0, 200, 300], b: [0, 100, 200, 350], added: [100, 350] },
        { a: [-100, 0, 100, 200], b: [-100, 300, 0, 100, 200], added: [300] },
      ];
      for (const { a, b, added } of scenarios) {
        const old = make('A', a), next = make('B', b);
        for (const skipHiddenLayers of [true, false]) {
          const result = compareDrawings(old, next, 1e-6, { detectMoves: true, skipHiddenLayers });
          expect(result.moved).toEqual([]);
          expect(result.onlyInB.map(x)).toEqual(added);
          const copied = importCompareEntitiesSafe(old, next, result.onlyInB, result.ignoredLayers);
          expect(copied.doc.entities.slice(old.entities.length).map(x)).toEqual(added);
        }
      }
    },
  );

  it.each([false, true])('uses saved object IDs for genuine moves in the same F2D drawing: addition %s', (addition) => {
    const doc = createBlankDocument('Revision A', 'mm');
    const at = (dxfHandle: string, x: number) => ({ ...line(doc, `object-${dxfHandle}`, x, 0, x + 10, 0), dxfHandle });
    doc.entities = [at('20', 0), at('21', 100), at('22', 400)];
    const rev = { ...doc, name: 'Revision B', entities: [at('20', 100), at('21', addition ? 250 : 200), at('22', 400)] };
    if (addition) rev.entities.push(at('23', 0));
    const [a, b] = [doc, rev].map((drawing) => deserializeProject(serializeProject(drawing)));
    const result = compareDrawings(a, b, 1e-6, { detectMoves: true });
    const x = (entity: CadEntity) => entity.type === 'line' ? entity.p1.x : NaN;
    expect(result.moved?.map(({ from, to }) => [x(from), x(to)])).toEqual([[0, 100], [100, addition ? 250 : 200]]);
    expect(result.onlyInA).toEqual([]);
    expect(result.onlyInB.map(x)).toEqual(addition ? [0] : []);
    expect(importCompareEntitiesSafe(a, b, result.onlyInB)).toMatchObject({ imported: 0, skippedDuplicates: addition ? 1 : 0 });
    const other = { ...b, entities: [at('20', 100), at('22', 400), at('23', 900)] };
    const realDeleteAdd = compareDrawings(a, other, 1e-6, { detectMoves: true });
    expect(realDeleteAdd.moved?.map(({ from, to }) => [x(from), x(to)])).toEqual([[0, 100]]);
    expect(realDeleteAdd.onlyInA.map(x)).toEqual([100]);
    expect(realDeleteAdd.onlyInB.map(x)).toEqual([900]);
  });

  it.each(['A', 'B'])('still recognizes ordered DXF handles after a line is drawn in revision %s', (edited) => {
    const make = (name: string, positions: number[]) => {
      const doc = createBlankDocument(name, 'mm');
      doc.entities = positions.map((x) => line(doc, `at-${x}`, x, 0, x + 10, 0));
      const imported = parseDxf(writeDxf(doc), name);
      if (name === edited) imported.entities.push(line(imported, 'drawn', 5000, 0, 5010, 0));
      return imported;
    };
    const x = (entity: CadEntity) => entity.type === 'line' ? entity.p1.x : NaN;
    for (const positions of [[0, 100, 200, 300], [300, 0, 100, 200], [0, 200, 400]]) {
      const a = make('A', [0, 100, 200]), b = make('B', positions);
      const result = compareDrawings(a, b, 1e-6, { detectMoves: true });
      expect(result.moved).toEqual([]);
      const additions = [positions.includes(300) ? 300 : 400, ...(edited === 'B' ? [5000] : [])];
      expect(result.onlyInB.map(x)).toEqual(additions);
      expect(importCompareEntitiesSafe(a, b, result.onlyInB).doc.entities.slice(a.entities.length).map(x)).toEqual(additions);
    }
  });

  it.each([false, true])('does not make the handles on an ignored guide appear exclusive: addition %s', (addition) => {
    const make = (name: string, guide: boolean, add: boolean) => {
      const doc = createBlankDocument(name, 'mm');
      doc.layers.push({ ...doc.layers[0], name: 'REFERENCE', visible: false });
      doc.entities = [line(doc, 'zero', 0, 0, 10, 0)];
      if (guide) doc.entities.push(line(doc, 'guide', -1000, 0, -990, 0, 'REFERENCE'));
      doc.entities.push(line(doc, 'one', 100, 0, 110, 0), line(doc, 'two', 200, 0, 210, 0));
      if (add) doc.entities.push(line(doc, 'three', 300, 0, 310, 0));
      return parseDxf(writeDxf(doc), name);
    };
    const a = make('A', true, false), b = make('B', false, addition);
    const result = compareDrawings(a, b, 1e-6, { skipHiddenLayers: true, detectMoves: true });
    expect(result.unchanged).toHaveLength(3);
    expect(result.moved).toEqual([]);
    expect(result.onlyInA).toEqual([]);
    expect(result.onlyInB).toHaveLength(addition ? 1 : 0);
    const copied = importCompareEntitiesSafe(a, b, result.onlyInB);
    expect(copied.imported).toBe(addition ? 1 : 0);
    if (addition) expect(copied.doc.entities.at(-1)).toMatchObject({ p1: { x: 300, y: 0 } });
  });

  it.each([false, true])('does not turn a DXF attribute-block addition into moves of unchanged lines: deletion %s', (deletion) => {
    const make = (name: string, withBlock: boolean, end: number) => {
      const doc = withBlocks(createBlankDocument(name, 'mm'));
      doc.entities = [line(doc, 'zero', 0, 0, 10, 0)];
      if (withBlock) doc.entities.push(chair(doc, 'insert', 900, 0));
      for (let x = 100; x <= end; x += 100) doc.entities.push(line(doc, `at-${x}`, x, 0, x + 10, 0));
      return parseDxf(writeDxf(doc), name);
    };
    const a = make('A', false, 500), b = make('B', true, deletion ? 400 : 500);
    const result = compareDrawings(a, b, 1e-6, { detectMoves: true });
    expect(result.unchanged).toHaveLength(deletion ? 5 : 6);
    expect(result.moved).toEqual([]);
    expect(result.onlyInB).toMatchObject([{ type: 'insert', position: { x: 900 } }]);
    expect(result.onlyInA).toMatchObject(deletion ? [{ type: 'line', p1: { x: 500 } }] : []);
  });

  it('flags conflicting DXF evidence and honours an explicit identity choice', () => {
    const make = (name: string, positions: number[]) => {
      const doc = withBlocks(createBlankDocument(name, 'mm'));
      doc.entities = positions.map((x) => chair(doc, `at-${x}`, x, 0));
      return parseDxf(writeDxf(doc), name);
    };
    const a = make('A', [0, 100, 200]), b = make('B', [0, 200, 350]);
    expect(compareDrawings(a, b, 1e-6, { detectMoves: true }).needsDxfIdentityChoice).toBe(true);
    const handles = compareDrawings(a, b, 1e-6, { detectMoves: true, dxfIdentity: 'handles' });
    expect(handles.moved?.map(({ dx }) => dx)).toEqual([100, 150]);
    expect(handles.onlyInB).toEqual([]);
    expect(handles.needsDxfIdentityChoice).toBeUndefined();
    const old = make('A', [-1000, 100, 200]), next = make('B', [-1000, 0, 100, 200]);
    // The added insert reuses a paper-space viewport handle from the original DXF.
    expect(old.dxfAuxiliaryHandles).toContain(next.entities.at(-1)?.dxfHandle);
    expect(compareDrawings(old, next, 1e-6, { detectMoves: true }).needsDxfIdentityChoice).toBeUndefined();
    const byPosition = compareDrawings(old, next, 1e-6, { detectMoves: true, dxfIdentity: 'positions' });
    expect(byPosition.moved).toEqual([]);
    expect(byPosition.onlyInB).toMatchObject([{ type: 'insert', position: { x: 0 } }]);
    expect(importCompareEntitiesSafe(old, next, byPosition.onlyInB).doc.entities.at(-1)).toMatchObject({ type: 'insert', position: { x: 0 } });
  });

  it.each([
    { old: [0, 100, 200], next: [0, 200, 350], oldCircle: undefined, nextCircle: 'EE', removed: 100, added: 350 },
    { old: [-1000, 100, 200], next: [-1000, 0, 100, 200], oldCircle: '8C', nextCircle: '90', removed: undefined, added: 0 },
    { old: [100, 200, 300], next: [200, 300, 900], oldCircle: undefined, nextCircle: undefined, removed: 100, added: 900 },
  ])('offers the DXF match for attributed inserts independently of circles: $old → $next', (entry) => {
    const make = (name: string, positions: number[], circleHandle?: string) => {
      const doc = withBlocks(createBlankDocument(name, 'mm'));
      doc.entities = positions.map((x, index) => ({ ...chair(doc, `at-${x}`, x, 0), dxfHandle: (0x80 + index * 4).toString(16) }));
      if (circleHandle) doc.entities.push({ ...makeBaseProps(doc), type: 'circle', center: { x: 6000, y: 0 }, radius: 25, dxfHandle: circleHandle });
      return parseDxf(writeDxf(doc), name);
    };
    const a = make('A', entry.old, entry.oldCircle), b = make('B', entry.next, entry.nextCircle);
    const positions = (entities: CadEntity[]) => entities.filter((e) => e.type === 'insert').map((e) => e.position.x);
    const opts = { detectMoves: true } as const;
    for (const [left, right, removed, added] of [[a, b, entry.removed, entry.added], [b, a, entry.added, entry.removed]] as const) {
      const undecided = compareDrawings(left, right, 1e-6, opts);
      expect(undecided.needsDxfIdentityChoice).toBe(true);
      const byPosition = compareDrawings(left, right, 1e-6, { ...opts, dxfIdentity: 'positions' });
      expect(positions(byPosition.onlyInA)).toEqual(removed === undefined ? [] : [removed]);
      expect(positions(byPosition.onlyInB)).toEqual(added === undefined ? [] : [added]);
      const copied = importCompareEntitiesSafe(left, right, byPosition.onlyInB).doc.entities.slice(left.entities.length);
      expect(positions(copied)).toEqual(positions(byPosition.onlyInB));
    }
    if (entry.next.includes(350)) {
      const byHandle = compareDrawings(a, b, 1e-6, { ...opts, dxfIdentity: 'handles' });
      expect(byHandle.moved?.map(({ dx }) => dx)).toEqual([100, 150]);
      expect(byHandle.onlyInB.map((entity) => entity.type)).toEqual(['circle']);
      expect(compareResultToCsv(byHandle)).toContain('moved by X 150 / Y 0');
    }
  });

  it.each([false, true])('offers matching for a moved line that gained a DXF handle: out-of-order %s', (outOfOrder) => {
    const base = createBlankDocument('Imported', 'mm');
    base.entities = [0, 100, 200].map((x, i) => ({
      ...line(base, `at-${x}`, x, 0, x + 10, 0),
      ...(outOfOrder ? { dxfHandle: (0x20 + i).toString(16) } : {}),
    }));
    const open = parseDxf(writeDxf(base), base.name);
    open.entities.push(line(open, 'live', 5000, 0, 5010, 0));
    const saved = parseDxf(writeDxf(open), 'Saved');
    if (outOfOrder) expect(parseInt(saved.entities[3].dxfHandle!, 16)).toBeLessThan(0x20);
    open.entities[3] = line(open, 'live', 5000, 50, 5010, 50);
    for (const [a, b, dy] of [[open, saved, -50], [saved, open, 50]] as const) {
      const initial = compareDrawings(a, b, 1e-6, { detectMoves: true });
      expect(initial.possibleDxfSaveMove).toMatchObject({ from: { y: dy < 0 ? 50 : 0 }, to: { y: dy < 0 ? 0 : 50 } });
      const byPosition = compareDrawings(a, b, 1e-6, { detectMoves: true, dxfIdentity: 'positions' });
      expect(byPosition.moved).toEqual([]);
      expect(byPosition.onlyInB).toHaveLength(1);
      const sameObject = compareDrawings(a, b, 1e-6, { detectMoves: true, matchDxfSaveMove: true });
      expect(sameObject.moved?.map((move) => move.dy)).toEqual([dy]);
      expect(sameObject.onlyInB).toEqual([]);
      const keepSeparate = compareDrawings(a, b, 1e-6, { detectMoves: true, matchDxfSaveMove: false });
      expect(keepSeparate.possibleDxfSaveMove).toEqual(initial.possibleDxfSaveMove);
      expect(keepSeparate.moved).toEqual([]);
      expect(importCompareEntitiesSafe(a, b, keepSeparate.onlyInB).imported).toBe(1);
    }
  });

  it.each([1, 3])('keeps %i independent new objects separate when only one revision has handles', (count) => {
    const imported = withBlocks(createBlankDocument('Imported', 'mm'));
    imported.entities = [0, 100, 200].map((x) => chair(imported, `at-${x}`, x, 0));
    const open = parseDxf(writeDxf(imported), imported.name);
    const other = parseDxf(writeDxf({
      ...imported,
      entities: [...imported.entities, ...Array.from({ length: count }, (_, i) => chair(imported, `colleague-${i}`, 900 + 100 * i, 0))],
    }), 'Colleague');
    open.entities.push(...Array.from({ length: count }, (_, i) => chair(open, `local-${i}`, 500 + 100 * i, 500)));
    for (const [a, b] of [[open, other], [other, open]] as const) {
      const result = compareDrawings(a, b, 1e-6, { detectMoves: true, dxfIdentity: 'positions' });
      expect(result.moved).toEqual([]);
      expect(result.onlyInA).toHaveLength(count);
      expect(result.onlyInB).toHaveLength(count);
      expect(importCompareEntitiesSafe(a, b, result.onlyInB).imported).toBe(count);
      expect(compareResultToCsv(result)).not.toMatch(/^MOVED,/m);
    }
  });

  it.each([1, 2])('keeps an independent same-block addition with X scale %i outside the disputed chain', (scaleX) => {
    const base = withBlocks(createBlankDocument('Older', 'mm'));
    const at = (x: number) => chair(base, `at-${x}`, x, 0);
    base.entities = [at(0), at(100), at(200)];
    const a = parseDxf(writeDxf(base), base.name);
    const b = parseDxf(writeDxf({ ...base, entities: [at(0), at(200), at(350), { ...at(5000), scaleX }] }), 'Newer');
    for (const [left, right, add, remove] of [[a, b, [350, 5000], [100]], [b, a, [100], [350, 5000]]] as const) {
      expect(compareDrawings(left, right, 1e-6, { detectMoves: true }).needsDxfIdentityChoice).toBe(true);
      const byPosition = compareDrawings(left, right, 1e-6, { detectMoves: true, dxfIdentity: 'positions' });
      const positions = (entities: CadEntity[]) => entities.filter((e) => e.type === 'insert').map((e) => e.position.x);
      expect(positions(byPosition.onlyInB)).toEqual(add);
      expect(positions(byPosition.onlyInA)).toEqual(remove);
      const copied = importCompareEntitiesSafe(left, right, byPosition.onlyInB).doc.entities.slice(left.entities.length);
      expect(positions(copied)).toEqual(add);
      const byHandle = compareDrawings(left, right, 1e-6, { detectMoves: true, dxfIdentity: 'handles' });
      expect(byHandle.moved?.map((move) => Math.abs(move.dx))).toEqual([100, 150]);
      expect(compareResultToCsv(byHandle)).not.toContain('moved by X 250');
    }
  });

  it('keeps the handle choice when an unchanged line gains a DXF handle during Save As', () => {
    const base = createBlankDocument('Imported', 'mm');
    base.entities = [0, 100, 200].map((x) => line(base, `at-${x}`, x, 0, x + 10, 0));
    const open = parseDxf(writeDxf(base), base.name);
    open.entities.push(line(open, 'live', 5000, 0, 5010, 0));
    const saved = parseDxf(writeDxf(open), 'Saved');
    for (const [index, x] of [[1, 200], [2, 350]]) {
      const previous = open.entities[index];
      open.entities[index] = { ...line(open, previous.id, x, 0, x + 10, 0), dxfHandle: previous.dxfHandle };
    }
    for (const [a, b] of [[open, saved], [saved, open]] as const) {
      const undecided = compareDrawings(a, b, 1e-6, { detectMoves: true });
      expect(undecided.needsDxfIdentityChoice).toBe(true);
      expect(undecided.possibleDxfSaveMove).toBeUndefined();
      const handles = compareDrawings(a, b, 1e-6, { detectMoves: true, dxfIdentity: 'handles' });
      expect(handles.moved?.map((m) => Math.abs(m.dx))).toEqual([100, 150]);
      expect(handles.unchanged).toHaveLength(2);
      expect(compareResultToCsv(handles)).not.toContain('moved by X 250');
    }
  });

  it.each(['block', 'layer'])('recognizes a replacement handle that belonged to a different %s', (kind) => {
    const make = (name: string, positions: number[], markerHandle: string) => {
      const doc = withBlocks(createBlankDocument(name, 'mm'));
      doc.layers.push({ ...doc.layers[0], name: 'AXES' });
      const at = (x: number) => kind === 'block' ? chair(doc, `chair-${x}`, x, 0) : line(doc, `line-${x}`, x, 0, x + 10, 0);
      const marker = kind === 'block' ? plant(doc, 'marker', 6000, 0) : line(doc, 'axis', 6000, 0, 6010, 0, 'AXES');
      doc.entities = [
        ...positions.map((x, i) => ({ ...at(x), dxfHandle: (0x80 + i * 4).toString(16) })),
        { ...marker, dxfHandle: markerHandle },
      ];
      return parseDxf(writeDxf(doc), name);
    };
    const a = make('A', [-1000, 100, 200], '8C'), b = make('B', [-1000, 0, 100, 200], '90');
    for (const [left, right] of [[a, b], [b, a]] as const) {
      expect(compareDrawings(left, right, 1e-6, { detectMoves: true }).needsDxfIdentityChoice).toBe(true);
      const handles = compareDrawings(left, right, 1e-6, { detectMoves: true, dxfIdentity: 'handles' });
      expect(handles.moved?.map((m) => Math.abs(m.dx))).toEqual([100, 100]);
    }
  });

  it('offers the preserved handles for different move distances across reused positions', () => {
    const make = (name: string, positions: [string, number][]) => {
      const doc = createBlankDocument(name, 'mm');
      doc.entities = positions.map(([dxfHandle, x]) => ({ ...line(doc, dxfHandle, x, 0, x + 10, 0), dxfHandle }));
      return parseDxf(writeDxf(doc), name);
    };
    const a = make('A', [['20', 0], ['21', 100], ['22', 400]]);
    const b = make('B', [['20', 100], ['21', 250], ['22', 400], ['23', 0]]);
    for (const [left, right] of [[a, b], [b, a]] as const) {
      expect(compareDrawings(left, right, 1e-6, { detectMoves: true }).needsDxfIdentityChoice).toBe(true);
      const handles = compareDrawings(left, right, 1e-6, { detectMoves: true, dxfIdentity: 'handles' });
      expect(handles.moved?.map((m) => Math.abs(m.dx))).toEqual([100, 150]);
    }
  });

  it('preserves in-place lines when an inserted attribute block reuses DXF handles', () => {
    const make = (name: string, positions: number[]) => {
      const doc = withBlocks(createBlankDocument(name, 'mm'));
      doc.blocks.STOL.attDefs = doc.blocks.STOL.attDefs?.slice(0, 1);
      doc.entities = positions.map((x) => x === 900 ? chair(doc, 'title', x, 0) : line(doc, `at-${x}`, x, 0, x + 10, 0));
      return parseDxf(writeDxf(doc), name);
    };
    const a = make('A', [0, 100, 200, 300, 400]), b = make('B', [0, 900, 200]);
    for (const [left, right] of [[a, b], [b, a]] as const) {
      const result = compareDrawings(left, right, 1e-6, { detectMoves: true });
      expect(result.needsDxfIdentityChoice).toBeUndefined();
      expect(result.unchanged).toHaveLength(2);
      expect(result.moved).toEqual([]);
    }
    const result = compareDrawings(a, b, 1e-6, { detectMoves: true });
    expect(result.onlyInA).toMatchObject([100, 300, 400].map((x) => ({ p1: { x } })));
    expect(result.onlyInB).toMatchObject([{ type: 'insert', position: { x: 900 } }]);
  });

  it('does not use handles occupied by ATTRIB or SEQEND as free ends of a DXF chain', () => {
    const make = (name: string, positions: number[]) => {
      const doc = withBlocks(createBlankDocument(name, 'mm'));
      doc.entities = positions.map((x) => x === 900 ? chair(doc, 'title', x, 0) : line(doc, `at-${x}`, x, 0, x + 10, 0));
      return parseDxf(writeDxf(doc), name);
    };
    const a = make('A', [0, 100, 200, 300, 400, 500, 700]), b = make('B', [0, 900, 300, 500]);
    const insertHandle = Number.parseInt(b.entities.find((e) => e.type === 'insert')!.dxfHandle!, 16);
    const occupiedByAttributes = [1, 2, 3].map((offset) => (insertHandle + offset).toString(16).toUpperCase());
    expect(b.dxfAuxiliaryHandles).toEqual(expect.arrayContaining(occupiedByAttributes));
    for (const [left, right] of [[a, b], [b, a]] as const) {
      const result = compareDrawings(left, right, 1e-6, { detectMoves: true });
      expect(result.needsDxfIdentityChoice).toBeUndefined();
      expect(result.unchanged).toHaveLength(3);
      expect(result.moved).toEqual([]);
    }
  });

  it.each(['new drawing', 'independent F2D'])('preserves independent local additions in a %s', (kind) => {
    const make = (name: string) => {
      const doc = createBlankDocument(name, 'mm');
      doc.entities = [0, 100, 200].map((x) => line(doc, `at-${x}`, x, 0, x + 10, 0));
      return doc;
    };
    const left = kind === 'new drawing' ? createBlankDocument('Left', 'mm') : parseDxf(writeDxf(make('Left')), 'Left');
    let right = kind === 'new drawing' ? createBlankDocument('Right', 'mm') : parseDxf(writeDxf(make('Right')), 'Right');
    left.entities.push(...[500, 600, 700].map((x) => line(left, `at-${x}`, x, 0, x + 10, 0)));
    right.entities.push(...[900, 1000, 1100].map((x) => line(right, `at-${x}`, x, 0, x + 10, 0)));
    right = kind === 'new drawing' ? parseDxf(writeDxf(right), right.name) : deserializeProject(serializeProject(right));
    for (const [a, b] of [[left, right], [right, left]] as const) {
      const result = compareDrawings(a, b, 1e-6, { detectMoves: true });
      expect(result.moved).toEqual([]);
      expect(result.onlyInB).toHaveLength(3);
      expect(importCompareEntitiesSafe(a, b, result.onlyInB).imported).toBe(3);
      expect(compareResultToCsv(result)).not.toMatch(/^MOVED,/m);
    }
  });

  it('finds the one DXF Save As pair when a new drawing also gains an unrelated circle', () => {
    const live = createBlankDocument('Live', 'mm');
    live.entities = [line(live, 'local', 5000, 0, 5010, 0)];
    const saved = parseDxf(writeDxf(live), 'Saved');
    live.entities = [
      line(live, 'local', 5000, 50, 5010, 50),
      { ...makeBaseProps(live), type: 'circle', center: { x: 8000, y: 0 }, radius: 5 },
    ];
    for (const [a, b, dx] of [[live, saved, -50], [saved, live, 50]] as const) {
      const initial = compareDrawings(a, b, 1e-6, { detectMoves: true });
      expect(initial.possibleDxfSaveMove).toBeDefined();
      expect(initial.moved).toEqual([]);
      const chosen = compareDrawings(a, b, 1e-6, { detectMoves: true, matchDxfSaveMove: true });
      expect(chosen.moved?.map((move) => move.dy)).toEqual([dx]);
      expect([...chosen.onlyInA, ...chosen.onlyInB].map((e) => e.type)).toEqual(['circle']);
    }
  });

  it('compares a placed block to its DXF attributes by their effective values and geometry', () => {
    const live = withBlocks(createBlankDocument('Live', 'mm'));
    live.entities = [chair(live, 'local', 5000, 0)];
    const saved = parseDxf(writeDxf(live), 'Saved');
    for (const [a, b] of [[live, saved], [saved, live]] as const) {
      const result = compareDrawings(a, b, 1e-6, { detectMoves: true });
      expect(result.unchanged).toHaveLength(1);
      expect(result.onlyInB).toEqual([]);
      expect(importCompareEntitiesSafe(a, b, b.entities).skippedDuplicates).toBe(1);
    }
    live.entities[0] = chair(live, 'local', 5000, 50);
    const moved = compareDrawings(live, saved, 1e-6, { detectMoves: true, matchDxfSaveMove: true });
    expect(moved.moved?.map((move) => move.dy)).toEqual([-50]);
    expect(moved.onlyInB).toEqual([]);
  });

  it.each(['legacy polyline', 'paper space'])('does not treat a %s handle as an unused model handle', (kind) => {
    const dxf = (items: (number | 'POLYLINE')[]) => {
      let handle = 0x40;
      const records: (string | number)[] = [0, 'SECTION', 2, 'ENTITIES'];
      const address = () => (handle++).toString(16);
      for (const item of items) {
        if (item === 'POLYLINE' && kind === 'legacy polyline') {
          records.push(0, 'POLYLINE', 5, address(), 8, '0', 66, 1);
          for (const x of [900, 950]) records.push(0, 'VERTEX', 5, address(), 8, '0', 10, x, 20, 0);
          records.push(0, 'SEQEND', 5, address(), 8, '0');
        } else if (item === 'POLYLINE') {
          for (let i = 0; i < 4; i++) records.push(0, 'LINE', 5, address(), 67, 1, 8, '0', 10, 900 + i, 20, 0, 11, 910 + i, 21, 0);
        } else {
          records.push(0, 'LINE', 5, address(), 8, '0', 10, item, 20, 0, 11, item + 10, 21, 0);
        }
      }
      return records.concat(0, 'ENDSEC', 0, 'EOF').join('\r\n') + '\r\n';
    };
    const a = parseDxf(dxf([0, 100, 200, 300, 400, 500, 700]), 'A');
    const b = parseDxf(dxf([0, 'POLYLINE', 300, 500]), 'B');
    expect(b.dxfAuxiliaryHandles).toContain('43');
    const removed = compareDrawings(b, a, 1e-6, { detectMoves: true });
    expect(removed.needsDxfIdentityChoice).toBeUndefined();
    expect(removed.moved).toEqual([]);
    expect(removed.unchanged).toHaveLength(3);
    expect(importCompareEntitiesSafe(b, a, removed.onlyInB).imported).toBe(4);
  });

  it.each(['near addition', 'lower handle'])('keeps the identity choice for a chain beside a %s', (other) => {
    const make = (name: string) => createBlankDocument(name, 'mm');
    const a = make('Older'), b = make('Newer');
    const lines = (doc: CadDocument, positions: [string, number][]) => positions.map(([dxfHandle, x]) => ({
      ...line(doc, dxfHandle, x, 0, x + 10, 0), dxfHandle,
    }));
    a.entities = lines(a, [['80', 0], ['84', 100], ['88', 200]]);
    b.entities = lines(b, [['80', 0], ['84', 200], ['88', 350], [other === 'near addition' ? '8C' : '1D', other === 'near addition' ? 110 : 5000]]);
    if (other === 'lower handle') a.entities.push(line(a, 'saved-version', 5000, 0, 5010, 0));
    for (const [left, right] of [[a, b], [b, a]] as const) {
      expect(compareDrawings(left, right, 1e-6, { detectMoves: true }).needsDxfIdentityChoice).toBe(true);
      expect(compareDrawings(left, right, 1e-6, { detectMoves: true, dxfIdentity: 'handles' }).moved).toHaveLength(2);
      const positions = compareDrawings(left, right, 1e-6, { detectMoves: true, dxfIdentity: 'positions' });
      expect(positions.moved).toEqual([]);
      expect(positions.onlyInB).toHaveLength(other === 'near addition' && left === a ? 2 : 1);
    }
  });

  it('offers the same DXF choice from both ends of a chain that changes direction', () => {
    const make = (name: string, objects: [string, number, number][]) => {
      const doc = createBlankDocument(name, 'mm');
      doc.entities = objects.map(([dxfHandle, x, y]) => ({ ...line(doc, dxfHandle, x, y, x + 10, y), dxfHandle }));
      return parseDxf(writeDxf(doc), name);
    };
    const a = make('A', [['20', 0, 0], ['21', 100, 0], ['22', 50, 100], ['23', 400, 400]]);
    const b = make('B', [['20', 100, 0], ['21', 50, 100], ['22', 100, 200], ['23', 400, 400], ['24', 0, 0]]);
    for (const [left, right] of [[a, b], [b, a]] as const) {
      expect(compareDrawings(left, right, 1e-6, { detectMoves: true }).needsDxfIdentityChoice).toBe(true);
      const handles = compareDrawings(left, right, 1e-6, { detectMoves: true, dxfIdentity: 'handles' });
      expect(handles.moved).toHaveLength(3);
    }
  });

  it.each(['hidden guide', 'resized circle'])('detects a handle reused from a %s', (kind) => {
    const make = (name: string, positions: number[], occupiedHandle: string, radius: number) => {
      const doc = createBlankDocument(name, 'mm');
      doc.layers.push({ ...doc.layers[0], name: 'HELPER', visible: false });
      doc.entities = positions.map((x, i) => ({ ...line(doc, `at-${x}`, x, 0, x + 10, 0), dxfHandle: (0x80 + i * 4).toString(16) }));
      const occupant: CadEntity = kind === 'hidden guide'
        ? line(doc, 'guide', 6000, 0, 6010, 0, 'HELPER')
        : { ...makeBaseProps(doc), type: 'circle', center: { x: 6000, y: 0 }, radius };
      doc.entities.push({ ...occupant, dxfHandle: occupiedHandle });
      return parseDxf(writeDxf(doc), name);
    };
    const a = make('A', [-1000, 100, 200], '8C', 5), b = make('B', [-1000, 0, 100, 200], '90', 8);
    for (const [left, right] of [[a, b], [b, a]] as const) {
      const result = compareDrawings(left, right, 1e-6, { detectMoves: true, skipHiddenLayers: true });
      expect(result.needsDxfIdentityChoice).toBe(true);
      const chosen = compareDrawings(left, right, 1e-6, { detectMoves: true, skipHiddenLayers: true, dxfIdentity: 'handles' });
      expect(chosen.moved?.map((m) => Math.abs(m.dx))).toEqual([100, 100]);
    }
  });

  it.each(['omitted', 'partial'])('compares %s attribute values to their DXF defaults without stacking a copy', (kind) => {
    const live = withBlocks(createBlankDocument('Live', 'mm'));
    const defs = live.blocks.STOL.attDefs!;
    defs[0].defaultValue = 'ST-100';
    defs[1].defaultValue = 'Conference chair';
    const insert = chair(live, 'placed', 5000, 0);
    insert.attributes = kind === 'partial' ? { VARENR: 'ST-100' } : undefined;
    live.entities = [insert];
    const saved = parseDxf(writeDxf(live), 'Saved');
    for (const [a, b] of [[live, saved], [saved, live]] as const) {
      const result = compareDrawings(a, b, 1e-6, { detectMoves: true });
      expect(result.unchanged).toHaveLength(1);
      expect(result.onlyInB).toEqual([]);
      expect(importCompareEntitiesSafe(a, b, b.entities).skippedDuplicates).toBe(1);
    }
    live.entities[0] = { ...insert, position: { x: 5000, y: 50 } };
    const choice = compareDrawings(live, saved, 1e-6, { detectMoves: true });
    expect(choice.possibleDxfSaveMove).toBeDefined();
    expect(compareDrawings(live, saved, 1e-6, { detectMoves: true, matchDxfSaveMove: true }).moved?.map((m) => m.dy)).toEqual([-50]);
    live.entities[0] = { ...insert, attributes: { VARENR: '' } };
    expect(compareDrawings(live, saved).onlyInB).toHaveLength(1);
    live.entities[0] = { ...insert, attributes: { EXTRA: 'Room 12' } };
    expect(compareDrawings(live, saved).onlyInB).toHaveLength(1);
  });

  it.each([0, 1])('keeps handles from paper layout index %i out of model replacement matches', (layoutIndex) => {
    const make = (name: string, objects: [string, number][]) => {
      const doc = withBlocks(createBlankDocument(name, 'mm'));
      doc.entities = objects.map(([dxfHandle, x]) => ({ ...line(doc, dxfHandle, x, 0, x + 10, 0), dxfHandle }));
      if (layoutIndex === 1) doc.layouts.push({ ...doc.layouts[0], id: 'layout-test-2', name: 'Layout 2' });
      doc.layouts[layoutIndex].paperEntities = [line(doc, 'paper', 5, 5, 15, 5)];
      return parseDxf(writeDxf(doc), name);
    };
    const a = make('A', [['A0', -1000], ['A4', 100], ['A8', 200]]);
    const paperHandle = a.layouts[layoutIndex].paperEntities![0].dxfHandle!;
    expect(a.dxfAuxiliaryHandles).toContain(paperHandle);
    const definitionHandle = a.blocks.STOL.entities[0].dxfHandle;
    expect(definitionHandle).toBeDefined();
    expect(a.dxfAuxiliaryHandles).not.toContain(definitionHandle);
    const b = make('B', [['A0', -1000], ['A4', 0], ['A8', 100], [paperHandle, 200]]);
    for (const [left, right] of [[a, b], [b, a]] as const) {
      const result = compareDrawings(left, right, 1e-6, { detectMoves: true });
      expect(result.needsDxfIdentityChoice).toBeUndefined();
      expect(result.moved).toEqual([]);
      expect(result.unchanged).toHaveLength(3);
    }
    const result = compareDrawings(a, b, 1e-6, { detectMoves: true });
    const copied = importCompareEntitiesSafe(a, b, result.onlyInB);
    expect(copied.doc.entities.at(-1)).toMatchObject({ p1: { x: 0 } });
  });

  it('reserves the handles of REGION_EDGE companions suppressed on DXF import', () => {
    const a = createBlankDocument('A', 'mm'), b = createBlankDocument('B', 'mm');
    a.entities = [0, 100, 200, 300, 400].map((x) => line(a, `at-${x}`, x, 0, x + 10, 0));
    b.entities = [
      line(b, 'zero', 0, 0, 10, 0),
      { ...makeBaseProps(b), type: 'region', loops: [[{ x: 900, y: 0 }, { x: 920, y: 0 }, { x: 920, y: 20 }, { x: 900, y: 20 }]] },
      line(b, 'at-200', 200, 0, 210, 0),
      line(b, 'at-300', 300, 0, 310, 0),
    ];
    const aDxf = parseDxf(writeDxf(a), a.name), bDxf = parseDxf(writeDxf(b), b.name);
    expect(bDxf.dxfAuxiliaryHandles).toContain(aDxf.entities[2].dxfHandle);
    for (const [left, right] of [[aDxf, bDxf], [bDxf, aDxf]] as const) {
      const result = compareDrawings(left, right, 1e-6, { detectMoves: true });
      expect(result.needsDxfIdentityChoice).toBeUndefined();
      expect(result.moved).toEqual([]);
      expect(result.unchanged).toHaveLength(3);
    }
  });

  it('offers the handles choice when a newly drawn line fills an old position', () => {
    const base = createBlankDocument('A', 'mm');
    const at = (x: number, dxfHandle?: string) => ({ ...line(base, `at-${x}`, x, 0, x + 10, 0), dxfHandle });
    base.entities = [at(0, '20'), at(100, '21'), at(200, '22')];
    const a = parseDxf(writeDxf(base), base.name);
    const b = { ...a, id: 'independent-drawing', entities: [at(0, '20'), at(200, '21'), at(350, '22'), at(100)] };
    for (const [left, right] of [[a, b], [b, a]] as const) {
      const automatic = compareDrawings(left, right, 1e-6, { detectMoves: true });
      expect(automatic.needsDxfIdentityChoice).toBe(true);
      const handles = compareDrawings(left, right, 1e-6, { detectMoves: true, dxfIdentity: 'handles' });
      expect(handles.moved?.map((move) => Math.abs(move.dx))).toEqual([100, 150]);
    }
  });

  it.each([
    ['R12 import', 50], ['R12 import', 80],
    ['new drawing', 50], ['new drawing', 80],
  ] as const)('offers two explicit %s moves of %i without pre-existing handles', (kind, shift) => {
    const positions = [0, 100, 200, 300, 400];
    let a = createBlankDocument('A', 'mm');
    if (kind === 'R12 import') {
      const pairs = [
        0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$HANDLING', 70, 0, 0, 'ENDSEC',
        0, 'SECTION', 2, 'ENTITIES',
        ...positions.flatMap((x) => [0, 'LINE', 8, '0', 10, x, 20, 0, 11, x + 10, 21, 0]),
        0, 'ENDSEC', 0, 'EOF',
      ];
      a = parseDxf(pairs.join('\r\n') + '\r\n', 'A');
    } else {
      a.entities = positions.map((x) => line(a, `at-${x}`, x, 0, x + 10, 0));
    }
    const next = { ...a, entities: [0, 100, 200, 400 + shift, 300 + shift].map((x) => line(a, `at-${x}`, x, 0, x + 10, 0)) };
    const b = parseDxf(writeDxf(next), 'B');
    for (const [left, right, dx] of [[a, b, shift], [b, a, -shift]] as const) {
      const automatic = compareDrawings(left, right, 1e-6, { detectMoves: true });
      const starts = dx > 0 ? [305, 405] : [305 + shift, 405 + shift];
      expect(automatic.possibleDxfSaveMoves).toEqual(starts.map((x) => ({ from: { x, y: 0 }, to: { x: x + dx, y: 0 } })));
      expect(automatic.moved).toEqual([]);
      const keep = compareDrawings(left, right, 1e-6, { detectMoves: true, matchDxfSaveMove: false });
      expect(keep.onlyInB).toHaveLength(2);
      const matched = compareDrawings(left, right, 1e-6, { detectMoves: true, matchDxfSaveMove: true });
      expect(matched.moved?.map((move) => move.dx)).toEqual([dx, dx]);
      expect(matched.onlyInB).toEqual([]);
      const movedRows = compareResultToCsv(matched).split(/\r?\n/).filter((row) => row.startsWith('MOVED,'));
      expect(movedRows).toHaveLength(2);
      expect(movedRows.every((row) => row.includes(`moved by X ${dx} / Y 0`))).toBe(true);
    }
  });

  it('keeps distant additions separate from two nearer DXF save moves', () => {
    const live = createBlankDocument('Live', 'mm');
    const linesAt = (positions: number[]) => positions.map((x) => line(live, `at-${x}`, x, 0, x + 10, 0));
    const saved = parseDxf(writeDxf({ ...live, entities: linesAt([300, 400]) }), 'Saved');
    live.entities = linesAt([800, 435, 900, 320]);
    for (const [a, b, currentIsNewer] of [[saved, live, false], [live, saved, true]] as const) {
      const options = { detectMoves: true };
      const pending = compareDrawings(a, b, 1e-6, options);
      const expectedPairs = [
        { from: { x: 305, y: 0 }, to: { x: 325, y: 0 } },
        { from: { x: 405, y: 0 }, to: { x: 440, y: 0 } },
      ];
      expect(pending.possibleDxfSaveMoves).toEqual(currentIsNewer ? expectedPairs.map(({ from, to }) => ({ from: to, to: from })) : expectedPairs);
      const selected = compareDrawings(a, b, 1e-6, { ...options, matchDxfSaveMove: true });
      const copy = importCompareEntitiesSafe(a, b, selected.onlyInB);
      expect(copy.doc.entities.slice(a.entities.length)).toMatchObject(currentIsNewer ? [] : [{ p1: { x: 800 } }, { p1: { x: 900 } }]);
      const rows = compareResultToCsv(selected, { currentIsNewer }).split(/\r?\n/);
      expect(rows.find((row) => row.startsWith('MOVED,') && row.includes(',320,0,'))).toContain('moved by X 20 / Y 0');
      expect(rows.find((row) => row.startsWith('MOVED,') && row.includes(',435,0,'))).toContain('moved by X 35 / Y 0');
      expect(rows.filter((row) => row.startsWith('ADDED,'))).toEqual([
        expect.stringContaining(',800,0,'), expect.stringContaining(',900,0,'),
      ]);
    }
  });

  it.each([-80, 80])('uses the same geometric pairing from both R12 tabs for a %i mm group move', (shift) => {
    const legacyAt = (positions: number[], name: string) => {
      const pairs = [
        0, 'SECTION', 2, 'ENTITIES',
        ...positions.flatMap((x) => [0, 'LINE', 8, '0', 10, x, 20, 0, 11, x + 10, 21, 0]),
        0, 'ENDSEC', 0, 'EOF',
      ];
      return parseDxf(pairs.join('\r\n') + '\r\n', name);
    };
    const older = legacyAt([0, 100, 200, 300, 400], 'Older');
    const newer = legacyAt([0, 100, 200, 400 + shift, 300 + shift], 'Newer');
    for (const [a, b, currentIsNewer] of [[older, newer, false], [newer, older, true]] as const) {
      const result = compareDrawings(a, b, 1e-6, { detectMoves: true });
      expect(result.moved?.map(({ dx }) => dx)).toEqual(Array(2).fill(currentIsNewer ? -shift : shift));
      expect(result.unchanged).toHaveLength(3);
      expect(result.onlyInA).toEqual([]);
      expect(result.onlyInB).toEqual([]);
      const rows = compareResultToCsv(result, { currentIsNewer }).split(/\r?\n/).filter((row) => row.startsWith('MOVED,'));
      expect(rows).toHaveLength(2);
      expect(rows.every((row) => row.includes(`moved by X ${shift} / Y 0`))).toBe(true);
    }
  });

  it.each(['mixed DXF handles', 'no handles'] as const)('keeps millimetre moves precise beside a distant component with %s', (mode) => {
    const x = 550_000_000, y = 6_170_000_000;
    const a = createBlankDocument('Older', 'mm'), b = createBlankDocument('Newer', 'mm');
    const at = (doc: CadDocument, positions: number[], length = 10) =>
      positions.map((offset) => line(doc, `at-${length}-${offset}`, x + offset, y, x + offset + length, y));
    const origin = line(a, 'origin', 0, 0, 20, 0);
    if (mode === 'mixed DXF handles') {
      const positions = (count: number, start: number) => Array.from({ length: count }, (_, i) => start + i * 50);
      a.entities = [...at(a, [300, 400]), origin, ...at(a, positions(85, 2000), 20)];
      b.entities = [...at(b, [-200, -100, 320, 435]), ...at(b, positions(80, 2010), 20)];
    } else {
      const positions = (start: number) => Array.from({ length: 10 }, (_, i) => start + i * 50);
      a.entities = [...at(a, [-1000, -900, -800, 300, 400]), origin, ...at(a, positions(1000), 20)];
      b.entities = [...at(b, [380, 480]), ...at(b, [0, 100, 200, 300, ...positions(1010)], 20)];
    }
    const older = mode === 'mixed DXF handles' ? parseDxf(writeDxf(a), 'Older DXF') : a;
    const isShort = (entity: CadEntity) => entity.type === 'line' && entity.p2.x - entity.p1.x === 10;
    for (const [left, right, currentIsNewer] of [[older, b, false], [b, older, true]] as const) {
      const selected = compareDrawings(left, right, 1e-6, { detectMoves: true, matchDxfSaveMove: true });
      const direction = currentIsNewer ? -1 : 1;
      const shortMoves = selected.moved?.filter((move) => isShort(move.from)).map((move) => move.dx * direction).sort((a, b) => a - b);
      const deltas = mode === 'mixed DXF handles' ? [20, 35] : [80, 80];
      expect(shortMoves).toEqual(deltas);
      const rows = compareResultToCsv(selected, { currentIsNewer }).split(/\r?\n/).filter((row) => row.startsWith('MOVED,'));
      expect(rows.some((row) => row.includes(`moved by X ${deltas[0]} / Y 0`))).toBe(true);
      if (mode === 'mixed DXF handles' && !currentIsNewer) {
        const copy = importCompareEntitiesSafe(left, right, selected.onlyInB);
        expect(copy.doc.entities.slice(left.entities.length)).toMatchObject([{ p1: { x: x - 200 } }, { p1: { x: x - 100 } }]);
      }
    }
  });

  it.each([5e-7, 2e-6])('checks rotated, tagged block moves against a %s mm definition change', (change) => {
    const make = (name: string, shift: number, definitionChange: number) => {
      const doc = withBlocks(createBlankDocument(name, 'mm'));
      doc.blocks.STOL.entities = Array.from({ length: 32 }, (_, i) =>
        line(doc, `edge-${i}`, i, 0, i, 30 + (i === 31 ? definitionChange : 0)));
      const chairs = Array.from({ length: 24 }, (_, i): InsertEntity => ({
        ...chair(doc, `chair-${i}`, i * 100 + shift, 0, `Tag ${i}`),
        rotation: (i % 4) * Math.PI / 2,
      }));
      if (shift) {
        const last = chairs[chairs.length - 1];
        last.attributes = { ...last.attributes, VARENR: 'New tag' };
        chairs.reverse();
      }
      doc.entities = chairs;
      return doc;
    };
    const older = make('Older', 0, 0), newer = make('Newer', 20, change);
    for (const [a, b, delta] of [[older, newer, 20], [newer, older, -20]] as const) {
      const result = compareDrawings(a, b, 1e-6, { detectMoves: true });
      const matching = change < 1e-6 ? 23 : 0;
      expect(result.moved).toHaveLength(matching);
      expect(result.moved?.every(({ from, to, dx }) =>
        from.type === 'insert' && to.type === 'insert' && from.attributes?.VARENR === to.attributes?.VARENR && dx === delta)).toBe(true);
      expect(result.onlyInA).toHaveLength(24 - matching);
      expect(result.onlyInB).toHaveLength(24 - matching);
    }
  });

  it('keeps 500 block moves and offers only the extra block for Copy', () => {
    const make = (name: string, shift: number) => {
      const doc = withBlocks(createBlankDocument(name, 'mm'));
      doc.entities = Array.from({ length: 500 }, (_, i) => ({
        ...chair(doc, `chair-${i}`, (i % 20) * 100 + shift, Math.floor(i / 20) * 100),
        rotation: (i % 4) * Math.PI / 2,
      }));
      return doc;
    };
    const a = make('Older', 0), b = make('Newer', 20);
    b.entities.push(chair(b, 'extra', 2020, 2400));

    for (const [left, right, dx] of [[a, b, 20], [b, a, -20]] as const) {
      const result = compareDrawings(left, right, 1e-6, { detectMoves: true });
      expect(result.moveMatchingIncomplete).toBeUndefined();
      expect(result.moved).toHaveLength(500);
      expect(result.moved?.every((move) => move.dx === dx && move.dy === 0)).toBe(true);
      expect(dx > 0 ? result.onlyInB : result.onlyInA).toMatchObject([{ id: 'extra' }]);
      expect(dx > 0 ? result.onlyInA : result.onlyInB).toEqual([]);
      const copied = importCompareEntitiesSafe(left, right, result.onlyInB);
      expect(copied.doc.entities.slice(left.entities.length)).toMatchObject(dx > 0 ? [{ position: { x: 2020, y: 2400 } }] : []);
    }
  });

  it('skips nearby insert duplicates across cells and within a copy batch', () => {
    const target = withBlocks(createBlankDocument('Older', 'mm'));
    const source = withBlocks(createBlankDocument('Newer', 'mm'));
    const h = 1e-7;
    target.entities = [
      chair(target, 'corner', -h, -h),
      chair(target, 'negative', -1 - h, 10 - h),
      chair(target, 'far', 1e12, 0),
    ];
    source.entities = [
      chair(source, 'near-corner', h, h),
      chair(source, 'near-negative', -1 + h, 10 + h),
      chair(source, 'near-far', 1e12, 0),
      chair(source, 'first-new', -20 - h, 8),
      chair(source, 'duplicate-in-batch', -20 + h, 8),
      chair(source, 'outside-tolerance', -20 + 2e-6, 8),
    ];
    const result = importCompareEntitiesSafe(target, source, source.entities);
    expect(result.skippedDuplicates).toBe(4);
    expect(result.imported).toBe(2);
    expect(result.doc.entities.slice(target.entities.length)).toMatchObject([
      { position: { x: -20 - h, y: 8 } },
      { position: { x: -20 + 2e-6, y: 8 } },
    ]);
  });

  it('matches 500 blocks with closely spaced rotations and a definition change within tolerance', () => {
    const make = (name: string, shift: number, definitionChange: number) => {
      const doc = withBlocks(createBlankDocument(name, 'mm'));
      doc.blocks.STOL.entities = Array.from({ length: 32 }, (_, i) =>
        line(doc, `edge-${i}`, i, 0, i, 30 + (i === 31 ? definitionChange : 0)));
      doc.entities = Array.from({ length: 500 }, (_, i) => ({
        ...chair(doc, `chair-${i}`, (i % 20) * 100 + shift, Math.floor(i / 20) * 100),
        rotation: (i * 5e-9 * Math.PI) / 180,
      }));
      return doc;
    };
    const a = make('Older', 0, 0), b = make('Newer', 20, 5e-7);
    for (const [left, right, dx] of [[a, b, 20], [b, a, -20]] as const) {
      const result = compareDrawings(left, right, 1e-6, { detectMoves: true });
      expect(result.moveMatchingIncomplete).toBeUndefined();
      expect(result.onlyInA).toEqual([]);
      expect(result.onlyInB).toEqual([]);
      expect(result.moved).toHaveLength(500);
      expect(result.moved?.every((move) => move.dx === dx && move.dy === 0)).toBe(true);
    }
  });

  it('marks a move search as incomplete instead of claiming all matching-limit objects are resolved', () => {
    const make = (name: string, shift: number) => {
      const doc = withBlocks(createBlankDocument(name, 'mm'));
      doc.entities = Array.from({ length: 710 }, (_, i) => chair(doc, `chair-${i}`, i * 100 + shift, 0));
      return doc;
    };
    const result = compareDrawings(make('Older', 0), make('Newer', 20), 1e-6, { detectMoves: true });
    expect(result.moveMatchingIncomplete).toBe(true);
    expect(result.summary).toContain('move matching incomplete');
  });

  it('ignores visual overrides on hidden attribute layers while comparing their parts-list values', () => {
    const make = (name: string, height: number, attribute: string) => {
      const doc = createBlankDocument(name, 'mm');
      doc.layers.push({ ...doc.layers[0], name: 'HELPER', visible: false });
      doc.blocks.STOL = {
        name: 'STOL', basePoint: { x: 0, y: 0 }, entities: [line(doc, 'seat', 0, 0, 10, 0)],
        attDefs: [{ tag: 'Item', prompt: 'Item', defaultValue: '', position: { x: 0, y: 0 }, height: 2 }],
      };
      doc.entities = [{
        ...chair(doc, 'part', 100, 100),
        attributes: { Item: attribute },
        attributeOverrides: { Item: { layer: 'HELPER', height } },
      }];
      return parseDxf(writeDxf(doc), name);
    };
    const a = make('A', 4, 'Item-A'), b = make('B', 8, 'Item-A');
    const result = compareDrawings(a, b, 1e-6, { skipHiddenLayers: true, detectMoves: true });
    expect(result).toMatchObject({ moved: [], onlyInA: [], onlyInB: [] });
    expect(result.unchanged).toHaveLength(1);
    expect(compareDrawings(a, b).onlyInB).toHaveLength(1);
    expect(compareDrawings(a, make('C', 8, 'Item-B'), 1e-6, { skipHiddenLayers: true }).onlyInB).toHaveLength(1);
    const stacked = { ...b, entities: [...a.entities, ...b.entities] };
    const filtered = compareDrawings(a, stacked, 1e-6, { skipHiddenLayers: true });
    expect(filtered.onlyInB).toHaveLength(1);
    expect(importCompareEntitiesSafe(a, stacked, filtered.onlyInB, filtered.ignoredLayers))
      .toMatchObject({ imported: 0, skippedDuplicates: 1 });
    const target = { ...a, entities: [] };
    expect(importCompareEntitiesSafe(target, stacked, stacked.entities, filtered.ignoredLayers))
      .toMatchObject({ imported: 1, skippedDuplicates: 1 });
  });

  it('warns for actual copies on off or frozen canonical destination layers', () => {
    const a = createBlankDocument('A', 'mm');
    const b = createBlankDocument('B', 'mm');
    a.layers.push({ ...a.layers[0], name: 'Helper', visible: false }, { ...a.layers[0], name: 'Frozen', frozen: true });
    b.layers.push({ ...b.layers[0], name: 'HELPER' }, { ...b.layers[0], name: 'FROZEN' });
    a.entities = [line(a, 'present', 0, 0, 10, 0, 'Frozen')];
    b.entities = [line(b, 'new', 100, 0, 110, 0, 'HELPER'), line(b, 'duplicate', 0, 0, 10, 0, 'FROZEN')];
    const result = importCompareEntitiesSafe(a, b, b.entities);
    expect(result).toMatchObject({ imported: 1, skippedDuplicates: 1, offDestinationLayers: ['Helper'] });
    expect(result.doc.entities.at(-1)?.layer).toBe('Helper');
  });

  it('distinguishes a form change from a move at georeferenced coordinates', () => {
    const a = createBlankDocument('A', 'mm');
    const b = createBlankDocument('B', 'mm');
    const x = 1e9;
    a.entities = [{ ...line(a, 'before', x, 0, x + 10, 0), dxfHandle: '11' }];
    b.entities = [{ ...line(b, 'after', x + 20, 0, x + 31, 0), dxfHandle: '11' }];
    const result = compareDrawings(a, b, 1e-6, { detectMoves: true });
    expect(result.moved).toEqual([]);
    expect(result.onlyInA).toHaveLength(1);
    expect(result.onlyInB).toHaveLength(1);
    b.entities = [{ ...line(b, 'after', x + 20, 0, x + 30, 0), dxfHandle: '11' }];
    expect(compareDrawings(a, b, 1e-6, { detectMoves: true }).moved?.map(({ dx }) => dx)).toEqual([20]);
  });

  it('Space them out never changes what a dimension measures, and ignores dimensions on hidden layers', () => {
    const d = createBlankDocument('d', 'mm');
    // Automatic linear dimensions on a tall object, measuring the 20 mm width (text above).
    const dim = (id: string, layer = '0') => ({ ...makeBaseProps(d), id, layer, type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 20, y: 40 }, textPos: { x: 10, y: 50 } }) as CadEntity;
    d.entities = [dim('a'), dim('b')];
    const before = d.entities.map((e) => computeDimensionGeometry(e as Dim, d).label);
    const res = applyPreflightFix(d, 'spaceDims');
    expect(res.changed).toBe(1);
    const after = res.doc.entities.map((e) => computeDimensionGeometry(e as Dim, res.doc).label);
    expect(after).toEqual(before);
    // A dimension on a layer that is off does not push the visible one away.
    const h = createBlankDocument('h', 'mm');
    h.layers = [...h.layers, { ...h.layers[0], name: 'OFF', visible: false }];
    h.entities = [{ ...dim('vis'), layer: '0' }, { ...dim('hid'), layer: 'OFF' }];
    expect(applyPreflightFix(h, 'spaceDims').changed).toBe(0);
  });

  it('repeat copy of a block with a changed nested block is skipped, not stacked as NAME_REV3', () => {
    const target = createBlankDocument('t', 'mm');
    const source = createBlankDocument('s', 'mm');
    for (const d of [target, source]) {
      d.blocks.SEAT = { name: 'SEAT', basePoint: { x: 0, y: 0 }, entities: [line(d, 'n', 0, 0, 10, 0)] };
      d.blocks.CHAIR = { name: 'CHAIR', basePoint: { x: 0, y: 0 }, entities: [ins(d, 'm', 'SEAT', 0, 0)] };
    }
    source.blocks.SEAT = { ...source.blocks.SEAT, entities: [line(source, 'n', 0, 0, 12, 0)] };
    const c = ins(source, 'c', 'CHAIR', 40, 40);
    source.entities = [c];
    const first = importCompareEntitiesSafe(target, source, [c]);
    expect((first.renamedBlocks ?? []).map((r) => r.to).sort()).toEqual(['CHAIR_REV2', 'SEAT_REV2']);
    const again = importCompareEntitiesSafe(first.doc, source, [c]);
    expect(again.imported).toBe(0);
    expect(again.skippedDuplicates).toBe(1);
    expect(Object.keys(again.doc.blocks).sort()).toEqual(['CHAIR', 'CHAIR_REV2', 'SEAT', 'SEAT_REV2']);
    const elsewhere = importCompareEntitiesSafe(first.doc, source, [{ ...c, id: 'c2', position: { x: 400, y: 40 } } as CadEntity]);
    expect(elsewhere.imported).toBe(1);
    expect(Object.keys(elsewhere.doc.blocks).sort()).toEqual(['CHAIR', 'CHAIR_REV2', 'SEAT', 'SEAT_REV2']);
  });

  it('copy and parts list skip a collapsed polyline like Pre-Export does', () => {
    const target = createBlankDocument('t', 'mm');
    const source = createBlankDocument('s', 'mm');
    const pl = { ...makeBaseProps(source), id: 'pl', type: 'polyline', vertices: [{ x: 5, y: 5 }, { x: 5, y: 5 }], closed: false } as CadEntity;
    source.entities = [pl];
    const res = importCompareEntitiesSafe(target, source, [pl]);
    expect(res.imported).toBe(0);
    expect(res.skippedEmpty).toBe(1);
  });
});

describe('Loose line ends: the PDF dialog asks only in laser work; a drawing that is not cut work gets one note (K3, gns-pdf-plot-02, kontrol-foer-eksport-laser-01)', () => {
  const wiring = () => {
    const d = createBlankDocument('Wiring', 'mm');
    d.entities = [line(d, 'w1', 0, 0, 120, 0), line(d, 'w2', 0, 20, 120, 20), line(d, 'drop', 60, 0, 60, 40)];
    return d;
  };
  const ends = (d: CadDocument) => getPreExportCheck(d).find((c) => c.key === 'openEnds')!;

  it('a wiring diagram: the PDF dialog does not ask about its open ends; the check notes them with places, not as an error', () => {
    const d = wiring();
    const c = ends(d);
    expect(c.count).toBe(5);
    expect(c.points.length).toBe(c.count);
    expect(isPlotPrecheckIssue(c, d)).toBe(false);
    // kontrol-foer-eksport-laser-01: most of its ends are free, so it is not cut work and the ends are a note
    expect(c.informational).toBe(true);
    expect(isPreExportIssue(c)).toBe(false);
    expect(c.explanation).toMatch(/does not look like laser\/CNC work/);
    expect(c.explanation).toMatch(/Select & zoom shows where they are/);
  });

  it('on a cut layer or after nesting the PDF dialog asks too', () => {
    const cut = wiring();
    cut.layers = [...cut.layers, { ...cut.layers[0], name: 'LASER_CUT' }];
    cut.entities = cut.entities.map((e) => ({ ...e, layer: 'LASER_CUT' }));
    expect(isPlotPrecheckIssue(ends(cut), cut)).toBe(true);
    const nested = wiring();
    nested.entities = nested.entities.map((e) => ({ ...e, nestCopy: { role: 'part', run: 'r1' } }) as CadEntity);
    expect(isPlotPrecheckIssue(ends(nested), nested)).toBe(true);
  });

  it('a laser plate drawn on layer 0 keeps its gap as an item to check before DXF export', () => {
    const plate = createBlankDocument('Plate', 'mm');
    plate.entities = [line(plate, 'a', 0, 0, 200, 0), line(plate, 'b', 200, 0, 200, 100), line(plate, 'c', 200, 100, 0, 100), line(plate, 'd', 0, 100, 0, 0.5)];
    const c = ends(plate);
    // one 0.5 mm gap: Laser Studio closes it (the same rule), so it is one place, not two open ends
    expect(c.count).toBe(1);
    expect(c.explanation).toMatch(/Small gaps \(0\.001–0\.5 mm\): 1\./);
    expect(c.informational).toBeFalsy();
    expect(isPreExportIssue(c)).toBe(true);
  });

  it('the explanation is in the UI language', () => {
    expect(getPreExportCheck(wiring(), 'da').find((c) => c.key === 'openEnds')!.explanation).toMatch(/ligner ikke laser- eller CNC-arbejde.*Markér & zoom viser, hvor de er/);
  });

  // laser-lagnavne-01 (finde-ux-20261225-1540 K4): no green tick when the check finds loose ends in a plate the PDF
  // dialog does not see as cut work; a cut layer named in any app language is cut work.
  const plate = (layer: string) => {
    const d = createBlankDocument('Plaat', 'mm');
    d.layers = [...d.layers, { ...d.layers[0], name: layer }];
    d.entities = [line(d, 'a', 0, 0, 200, 0, layer), line(d, 'b', 200, 0, 200, 100, layer), line(d, 'c', 200, 100, 0, 100, layer), line(d, 'd', 0, 100, 0, 3, layer)];
    return d;
  };

  it('a plate on a layer that does not say cut: the PDF dialog shows a neutral line instead of the green tick', () => {
    const d = plate('PLAAT');
    const all = getPreExportCheck(d);
    const c = all.find((x) => x.key === 'openEnds')!;
    expect(isPreExportIssue(c)).toBe(true);
    expect(isPlotPrecheckIssue(c, d)).toBe(false);
    expect(plotPrecheckQuietLaser(all, d).map((x) => x.key)).toEqual(['openEnds']);
  });

  for (const layer of ['SNIJDEN', 'DECOUPE', 'TAGLIO', 'KESIM', 'CIĘCIE', '切割']) {
    it(`a plate on ${layer} is cut work: the PDF dialog asks about its open ends`, () => {
      const d = plate(layer);
      const all = getPreExportCheck(d);
      expect(isPlotPrecheckIssue(all.find((x) => x.key === 'openEnds')!, d)).toBe(true);
      expect(plotPrecheckQuietLaser(all, d)).toEqual([]);
    });
  }

  it('a wiring diagram keeps no warning and no extra line in the PDF dialog (081d30463)', () => {
    const d = wiring();
    const all = getPreExportCheck(d);
    expect(all.filter((c) => isPlotPrecheckIssue(c, d)).map((c) => c.key)).not.toContain('openEnds');
    expect(plotPrecheckQuietLaser(all, d)).toEqual([]);
  });
});
