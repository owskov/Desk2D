/**
 * Regression tests for the `sheets_publish_packaging` preview review (RAPPORT §2–§4).
 * One `describe` per app bug so a failure names the report item it reopens.
 */
import { describe, expect, it } from 'vitest';
import { commandHistoryLine } from '@core/commandDisplay';
import { withTypedCommaMode } from '@core/coords';
import ribbonSource from '../components/Ribbon.tsx?raw';
import {
  createBlankDocument,
  explodeEntity,
  getFeatureForCommand,
  type CadDocument,
  type LayoutConfig,
  type PaperViewport,
} from '@core/index';
import {
  arrangeViewports,
  viewportsOffPaper,
  autoTileViewportRects,
  defaultPublishLayouts,
  isLayerHiddenInViewport,
  isPristineDefaultLayout,
  setLayerHiddenInViewport,
  paperDrawingArea,
  viewportOverlap,
  resolveSheetTitle,
  snapPaperPoint,
  computePaperSheetTransform,
  screenToPaperMm,
  paperMmToScreen,
  sheetScaleLabel,
} from '@core/paperSheet';
import { parseDwg, writeDwg } from '@dwg/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import {
  addDocumentToSheetSet,
  createETransmitPackageWithListing,
  createSheetSetProject,
  exportDocumentToSvg,
  exportMultiLayoutPdf,
  generateSheetSetTocTable,
  readDwgVersionMagic,
  readZipArchiveEntries,
  refreshSheetSetDocument,
  attachOpenDrawing,
  openDrawingMatch,
  isOpenDrawingDetached,
  isSheetSetModified,
  parseSheetSet,
  serializeSheetSet,
  serializeTemplate,
  serializeTemplateDwt,
  deserializeTemplate,
  deserializeProject,
  serializeProject,
} from '@export/index';
import { describeDwgVersion, exportDwgExchange } from '@export/dwgExchange';
import { viewportFitBox } from '../libs/renderer/canvasRenderer';
import { parseDecimalDraft } from '../components/DecimalInput';
import { parseNumberDraft } from '../components/numberInputModel';
import { normalizeHexColor } from '../components/ColorHexInput';
import { resolveSheetsSection } from '../components/SheetsDialog';
import { packageDxfArrayNotice, resolvePackageMode } from '../components/PackageExportDialog';
import { computeCommandPreview, handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from './commandRunner';
import { createPlaceEntitiesState, sheetCommandCancelResult, SHEET_PAPER_SPACE_SAFE_COMMANDS } from './sheetCommands';

function vp(id: string, over: Partial<PaperViewport> = {}): PaperViewport {
  return {
    id,
    x: 20,
    y: 40,
    width: 150,
    height: 100,
    camera: { x: 0, y: 0, zoom: 1 },
    scale: 50,
    locked: false,
    frozenLayers: [],
    ...over,
  };
}

function docWithViewports(count: number, activeOnSheet = true): CadDocument {
  const d = createBlankDocument('Anneks', 'mm');
  const layouts: LayoutConfig[] = d.layouts.map((l, i) =>
    i === 0 ? { ...l, name: 'A3 Oversigt', viewports: Array.from({ length: count }, (_, k) => vp(`vp${k + 1}`)) } : l,
  );
  const layers = d.layers.some((l) => l.name === 'WALLS') ? d.layers : [...d.layers, { ...d.layers[0], name: 'WALLS' }];
  return { ...d, layers, layouts, activeSpace: activeOnSheet ? layouts[0].id : 'model' };
}

function apply(doc: CadDocument, res: { docPatch?: (d: CadDocument) => CadDocument }): CadDocument {
  return res.docPatch ? res.docPatch(doc) : doc;
}

describe('RAPPORT 2.1 / §7.1 — VPLAYER is never a dead end', () => {
  it('is allowed while a Paper Space sheet is active', () => {
    expect(SHEET_PAPER_SPACE_SAFE_COMMANDS).toContain('VPLAYER');
    expect(SHEET_PAPER_SPACE_SAFE_COMMANDS).toContain('MVIEW');
  });

  it('on a sheet with one viewport asks for a layer; a bare layer name hides it in that viewport only', () => {
    let doc = docWithViewports(1);
    const start = startCommand('VPLAYER', doc, new Set());
    expect(start.nextState?.name).toBe('VPLAYER');
    expect(start.nextState?.step).toBe(1);
    expect(start.nextState?.options.some((o) => o.label.startsWith('Hide '))).toBe(true);
    const hide = handleCommandInput(start.nextState!, 'walls', doc, null, 1);
    doc = apply(doc, hide);
    expect(doc.layouts[0].viewports![0].frozenLayers).toEqual(['WALLS']);
    // Same name again toggles it back on
    const show = handleCommandInput(hide.nextState!, 'WALLS', doc, null, 1);
    doc = apply(doc, show);
    expect(doc.layouts[0].viewports![0].frozenLayers).toEqual([]);
  });

  it('from Model Space switches to the first sheet with viewports instead of refusing', () => {
    const doc = docWithViewports(2, false);
    const start = startCommand('VPLAYER', doc, new Set());
    expect(start.nextState?.name).toBe('VPLAYER');
    expect(start.nextState?.step).toBe(0);
    expect(apply(doc, start).activeSpace).toBe(doc.layouts[0].id);
    const pick = handleCommandInput(start.nextState!, '2', apply(doc, start), null, 1);
    expect(pick.nextState?.entityIds?.[1]).toBe('vp2');
  });

  it('without any viewport offers to place one on the sheet (MVIEW) rather than failing', () => {
    const doc = createBlankDocument('NoVp', 'mm');
    const start = startCommand('VPLAYER', doc, new Set());
    expect(start.nextState?.name).toBe('MVIEW');
    expect(start.logs?.join(' ')).toMatch(/no viewport yet/i);
  });

  it('rejects an unknown layer with the list of layers', () => {
    const doc = docWithViewports(1);
    const start = startCommand('VPLAYER', doc, new Set());
    const bad = handleCommandInput(start.nextState!, 'NOPE', doc, null, 1);
    expect(bad.nextState).toBe(start.nextState);
    expect(bad.logs?.[0]).toMatch(/No layer named "NOPE"/);
  });

  it('offers drawing layers before empty defaults and opens the selected viewport panel', () => {
    const doc = docWithViewports(1);
    doc.layers = [...doc.layers, { ...doc.layers[0], name: 'FURNITURE' }];
    doc.entities = [{ id: 'line', type: 'line', layer: 'FURNITURE', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }];
    const state = startCommand('VPLAYER', doc, new Set()).nextState!;
    expect(state.options[0]).toMatchObject({ label: 'Hide FURNITURE' });
    expect(handleCommandInput(state, 'PANEL', doc, null, 1).dialogTab).toBe('vp-layers:vp1');
  });
});

describe('RAPPORT 2.2 / §7.4 — View › Layer States opens the Layer States tab', () => {
  it('the Ribbon button runs LAYERSTATE instead of opening the styles dialog on Text Styles', () => {
    const line = ribbonSource.split('\n').find((l) => l.includes('cmd="LAYERSTATE"')) ?? '';
    expect(line).not.toContain("onOpenDialog('styles')");
    expect(line).not.toContain('onClick');
    const res = startCommand('LAYERSTATE', createBlankDocument('L', 'mm'), new Set());
    expect(res.openDialog).toBe('styles');
    expect(res.dialogTab).toBe('states');
  });
});

describe('RAPPORT 2.3 — pen weights below 1 mm can be typed', () => {
  it('shared NumberInput keeps "0" → "0." → "0.5" as 0.5', () => {
    expect(parseNumberDraft('0.5')).toBe(0.5);
    expect(parseNumberDraft('0,5')).toBe(0.5);
    expect(parseNumberDraft('0.')).toBeNull();
    const v3Source = import.meta.glob('../components/V3Dialogs.tsx', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
    const src = Object.values(v3Source)[0] ?? '';
    const penLines = src.split('\n').filter((l) => l.includes('Pen width on paper (mm)'));
    expect(penLines.length).toBe(2);
    for (const l of penLines) expect(l).toContain('<NumberInput');
  });

  it('the decimal draft parser used by the new Sheets dialog fields never snaps mid-typing', () => {
    expect(parseDecimalDraft('0', 0.01, 5)).toBeNull(); // below min while typing → keep draft, no fallback
    expect(parseDecimalDraft('0.', 0.01, 5)).toBeNull();
    expect(parseDecimalDraft('0.5', 0.01, 5)).toBe(0.5);
    expect(parseDecimalDraft('0,35', 0.01, 5)).toBe(0.35);
    expect(parseDecimalDraft('abc', 0.01, 5)).toBeNull();
  });
});

describe('Council R1 — one hidden-layer state, click-to-pick, arrange & page-setup edits', () => {
  it('a layer frozen in the VP Freeze panel shows a "Show" chip and VPLAYER really shows it (no fighting fields)', () => {
    let doc = docWithViewports(1);
    doc = {
      ...doc,
      layouts: doc.layouts.map((l, i) =>
        i === 0 ? { ...l, viewports: [{ ...l.viewports![0], frozenLayers: ['WALLS'], layerOverrides: { WALLS: { visible: false, color: '#ef4444' } } }] } : l,
      ),
    };
    const start = startCommand('VPLAYER', doc, new Set());
    expect(start.nextState?.options.some((o) => o.label === 'Show WALLS')).toBe(true);
    const show = handleCommandInput(start.nextState!, 'WALLS', doc, null, 1);
    doc = apply(doc, show);
    const vp0 = doc.layouts[0].viewports![0];
    expect(isLayerHiddenInViewport(vp0, 'WALLS')).toBe(false);
    expect(vp0.layerOverrides?.WALLS).toEqual({ color: '#ef4444' }); // colour override kept
    expect(show.logs?.[0]).toContain('showed "WALLS"');
  });

  it('the panel toggle and VPLAYER use the same helper', () => {
    const v = vp('a');
    const hidden = setLayerHiddenInViewport(v, 'WALLS', true);
    expect(isLayerHiddenInViewport(hidden, 'walls')).toBe(true);
    expect(isLayerHiddenInViewport(setLayerHiddenInViewport(hidden, 'WALLS', false), 'WALLS')).toBe(false);
  });

  it('with several viewports a click inside a frame picks that viewport; a click outside explains', () => {
    const doc = docWithViewports(2);
    doc.layouts[0].viewports![1] = { ...doc.layouts[0].viewports![1], x: 200, y: 40 };
    const start = startCommand('VPLAYER', doc, new Set());
    expect(start.nextState?.step).toBe(0);
    const miss = handleCommandPoint(start.nextState!, { x: 5, y: 5 }, doc, 1);
    expect(miss.nextState?.step).toBe(0);
    expect(miss.logs?.[0]).toMatch(/not inside a viewport/);
    const hit = handleCommandPoint(start.nextState!, { x: 250, y: 90 }, doc, 1);
    expect(hit.nextState?.step).toBe(1);
    expect(hit.nextState?.entityIds?.[1]).toBe('vp2');
  });

  it('MVIEW Auto-arrange keeps the sheet visible on Esc/Enter and leaves locked viewports (and moves clips)', () => {
    const base = createBlankDocument('Anneks', 'mm');
    const vps = [vp('a', { clipPolygon: [{ x: 20, y: 40 }, { x: 170, y: 40 }, { x: 170, y: 140 }] }), vp('b', { locked: true, x: 300, y: 200, width: 50, height: 40 })];
    const doc0 = { ...base, layouts: base.layouts.map((l, i) => (i === 0 ? { ...l, viewports: vps } : l)) };
    const start = startCommand('MVIEW', doc0, new Set());
    let doc = apply(doc0, start);
    const arr = handleCommandInput(start.nextState!, 'ARRANGE', doc, null, 1);
    doc = apply(doc, arr);
    const [a, b] = doc.layouts[0].viewports!;
    expect(b).toMatchObject({ x: 300, y: 200, width: 50, height: 40 });
    expect(a.clipPolygon![0]).toEqual({ x: a.x, y: a.y });
    expect(sheetCommandCancelResult(arr.nextState!)).toBeNull();
    const done = handleCommandInput(arr.nextState!, '', doc, null, 1);
    expect(apply(doc, done).activeSpace).toBe(doc.layouts[0].id);
  });

  it('Page Setup edits make an automatic sheet "yours" (published and added to the set)', () => {
    const d = createBlankDocument('Anneks', 'mm');
    expect(isPristineDefaultLayout(d.layouts[1])).toBe(true);
    d.layouts[1] = { ...d.layouts[1], orientation: 'portrait' };
    expect(isPristineDefaultLayout(d.layouts[1])).toBe(false);
    expect(defaultPublishLayouts(d.layouts).map((l) => l.id)).toEqual([d.layouts[1].id]);
    expect(isPristineDefaultLayout({ ...d.layouts[0], drawingNumber: 'A-101' })).toBe(false);
  });

  it('follows a drawing reordered after the set was opened, keeping other drawings and titles in place', () => {
    const doc = createBlankDocument('Atlas', 'mm');
    doc.layouts = ['Cover', 'Plan', 'Section', 'Site', 'Detail'].map((name, i) =>
      ({ ...doc.layouts[0], id: String(i), name, autoName: false }));
    const set = createSheetSetProject('Atlas', [
      { fileName: 'Atlas.f2d', doc }, { fileName: 'Other.f2d', doc: createBlankDocument('Other', 'mm') },
    ]);
    set.sheets[2].sheetTitle = 'Custom section';
    const other = set.sheets.pop()!;
    set.sheets.splice(2, 0, other);
    const moved = { ...doc, layouts: [0, 2, 1, 3, 4].map(i => doc.layouts[i]) };
    refreshSheetSetDocument(set, 'Atlas.f2d', moved, doc);
    expect(set.sheets[2]).toBe(other);
    expect(set.sheets[1]).toMatchObject({ sheetNumber: 'A-002', layoutName: 'Section', sheetTitle: 'Custom section' });
    expect(set.sheets[3].layoutName).toBe('Plan');
    refreshSheetSetDocument(set, 'Atlas.f2d', doc, moved);
    expect(set.sheets[1].layoutName).toBe('Plan');
    // A deliberately different set order and an omitted sheet survive later moves.
    set.sheets = [set.sheets[3], set.sheets[0], other, set.sheets[1], set.sheets[5]];
    refreshSheetSetDocument(set, 'Atlas.f2d', moved, doc);
    expect(set.sheets.map(s => s.layoutName)).toEqual(['Section', 'Cover', other.layoutName, 'Plan', 'Detail']);
  });

  it('re-sync keeps the user order and removed sheets, and appends only new sheets', () => {
    const d0 = createBlankDocument('Anneks', 'mm');
    const d1: CadDocument = { ...d0, layouts: [{ ...d0.layouts[0], name: 'Plan' }, { ...d0.layouts[1], name: 'Snit' }] };
    const other = { ...createBlankDocument('Detalje', 'mm') };
    const set = createSheetSetProject('Anneks', [{ fileName: 'Anneks.f2d', doc: d1 }, { fileName: 'Detalje.f2d', doc: other }]);
    // user moves Detalje first and removes "Snit"
    set.sheets = [set.sheets[2], set.sheets[0]];
    const d2: CadDocument = { ...d1, layouts: [...d1.layouts, { ...d1.layouts[0], id: 'layout-3', name: 'Facade' }] };
    refreshSheetSetDocument(set, 'Anneks.f2d', d2, d1);
    expect(set.sheets.map((s) => s.layoutName)).toEqual([other.layouts[0].name, 'Plan', 'Facade']);
  });
});

describe('Council R2 — locked frames, VPLAYER parsing, live-drawing match, index title, hex typing', () => {
  it('Auto-arrange never covers a locked viewport (and says so when there is no room)', () => {
    const layout = createBlankDocument('A', 'mm').layouts[0];
    const locked = vp('L', { locked: true, x: 20, y: 40, width: 150, height: 120 });
    const free = vp('F', { x: 250, y: 60, width: 40, height: 40 });
    const out = arrangeViewports({ ...layout, viewports: [locked, free] })!;
    expect(out[0]).toEqual(locked);
    const f = out[1];
    const overlap = f.x < locked.x + locked.width && locked.x < f.x + f.width && f.y < locked.y + locked.height && locked.y < f.y + f.height;
    expect(overlap).toBe(false);
    const area = paperDrawingArea(layout);
    const full = vp('X', { locked: true, x: area.x, y: area.y, width: area.width, height: area.height });
    expect(arrangeViewports({ ...layout, viewports: [full, free] })).toBeNull();
  });

  it('VPLAYER reads "LAYER,hide" as visibility and rejects a non-colour', () => {
    let doc = docWithViewports(1);
    const start = startCommand('VPLAYER', doc, new Set());
    const hide = handleCommandInput(start.nextState!, 'WALLS,hide', doc, null, 1);
    doc = apply(doc, hide);
    expect(doc.layouts[0].viewports![0].frozenLayers).toEqual(['WALLS']);
    expect(doc.layouts[0].viewports![0].layerOverrides?.WALLS?.color).toBeUndefined();
    const bad = handleCommandInput(hide.nextState!, 'WALLS,#ff', doc, null, 1);
    expect(bad.docPatch).toBeUndefined();
    expect(bad.logs?.[0]).toMatch(/not a colour/);
    const col = handleCommandInput(hide.nextState!, 'WALLS,#EF4444', doc, null, 1);
    expect(apply(doc, col).layouts[0].viewports![0].layerOverrides?.WALLS?.color).toBe('#EF4444');
  });

  it('MVIEW Done after Auto-arrange does not claim a placed viewport', () => {
    const doc = docWithViewports(2);
    const start = startCommand('MVIEW', doc, new Set());
    const arr = handleCommandInput(start.nextState!, 'ARRANGE', doc, null, 1);
    const done = handleCommandInput(arr.nextState!, '', apply(doc, arr), null, 1);
    expect(done.logs?.[0]).toMatch(/0 viewports placed, viewports arranged/);
  });

  it('re-sync only touches entries of the OPEN drawing, not another file with the same name', () => {
    const live = createBlankDocument('Plan', 'mm');
    const other = { ...createBlankDocument('Plan', 'mm') };
    const set = createSheetSetProject('P', [{ fileName: 'Plan.f2d', doc: live }]);
    addDocumentToSheetSet(set, 'Plan.f2d', other);
    expect(set.sheets).toHaveLength(2);
    const edited = { ...live, layouts: [{ ...live.layouts[0], name: 'Ground floor' }, live.layouts[1]] };
    refreshSheetSetDocument(set, 'Plan.f2d', edited, live);
    expect(set.sheets[0].doc).toBe(edited);
    expect(set.sheets[1].doc).toBe(other);
  });

  it('index table title has no empty "()" without a project number', () => {
    const d = createBlankDocument('Anneks', 'mm');
    const set = createSheetSetProject('Anneks', [{ fileName: 'Anneks.f2d', doc: d }]);
    const toc = generateSheetSetTocTable(d, set, { x: 0, y: 0 }) as unknown as { title: string };
    expect(toc.title).toBe('Anneks — SHEET INDEX');
  });

  it('a black & white change on Layout 1 makes it an edited sheet', () => {
    const d = createBlankDocument('Anneks', 'mm');
    expect(isPristineDefaultLayout({ ...d.layouts[0], monochrome: true })).toBe(false);
    // ark-sorthvid-standard: Layout 2 is in colour in a new drawing and in black and white in drawings saved before;
    // both are Desk2D's untouched default.
    expect(isPristineDefaultLayout({ ...d.layouts[1], monochrome: false })).toBe(true);
    expect(isPristineDefaultLayout({ ...d.layouts[1], monochrome: true })).toBe(true);
    expect(isPristineDefaultLayout({ ...d.layouts[0], plotStyleName: 'mono.ctb' })).toBe(false);
  });
});

describe('Council R3 — revisions, copies with the same id, free strips, VPLAYER options', () => {
  it('a revision changed in Page Setup reaches the set; a revision typed in the set is kept', () => {
    const d0 = createBlankDocument('Anneks', 'mm');
    const d1: CadDocument = { ...d0, layouts: [{ ...d0.layouts[0], name: 'Plan' }, d0.layouts[1]] };
    const set = createSheetSetProject('Anneks', [{ fileName: 'Anneks.f2d', doc: d1 }]);
    const d2: CadDocument = { ...d1, layouts: [{ ...d1.layouts[0], revision: 'B' }, d1.layouts[1]] };
    refreshSheetSetDocument(set, 'Anneks.f2d', d2, d1);
    expect(set.sheets[0].revision).toBe('B');
    set.sheets[0].revision = 'C (set)';
    const d3: CadDocument = { ...d2, layouts: [{ ...d2.layouts[0], revision: 'D' }, d2.layouts[1]] };
    refreshSheetSetDocument(set, 'Anneks.f2d', d3, d2);
    expect(set.sheets[0].revision).toBe('C (set)');
  });

  it('a separate copy with the same document id is never replaced by the open drawing', () => {
    const live = createBlankDocument('Plan', 'mm');
    const copy = { ...live, layouts: live.layouts.map((l) => ({ ...l })) }; // same id, other object
    const set = createSheetSetProject('P', [{ fileName: 'Plan.f2d', doc: live }]);
    addDocumentToSheetSet(set, 'Plan.f2d', copy);
    const edited = { ...live, layouts: [{ ...live.layouts[0], name: 'Ground floor' }, live.layouts[1]] };
    refreshSheetSetDocument(set, 'Plan.f2d', edited, live);
    expect(set.sheets.find((s) => s.doc === copy)).toBeTruthy();
    expect(set.sheets.filter((s) => s.doc === edited)).toHaveLength(1);
  });

  it('Auto-arrange uses the free strips beside a full-height locked viewport', () => {
    const layout = createBlankDocument('A', 'mm').layouts[0];
    const area = paperDrawingArea(layout);
    const mid = vp('L', { locked: true, x: area.x + area.width / 2 - 100, y: area.y, width: 200, height: area.height });
    const out = arrangeViewports({ ...layout, viewports: [mid, vp('F')] });
    expect(out).not.toBeNull();
    const f = out![1];
    expect(f.x + f.width <= mid.x || f.x >= mid.x + mid.width).toBe(true);
  });

  it('R5: a default sheet given another drawing number counts as a user sheet', () => {
    const lays = createBlankDocument('A', 'mm').layouts;
    expect(isPristineDefaultLayout(lays[1])).toBe(true);
    expect(isPristineDefaultLayout({ ...lays[1], drawingNumber: 'DWG-101' })).toBe(false);
    expect(isPristineDefaultLayout({ ...lays[0], drawingNumber: 'DWG-002' })).toBe(false);
  });

  it('R5: switching an arranged A3 sheet to portrait reports the viewports that now fall off the paper', () => {
    const layout = createBlankDocument('A', 'mm').layouts[0];
    const arranged = { ...layout, viewports: arrangeViewports({ ...layout, viewports: [vp('F')] })! };
    expect(viewportsOffPaper(arranged)).toHaveLength(0);
    const portrait = { ...arranged, orientation: 'portrait' as const };
    expect(viewportsOffPaper(portrait)).toHaveLength(1);
    const fixed = { ...portrait, viewports: arrangeViewports(portrait)! };
    expect(viewportsOffPaper(fixed)).toHaveLength(0);
  });

  it('R4: Auto-arrange stacks viewports in a narrow strip beside a full-height locked one', () => {
    const layout = createBlankDocument('A', 'mm').layouts[0];
    const area = paperDrawingArea(layout);
    const side = 32;
    const mid = vp('L', { locked: true, x: area.x + side + 6, y: area.y, width: area.width - 2 * (side + 6), height: area.height });
    const out = arrangeViewports({ ...layout, viewports: [mid, vp('F'), vp('G')] });
    expect(out).not.toBeNull();
    for (const f of out!.slice(1)) {
      expect(f.width).toBeGreaterThanOrEqual(15);
      expect(f.x + f.width <= mid.x || f.x >= mid.x + mid.width).toBe(true);
    }
  });

  it('R4: a layer named DONE or PANEL is hidden by its chip instead of running that option', () => {
    const base = docWithViewports(1);
    const doc: CadDocument = { ...base, layers: [{ ...base.layers[0], name: 'DONE' }, { ...base.layers[0], name: 'PANEL' }, ...base.layers] };
    const start = startCommand('VPLAYER', doc, new Set());
    for (const name of ['DONE', 'PANEL']) {
      const chip = start.nextState!.options!.find((o) => o.label === `Hide ${name}`)!;
      expect(chip).toBeTruthy();
      const res = handleCommandInput(start.nextState!, chip.keyword, doc, null, 1);
      expect(res.nextState).not.toBeNull();
      expect(apply(doc, res).layouts[0].viewports![0].frozenLayers).toContain(name);
    }
  });

  it('VPLAYER rejects an unknown third option instead of a silent no-op', () => {
    const doc = docWithViewports(1);
    const start = startCommand('VPLAYER', doc, new Set());
    const bad = handleCommandInput(start.nextState!, 'WALLS,#ef4444,foo', doc, null, 1);
    expect(bad.docPatch).toBeUndefined();
    expect(bad.logs?.[0]).toMatch(/not an option/);
    const freeze = handleCommandInput(start.nextState!, 'WALLS,,freeze', doc, null, 1);
    expect(apply(doc, freeze).layouts[0].viewports![0].frozenLayers).toEqual(['WALLS']);
  });
});

describe('RAPPORT 2.4 — Output group titles stay visible', () => {
  it('no Output-tab column (Plot, Sheets & Publish, Package) stacks more than 3 buttons (a 4-button column pushed the title below the 120 px strip)', () => {
    const start = ribbonSource.indexOf("activeTab === 'output'");
    expect(start).toBeGreaterThan(-1);
    const end = ribbonSource.indexOf("activeTab === '", start + 10);
    const section = ribbonSource.slice(start, end > start ? end : undefined);
    const cols = section.split('<div className="ribbon-col">').slice(1);
    expect(cols.length).toBeGreaterThan(0);
    for (const col of cols) {
      const body = col.slice(0, col.indexOf('</div>'));
      const count = (body.match(/<(ToolBtn|RibbonHintButton)\b/g) ?? []).length;
      expect(count, `ribbon-col with ${count} buttons:\n${body.slice(0, 300)}`).toBeLessThanOrEqual(3);
    }
  });

  it('every sheets/package command has its own Ribbon button (§7.4)', () => {
    for (const cmd of ['LAYOUT', 'MVIEW', 'PAGESETUP', 'VPLAYER', 'PLOTSTYLE', 'PUBLISH', 'SHEETSET', 'ETRANSMIT', 'TEMPLATE', 'SAVEGIT', 'DWGOUTMODERN', 'LAYERSTATE']) {
      expect(ribbonSource, cmd).toContain(`cmd="${cmd}"`);
    }
  });
});

describe('RAPPORT 2.5 + 2.9 — Sheet Set & Publish never invent sheets or "UNTITLED DRAWING"', () => {
  it('a drawing with only Desk2D auto-sheets contributes ONE sheet titled after the drawing', () => {
    const detail = createBlankDocument('Vinduesdetalje', 'mm');
    expect(detail.layouts.every(isPristineDefaultLayout)).toBe(true);
    const set = createSheetSetProject('Anneks');
    addDocumentToSheetSet(set, 'Vinduesdetalje.dxf', detail);
    expect(set.sheets).toHaveLength(1);
    expect(set.sheets[0].sheetTitle).toBe('Vinduesdetalje');
    expect(set.projectNumber).toBe('');
  });

  it('a renamed sheet keeps its own name as title; untouched auto-sheets are skipped', () => {
    const d = createBlankDocument('Anneks', 'mm');
    d.layouts[0] = { ...d.layouts[0], name: 'A3 Oversigt' };
    expect(resolveSheetTitle(d.layouts[0], 'Anneks.dxf')).toBe('A3 Oversigt');
    const named = d.layouts[0];
    const renamed = { ...named, name: 'Snit' };
    expect(resolveSheetTitle(renamed, 'Anneks.dxf')).toBe('Snit');
    expect(resolveSheetTitle({ ...renamed, title: 'Nordfacade' }, 'Anneks.dxf')).toBe('Nordfacade');
    expect(defaultPublishLayouts(d.layouts).map((l) => l.name)).toEqual(['A3 Oversigt']);
    const set = createSheetSetProject('Anneks');
    addDocumentToSheetSet(set, 'Anneks.f2d', d);
    expect(set.sheets.map((s) => s.sheetTitle)).toEqual(['A3 Oversigt']);
  });

  it('re-syncs the current drawing so edits after opening the studio are published', () => {
    const d = createBlankDocument('Anneks', 'mm');
    const set = createSheetSetProject('Anneks', [{ fileName: 'Anneks.f2d', doc: d }]);
    expect(set.sheets).toHaveLength(1);
    const edited: CadDocument = {
      ...d,
      layouts: [
        { ...d.layouts[0], name: 'A3 Oversigt', viewports: [vp('v1')] },
        { ...d.layouts[1], name: 'A4 Detalje' },
      ],
    };
    refreshSheetSetDocument(set, 'Anneks.f2d', edited);
    expect(set.sheets.map((s) => s.layoutName)).toEqual(['A3 Oversigt', 'A4 Detalje']);
    expect(set.sheets.map((s) => s.sheetNumber)).toEqual(['A-001', 'A-002']);
    expect(set.sheets[0].doc).toBe(edited);
  });
});

describe('Council R4 — Sheet Set load and rename', () => {
  it('a loaded .f2dst that holds the open drawing stays live (edits reach the set)', () => {
    const d = createBlankDocument('Plan', 'mm');
    const live: CadDocument = { ...d, layouts: [{ ...d.layouts[0], name: 'A1 Plan', viewports: [vp('v1')] }, d.layouts[1]] };
    const saved = serializeSheetSet(createSheetSetProject('Projekt', [{ fileName: 'Plan.f2d', doc: live }]));
    const loaded = attachOpenDrawing(parseSheetSet(saved), 'Plan.f2d', live);
    expect(loaded.sheets.every((s) => s.doc === live)).toBe(true);
    const edited: CadDocument = { ...live, layouts: [{ ...live.layouts[0], revision: 'C' }, live.layouts[1]] };
    refreshSheetSetDocument(loaded, 'Plan.f2d', edited, live);
    expect(loaded.sheets[0].revision).toBe('C');
    expect(loaded.sheets[0].doc).toBe(edited);
  });

  it('R5: a sheet removed from the set stays removed after save + load; a sheet added since is appended', () => {
    const d = createBlankDocument('Plan', 'mm');
    const live: CadDocument = {
      ...d,
      layouts: [
        { ...d.layouts[0], name: 'A3 Plan', viewports: [vp('v1')] },
        { ...d.layouts[1], name: 'A3 Facade', viewports: [vp('v2')] },
        { ...d.layouts[1], id: 'draft', name: 'Draft', viewports: [vp('v3')] },
      ],
    };
    const set = createSheetSetProject('Projekt', [{ fileName: 'Plan.f2d', doc: live }]);
    expect(set.sheets).toHaveLength(3);
    set.sheets = set.sheets.filter((s) => s.layoutName !== 'Draft');
    const saved = serializeSheetSet(set);
    const loaded = attachOpenDrawing(parseSheetSet(saved), 'Plan.f2d', live);
    expect(loaded.sheets.map((s) => s.layoutName)).toEqual(['A3 Plan', 'A3 Facade']);
    expect(loaded.sheets.every((s) => s.doc === live)).toBe(true);
    const grown: CadDocument = { ...live, layouts: [...live.layouts, { ...d.layouts[1], id: 'new', name: 'A3 Snit', viewports: [vp('v4')] }] };
    const again = attachOpenDrawing(parseSheetSet(saved), 'Plan.f2d', grown, true);
    expect(again.sheets.map((s) => s.layoutName)).toEqual(['A3 Plan', 'A3 Facade', 'A3 Snit']);
  });

  it('R6: loading a set while an OLDER version of the drawing is open keeps the saved sheets', () => {
    const d = createBlankDocument('Plan', 'mm');
    const newer: CadDocument = {
      ...d,
      layouts: [
        { ...d.layouts[0], name: 'A3 Plan', viewports: [vp('v1')] },
        { ...d.layouts[1], id: 'detail', name: 'A3 Detalje', viewports: [vp('v2')] },
      ],
    };
    const saved = serializeSheetSet(createSheetSetProject('Projekt', [{ fileName: 'Plan.f2d', doc: newer }]));
    const older: CadDocument = { ...d, layouts: [{ ...d.layouts[0], name: 'A3 Plan', viewports: [vp('v1')] }] };
    const loadedSet = parseSheetSet(saved);
    expect(openDrawingMatch(loadedSet, 'Plan.f2d', older)).toBe('differs');
    const loaded = attachOpenDrawing(loadedSet, 'Plan.f2d', older);
    expect(loaded.sheets.map((s) => s.layoutName)).toEqual(['A3 Plan', 'A3 Detalje']);
    expect(loaded.sheets.every((s) => s.doc !== older)).toBe(true);
    expect(openDrawingMatch(parseSheetSet(saved), 'Plan.f2d', newer)).toBe('same');
  });

  it('R7: an older drawing whose sheet was only re-oriented (same sheets, any timestamp) never overwrites the set', () => {
    const d = createBlankDocument('Plan', 'mm');
    const savedVersion: CadDocument = { ...d, layouts: [{ ...d.layouts[0], name: 'A3 Plan', orientation: 'portrait', viewports: [vp('v1')] }] };
    const saved = serializeSheetSet(createSheetSetProject('Projekt', [{ fileName: 'Plan.f2d', doc: savedVersion }]));
    const olderFile: CadDocument = { ...savedVersion, layouts: [{ ...savedVersion.layouts[0], orientation: 'landscape' }], modifiedAt: '2099-01-01T00:00:00.000Z' };
    const set = parseSheetSet(saved);
    expect(openDrawingMatch(set, 'Plan.f2d', olderFile)).toBe('differs');
    const kept = attachOpenDrawing(set, 'Plan.f2d', olderFile);
    expect(kept.sheets[0].doc.layouts[0].orientation).toBe('portrait');
    // Only an explicit choice replaces the saved copy.
    const chosen = attachOpenDrawing(parseSheetSet(saved), 'Plan.f2d', olderFile, true);
    expect(chosen.sheets[0].doc).toBe(olderFile);
  });

  it('R8: a drawing that differs only in its pen table (or other non-sheet content) is not treated as the same', () => {
    const d = createBlankDocument('Plan', 'mm');
    const withSheet: CadDocument = { ...d, layouts: [{ ...d.layouts[0], name: 'A3 Plan', viewports: [vp('v1')] }] };
    const savedVersion: CadDocument = { ...withSheet, plotStyleMode: 'ctb', ctbTable: [{ sourceColor: '#ff0000', outputColor: '#000000', lineweightMm: 0.5, screening: 100 }] };
    const saved = serializeSheetSet(createSheetSetProject('Projekt', [{ fileName: 'Plan.f2d', doc: savedVersion }]));
    expect(openDrawingMatch(parseSheetSet(saved), 'Plan.f2d', withSheet)).toBe('differs');
    expect(openDrawingMatch(parseSheetSet(saved), 'Plan.f2d', { ...savedVersion, modifiedAt: '2099-01-01T00:00:00.000Z' })).toBe('same');
    // The set keeps its saved copy, and reports that so the choice survives reopening the studio.
    const kept = attachOpenDrawing(parseSheetSet(saved), 'Plan.f2d', withSheet);
    expect(isOpenDrawingDetached(kept, 'Plan.f2d', withSheet)).toBe(true);
    expect(isOpenDrawingDetached(attachOpenDrawing(kept, 'Plan.f2d', withSheet, true), 'Plan.f2d', withSheet)).toBe(false);
  });

  it('R9: opening, panning/zooming or switching to a sheet tab keeps the set live (view state is not content)', () => {
    const d = createBlankDocument('Plan', 'mm');
    const live: CadDocument = { ...d, layouts: [{ ...d.layouts[0], name: 'A3 Plan', viewports: [vp('v1')] }] };
    const saved = serializeSheetSet(createSheetSetProject('Projekt', [{ fileName: 'Plan.f2d', doc: live }]));
    const looked: CadDocument = {
      ...live,
      camera: { ...live.camera, x: (live.camera.x ?? 0) + 123, zoom: (live.camera.zoom ?? 1) * 3 },
      activeSpace: live.layouts[0].id,
      currentLayer: live.layers[live.layers.length - 1].name,
    };
    expect(openDrawingMatch(parseSheetSet(saved), 'Plan.f2d', looked)).toBe('same');
    // Drafting aids (F3/F7/F8) are not content either; a printed setting such as LTSCALE is.
    const toggled: CadDocument = { ...looked, settings: { ...looked.settings, osnapEnabled: !looked.settings.osnapEnabled, gridVisible: !looked.settings.gridVisible, ortho: !looked.settings.ortho } };
    expect(openDrawingMatch(parseSheetSet(saved), 'Plan.f2d', toggled)).toBe('same');
    expect(openDrawingMatch(parseSheetSet(saved), 'Plan.f2d', { ...looked, settings: { ...looked.settings, ltscale: looked.settings.ltscale * 2 } })).toBe('differs');
    expect(attachOpenDrawing(parseSheetSet(saved), 'Plan.f2d', looked).sheets.every((s) => s.doc === looked)).toBe(true);
  });

  it('R10: a FIT viewport frames only what is visible in it, on screen as in the PDF', () => {
    const d = createBlankDocument('Plan', 'mm');
    const line = (id: string, layer: string, x1: number, x2: number) =>
      ({ id, type: 'line', layer, color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, p1: { x: x1, y: 0 }, p2: { x: x2, y: 10 } }) as never;
    const doc: CadDocument = {
      ...d,
      layers: [...d.layers, { ...d.layers[0], name: 'FAR' }],
      entities: [line('a', '0', 0, 100), line('b', 'FAR', 5000, 5100)],
    };
    const all = viewportFitBox(doc, []);
    const hidden = viewportFitBox(doc, ['FAR']);
    expect(all.size.width).toBeGreaterThan(5000);
    expect(hidden.size.width).toBeCloseTo(100, 5);
    expect(hidden.center.x).toBeCloseTo(50, 5);
    expect(viewportFitBox(doc, ['far'])).toBe(hidden); // cached, case-insensitive
  });

  it('FIT viewport updates immediately when a block is resized via BSAVE (same doc.entities reference)', async () => {
    const { saveBlockEditorSession } = await import('@core/index');
    const d = createBlankDocument('Plan', 'mm');
    const line = (id: string, x1: number, x2: number) =>
      ({ id, type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: x1, y: 0 }, p2: { x: x2, y: 10 } }) as never;
    const doc: CadDocument = {
      ...d,
      blocks: {
        ...d.blocks,
        FRAME: { name: 'FRAME', basePoint: { x: 0, y: 0 }, entities: [line('b1', 0, 100)] },
      },
      entities: [
        { id: 'ins1', type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, blockName: 'FRAME', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as never,
      ],
    };

    const before = viewportFitBox(doc, []);
    expect(before.size.width).toBeCloseTo(100, 5);

    // BSAVE expands FRAME from 100 to 5000 mm; doc.entities reference stays unchanged.
    const saved = saveBlockEditorSession(
      doc,
      'FRAME',
      [line('b1', 0, 100), line('b2', 0, 5000)],
      { x: 0, y: 0 },
      doc.layers,
      doc.blocks,
    );
    expect(saved.entities).toBe(doc.entities);
    expect(saved.blocks).not.toBe(doc.blocks);

    const after = viewportFitBox(saved, []);
    expect(after.size.width).toBeCloseTo(5000, 5);
    expect(after.center.x).toBeCloseTo(2500, 5);
    // Original snapshot still caches its own 100 mm extent.
    expect(viewportFitBox(doc, []).size.width).toBeCloseTo(100, 5);
  });

  it('a loaded .f2dst without the open drawing is left as it is', () => {
    const other = createBlankDocument('Anneks', 'mm');
    const otherSheets: CadDocument = { ...other, layouts: [{ ...other.layouts[0], name: 'A3 Snit', viewports: [vp('v1')] }] };
    const saved = serializeSheetSet(createSheetSetProject('Projekt', [{ fileName: 'Anneks.f2d', doc: otherSheets }]));
    const open = createBlankDocument('Plan', 'mm');
    const loaded = attachOpenDrawing(parseSheetSet(saved), 'Plan.f2d', open);
    expect(loaded.sheets.map((s) => s.fileName)).toEqual(['Anneks.f2d']);
  });

  it('"New set" asks first whenever the set holds any change (name, numbering, order …)', () => {
    const d = createBlankDocument('Plan', 'mm');
    const fresh = createSheetSetProject('Plan', [{ fileName: 'Plan.f2d', doc: d }]);
    expect(isSheetSetModified(fresh, 'Plan.f2d', d, 'Plan')).toBe(false);
    expect(isSheetSetModified({ ...fresh, name: 'Villa Hansen' }, 'Plan.f2d', d, 'Plan')).toBe(true);
    expect(isSheetSetModified({ ...fresh, author: 'OBW' }, 'Plan.f2d', d, 'Plan')).toBe(true);
    expect(isSheetSetModified({ ...fresh, numberingPrefix: 'K-' }, 'Plan.f2d', d, 'Plan')).toBe(true);
    const copy = { ...fresh.sheets[0], doc: { ...d } };
    expect(isSheetSetModified({ ...fresh, sheets: [...fresh.sheets, copy] }, 'Plan.f2d', d, 'Plan')).toBe(true);
  });

  it('renaming the drawing updates an automatic sheet title instead of freezing the old name', () => {
    const d = createBlankDocument('Plan', 'mm');
    const set = createSheetSetProject('Projekt', [{ fileName: 'Plan.f2d', doc: d }]);
    const before = set.sheets[0].sheetTitle;
    expect(before).toContain('Plan');
    const renamed: CadDocument = { ...d, name: 'Stueplan' };
    refreshSheetSetDocument(set, 'Stueplan.f2d', renamed, d);
    expect(set.sheets[0].fileName).toBe('Stueplan.f2d');
    expect(set.sheets[0].sheetTitle).not.toContain('Plan ');
    expect(set.sheets[0].sheetTitle).toContain('Stueplan');
  });
});

describe('RAPPORT 2.6 — TEMPLATE writes a real .dwt', () => {
  it('.dwt is an R2000 binary template with sheets and viewports and no model geometry', async () => {
    const d = docWithViewports(1);
    d.entities = [{ ...(d.entities[0] ?? {}), id: 'l1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } } as never];
    const bytes = serializeTemplateDwt(d);
    expect(readDwgVersionMagic(bytes)).toBe('AC1015');
    const { doc } = await parseDwg(bytes, 'Template.dwt');
    expect(doc?.entities).toHaveLength(0);
    expect(doc?.layouts.find((layout) => layout.name === 'A3 Oversigt')?.viewports?.[0]).toMatchObject({ scale: 50, width: 150 });
  });

  it('the Desk2D .f2dt template uses the Desk2D format id and still reads legacy JSON templates', () => {
    const d = createBlankDocument('Anneks', 'mm');
    const json = serializeTemplate(d, 'Anneks');
    expect(json).toContain('"format": "Desk2D-Template"');
    expect(json).not.toContain('Free2dCad');
    const legacy = json.replace('Desk2D-Template', 'Free2dCad-Template');
    expect(deserializeTemplate(legacy, 'New').name).toBe('New');
  });
});

describe('RAPPORT 2.7 — DWGOUTMODERN uses the shared DWG writer and reports the real version', () => {
  const d = docWithViewports(1);
  const out = exportDwgExchange(d, { includeDxf: true });

  it('reports exactly the version in the written DWG header and adds an AC1015 DXF', () => {
    const header = new TextDecoder().decode(out.dwgBytes.slice(0, 6));
    expect(out.dwgVersion).toBe('AC1015');
    expect(out.dwgVersion).toBe(header);
    expect(out.dxfVersion).toBe('AC1015');
    expect(out.dxfText).toContain('AC1015');
    expect(describeDwgVersion(out.dwgVersion)).toContain(header);
  });

  it('the command opens Package & Export (DWG tab) instead of downloading silently', () => {
    const res = startCommand('DWGOUTMODERN', d, new Set());
    expect(res.openDialog).toBe('package');
    expect(res.dialogTab).toBe('dwg');
    expect(resolvePackageMode(res.dialogTab)).toBe('dwg');
  });

  it('writes Desk2D layout metadata in DXF and still reads legacy metadata', () => {
    expect(out.dxfText).toContain('DESK2D_LAYOUTS_B64:');
    expect(out.dxfText).not.toContain('FREE2DCAD_LAYOUTS');
    const legacy = out.dxfText!.replace('DESK2D_LAYOUTS_B64:', 'FREE2DCAD_LAYOUTS_B64:');
    expect(parseDxf(legacy).layouts[0].viewports?.[0]).toMatchObject({ scale: 50, width: 150 });
  });

  it('reopens the exchange DWG in Desk2D and writes native viewports in the companion DXF', async () => {
    const reopenedDwg = await parseDwg(out.dwgBytes, 'Exchange.dwg');
    expect(reopenedDwg.doc?.layouts.find((layout) => layout.name === 'A3 Oversigt')?.viewports?.[0]).toMatchObject({ scale: 50, width: 150 });
    const nativeDxf = out.dxfText!.replace(/^\s*999\r?\nDESK2D_LAYOUTS_B64:[^\r\n]*\r?\n/m, '');
    expect(nativeDxf).not.toContain('DESK2D_LAYOUTS_B64:');
    expect(parseDxf(nativeDxf).layouts.find((layout) => layout.name === 'A3 Oversigt')?.viewports?.[0]).toMatchObject({ scale: 50, width: 150 });
  });
});

describe('control film round 2 — model-only imports and sheet scales', () => {
  it('exports model-only DXF without a paper-space layout pointer and retains real layout links', () => {
    const raw = '0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n10\n21\n10\n0\nENDSEC\n0\nEOF\n';
    const records = (dxf: string) => dxf.replace(/\r\n/g, '\n').split('\n0\n');
    const paperSpace = (rows: string[]) => rows.find((row) =>
      row.startsWith('BLOCK_RECORD\n') && /\n2\n\*Paper_Space(?:\n|$)/.test(row),
    );

    const exported = writeDxf(parseDxf(raw, 'Model only.dxf'));
    const modelPaperSpace = paperSpace(records(exported));
    expect(modelPaperSpace).toBeDefined();
    expect(modelPaperSpace).not.toMatch(/\n340\n/);
    const reopened = parseDxf(exported);
    expect(reopened.layouts).toEqual([]);
    expect(reopened.entities.map((entity) => entity.type)).toEqual(['line']);

    const withSheets = records(writeDxf(docWithViewports(1)));
    const handle = /\n340\n([^\n]+)/.exec(paperSpace(withSheets) ?? '')?.[1];
    expect(handle).toBeDefined();
    expect(withSheets.some((row) => row.startsWith(`LAYOUT\n5\n${handle}\n`))).toBe(true);
  });

  it('keeps a model-only DXF free of persistent sheets and gives the sheet set one live model page', () => {
    const dxf = '0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n10\n21\n10\n0\nENDSEC\n0\nEOF\n';
    const doc = parseDxf(dxf, 'Detail.dxf');
    expect(doc.layouts).toEqual([]);
    expect(deserializeProject(serializeProject(doc)).layouts).toEqual([]);
    const set = createSheetSetProject('Plans', [{ fileName: 'Detail.dxf', doc }]);
    const updated = { ...doc, name: 'Detail new' };
    refreshSheetSetDocument(set, 'Detail new.dxf', updated, doc);
    expect(set.sheets).toHaveLength(1);
    expect(set.sheets[0]).toMatchObject({ layoutName: 'Model', sheetTitle: 'Detail new' });
  });

  it('uses the same title-block value for fit, a uniform scale and mixed viewports', () => {
    const [layout] = docWithViewports(2).layouts;
    expect(sheetScaleLabel({ ...layout, viewports: [] })).toBe('FIT');
    expect(sheetScaleLabel(layout)).toBe('1:50');
    expect(sheetScaleLabel({ ...layout, viewports: [vp('fit', { scale: 0 }), vp('fixed')] })).toBe('AS SHOWN');
  });
});

describe('RAPPORT 2.8 / §7.2 / §7.3 — Index Table is placed on the canvas', () => {
  it('converts the chosen paper height and scale to model units in mm and inches', () => {
    const drawing = createBlankDocument('Anneks', 'mm');
    const imperial = createBlankDocument('Annex', 'in');
    const set = createSheetSetProject('Plans');
    const print = { scale: 50, textHeightMm: 2.5 };
    expect(generateSheetSetTocTable(drawing, set, { x: 0, y: 0 }, print).textHeight).toBe(125);
    expect(generateSheetSetTocTable(imperial, set, { x: 0, y: 0 }, print).textHeight * 25.4).toBeCloseTo(125);
  });
  it('prints the same index column insets at 1:50 for metre and millimetre drawings', () => {
    const headerPositions = (units: 'm' | 'mm') => {
      const doc = createBlankDocument('Plans', units);
      const set = createSheetSetProject('Plans', [{ fileName: 'Plans.dxf', doc }]);
      doc.entities.push(generateSheetSetTocTable(doc, set, { x: 0, y: 0 }, { scale: 50, textHeightMm: 3 }));
      doc.layouts = [{ ...doc.layouts[0], scale: 50, viewports: [] }];
      const pdf = new TextDecoder().decode(exportMultiLayoutPdf(doc));
      return [...pdf.matchAll(/([\d.]+) [\d.]+ Tm \((SHEET NO\.|SHEET TITLE|DRAWING FILE|LAYOUT|REV)\) Tj/g)]
        .map((match) => Number(match[1]));
    };

    const millimetres = headerPositions('mm');
    expect(millimetres).toHaveLength(5);
    expect(headerPositions('m')).toEqual(millimetres);
  });

  it('fits the painted strokes of a mixed-direction value inside its printed cell', () => {
    const doc = createBlankDocument('Plans', 'm');
    const set = createSheetSetProject('Plans', [{ fileName: 'Plans.dxf', doc }]);
    const index = generateSheetSetTocTable(doc, set, { x: 0, y: 0 }, { scale: 50, textHeightMm: 3 });
    doc.entities.push({ ...index, title: undefined, rows: 1, cols: 1, colWidths: [3.6],
      rowHeights: [index.rowHeights[0]], cells: [['[א]'.repeat(35)]] });
    doc.layouts = [{ ...doc.layouts[0], scale: 50, viewports: [] }];
    const pdf = new TextDecoder().decode(exportMultiLayoutPdf(doc));
    const border = [...pdf.matchAll(/^([\d.]+) ([\d.]+) m ([\d.]+) \2 l S$/gm)]
      .find(([, left, , right]) => Math.abs(Number(right) - Number(left) - 72 * 72 / 25.4) < 0.01);
    expect(border).toBeDefined();
    const paintedX = [...pdf.matchAll(/([\d.]+) 0 0 [\d.]+ ([\d.]+) [\d.]+ cm [\d.]+ w ([^\r\n]*?) S Q/g)]
      .flatMap(([, scale, x, paths]) => [...paths.matchAll(/(-?[\d.]+) -?[\d.]+ [ml]/g)]
        .map(([, localX]) => Number(x) + Number(localX) * Number(scale)));
    expect(paintedX.length).toBeGreaterThan(30);
    expect(Math.max(...paintedX)).toBeLessThan(Number(border?.[3]));
  });

  it('keeps index labels in the same columns across drawing units in DXF, SVG and Explode', () => {
    const exportPositions = (units: 'm' | 'mm') => {
      const doc = createBlankDocument('Plans', units);
      const set = createSheetSetProject('Plans', [{ fileName: 'Plans.dxf', doc }]);
      const table = generateSheetSetTocTable(doc, set, { x: 0, y: 0 }, { scale: 50, textHeightMm: 3 });
      doc.entities.push(table);
      const unitMm = units === 'm' ? 1000 : 1;
      const dxf = parseDxf(writeDxf(doc));
      const fromEntities = (entities: CadDocument['entities']) => entities
        .flatMap((entity) => entity.type === 'text' && (entity.text === 'SHEET NO.' || entity.text === 'REV')
          ? [Number((entity.position.x * unitMm).toFixed(4))] : []);
      const svg = exportDocumentToSvg(doc);
      const svgX = [...svg.matchAll(/<text x="([\d.]+)"[^>]*>(?:SHEET NO\.|REV)<\/text>/g)]
        .map(([, x]) => Number((Number(x) * unitMm).toFixed(4)));
      return { dxf: fromEntities(dxf.entities), svg: svgX, exploded: fromEntities(explodeEntity(table, doc) ?? []) };
    };

    expect(exportPositions('mm')).toEqual({ dxf: [50, 10250], svg: [50, 10250], exploded: [50, 10250] });
    expect(exportPositions('m')).toEqual(exportPositions('mm'));
  });

  it.each([
    { version: 'AC1004', write: writeDwg },
    { version: 'AC1015', write: (doc: CadDocument) => exportDwgExchange(doc, { includeDxf: false }).dwgBytes },
  ])('keeps fitted index column insets in $version DWG', async ({ version, write }) => {
    for (const units of ['m', 'mm'] as const) {
      const doc = createBlankDocument('Plans', units);
      const set = createSheetSetProject('Plans', [{ fileName: 'Plans.dxf', doc }]);
      doc.entities.push(generateSheetSetTocTable(doc, set, { x: 0, y: 0 }, { scale: 50, textHeightMm: 3 }));
      const exported = await parseDwg(write(doc), 'Plans.dwg');
      expect(exported.version).toBe(version);
      const positions = new Map(exported.doc.entities.flatMap((entity) =>
        entity.type === 'text' ? [[entity.text, entity.position.x]] : [],
      ));
      const unitMm = units === 'm' ? 1000 : 1;
      const title = [...positions.keys()].find((label) => label.includes('SHEET INDEX')) ?? '';
      for (const [label, expectedMm] of [[title, 5625], ['SHEET NO.', 50], ['A-001', 50], ['REV', 10250]] as const) {
        expect((positions.get(label) ?? NaN) * unitMm, `${version} ${units} / ${label}`).toBeCloseTo(expectedMm, 4);
      }
    }
  });

  it('follows the cursor as a ghost and lands exactly where the user clicks', () => {
    const doc = createBlankDocument('Anneks', 'mm');
    const table = {
      id: 'toc',
      type: 'table',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      position: { x: 0, y: 0 },
      rows: 1,
      cols: 1,
      colWidths: [10],
      rowHeights: [5],
      cells: [['A']],
      textHeight: 2.5,
    } as never;
    const state = createPlaceEntitiesState('SHEETSET Index Table', [table], { x: 0, y: 0 }, 'Placed at (%x, %y).');
    const preview = computeCommandPreview(state, { x: 300, y: -40 }, doc);
    expect((preview.entities[0] as unknown as { position: { x: number; y: number } }).position).toEqual({ x: 300, y: -40 });
    const res = handleCommandPoint(state, { x: 7000, y: 500 }, doc, 1);
    const next = apply(doc, res);
    const placed = next.entities.find((e) => e.type === 'table') as unknown as { position: { x: number; y: number }; id: string };
    expect(placed.position).toEqual({ x: 7000, y: 500 });
    expect(placed.id).not.toBe('toc');
    expect(res.nextState).toBeNull();
    expect(res.pushUndo).toBe(true);
    expect(res.logs?.[0]).toBe('Placed at (7000.0, 500.0).');
  });
});

describe('§7.2 — MVIEW viewports are placed with the mouse on the sheet', () => {
  it('warns about the A4 title without moving the chosen frame or treating a shared edge as overlap', () => {
    const doc = createBlankDocument('Detail', 'mm');
    const layout = { ...doc.layouts[0], paperSize: 'A4' as const, orientation: 'landscape' as const, showTitleBlock: true };
    const sheet = { ...doc, layouts: [layout], activeSpace: layout.id };
    const start = startCommand('MVIEW', sheet, new Set()).nextState!;
    const first = handleCommandPoint(start, { x: 15, y: 64 }, sheet, 1).nextState!;
    const scale = handleCommandInput(first, '1:100', sheet, null, 1).nextState!;
    const placed = handleCommandPoint(scale, { x: 186, y: 27 }, sheet, 1);
    const rect = { x: 15, y: 27, width: 171, height: 37 };
    const after = apply(sheet, placed).layouts[0];
    expect(after.viewports![0]).toMatchObject({ ...rect, scale: 100 });
    expect(viewportOverlap(layout, rect)).toBe('title');
    expect(commandHistoryLine(placed.logs!.at(-1)!, 'da')).toContain('overlapper tegningshovedet');
    expect(viewportOverlap({ ...layout, showTitleBlock: false }, rect)).toBeNull();
    expect(viewportOverlap(layout, { ...rect, y: 32 })).toBeNull();
    expect(viewportOverlap(after, { ...rect, y: 64 })).toBeNull();
    expect(viewportOverlap(after, { ...rect, y: 63 })).toBe('viewport');
  });

  it.each([1, 2, 5, 10, 25, 200, 500])('retains the first corner when changing to 1:%i', scale => {
    const doc = createBlankDocument('Detail', 'mm');
    const sheet = { ...doc, activeSpace: doc.layouts[0].id };
    const start = startCommand('MVIEW', sheet, new Set()).nextState!;
    const first = handleCommandPoint(start, { x: 20, y: 40 }, sheet, 1).nextState!;
    const selected = handleCommandInput(first, `1:${scale}`, sheet, null, 1).nextState!;
    const placed = handleCommandPoint(selected, { x: 104, y: 150 }, sheet, 1);
    expect(apply(sheet, placed).layouts[0].viewports![0]).toMatchObject({ x: 20, y: 40, width: 84, height: 110, scale });
  });

  it('localizes MVIEW history without translating sheet names, numbers or raw commands', () => {
    const doc = createBlankDocument('Anneks', 'mm');
    const name = 'Fit "East" · A3';
    doc.layouts[0].name = name;
    const start = startCommand('MVIEW', doc, new Set());
    const sheet = apply(doc, start);
    const da = (line: string) => commandHistoryLine(line, 'da');
    expect(da(start.logs![0])).toContain('Skiftede til arket "' + name + '"');
    expect(da(startCommand('MVIEW', sheet, new Set()).logs![0])).toMatch(/^MVIEW: Klik på to hjørner/);
    expect(da(sheetCommandCancelResult(start.nextState!)!.log)).toContain('Tilbage i modelrum');
    const first = handleCommandPoint(start.nextState!, { x: 20, y: 40 }, sheet, 1);
    const tiny = handleCommandPoint(first.nextState!, { x: 21, y: 42 }, sheet, 1);
    expect(da(tiny.logs![0])).toContain('mindst 5 mm');
    const placed = handleCommandPoint(first.nextState!, { x: 104, y: 150 }, sheet, 1);
    expect(da(placed.logs![0])).toContain('"' + name + '" (84×110 mm ved 20, 40 · Tilpas)');
    const next = apply(sheet, placed);
    const arranged = handleCommandInput(placed.nextState!, 'ARRANGE', next, null, 1);
    expect(da(arranged.logs![0])).toContain('Arrangerede 1 visningsvindue');
    const done = handleCommandInput(arranged.nextState!, 'DONE', apply(next, arranged), null, 1);
    expect(da(done.logs![0])).toContain('1 visningsvindue placeret på "' + name + '". Visningsvinduerne er arrangeret.');
    expect(commandHistoryLine(placed.logs![0], 'en')).toBe(placed.logs![0]);
    expect(da('> MVIEW Fit')).toBe('> MVIEW Fit');
  });

  // A typed corner is sheet mm in every drawing. Inch marks followed the drawing's unit, so 1",2" and 9",8" gave an
  // 8 x 6 mm viewport at (1, 2) in an inch drawing.
  describe.each(['in', 'ft', 'mm'] as const)('typed corners in a drawing in %s', (units) => {
    const doc = createBlankDocument('Detail', units);
    const sheet = { ...doc, activeSpace: doc.layouts[0].id };
    const start = startCommand('MVIEW', sheet, new Set()).nextState!;
    const type = (state: ActiveCommandState, text: string, mode?: 'separator' | 'decimal') => {
      const run = () => handleCommandInput(state, text, sheet, null, 1);
      return mode ? withTypedCommaMode(mode, run).result : run();
    };

    it.each([undefined, 'separator', 'decimal'] as const)('reads plain numbers as sheet mm (comma choice: %s)', (mode) => {
      for (const [text, x, y] of [['10,20', 10, 20], ['10;20', 10, 20], ['0,2', 0, 2], ['12.5,20', 12.5, 20], ['12.5;20.25', 12.5, 20.25]] as const) {
        const first = type(start, text, mode).nextState!;
        expect(first.step, text).toBe(1);
        expect(first.basePoint, text).toEqual({ x, y });
        expect(first.numbers?.[0], text).toBe(0);
      }
      const placed = type(type(start, '10,40', mode).nextState!, '213.2,192.4', mode);
      const vp = apply(sheet, placed).layouts[0].viewports!.at(-1)!;
      expect([vp.x, vp.y, vp.width, vp.height].map((n) => Number(n.toFixed(6)))).toEqual([10, 40, 203.2, 152.4]);
    });

    it.each([undefined, 'separator', 'decimal'] as const)('refuses unit marks and @ at both corners (comma choice: %s)', (mode) => {
      const first = type(start, '10,20', mode).nextState!;
      for (const state of [start, first]) {
        for (const text of ['1",2"', '9",8"', '1";2"', '1″,2″', "1',2'", `1'-2",3"`, '6-3/4,2', '25mm,50mm', '@10,5', '@10;5', '@10<45', '#10,5', '12,5;20', '12,5,3']) {
          const res = type(state, text, mode);
          expect(res.docPatch, text).toBeUndefined();
          expect(res.nextState, text).toBe(state);
          expect(res.logs, text).toHaveLength(1);
          expect(res.logs![0], text).toMatch(/^MVIEW: Click on the sheet, type x,y in sheet mm, a scale/);
        }
      }
    });

    it.each([undefined, 'separator', 'decimal'] as const)('still takes the typed scales, before and after the first corner (comma choice: %s)', (mode) => {
      const first = type(start, '10,20', mode).nextState!;
      for (const state of [start, first]) {
        for (const [text, scale] of [['50', 50], ['1:50', 50], ['5:1', 0.2], ['1/20', 20], ['0.2', 0.2], ['1:2,5', 2.5], ['FIT', 0]] as const) {
          const next = type({ ...state, numbers: [7, 0] }, text, mode).nextState!;
          expect(next.numbers?.[0], text).toBeCloseTo(scale, 12);
          expect(next.basePoint, text).toEqual(state.basePoint);
        }
      }
    });
  });

  it('starting from Model Space switches to the sheet and waits for two corners', () => {
    const doc = createBlankDocument('Anneks', 'mm');
    const res = startCommand('MVIEW', doc, new Set());
    expect(res.nextState?.name).toBe('MVIEW');
    expect(apply(doc, res).activeSpace).toBe(doc.layouts[0].id);
  });

  it('two clicks add a snapped viewport and the command keeps going until Esc/Enter', () => {
    let doc = { ...createBlankDocument('Anneks', 'mm') };
    doc = { ...doc, activeSpace: doc.layouts[0].id };
    let state = startCommand('MVIEW', doc, new Set()).nextState as ActiveCommandState;
    const scale50 = handleCommandInput(state, '50', doc, null, 1);
    state = scale50.nextState!;
    // The canvas sends the already-snapped point it showed in the ghost; the command commits exactly that
    state = handleCommandPoint(state, snapPaperPoint({ x: 11.2, y: 33.6 }, doc.layouts[0]).point, doc, 1).nextState!; // margin 10 / title-block top 32
    const second = handleCommandPoint(state, { x: 200, y: 150 }, doc, 1);
    doc = apply(doc, second);
    const added = doc.layouts[0].viewports![0];
    expect(added).toMatchObject({ x: 10, y: 32, width: 190, height: 118, scale: 50 });
    expect(second.nextState?.name).toBe('MVIEW');
    expect(second.nextState?.step).toBe(0);
    const done = handleCommandInput(second.nextState!, '', doc, null, 1);
    expect(done.nextState).toBeNull();
  });

  it('Esc/Enter with nothing placed returns to Model Space (a cancelled "+ Viewport" leaves no trace)', () => {
    const doc = createBlankDocument('Anneks', 'mm');
    const start = startCommand('MVIEW', doc, new Set());
    const onSheet = apply(doc, start);
    expect(onSheet.activeSpace).toBe(doc.layouts[0].id);
    const back = sheetCommandCancelResult(start.nextState!);
    expect(back && back.docPatch(onSheet).activeSpace).toBe('model');
    const enter = handleCommandInput(start.nextState!, '', onSheet, null, 1);
    expect(apply(onSheet, enter).activeSpace).toBe('model');
    // After placing one viewport the user stays on the sheet
    let state = handleCommandPoint(start.nextState!, { x: 20, y: 40 }, onSheet, 1).nextState!;
    state = handleCommandPoint(state, { x: 150, y: 140 }, onSheet, 1).nextState!;
    expect(sheetCommandCancelResult(state)).toBeNull();
  });

  it('rejects a rectangle under 5 mm and keeps the user in the command', () => {
    let doc = createBlankDocument('Anneks', 'mm');
    doc = { ...doc, activeSpace: doc.layouts[0].id };
    let state = startCommand('MVIEW', doc, new Set()).nextState as ActiveCommandState;
    state = handleCommandPoint(state, { x: 100, y: 100 }, doc, 1).nextState!;
    const tiny = handleCommandPoint(state, { x: 102, y: 101 }, doc, 1);
    expect(tiny.docPatch).toBeUndefined();
    expect(tiny.nextState?.step).toBe(0);
  });

  it('Auto-arrange fills the WHOLE drawing area (no empty lower half)', () => {
    const layout = createBlankDocument('A', 'mm').layouts[0];
    const area = paperDrawingArea(layout);
    const two = autoTileViewportRects(layout, 2);
    expect(two[0].y).toBeCloseTo(area.y, 0);
    expect(two[0].height).toBeCloseTo(area.height, 0);
    const four = autoTileViewportRects(layout, 4);
    expect(Math.min(...four.map((r) => r.y))).toBeCloseTo(area.y, 0);
  });

  it('paper snap & screen transform round-trip', () => {
    const layout = createBlankDocument('A', 'mm').layouts[0];
    expect(snapPaperPoint({ x: 1.5, y: 1 }, layout).point).toEqual({ x: 0, y: 0 });
    expect(snapPaperPoint({ x: 123.4, y: 222.2 }, layout).kind).toBe('grid');
    const t = computePaperSheetTransform(1200, 800, layout, { panX: 30, panY: -10, zoom: 1.5 });
    const mm = { x: 210, y: 148.5 };
    const back = screenToPaperMm(paperMmToScreen(mm, t), t);
    expect(back.x).toBeCloseTo(mm.x, 6);
    expect(back.y).toBeCloseTo(mm.y, 6);
  });
});

describe('§7.4 — one focused UI per task', () => {
  it('LAYOUT / PAGESETUP / PUBLISH open their own section of the Sheets dialog', () => {
    const doc = createBlankDocument('A', 'mm');
    expect(startCommand('LAYOUT', doc, new Set()).dialogTab).toBe('sheets');
    const page = startCommand('PAGESETUP', doc, new Set());
    expect(page.dialogTab).toBe('page');
    expect(page.logs?.[0]).toMatch(/Page Setup/);
    expect(page.logs?.[0]).not.toMatch(/Multi-Sheet Publish Manager/);
    expect(startCommand('PUBLISH', doc, new Set()).dialogTab).toBe('publish');
    expect(resolveSheetsSection('page')).toBe('page');
    expect(resolveSheetsSection(undefined)).toBe('sheets');
  });

  it('ETRANSMIT / TEMPLATE / SAVEGIT open Package & Export with visible options (§7.3)', () => {
    const doc = createBlankDocument('A', 'mm');
    for (const [cmd, tab] of [['ETRANSMIT', 'etransmit'], ['TEMPLATE', 'template'], ['SAVEGIT', 'git']] as const) {
      const res = startCommand(cmd, doc, new Set());
      expect(res.openDialog, cmd).toBe('package');
      expect(res.dialogTab, cmd).toBe(tab);
      expect(res.exportAction, cmd).toBeUndefined();
    }
  });

  it('ISOPLANE and VPORTS live in their own view group, not in sheets/publish', () => {
    expect(getFeatureForCommand('ISOPLANE').id).toBe('view_drafting_aids');
    expect(getFeatureForCommand('VPORTS').id).toBe('view_drafting_aids');
    expect(getFeatureForCommand('VPLAYER').id).toBe('sheets_publish_packaging');
  });
});

describe('RAPPORT §4 — eTransmit ships the pen table and hex colour fields accept typing', () => {
  it('packages an R2000 DWG that reopens its viewports in Desk2D and records the actual version', async () => {
    const pkg = createETransmitPackageWithListing(docWithViewports(1));
    const entries = readZipArchiveEntries(pkg.zip);
    const dwg = entries.get('Anneks.dwg')!;
    expect(readDwgVersionMagic(dwg)).toBe('AC1015');
    const reopened = await parseDwg(dwg, 'Anneks.dwg');
    expect(reopened.doc?.layouts[0].viewports?.[0]).toMatchObject({ scale: 50, width: 150 });
    const manifest = new TextDecoder().decode(entries.get('Anneks_manifest.txt'));
    expect(manifest).toContain('Anneks.dwg: AC1015');
    expect(manifest).toContain('native paper-space viewports');
  });

  it('packages the CTB pen table as a real .ctb file next to the drawing', () => {
    const d = { ...createBlankDocument('Anneks', 'mm'), ctbTable: [{ sourceColor: '#ff3b30', outputColor: '#000000', lineweightMm: 0.5, screening: 100 }] };
    const pkg = createETransmitPackageWithListing(d, { extraFiles: [{ name: 'Anneks_sheets.pdf', data: new Uint8Array([37, 80, 68, 70]) }] });
    const names = pkg.files.map((f) => f.name);
    expect(names).toContain('plotstyles/Anneks.ctb');
    expect(names).toContain('Anneks_sheets.pdf');
    expect(names).toContain('Anneks_manifest.txt');
  });

  it('normalises typed hex colours', () => {
    expect(normalizeHexColor('#FF3B30')).toBe('#ff3b30');
    expect(normalizeHexColor('f00')).toBe('#ff0000');
    expect(normalizeHexColor('red')).toBeNull();
  });

  it('warns in EN and DA when DWG + DXF includes a companion DXF for a drawing with an editable array', () => {
    const plain = createBlankDocument('Plain', 'mm');
    expect(packageDxfArrayNotice(plain, 'dwg', true, 'en')).toBeUndefined();
    const withArray: CadDocument = {
      ...plain,
      entities: [{
        id: 'c1',
        type: 'circle',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        visible: true,
        center: { x: 0, y: 90 },
        radius: 9,
        arrayMeta: {
          arrayId: 'arr_1',
          kind: 'polar',
          center: { x: 0, y: 0 },
          count: 8,
          fillAngleDeg: 360,
          rotateItems: true,
          sourceIds: ['c1'],
        },
      }],
    };
    expect(packageDxfArrayNotice(withArray, 'dwg', true, 'en')).toMatch(/separate objects.*\.f2d/i);
    expect(packageDxfArrayNotice(withArray, 'dwg', true, 'da')).toMatch(/separate objekter.*\.f2d.*samlet/i);
    expect(packageDxfArrayNotice(withArray, 'dwg', false, 'en')).toBeUndefined();
    expect(packageDxfArrayNotice(withArray, 'etransmit', true, 'en')).toBeUndefined();
  });
});
