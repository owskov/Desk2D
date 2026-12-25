import { describe, expect, it } from 'vitest';
import {
  applyEntityGripMove,
  createBlankDocument,
  createLiveWorksheet,
  doubleClickEditFor,
  editLiveWorksheetCell,
  entityBBox,
  entityDistanceToPoint,
  estimateTextWidth,
  getEntityGrips,
  makeBaseProps,
  pickBestEntity,
  refreshLiveWorksheet,
  resizeTableForTextHeight,
  scaleEntity,
  tableCellInset,
  TABLE_TITLE_ROW,
  TABLE_TITLE_SCALE,
  type CadDocument,
  type TableEntity,
} from '@core/index';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { commandStepCommaRole } from '../../engine/commandStepComma';
import { applyDataLinkToDocument, deserializeProject, exportDocumentToPdf, exportDocumentToSvg, serializeProject } from '@export/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '@dwg/index';

function sampleDrawing(): CadDocument {
  const doc = createBlankDocument();
  doc.settings.textHeight = 10;
  const base = makeBaseProps(doc);
  doc.entities.push(
    { ...base, id: 'c1', type: 'circle', center: { x: 40, y: 40 }, radius: 12 },
    { ...base, id: 'c2', type: 'circle', center: { x: 90, y: 40 }, radius: 18 },
    { ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 140, y: 0 } },
  );
  return doc;
}

function tableTotalWidth(t: TableEntity): number {
  return t.colWidths.reduce((a, b) => a + b, 0);
}

function tableTotalHeight(t: TableEntity): number {
  return (t.title ? t.textHeight * TABLE_TITLE_ROW : 0) + t.rowHeights.reduce((a, b) => a + b, 0);
}

function assertNoCellOverflow(t: TableEntity): void {
  for (let r = 0; r < t.rows; r++) {
    expect(t.rowHeights[r]).toBeGreaterThanOrEqual(t.textHeight * 1.8 - 1e-6);
    for (let c = 0; c < t.cols; c++) {
      const cw = t.colWidths[c];
      const inset = tableCellInset(t.textHeight, cw);
      const avail = cw - 2 * inset;
      const val = t.cells[r]?.[c] ?? '';
      if (val) {
        const needed = estimateTextWidth(val, t.textHeight);
        expect(avail, `cell [${r},${c}] "${val}" overflows width ${cw}`).toBeGreaterThanOrEqual(needed);
      }
    }
  }
  if (t.title) {
    const titleCap = t.textHeight * TABLE_TITLE_SCALE;
    const totalW = tableTotalWidth(t);
    const availTitle = totalW - 2 * tableCellInset(titleCap, totalW);
    expect(availTitle, `title "${t.title}" overflows table width ${totalW}`).toBeGreaterThanOrEqual(
      estimateTextWidth(t.title, titleCap),
    );
  }
}

describe('tabel-tekst-01: table text height, live worksheet scale, double-click & export parity', () => {
  it('1) DATALINK: smaller textHeight gives smaller rows, columns & air, and long/CJK cells never overflow', () => {
    const doc = sampleDrawing();
    const csv = [
      'Pos,Artikkel,Materiale,Antall,Vekt_kg,Pris_NOK',
      '1,Bunnplate 140x135 med ekstra lang beskrivelse paa over 45 tegn,S355 stal,1,2.45,420.50',
      '2,Sekskantbolt M10x30 中文测试长文本说明,A4 rustfri,4,0.12,18.75',
      'SUM,Totalt 4 posisjoner,,8,3.29,666.75',
    ].join('\n');

    const big = applyDataLinkToDocument(doc, csv, { sourceName: 'komponenter-no.csv', textHeight: 5.36 });
    const small = applyDataLinkToDocument(doc, csv, { sourceName: 'komponenter-no.csv', textHeight: 2.8 });
    const tBig = big.doc.entities.find((e): e is TableEntity => e.id === big.tableId && e.type === 'table')!;
    const tSmall = small.doc.entities.find((e): e is TableEntity => e.id === small.tableId && e.type === 'table')!;

    expect(tSmall.textHeight).toBeCloseTo(2.8, 6);
    expect(tableTotalWidth(tSmall)).toBeLessThan(tableTotalWidth(tBig) * 0.6);
    expect(tableTotalHeight(tSmall)).toBeLessThan(tableTotalHeight(tBig) * 0.6);
    expect(tSmall.rowHeights[0] / tBig.rowHeights[0]).toBeCloseTo(2.8 / 5.36, 3);
    assertNoCellOverflow(tBig);
    assertNoCellOverflow(tSmall);
  });

  it('1) WORKSHEET: user can set text height before placing, cells & air scale down and never overflow', () => {
    const doc = sampleDrawing();
    doc.entities.push({
      ...makeBaseProps(doc),
      id: 'ins1',
      type: 'insert',
      blockName: 'ISO7089_M10_TOP',
      position: { x: 20, y: 20 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    });

    const started = startCommand('WORKSHEET', doc, new Set());
    expect(started.nextState).toBeTruthy();
    const askH = handleCommandInput(started.nextState!, 'HEIGHT', doc, { x: 0, y: 0 }, 1);
    expect(askH.nextState).toBeTruthy();
    expect(commandStepCommaRole(askH.nextState)).toBe('number-only');

    const withH = handleCommandInput(askH.nextState!, '2.8', doc, { x: 0, y: 0 }, 1);
    expect(withH.nextState).toBeTruthy();
    const placed = handleCommandPoint(withH.nextState!, { x: 200, y: 100 }, doc, 1);
    expect(placed.docPatch).toBeTruthy();
    const nextDoc = placed.docPatch!(doc);
    const wsSmall = nextDoc.entities.find((e): e is TableEntity => e.type === 'table' && Boolean(e.worksheetBinding))!;
    expect(wsSmall).toBeTruthy();
    expect(wsSmall.textHeight).toBeCloseTo(2.8, 6);

    const wsDefault = createLiveWorksheet(doc, { x: 200, y: 100 }, { title: 'LIVE WORKSHEET — GEOMETRY' });
    expect(tableTotalWidth(wsSmall)).toBeLessThan(tableTotalWidth(wsDefault) * 0.4);
    expect(tableTotalHeight(wsSmall)).toBeLessThan(tableTotalHeight(wsDefault) * 0.4);
    assertNoCellOverflow(wsSmall);
    assertNoCellOverflow(wsDefault);
  });

  it('2) resizeTableForTextHeight: changing textHeight scales rows & columns proportionally (including <= 1) without overflow', () => {
    const doc = sampleDrawing();
    const csv = 'Pos,Artikkel,Pris_NOK\n1,Bunnplate 140x135,420.50\n2,Sekskantbolt M10x30,18.75';
    const created = applyDataLinkToDocument(doc, csv, { sourceName: 'komponenter-no.csv', textHeight: 5.36 });
    const orig = created.doc.entities.find((e): e is TableEntity => e.id === created.tableId && e.type === 'table')!;

    const half = resizeTableForTextHeight(orig, 2.5);
    expect(half.textHeight).toBe(2.5);
    expect(half.rowHeights[0] / orig.rowHeights[0]).toBeCloseTo(2.5 / 5.36, 4);
    expect(tableTotalWidth(half) / tableTotalWidth(orig)).toBeCloseTo(2.5 / 5.36, 4);
    assertNoCellOverflow(half);

    // Small textHeight <= 1 (e.g. 0.8) must also work cleanly!
    const tiny = resizeTableForTextHeight(orig, 0.8);
    expect(tiny.textHeight).toBe(0.8);
    expect(tableTotalWidth(tiny) / tableTotalWidth(orig)).toBeCloseTo(0.8 / 5.36, 4);
    assertNoCellOverflow(tiny);
  });

  it('3) Live worksheet scaled with SCALE retains scale, matching row heights on new rows & user colWidths', () => {
    const doc = sampleDrawing();
    const ws = createLiveWorksheet(doc, { x: 180, y: 120 }, {
      title: 'LIVE WORKSHEET — GEOMETRY',
      columns: ['Type', 'Layer', 'Label', 'Length', 'Area'],
      omitEmptyLabel: true,
    });
    ws.colWidths[1] = 88; // user-customized column width before scale
    const scaled = scaleEntity(ws, ws.position, 0.5) as TableEntity;
    const expectedRowH = scaled.rowHeights[1];
    const customCol1 = scaled.colWidths[1]; // 44

    const docWithWs: CadDocument = {
      ...doc,
      entities: [
        ...doc.entities,
        scaled,
        // Two newly added objects, including a labeled block that reveals the deferred Label column:
        { ...makeBaseProps(doc), id: 'c3', type: 'circle', center: { x: 10, y: 80 }, radius: 8 },
        {
          ...makeBaseProps(doc),
          id: 'ins2',
          type: 'insert',
          blockName: 'ISO4762_M10_TOP',
          position: { x: 30, y: 80 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
        },
      ],
    };

    const refreshedDoc = refreshLiveWorksheet(docWithWs, scaled.id);
    const refreshed = refreshedDoc.entities.find((e): e is TableEntity => e.id === scaled.id && e.type === 'table')!;

    expect(refreshed.textHeight).toBeCloseTo(scaled.textHeight, 6);
    expect(refreshed.rows).toBe(scaled.rows + 2);
    // Every single row — including the 2 newly added rows — must have the scaled row height!
    for (let r = 0; r < refreshed.rows; r++) {
      expect(refreshed.rowHeights[r], `row ${r} height`).toBeCloseTo(expectedRowH, 6);
    }
    // User-customized column width is preserved!
    expect(refreshed.colWidths[1]).toBeCloseTo(customCol1, 6);
    // Newly revealed Label column is sized at the scaled textHeight (NOT unscaled doc.settings.textHeight)!
    const labelColIdx = refreshed.cells[0].indexOf('Label');
    expect(labelColIdx).toBeGreaterThanOrEqual(0);
    expect(refreshed.colWidths[labelColIdx]).toBeLessThan(doc.settings.textHeight * 12 * 0.9);
    assertNoCellOverflow(refreshed);
  });

  it('3) Live worksheet scaled via corner grip retains scale on refresh', () => {
    const doc = sampleDrawing();
    const ws = createLiveWorksheet(doc, { x: 180, y: 120 }, {
      title: 'LIVE WORKSHEET — GEOMETRY',
      columns: ['Type', 'Layer', 'Label', 'Length', 'Area'],
      omitEmptyLabel: true,
    });
    const grips = getEntityGrips(ws, doc);
    const scaleGrip = grips.find((g) => g.gripId === 'scale');
    expect(scaleGrip, 'table must expose a bottom-right scale grip').toBeTruthy();

    const origW = tableTotalWidth(ws);
    const origH = tableTotalHeight(ws);
    expect(scaleGrip!.point.x).toBeCloseTo(ws.position.x + origW, 4);
    expect(scaleGrip!.point.y).toBeCloseTo(ws.position.y - origH, 4);

    // Drag corner grip halfway toward top-left -> factor 0.5
    const halfPos = { x: ws.position.x + origW * 0.5, y: ws.position.y - origH * 0.5 };
    const gripScaled = applyEntityGripMove(ws, 'scale', halfPos, doc) as TableEntity;
    expect(gripScaled.position).toEqual(ws.position);
    expect(gripScaled.textHeight).toBeCloseTo(ws.textHeight * 0.5, 4);
    expect(tableTotalWidth(gripScaled)).toBeCloseTo(origW * 0.5, 4);

    // Refresh after adding a new circle -> keeps grip scale and uniform row heights
    const withNew: CadDocument = {
      ...doc,
      entities: [
        ...doc.entities,
        gripScaled,
        { ...makeBaseProps(doc), id: 'c_new', type: 'circle', center: { x: 50, y: 90 }, radius: 5 },
      ],
    };
    const refreshed = refreshLiveWorksheet(withNew, gripScaled.id).entities.find(
      (e): e is TableEntity => e.id === gripScaled.id && e.type === 'table',
    )!;
    expect(refreshed.textHeight).toBeCloseTo(ws.textHeight * 0.5, 4);
    expect(refreshed.rowHeights[refreshed.rows - 1]).toBeCloseTo(gripScaled.rowHeights[1], 4);
  });

  it('4) Double-click & zoomed-in pick on tables and live worksheets open editing (even row >= 8 and near border)', () => {
    const doc = sampleDrawing();
    const tenRowTable: TableEntity = {
      ...makeBaseProps(doc),
      id: 'tbl10',
      type: 'table',
      position: { x: 0, y: 0 },
      rows: 10,
      cols: 3,
      colWidths: [30, 40, 50],
      rowHeights: Array(10).fill(10),
      cells: Array.from({ length: 10 }, (_, r) => [`R${r}`, 'A', 'B']),
      textHeight: 4,
      title: 'Parts',
    };
    doc.entities.push(tenRowTable);

    // Zoomed-in pick (zoom = 40 -> pickTol = 0.2 < 0.5) inside table must still hit the table!
    const insidePt = { x: 50, y: -25 };
    expect(entityDistanceToPoint(tenRowTable, insidePt, doc)).toBe(0);
    expect(pickBestEntity(doc, insidePt, 0.2)?.id).toBe(tenRowTable.id);

    // Double-click on row 9 (0-indexed 9, beyond the old 8-row limit) opens editing!
    const titleH = 4 * TABLE_TITLE_ROW;
    expect(doubleClickEditFor(tenRowTable, doc, { x: 10, y: -titleH - 95 }, 1)).toEqual({
      kind: 'cell',
      row: 9,
      col: 0,
    });
    // Double-click just on the top/left border (within tol) still opens editing!
    expect(doubleClickEditFor(tenRowTable, doc, { x: -0.4, y: 0.3 }, 1)).toEqual({
      kind: 'field',
      field: 'title',
    });

    // Bidirectional Live Worksheet edit updates bound entity and keeps scale
    const ws = scaleEntity(
      createLiveWorksheet(doc, { x: 200, y: 0 }, { title: 'WS', columns: ['Type', 'Layer', 'Length', 'Area'] }),
      { x: 200, y: 0 },
      0.5,
    ) as TableEntity;
    const wsDoc: CadDocument = { ...doc, entities: [...doc.entities, ws] };
    const edited = editLiveWorksheetCell(wsDoc, ws.id, 1, 1, 'MY_LAYER');
    expect(edited.updatedEntityId).toBeTruthy();
    const afterWs = edited.doc.entities.find((e): e is TableEntity => e.id === ws.id && e.type === 'table')!;
    expect(afterWs.cells[1][1]).toBe('MY_LAYER');
    expect(afterWs.textHeight).toBeCloseTo(ws.textHeight, 6);
  });

  it('5) Existing saved tables do not change on open; DXF, DWG, SVG and PDF match screen layout', async () => {
    const doc = createBlankDocument();
    const legacy: TableEntity = {
      ...makeBaseProps(doc),
      id: 'legacy_tbl',
      type: 'table',
      position: { x: 10, y: 80 },
      rows: 2,
      cols: 2,
      colWidths: [45, 35],
      rowHeights: [12, 12],
      cells: [
        ['ITEM', 'QTY'],
        ['BOLT', '4'],
      ],
      textHeight: 3.5,
      title: 'PARTS',
    };
    doc.entities.push(legacy);

    // .f2d roundtrip keeps exact stored geometry unchanged
    const reopened = deserializeProject(serializeProject(doc));
    const reopenedTbl = reopened.entities.find((e): e is TableEntity => e.id === 'legacy_tbl' && e.type === 'table')!;
    expect(reopenedTbl.colWidths).toEqual([45, 35]);
    expect(reopenedTbl.rowHeights).toEqual([12, 12]);
    expect(reopenedTbl.textHeight).toBe(3.5);
    expect(reopenedTbl.position).toEqual({ x: 10, y: 80 });

    // DXF export & re-import matches screen: centered title, same bbox, same text heights
    const screenBox = entityBBox(legacy, doc);
    const dxfDoc = parseDxf(writeDxf(doc), 'table.dxf');
    const dxfTitle = dxfDoc.entities.find((e) => e.type === 'text' && e.text === 'PARTS');
    expect(dxfTitle).toBeTruthy();
    if (dxfTitle?.type === 'text') {
      expect(dxfTitle.align).toBe('center');
      expect(dxfTitle.position.x).toBeCloseTo(legacy.position.x + (45 + 35) * 0.5, 3);
      expect(dxfTitle.height).toBeCloseTo(3.5 * TABLE_TITLE_SCALE, 3);
    }
    const dxfLines = dxfDoc.entities.filter((e) => e.type === 'line');
    const xs = dxfLines.flatMap((l) => (l.type === 'line' ? [l.p1.x, l.p2.x] : []));
    const ys = dxfLines.flatMap((l) => (l.type === 'line' ? [l.p1.y, l.p2.y] : []));
    expect(Math.min(...xs)).toBeCloseTo(screenBox.minX, 3);
    expect(Math.max(...xs)).toBeCloseTo(screenBox.maxX, 3);
    expect(Math.min(...ys)).toBeCloseTo(screenBox.minY, 3);
    expect(Math.max(...ys)).toBeCloseTo(screenBox.maxY, 3);

    // DWG R2000 export & re-import matches screen: centered title, same bbox, same text heights
    const dwgBytes = writeDwgR2000(doc);
    expect(dwgBytes.byteLength).toBeGreaterThan(200);
    const { doc: dwgDoc } = await parseDwg(dwgBytes, 'table.dwg');
    const dwgTitle = dwgDoc.entities.find((e) => e.type === 'text' && e.text === 'PARTS');
    expect(dwgTitle).toBeTruthy();
    if (dwgTitle?.type === 'text') {
      expect(dwgTitle.align).toBe('center');
      expect(dwgTitle.height).toBeCloseTo(3.5 * TABLE_TITLE_SCALE, 3);
    }
    const dwgLines = dwgDoc.entities.filter((e) => e.type === 'line');
    const dxs = dwgLines.flatMap((l) => (l.type === 'line' ? [l.p1.x, l.p2.x] : []));
    const dys = dwgLines.flatMap((l) => (l.type === 'line' ? [l.p1.y, l.p2.y] : []));
    expect(Math.min(...dxs)).toBeCloseTo(screenBox.minX, 3);
    expect(Math.max(...dxs)).toBeCloseTo(screenBox.maxX, 3);
    expect(Math.min(...dys)).toBeCloseTo(screenBox.minY, 3);
    expect(Math.max(...dys)).toBeCloseTo(screenBox.maxY, 3);

    // SVG & PDF include the table text cleanly
    const svg = exportDocumentToSvg(doc);
    expect(svg).toContain('PARTS');
    expect(svg).toContain('BOLT');
    const pdfBytes = exportDocumentToPdf(doc, doc.layouts[0]);
    const pdfStr = new TextDecoder('latin1').decode(pdfBytes);
    expect(pdfStr).toContain('PARTS');
    expect(pdfStr).toContain('BOLT');
  });
});
