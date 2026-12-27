import { describe, expect, it } from 'vitest';
import {
  aciToHex,
  darkenLightPlotColor,
  bindXrefGroup,
  bindXrefIntoDocument,
  createBlankDocument,
  createXrefWithLinetypes,
  detachXrefGroup,
  hexToRgb,
  layerDeleteForce,
  layerDeleteToZero,
  layerMerge,
  makeBaseProps,
  purgeDocument,
  reloadXrefEntity,
  renameNamedObject,
  renameXrefGroup,
  saveLayerState,
  viewportDocument,
  xrefLayerSnapshot,
  type CadDocument,
  type CadEntity,
  type CadUnit,
  type Layer,
  type PaperViewport,
  type TableEntity,
  type XrefEntity,
} from '@core/index';
import { commandHistoryLine } from '@core/commandDisplay';
import { loadAppLanguage, type AppLanguage } from '@core/i18n';
import { handleCommandInput, startCommand } from '../../engine/commandRunner';
import { runAutoLisp } from '../scripting/lisp';
import { exportMultiLayoutPdf } from '../export/multiPagePdf';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { parseDxf, writeDxf } from '../dxf/index';
import { parseDwg } from '../dwg/reader';
import { serializeDrawingDwg } from '../export/drawingDwg';

/**
 * xbind-visningsfelt-lag-01:
 * A layer hidden or overridden in a viewport must stay hidden/overridden when its name changes
 * (XBIND Bind/Insert, RENAME, LAYMRG, LISP entmod, XREF rename/reload), and deleting/purging/detaching
 * a layer must clean viewport/state lists so a newly created layer with the same name is never hidden
 * by a stale entry.
 */

const pt = (x: number, y: number) => ({ x, y });

const makeLayer = (name: string, aci: number, extra: Partial<Layer> = {}): Layer => ({
  name,
  color: aciToHex(aci),
  colorAci: aci,
  linetype: 'CONTINUOUS',
  lineweight: 0.25,
  visible: true,
  frozen: false,
  locked: false,
  printable: true,
  ...extra,
});

const makeLine = (doc: CadDocument, id: string, layerName: string, x: number, len: number): CadEntity =>
  ({
    ...makeBaseProps(doc),
    id,
    type: 'line',
    layer: layerName,
    color: 'BYLAYER',
    linetype: 'BYLAYER',
    lineweight: -1,
    p1: pt(x, 0),
    p2: pt(x, len),
  }) as CadEntity;

function runCmd(
  doc: CadDocument,
  cmd: string,
  selectedIds: string[],
  ...inputs: string[]
): { doc: CadDocument; logs: string[]; pushUndo: boolean } {
  const logs: string[] = [];
  let cur = doc;
  let pushUndo = false;
  let res = startCommand(cmd, cur, new Set(selectedIds));
  if (res.logs) logs.push(...res.logs);
  if (res.pushUndo) pushUndo = true;
  if (res.docPatch) cur = res.docPatch(cur);
  let state = res.nextState;
  for (const inp of inputs) {
    if (!state) break;
    res = handleCommandInput(state, inp, cur, null, 2);
    if (res.logs) logs.push(...res.logs);
    if (res.pushUndo) pushUndo = true;
    if (res.docPatch) cur = res.docPatch(cur);
    state = res.nextState;
  }
  return { doc: cur, logs, pushUndo };
}

function pdfStrokeOp(hex: string): string {
  return hexToRgb(hex).map((v) => Number((v / 255).toFixed(3)).toString()).join(' ') + ' RG';
}

function sheetPdfText(doc: CadDocument, layoutIndex = 0): string {
  return new TextDecoder('latin1').decode(exportMultiLayoutPdf(doc, [doc.layouts[layoutIndex].id]));
}

function countPdfColorStrokes(doc: CadDocument, aci: number, layoutIndex = 0): number {
  const pdf = sheetPdfText(doc, layoutIndex);
  const source = aciToHex(aci);
  const token = pdfStrokeOp(doc.layouts[layoutIndex].autoDarkenLightColors === false ? source : darkenLightPlotColor(source));
  return pdf.split(token).length - 1;
}

const UNIT_SCALE: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/** Exact reproduction of finde-fejl-20261226-0308 (xref.cjs): VP1 hides Main, VP2 hides x|Pipe. */
function makeBugHuntScene(unit: CadUnit = 'mm'): { doc: CadDocument; xrefId: string } {
  const k = UNIT_SCALE[unit];
  let host = createBlankDocument('host', 'mm');
  const vp = (x: number, twist: number): PaperViewport => ({
    id: `V${x}`,
    x,
    y: 40,
    width: 100,
    height: 100,
    camera: { x: 10, y: 15, zoom: 1 },
    scale: 1,
    viewTwistAngle: twist,
    locked: false,
    frozenLayers: [],
    ...(twist ? { clipPolygon: [pt(x + 8, 45), pt(x + 92, 45), pt(x + 85, 135), pt(x + 15, 135)] } : {}),
  });
  host.layouts = [
    { ...host.layouts[0], name: 'S1', viewports: [vp(12, 0), vp(145, Math.PI / 6)] },
    { ...host.layouts[1], name: 'S2', viewports: [{ ...vp(20, 0), id: 'S2V1', frozenLayers: ['x|Pipe'] }] },
  ];
  host.layers = [...host.layers.filter((l) => l.name === '0'), makeLayer('Main', 1)];
  host.entities = [makeLine(host, 'h-main', 'Main', 0, 20)];

  const ref = createBlankDocument('x', unit);
  ref.layers = [...ref.layers.filter((l) => l.name === '0'), makeLayer('Pipe', 3), makeLayer('Wall', 5)];
  ref.entities = [makeLine(ref, 'r-pipe', 'Pipe', 10 / k, 30 / k), makeLine(ref, 'r-wall', 'Wall', 20 / k, 25 / k)];

  const { xref } = createXrefWithLinetypes(host, ref, 'x.dxf', pt(0, 0), k);
  host = { ...host, entities: [...host.entities, xref] };

  // VPLAYER: hide Main in VP 1, hide x|Pipe in VP 2
  const sheetId = host.layouts[0].id;
  host = { ...runCmd({ ...host, activeSpace: sheetId }, 'VPLAYER', [], '1', 'Main,,hide', '').doc, activeSpace: 'model' };
  host = { ...runCmd({ ...host, activeSpace: sheetId }, 'VPLAYER', [], '2', 'x|Pipe,,hide', '').doc, activeSpace: 'model' };
  return { doc: host, xrefId: xref.id };
}

describe('xbind-visningsfelt-lag-01 · viewport & layer-name consistency', () => {
  it('Req 1 + 5: XBIND Bind and Insert keep x|Pipe hidden across all sheets, all 5 units, PDF, F2D, DXF, DWG and single Undo', async () => {
    for (const unit of ['mm', 'in', 'ft', 'cm', 'm'] as const) {
      const { doc: before, xrefId } = makeBugHuntScene(unit);
      const beforeSnapshot = JSON.stringify(before);
      // Before binding: green Pipe (ACI 3) prints once on S1 (VP1 only, hidden in VP2) and 0 times on S2
      expect(countPdfColorStrokes(before, 3, 0), `${unit} before S1`).toBe(1);
      expect(countPdfColorStrokes(before, 3, 1), `${unit} before S2`).toBe(0);
      expect(countPdfColorStrokes(before, 1, 0), `${unit} before Main`).toBe(1);
      expect(countPdfColorStrokes(before, 5, 0), `${unit} before Wall`).toBe(2);

      for (const [opt, expectedLayer] of [
        ['B', 'x$0$Pipe'],
        ['I', 'Pipe'],
      ] as const) {
        const res = runCmd(before, 'XBIND', [xrefId], opt);
        // Single Undo step: command requests pushUndo and never mutates the previous doc snapshot
        expect(res.pushUndo, `${unit} ${opt} pushUndo`).toBe(true);
        expect(JSON.stringify(before), `${unit} ${opt} immutable for Undo`).toBe(beforeSnapshot);

        const bound = res.doc;
        expect(bound.layouts[0].viewports![1].frozenLayers, `${unit} ${opt} S1 VP2`).toEqual([expectedLayer]);
        expect(bound.layouts[1].viewports![0].frozenLayers, `${unit} ${opt} S2 VP1`).toEqual([expectedLayer]);
        expect(countPdfColorStrokes(bound, 3, 0), `${unit} ${opt} PDF S1`).toBe(1);
        expect(countPdfColorStrokes(bound, 3, 1), `${unit} ${opt} PDF S2`).toBe(0);

        if (unit === 'mm' || unit === 'in') {
          const f2d = deserializeProject(serializeProject(bound), 'out.f2d');
          expect(countPdfColorStrokes(f2d, 3, 0), `${unit} ${opt} F2D S1`).toBe(1);
          expect(countPdfColorStrokes(f2d, 3, 1), `${unit} ${opt} F2D S2`).toBe(0);
          expect(f2d.layouts[0].viewports![1].frozenLayers).toEqual([expectedLayer]);

          const dxf = parseDxf(writeDxf(bound, { xrefsAsBlocks: true }), 'out.dxf');
          expect(countPdfColorStrokes(dxf, 3, 0), `${unit} ${opt} DXF S1`).toBe(1);
          expect(countPdfColorStrokes(dxf, 3, 1), `${unit} ${opt} DXF S2`).toBe(0);
          expect(dxf.layouts[0].viewports![1].frozenLayers).toEqual([expectedLayer]);

          const dwg = (await parseDwg(serializeDrawingDwg(bound).bytes, 'out.dwg')).doc;
          expect(countPdfColorStrokes(dwg, 3, 0), `${unit} ${opt} DWG S1`).toBe(1);
          expect(countPdfColorStrokes(dwg, 3, 1), `${unit} ${opt} DWG S2`).toBe(0);
          expect(dwg.layouts[0].viewports![1].frozenLayers).toEqual([expectedLayer]);
        }
      }
    }
  });

  it('Req 1 + 5: XBIND preserves per-viewport color, linetype, lineweight and transparency overrides in PDF, F2D, DXF and DWG', async () => {
    const { doc: base, xrefId } = makeBugHuntScene('mm');
    const override = { color: '#ff00ff', linetype: 'DASHED' as const, lineweight: 0.7, transparency: 0.5 };
    const withOv: CadDocument = {
      ...base,
      layouts: base.layouts.map((l, i) =>
        i === 0
          ? {
              ...l,
              viewports: l.viewports!.map((v, vi) => (vi === 0 ? { ...v, layerOverrides: { 'x|Wall': override } } : v)),
            }
          : l,
      ),
    };
    const beforePdf = sheetPdfText(withOv, 0);
    expect(beforePdf).toContain('/ExtGState');
    expect(beforePdf).toContain('/ca 0.5 /CA 0.5');

    for (const [mode, target] of [
      ['bind', 'x$0$Wall'],
      ['insert', 'Wall'],
    ] as const) {
      const next = bindXrefGroup(withOv, xrefId, mode);
      const vp1 = next.layouts[0].viewports![0];
      expect(vp1.layerOverrides?.[target], mode).toEqual(override);
      expect(vp1.layerOverrides?.['x|Wall'], mode).toBeUndefined();

      const vpDoc = viewportDocument(next, vp1);
      const effective = vpDoc.layers.find((l) => l.name === target);
      expect(effective?.color, mode).toBe('#ff00ff');
      expect(effective?.linetype, mode).toBe('DASHED');
      expect(effective?.lineweight, mode).toBe(0.7);
      expect(effective?.transparency, mode).toBe(0.5);

      const afterPdf = sheetPdfText(next, 0);
      expect(afterPdf, `${mode} PDF transparency`).toContain('/ca 0.5 /CA 0.5');

      const f2d = deserializeProject(serializeProject(next), 'ov.f2d');
      expect(f2d.layouts[0].viewports![0].layerOverrides?.[target], `${mode} f2d`).toEqual(override);
      expect(sheetPdfText(f2d, 0), `${mode} f2d PDF`).toContain('/ca 0.5 /CA 0.5');

      const dxf = parseDxf(writeDxf(next, { xrefsAsBlocks: true }), 'ov.dxf');
      expect(dxf.layouts[0].viewports![0].layerOverrides?.[target], `${mode} dxf`).toEqual(override);
      expect(sheetPdfText(dxf, 0), `${mode} dxf PDF`).toContain('/ca 0.5 /CA 0.5');

      const dwg = (await parseDwg(serializeDrawingDwg(next).bytes, 'ov.dwg')).doc;
      expect(dwg.layouts[0].viewports![0].layerOverrides?.[target], `${mode} dwg`).toEqual(override);
      expect(sheetPdfText(dwg, 0), `${mode} dwg PDF`).toContain('/ca 0.5 /CA 0.5');
    }
  });

  it('Req 1: multiple insertions of one Xref and nested Xrefs keep viewport freezes cleanly', () => {
    const { doc: base, xrefId } = makeBugHuntScene('mm');
    const first = base.entities.find((e): e is XrefEntity => e.id === xrefId)!;
    const second: XrefEntity = { ...first, id: 'xref-copy-2', position: pt(40, 0) };
    const twoInsertions: CadDocument = { ...base, entities: [...base.entities, second] };

    // Binding only ONE insertion keeps x|Pipe for the remaining insertion AND adds x$0$Pipe for the bound one
    const halfBound = bindXrefIntoDocument(twoInsertions, xrefId, 'bind');
    expect(halfBound.layouts[0].viewports![1].frozenLayers).toEqual(['x|Pipe', 'x$0$Pipe']);

    // bindXrefGroup binds both insertions and leaves only x$0$Pipe (no stale x|Pipe)
    const groupBound = bindXrefGroup(twoInsertions, xrefId, 'bind');
    expect(groupBound.layouts[0].viewports![1].frozenLayers).toEqual(['x$0$Pipe']);

    // Nested Xref: outer attaches inner (which has Pipe -> inner|Pipe)
    let outer = createBlankDocument('outer', 'mm');
    const inner = createBlankDocument('inner', 'mm');
    inner.layers = [...inner.layers.filter((l) => l.name === '0'), makeLayer('Pipe', 3)];
    inner.entities = [makeLine(inner, 'in-pipe', 'Pipe', 5, 20)];
    const { xref: innerRef } = createXrefWithLinetypes(outer, inner, 'inner.dxf', pt(0, 0), 1);
    outer = { ...outer, entities: [...outer.entities, innerRef] };

    let host = createBlankDocument('host-nested', 'mm');
    host.layouts = [{ ...host.layouts[0], name: 'S1', viewports: [{ id: 'vp1', x: 10, y: 40, width: 100, height: 100, camera: { x: 5, y: 10, zoom: 1 }, scale: 1, locked: false, frozenLayers: ['inner|Pipe'] }] }];
    const { xref: outerRef } = createXrefWithLinetypes(host, outer, 'outer.dxf', pt(0, 0), 1);
    host = { ...host, entities: [...host.entities, outerRef] };

    const nestedBind = bindXrefGroup(host, outerRef.id, 'bind');
    expect(nestedBind.layouts[0].viewports![0].frozenLayers).toEqual(['inner$0$Pipe']);
    const nestedInsert = bindXrefGroup(host, outerRef.id, 'insert');
    expect(nestedInsert.layouts[0].viewports![0].frozenLayers).toEqual(['Pipe']);
  });

  it('Req 3: XBIND Insert collision rule (hidden wins + user notice in all 13 languages, host override wins per property)', async () => {
    const { doc: base, xrefId } = makeBugHuntScene('mm');
    // Host has PIPE (uppercase) visible in VP2, while x|Pipe is hidden in VP2; host has WALL hidden in VP1 with red color, while x|Wall is visible in VP1 with 0.7 lineweight & 0.4 transparency
    const withHost: CadDocument = {
      ...base,
      layers: [...base.layers, makeLayer('PIPE', 2), makeLayer('WALL', 6)],
      entities: [...base.entities, makeLine(base, 'h-pipe', 'PIPE', -10, 15)],
      layouts: base.layouts.map((l, i) =>
        i === 0
          ? {
              ...l,
              viewports: l.viewports!.map((v, vi) =>
                vi === 0
                  ? {
                      ...v,
                      frozenLayers: [...v.frozenLayers, 'WALL'],
                      layerOverrides: {
                        WALL: { color: '#ff0000' },
                        'x|Wall': { color: '#00ff00', lineweight: 0.7, transparency: 0.4 },
                      },
                    }
                  : v,
              ),
            }
          : l,
      ),
    };

    const res = runCmd(withHost, 'XBIND', [xrefId], 'I');
    const vp1 = res.doc.layouts[0].viewports![0];
    const vp2 = res.doc.layouts[0].viewports![1];

    // Hidden wins in VP2: PIPE is now hidden so x|Pipe does not pop up
    expect(vp2.frozenLayers).toEqual(['PIPE']);
    // Host WALL stays hidden in VP1; host color wins, non-conflicting lineweight & transparency inherited
    expect(vp1.frozenLayers).toContain('WALL');
    expect(vp1.layerOverrides?.WALL).toEqual({ color: '#ff0000', lineweight: 0.7, transparency: 0.4 });
    expect(vp1.layerOverrides?.['x|Wall']).toBeUndefined();

    // Both conflict notices logged and translated in all 13 UI languages
    const pipeNotice = res.logs.find((l) => l.includes('PIPE') && l.includes('x|Pipe'));
    const wallNotice = res.logs.find((l) => l.includes('WALL') && l.includes('x|Wall'));
    expect(pipeNotice).toBeDefined();
    expect(wallNotice).toBeDefined();
    const langs: AppLanguage[] = ['da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'];
    await Promise.all(langs.map((l) => loadAppLanguage(l)));
    for (const lang of langs) {
      expect(commandHistoryLine(pipeNotice!, lang), `${lang} pipeNotice`).not.toBe(pipeNotice);
      expect(commandHistoryLine(wallNotice!, lang), `${lang} wallNotice`).not.toBe(wallNotice);
    }
  });

  it('Req 4: Deleting (LAYDEL, Layer Manager delete), purging or detaching cleans lists so recreated layers are visible', () => {
    const { doc: base, xrefId } = makeBugHuntScene('mm');
    const tbl: TableEntity = {
      ...makeBaseProps(base),
      id: 't1',
      type: 'table',
      layer: '0',
      position: pt(0, 0),
      rows: 1,
      cols: 1,
      colWidths: [10],
      rowHeights: [5],
      cells: [['A']],
      textHeight: 2,
      worksheetBinding: { filterLayer: 'Main', columns: ['id'], bidirectional: false, rowEntityIds: [] },
    };
    let doc = saveLayerState(base, 'Before');
    doc = {
      ...doc,
      entities: [...doc.entities, tbl],
      preIsolateLayers: [...doc.layers.map((l) => ({ ...l })), ...xrefLayerSnapshot(doc)],
      settings: { ...doc.settings, dimLayer: 'Main' },
      layouts: doc.layouts.map((l, i) =>
        i === 0
          ? {
              ...l,
              viewports: l.viewports!.map((v, vi) =>
                vi === 0 ? { ...v, layerOverrides: { Main: { color: '#ff0000' } } } : v,
              ),
            }
          : l,
      ),
    };

    // LAYDEL cleans frozenLayers, layerOverrides, layerStates, preIsolateLayers, dimLayer and filterLayer
    const deleted = layerDeleteForce(doc, 'Main');
    expect(deleted.layouts[0].viewports![0].frozenLayers).not.toContain('Main');
    expect(deleted.layouts[0].viewports![0].layerOverrides?.Main).toBeUndefined();
    expect(deleted.layerStates?.[0].layers.some((l) => l.name === 'Main')).toBe(false);
    expect(deleted.preIsolateLayers?.some((l) => l.name === 'Main')).toBe(false);
    expect(deleted.settings.dimLayer).toBeUndefined();
    expect((deleted.entities.find((e) => e.id === 't1') as TableEntity).worksheetBinding?.filterLayer).toBeUndefined();

    // Recreating a layer named "Main" must NOT be hidden by the old viewport list
    const recreated: CadDocument = {
      ...deleted,
      layers: [...deleted.layers, makeLayer('Main', 1)],
      entities: [...deleted.entities, makeLine(deleted, 'h-main-new', 'Main', 0, 20)],
    };
    expect(countPdfColorStrokes(recreated, 1, 0)).toBe(2); // visible in BOTH VP1 and VP2!

    // Layer Manager delete (layerDeleteToZero): moves entities to 0, prunes Main, and NEVER freezes layer 0!
    const deletedToZero = layerDeleteToZero(doc, 'Main');
    expect(deletedToZero.entities.find((e) => e.id === 'h-main')?.layer).toBe('0');
    expect(deletedToZero.layouts[0].viewports![0].frozenLayers).not.toContain('Main');
    expect(deletedToZero.layouts[0].viewports![0].frozenLayers).not.toContain('0');
    expect(deletedToZero.layouts[0].viewports![0].layerOverrides?.Main).toBeUndefined();
    expect(deletedToZero.layerStates?.[0].layers.some((l) => l.name === 'Main')).toBe(false);
    expect(deletedToZero.settings.dimLayer).toBeUndefined();

    // PURGE of an unused frozen layer cleans viewport lists and layerStates
    let unusedDoc = createBlankDocument('PurgeVp', 'mm');
    unusedDoc.layers = [...unusedDoc.layers, makeLayer('TempLayer', 3)];
    unusedDoc.layouts = [
      {
        ...unusedDoc.layouts[0],
        viewports: [
          {
            id: 'vp1',
            x: 10,
            y: 40,
            width: 100,
            height: 100,
            camera: { x: 0, y: 0, zoom: 1 },
            scale: 1,
            locked: false,
            frozenLayers: ['TempLayer'],
            layerOverrides: { TempLayer: { color: '#00ff00' } },
          },
        ],
      },
    ];
    unusedDoc = saveLayerState(unusedDoc, 'S');
    const purged = purgeDocument(unusedDoc).doc;
    expect(purged.layers.some((l) => l.name === 'TempLayer')).toBe(false);
    expect(purged.layouts[0].viewports![0].frozenLayers).not.toContain('TempLayer');
    expect(purged.layouts[0].viewports![0].layerOverrides?.TempLayer).toBeUndefined();
    expect(purged.layerStates?.[0].layers.some((l) => l.name === 'TempLayer')).toBe(false);

    // DETACH Xref cleans its x|* viewport lists, layerStates and preIsolateLayers across all sheets
    const detached = detachXrefGroup(doc, xrefId);
    expect(detached.layouts[0].viewports![1].frozenLayers).not.toContain('x|Pipe');
    expect(detached.layouts[1].viewports![0].frozenLayers).not.toContain('x|Pipe');
    expect(detached.preIsolateLayers?.some((l) => l.name === 'x|Pipe')).toBe(false);
  });

  it('Req 2: RENAME, LISP entmod, LAYMRG, LAYISO/preIsolateLayers, XREF rename and XREF reload update every layer-name reference', () => {
    const { doc: base, xrefId } = makeBugHuntScene('mm');
    const tbl: TableEntity = {
      ...makeBaseProps(base),
      id: 't1',
      type: 'table',
      layer: '0',
      position: pt(0, 0),
      rows: 1,
      cols: 1,
      colWidths: [10],
      rowHeights: [5],
      cells: [['A']],
      textHeight: 2,
      worksheetBinding: { filterLayer: 'Main', columns: ['id'], bidirectional: false, rowEntityIds: [] },
    };
    const withAll: CadDocument = {
      ...saveLayerState({ ...base, entities: [...base.entities, tbl], settings: { ...base.settings, dimLayer: 'Main' } }, 'S1'),
      preIsolateLayers: [...base.layers.map((l) => ({ ...l })), ...xrefLayerSnapshot(base)],
      layouts: base.layouts.map((l, i) =>
        i === 0
          ? {
              ...l,
              viewports: l.viewports!.map((v, vi) =>
                vi === 0 ? { ...v, layerOverrides: { Main: { color: '#abcdef', transparency: 0.3 } } } : v,
              ),
            }
          : l,
      ),
    };

    // 1. RENAME updates viewports, layerStates, preIsolateLayers, dimLayer, worksheetBinding.filterLayer
    const rn = renameNamedObject(withAll, 'layer', 'Main', 'Plan');
    expect(rn.ok).toBe(true);
    if (!rn.ok) return;
    expect(rn.doc.layouts[0].viewports![0].frozenLayers).toEqual(['Plan']);
    expect(rn.doc.layouts[0].viewports![0].layerOverrides?.Plan).toEqual({ color: '#abcdef', transparency: 0.3 });
    expect(rn.doc.layerStates?.[0].layers.some((l) => l.name === 'Plan')).toBe(true);
    expect(rn.doc.preIsolateLayers?.some((l) => l.name === 'Plan')).toBe(true);
    expect(rn.doc.settings.dimLayer).toBe('Plan');
    expect((rn.doc.entities.find((e) => e.id === 't1') as TableEntity).worksheetBinding?.filterLayer).toBe('Plan');

    // 2. LISP entmod layer rename uses the same shared remapper (updates layerOverrides, dimLayer, filterLayer, preIsolateLayers)
    const lispRes = runAutoLisp(
      `(entmod (subst (cons 2 "PlanLisp") (assoc 2 (entget (tblobjname "LAYER" "Main"))) (entget (tblobjname "LAYER" "Main"))))`,
      withAll,
    );
    expect(lispRes.doc.layouts[0].viewports![0].frozenLayers).toEqual(['PlanLisp']);
    expect(lispRes.doc.layouts[0].viewports![0].layerOverrides?.PlanLisp).toEqual({ color: '#abcdef', transparency: 0.3 });
    expect(lispRes.doc.settings.dimLayer).toBe('PlanLisp');
    expect((lispRes.doc.entities.find((e) => e.id === 't1') as TableEntity).worksheetBinding?.filterLayer).toBe('PlanLisp');
    expect(lispRes.doc.preIsolateLayers?.some((l) => l.name === 'PlanLisp')).toBe(true);

    // 3. LAYMRG keeps the target layer's own viewport/state/isolation settings and removes source entries,
    // while moving dimLayer, worksheetBinding.filterLayer, currentLayer, attributes, blocks and entities to target
    const withTarget: CadDocument = {
      ...withAll,
      layers: [...withAll.layers, makeLayer('Target', 4)],
      layerStates: withAll.layerStates?.map((ls) => ({ ...ls, layers: [...ls.layers, makeLayer('Target', 4, { locked: true })] })),
      preIsolateLayers: [...(withAll.preIsolateLayers ?? []), makeLayer('Target', 4, { visible: true })],
      layouts: withAll.layouts.map((l, i) =>
        i === 0
          ? {
              ...l,
              viewports: l.viewports!.map((v, vi) =>
                vi === 0
                  ? {
                      ...v,
                      layerOverrides: {
                        ...v.layerOverrides,
                        Target: { color: '#112233', linetype: 'CENTER', lineweight: 0.5, transparency: 0.2 },
                      },
                    }
                  : v,
              ),
            }
          : l,
      ),
    };
    const merged = layerMerge(withTarget, 'Main', 'Target');
    expect(merged.layouts[0].viewports![0].frozenLayers).toEqual([]);
    expect(merged.layouts[0].viewports![0].layerOverrides).toEqual({
      Target: { color: '#112233', linetype: 'CENTER', lineweight: 0.5, transparency: 0.2 },
    });
    expect(merged.layerStates?.[0].layers.some((l) => l.name === 'Main')).toBe(false);
    expect(merged.layerStates?.[0].layers.find((l) => l.name === 'Target')?.locked).toBe(true);
    expect(merged.preIsolateLayers?.some((l) => l.name === 'Main')).toBe(false);
    expect(merged.preIsolateLayers?.find((l) => l.name === 'Target')?.visible).toBe(true);
    expect(merged.settings.dimLayer).toBe('Target');
    expect((merged.entities.find((e) => e.id === 't1') as TableEntity).worksheetBinding?.filterLayer).toBe('Target');

    // 4. LAYISO captures the layer snapshot and XBIND updates x|Pipe -> x$0$Pipe in it
    const isoDoc = runCmd(base, 'LAYISO', ['h-main']).doc;
    expect(isoDoc.layerIsolation?.layers?.some((l) => l.name === 'x|Pipe')).toBe(true);
    const isoBound = bindXrefGroup(isoDoc, xrefId, 'bind');
    expect(isoBound.layerIsolation?.layers?.some((l) => l.name === 'x$0$Pipe')).toBe(true);
    expect(isoBound.layerIsolation?.layers?.some((l) => l.name === 'x|Pipe')).toBe(false);

    // 5. XREF rename updates x|Pipe -> arch|Pipe in viewports and preIsolateLayers
    const renamedXref = renameXrefGroup(withAll, xrefId, 'arch');
    expect(renamedXref.layouts[0].viewports![1].frozenLayers).toEqual(['arch|Pipe']);
    expect(renamedXref.layouts[1].viewports![0].frozenLayers).toEqual(['arch|Pipe']);
    expect(renamedXref.preIsolateLayers?.some((l) => l.name === 'arch|Pipe')).toBe(true);

    // 6. XREF reload removes deleted layer x|Pipe and updates case x|Wall -> x|WALL
    const freshRef = createBlankDocument('x', 'mm');
    freshRef.layers = [...freshRef.layers.filter((l) => l.name === '0'), makeLayer('WALL', 5)];
    freshRef.entities = [makeLine(freshRef, 'r-wall2', 'WALL', 20, 25)];
    const withWallFrozen: CadDocument = {
      ...base,
      layouts: base.layouts.map((l, i) =>
        i === 0
          ? {
              ...l,
              viewports: l.viewports!.map((v, vi) =>
                vi === 1 ? { ...v, frozenLayers: ['x|Pipe', 'x|Wall'], layerOverrides: { 'x|Wall': { color: '#112233' }, 'x|Pipe': { color: '#445566' } } } : v,
              ),
            }
          : l,
      ),
    };
    const reloaded = reloadXrefEntity(withWallFrozen, xrefId, freshRef);
    const vp2 = reloaded.layouts[0].viewports![1];
    expect(vp2.frozenLayers).toEqual(['x|WALL']);
    expect(vp2.layerOverrides).toEqual({ 'x|WALL': { color: '#112233' } });
  });

  it('LAYMRG preserves target viewport/state/isolation settings in both directions, with multiple sources, two sheets, PDF and single Ctrl+Z', () => {
    const vp = (id: string, x: number, frozenLayers: string[], layerOverrides?: PaperViewport['layerOverrides']): PaperViewport => ({
      id,
      x,
      y: 40,
      width: 100,
      height: 100,
      camera: { x: 10, y: 15, zoom: 1 },
      scale: 1,
      locked: false,
      frozenLayers,
      ...(layerOverrides ? { layerOverrides } : {}),
    });

    const buildDoc = (): CadDocument => {
      let d = createBlankDocument('LaymrgTwoSheets', 'mm');
      d.layers = [
        ...d.layers.filter((l) => l.name === '0'),
        makeLayer('SrcHidden', 1),
        makeLayer('SrcVis', 3),
        makeLayer('TargetVis', 5),
        makeLayer('TargetHidden', 6),
      ];
      d.currentLayer = 'SrcHidden';
      d.settings = { ...d.settings, dimLayer: 'SrcHidden' };
      d.blocks = {
        BLK: {
          name: 'BLK',
          basePoint: pt(0, 0),
          entities: [makeLine(d, 'b-line', 'SrcHidden', 5, 10)],
          attDefs: [{ tag: 'T', prompt: 'T', defaultValue: 'v', position: pt(0, 0), height: 2.5, layer: 'SrcHidden' }],
        },
      };
      const tbl: TableEntity = {
        ...makeBaseProps(d),
        id: 'tbl-1',
        type: 'table',
        layer: '0',
        position: pt(0, 0),
        rows: 1,
        cols: 1,
        colWidths: [10],
        rowHeights: [5],
        cells: [['A']],
        textHeight: 2,
        worksheetBinding: { filterLayer: 'SrcHidden', columns: ['id'], bidirectional: false, rowEntityIds: [] },
      };
      d.entities = [
        makeLine(d, 'e-sh', 'SrcHidden', 0, 20),
        makeLine(d, 'e-sv', 'SrcVis', 10, 20),
        makeLine(d, 'e-tv', 'TargetVis', 20, 20),
        makeLine(d, 'e-th', 'TargetHidden', 30, 20),
        {
          ...makeBaseProps(d),
          id: 'ins-1',
          type: 'insert',
          layer: '0',
          blockName: 'BLK',
          position: pt(0, 0),
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          attributeOverrides: { T: { layer: 'SrcHidden' } },
        },
        tbl,
      ];
      // Two sheets:
      // S1 VP1: SrcHidden frozen & styled; TargetVis visible with its own override; TargetHidden frozen
      // S2 VP1: SrcHidden frozen; SrcVis styled; TargetVis visible; TargetHidden visible
      d.layouts = [
        {
          ...d.layouts[0],
          name: 'S1',
          viewports: [
            vp('s1v1', 20, ['SrcHidden', 'TargetHidden'], {
              SrcHidden: { color: '#ff0000', linetype: 'DASHED', lineweight: 0.7, transparency: 0.5 },
              TargetVis: { color: '#0066cc', linetype: 'CENTER', lineweight: 0.35, transparency: 0.25 },
            }),
          ],
        },
        {
          ...d.layouts[1],
          name: 'S2',
          viewports: [
            vp('s2v1', 20, ['SrcHidden'], {
              SrcVis: { color: '#22cc44', lineweight: 0.5 },
            }),
          ],
        },
      ];
      d = saveLayerState(d, 'Snap');
      d = { ...d, preIsolateLayers: d.layers.map((l) => ({ ...l })) };
      return d;
    };

    // Direction A: hidden source (SrcHidden) -> visible target (TargetVis)
    const docA = buildDoc();
    const snapA = JSON.stringify(docA);
    // Before merge: TargetVis (ACI 5 -> overridden #0066cc on S1, ACI 5 on S2) prints 1 line on S1 and 1 on S2
    expect(sheetPdfText(docA, 0).split(pdfStrokeOp('#0066cc')).length - 1).toBe(1);
    expect(countPdfColorStrokes(docA, 5, 1)).toBe(1);

    const resA = runCmd(docA, 'LAYMRG', ['e-sh'], 'TargetVis', 'Y');
    expect(resA.pushUndo).toBe(true);
    expect(JSON.stringify(docA)).toBe(snapA); // One Ctrl+Z restores everything cleanly
    const afterA = resA.doc;
    // TargetVis stays visible on S1 & S2 (never frozen by SrcHidden!) and keeps its own override; SrcHidden is gone
    expect(afterA.layouts[0].viewports![0].frozenLayers).toEqual(['TargetHidden']);
    expect(afterA.layouts[0].viewports![0].layerOverrides).toEqual({
      TargetVis: { color: '#0066cc', linetype: 'CENTER', lineweight: 0.35, transparency: 0.25 },
    });
    expect(afterA.layouts[1].viewports![0].frozenLayers).toEqual([]);
    expect(afterA.layerStates?.[0].layers.some((l) => l.name === 'SrcHidden')).toBe(false);
    expect(afterA.layerStates?.[0].layers.some((l) => l.name === 'TargetVis')).toBe(true);
    expect(afterA.preIsolateLayers?.some((l) => l.name === 'SrcHidden')).toBe(false);
    expect(afterA.preIsolateLayers?.some((l) => l.name === 'TargetVis')).toBe(true);
    // dimLayer, filterLayer, currentLayer, block entities, attDefs and attributeOverrides follow to TargetVis
    expect(afterA.currentLayer).toBe('TargetVis');
    expect(afterA.settings.dimLayer).toBe('TargetVis');
    expect((afterA.entities.find((e) => e.id === 'tbl-1') as TableEntity).worksheetBinding?.filterLayer).toBe('TargetVis');
    expect(afterA.blocks.BLK.entities[0].layer).toBe('TargetVis');
    expect(afterA.blocks.BLK.attDefs?.[0].layer).toBe('TargetVis');
    expect((afterA.entities.find((e) => e.id === 'ins-1') as Extract<CadEntity, { type: 'insert' }>).attributeOverrides?.T.layer).toBe('TargetVis');
    // PDF on S1 & S2: TargetVis keeps its existing line AND now also draws the merged line, block line & block attribute (4 strokes)
    expect(sheetPdfText(afterA, 0).split(pdfStrokeOp('#0066cc')).length - 1).toBe(4);
    expect(countPdfColorStrokes(afterA, 5, 1)).toBe(4);

    // Direction B: visible source (SrcVis) -> hidden target (TargetHidden)
    const docB = buildDoc();
    const resB = runCmd(docB, 'LAYMRG', ['e-sv'], 'TargetHidden', 'Y');
    expect(resB.pushUndo).toBe(true);
    const afterB = resB.doc;
    // TargetHidden stays frozen on S1 and visible on S2; SrcVis override removed on S2
    expect(afterB.layouts[0].viewports![0].frozenLayers).toEqual(['SrcHidden', 'TargetHidden']);
    expect(afterB.layouts[1].viewports![0].layerOverrides).toBeUndefined();
    // PDF: TargetHidden (ACI 6) stays completely hidden on S1 (0 strokes) and prints both lines on S2 (2 strokes)
    expect(countPdfColorStrokes(afterB, 6, 0)).toBe(0);
    expect(countPdfColorStrokes(afterB, 6, 1)).toBe(2);

    // Multiple sources at once (SrcHidden + SrcVis -> TargetVis) in one Undo step
    const docMulti = buildDoc();
    const snapMulti = JSON.stringify(docMulti);
    const resMulti = runCmd(docMulti, 'LAYMRG', ['e-sh', 'e-sv'], 'TargetVis', 'Y');
    expect(resMulti.pushUndo).toBe(true);
    expect(JSON.stringify(docMulti)).toBe(snapMulti);
    const afterMulti = resMulti.doc;
    expect(afterMulti.layers.some((l) => l.name === 'SrcHidden' || l.name === 'SrcVis')).toBe(false);
    expect(afterMulti.layouts[0].viewports![0].frozenLayers).toEqual(['TargetHidden']);
    expect(afterMulti.layouts[0].viewports![0].layerOverrides).toEqual({
      TargetVis: { color: '#0066cc', linetype: 'CENTER', lineweight: 0.35, transparency: 0.25 },
    });
    expect(afterMulti.layouts[1].viewports![0].frozenLayers).toEqual([]);
    expect(afterMulti.layouts[1].viewports![0].layerOverrides).toBeUndefined();
    // PDF: S1 draws TargetVis (original + e-sh + e-sv + BLK line + BLK attr = 5) in #0066cc; S2 draws 5 in ACI 5
    expect(sheetPdfText(afterMulti, 0).split(pdfStrokeOp('#0066cc')).length - 1).toBe(5);
    expect(countPdfColorStrokes(afterMulti, 5, 1)).toBe(5);
  });
});
