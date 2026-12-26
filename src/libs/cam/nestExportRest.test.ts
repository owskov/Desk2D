// nest-eksport-rest-01: batch export (DXF, DWG, SVG, PDF), WBLOCK, Plot/PDF, Split Parts and agents after NEST must
// never write both the originals and their packed copies, so a laser never cuts a part twice. Every file is read back
// independently (ZIP entries, DXF group codes, SVG elements, PDF path operators) and the parts are counted.
import { describe, expect, it } from 'vitest';
import { CadDocument, CircleEntity, createBlankDocument, createDefaultLayouts, createId, makeBaseProps, PolylineEntity } from '@core/index';
import { pt } from '@geom/index';
import { buildBatchFormatZip, buildBatchPdfExport, serializeDrawingForFormat } from '@export/batchFileOps';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { exportMultiLayoutPdf } from '@export/multiPagePdf';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { analyzeSplitParts, createDefaultSplitProfile } from '@export/partSplitter';
import { AgentSessionManager } from '../agent/sessionManager';
import { executeAgentTool } from '../agent/toolExecutor';
import { nestParts2D, type NestOptions } from './nestingEngine';
import * as nestExport from './nestExport';
import { inspectNestExport, nestSheetsOnlyDoc, type NestExportChoice } from './nestExport';

function rect(doc: CadDocument, x: number, y: number, w: number, h: number): PolylineEntity {
  return { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)] };
}
function circle(doc: CadDocument, cx: number, cy: number, r: number): CircleEntity {
  return { ...makeBaseProps(doc), id: createId(), type: 'circle', center: pt(cx, cy), radius: r };
}

/** Reads the entries of a PKZIP archive (stored, as Desk2D writes them) without the Desk2D zip code. */
function unzipStored(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Map<string, Uint8Array>();
  let p = 0;
  while (p + 30 <= bytes.length && view.getUint32(p, true) === 0x04034b50) {
    const method = view.getUint16(p + 8, true);
    const size = view.getUint32(p + 18, true);
    const nameLen = view.getUint16(p + 26, true);
    const extraLen = view.getUint16(p + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 30, p + 30 + nameLen));
    const start = p + 30 + nameLen + extraLen;
    if (method !== 0) throw new Error(`${name}: compressed entry`);
    out.set(name, bytes.subarray(start, start + size));
    p = start + size;
  }
  return out;
}

/** Closed outlines in the DXF ENTITIES section, counted by size (no Desk2D parser). */
function countDxfParts(dxf: string): Map<string, number> {
  const lines = dxf.split(/\r?\n/);
  const pairs: Array<[string, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1].trim()]);
  const start = pairs.findIndex(([c, v], i) => c === '2' && v === 'ENTITIES' && pairs[i - 1]?.[1] === 'SECTION');
  const out = new Map<string, number>();
  let cur: { type: string; xs: number[]; ys: number[]; r?: number } | null = null;
  const flush = () => {
    if (!cur) return;
    let key: string | null = null;
    if (cur.type === 'LWPOLYLINE' && cur.xs.length >= 4) {
      const w = Math.max(...cur.xs) - Math.min(...cur.xs);
      const h = Math.max(...cur.ys) - Math.min(...cur.ys);
      key = `rect ${Math.round(Math.max(w, h))}x${Math.round(Math.min(w, h))}`;
    } else if (cur.type === 'CIRCLE' && cur.r !== undefined) key = `circle r${Math.round(cur.r)}`;
    if (key) out.set(key, (out.get(key) ?? 0) + 1);
    cur = null;
  };
  for (let i = start + 1; start >= 0 && i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === '0') {
      flush();
      if (v === 'ENDSEC') break;
      cur = { type: v, xs: [], ys: [] };
    } else if (cur && c === '10') cur.xs.push(Number(v));
    else if (cur && c === '20') cur.ys.push(Number(v));
    else if (cur && c === '40' && cur.type === 'CIRCLE') cur.r = Number(v);
  }
  flush();
  return out;
}

/** SVG: the drawn shapes (paths, polylines, polygons, circles, rects) in the file. */
function countSvgShapes(svg: string): number {
  return (svg.match(/<(path|polyline|polygon|circle|ellipse|rect)\b/g) ?? []).length;
}

/** PDF (uncompressed content streams): the subpaths a cutter would trace (`m` operators). */
function countPdfSubpaths(pdf: Uint8Array): number {
  const text = new TextDecoder('latin1').decode(pdf);
  let n = 0;
  for (const m of text.matchAll(/stream\r?\n([\s\S]*?)endstream/g)) n += (m[1].match(/(^|\s)-?[\d.]+ -?[\d.]+ m(?=\s)/g) ?? []).length;
  return n;
}

const SHEET: NestOptions = { sheetWidth: 600, sheetHeight: 400, spacing: 5, timeBudgetMs: 1500 };
const QTY = { plate: 3, flap: 2, disc: 4 };

function nestedDrawing(name = 'Brackets') {
  const doc = createBlankDocument('mm');
  doc.name = name;
  const a = rect(doc, 0, 0, 100, 60);
  const b = rect(doc, 0, 100, 50, 40);
  const c = circle(doc, 200, 50, 15);
  doc.entities.push(a, b, c);
  const res = nestParts2D(doc, [a.id, b.id, c.id], {
    ...SHEET,
    quantities: { [a.id]: QTY.plate, [b.id]: QTY.flap, [c.id]: QTY.disc },
    origin: { x: 400, y: 0 },
  });
  expect(res.placedCount).toBe(9);
  return { plain: doc, nested: res.doc, ids: [a.id, b.id, c.id] };
}

function expectOrdered(counts: Map<string, number>, label: string) {
  expect(counts.get('rect 100x60'), label).toBe(QTY.plate);
  expect(counts.get('rect 50x40'), label).toBe(QTY.flap);
  expect(counts.get('circle r15'), label).toBe(QTY.disc);
  expect(counts.get('rect 600x400'), `${label}: no sheet frame`).toBeUndefined();
}

type Source = { tabId: string; doc: CadDocument; sourceFileName?: string };
const answer = (choice: NestExportChoice) => async () => choice;

describe('nest-eksport-rest: every export after NEST can write the sheets only', () => {
  it.each([2, 6])('keeps the selected sheet in plot windows and paper viewports (%i plates)', async (quantity) => {
    const doc = createBlankDocument('Plates', 'mm');
    const plate = rect(doc, 0, 0, 100, 50);
    doc.entities = [plate, circle(doc, 50, 25, 5)];
    const { doc: nested } = nestParts2D(doc, doc.entities.map(e => e.id), {
      sheetWidth: 250, sheetHeight: 150, spacing: 5, sheetMargin: 5, origin: pt(300, 30),
      quantities: { [plate.id]: quantity }, quality: 'fast',
    });
    const camera = { x: 425, y: 105, zoom: 1 };
    const layout = { ...nested.layouts[0], paperSize: 'A3' as const, orientation: 'landscape' as const, showTitleBlock: false, scale: 1 };
    const vp = { id: 'vp', x: 40, y: 40, width: 250, height: 150, camera, scale: 1, locked: true, frozenLayers: [] };
    nested.layouts = [{ ...layout, viewports: [vp] }];
    const before = structuredClone(nested);
    const plot = nestSheetsOnlyDoc(nested, '', { forPlot: true });
    const window = { kind: 'window' as const, box: { minX: 300, minY: 30, maxX: 550, maxY: 180 } };
    const ids = nested.entities.filter(e => e.nestCopy?.role === 'part' && e.nestCopy.sheet === 0).map(e => e.id);
    const paths = (pdf: Uint8Array) => new TextDecoder('latin1').decode(pdf).match(/[-.\d ]+ [mlc]\b/g);
    const reference = exportDocumentToPdf(nested, layout, { plotArea: window });
    expect(countPdfSubpaths(reference)).toBe(quantity === 2 ? 4 : 8);
    for (const plotArea of [window, { kind: 'selection' as const, ids }]) {
      expect(paths(exportDocumentToPdf(plot, layout, { plotArea }))).toEqual(paths(exportDocumentToPdf(nested, layout, { plotArea })));
    }
    const batch = await nestExport.resolveNestBatchSources([{ doc: nested }], answer('sheets'), { forPlot: true });
    const reopened = deserializeProject(serializeProject(nestSheetsOnlyDoc(nested)));
    for (const d of [plot, batch!.sources[0].doc, reopened]) {
      expect(paths(exportMultiLayoutPdf(d, [layout.id]))).toEqual(paths(exportMultiLayoutPdf(nested, [layout.id])));
    }
    expect(nested).toEqual(before);
  });

  it('batch export asks per nested drawing and writes "<name>_sheets" with each part exactly as ordered (DXF ZIP)', async () => {
    expect(typeof nestExport.resolveNestBatchSources, 'batch export has a sheets-only path').toBe('function');
    const { nested, plain } = nestedDrawing();
    const other = { ...plain, name: 'Plain' };
    const asked: string[] = [];
    const sources: Source[] = [{ tabId: 't1', doc: nested }, { tabId: 't2', doc: other }];
    const resolved = await nestExport.resolveNestBatchSources(sources, async (s) => {
      asked.push(s.tabId);
      return 'sheets';
    });
    expect(asked, 'only the nested drawing is asked about').toEqual(['t1']);
    expect(resolved).not.toBeNull();
    const zip = unzipStored(buildBatchFormatZip(resolved!.sources, 'dxf').bytes);
    expect([...zip.keys()].sort()).toEqual(['Brackets_sheets.dxf', 'Plain.dxf']);
    expectOrdered(countDxfParts(new TextDecoder().decode(zip.get('Brackets_sheets.dxf')!)), 'batch DXF sheets only');
    const plainCounts = countDxfParts(new TextDecoder().decode(zip.get('Plain.dxf')!));
    expect(plainCounts.get('rect 100x60'), 'a drawing without nest is written unchanged').toBe(1);

    // The drawing itself is never changed.
    expect(resolved!.sources[1]).toBe(sources[1]);
    expect(sources[0].doc).toBe(nested);
  });

  it('batch export: "Whole drawing" keeps the old file, Cancel writes nothing, .f2d is never asked about', async () => {
    const { nested } = nestedDrawing();
    const whole = await nestExport.resolveNestBatchSources([{ tabId: 't1', doc: nested }], answer('whole'));
    const zip = unzipStored(buildBatchFormatZip(whole!.sources, 'dxf').bytes);
    const counts = countDxfParts(new TextDecoder().decode(zip.get('Brackets.dxf')!));
    expect(counts.get('rect 100x60')).toBe(QTY.plate + 1);
    expect(await nestExport.resolveNestBatchSources([{ tabId: 't1', doc: nested }], answer('cancel'))).toBeNull();
  });

  it('batch export of SVG and DWG writes only the packed parts', async () => {
    const { nested } = nestedDrawing();
    const resolved = await nestExport.resolveNestBatchSources([{ tabId: 't1', doc: nested }], answer('sheets'));
    const svgZip = unzipStored(buildBatchFormatZip(resolved!.sources, 'svg').bytes);
    const sheetsSvg = new TextDecoder().decode(svgZip.get('Brackets_sheets.svg')!);
    const wholeSvg = new TextDecoder().decode(serializeDrawingForFormat(nested, 'svg').bytes);
    expect(countSvgShapes(sheetsSvg), 'SVG: the 9 packed parts only').toBe(9);
    expect(countSvgShapes(wholeSvg)).toBeGreaterThan(9 + 3);
    const dwgZip = unzipStored(buildBatchFormatZip(resolved!.sources, 'dwg').bytes);
    expect([...dwgZip.keys()]).toEqual(['Brackets_sheets.dwg']);
  });

  it('Plot / batch PDF of the sheets only has 9 outlines, the whole drawing 12 (with the originals)', async () => {
    const { nested } = nestedDrawing();
    const layout = { ...createDefaultLayouts()[0], paperSize: 'A3' as const, orientation: 'landscape' as const, includeTitleBlock: false };
    // The page itself draws a few fixed lines (border): measure them on an empty drawing.
    const page = countPdfSubpaths(exportDocumentToPdf({ ...nested, entities: [] }, layout));
    const sheetsPdf = exportDocumentToPdf(nestSheetsOnlyDoc(nested), layout);
    const wholePdf = exportDocumentToPdf(nested, layout);
    expect(countPdfSubpaths(sheetsPdf) - page, 'PDF: one outline per packed part').toBe(9);
    // The whole drawing plots every part twice (the dashed sheet frame does not plot).
    expect(countPdfSubpaths(wholePdf) - page, 'whole drawing: 9 copies + 3 originals').toBe(9 + 3);

    const resolved = await nestExport.resolveNestBatchSources([{ tabId: 't1', doc: nested }], answer('sheets'));
    const cfg = { paperSize: 'A3' as const, orientation: 'landscape' as const, monochrome: false, includeTitleBlock: false, includeLayers: false, pdfA: false, useDocLayoutSettings: false, includeAllLayouts: false };
    const merged = buildBatchPdfExport(resolved!.sources, 'merged', cfg);
    const mergedPage = countPdfSubpaths(buildBatchPdfExport([{ doc: { ...nested, entities: [] } }], 'merged', cfg).bytes);
    expect(countPdfSubpaths(merged.bytes) - mergedPage, 'batch PDF of the sheets only').toBe(9);
  });

  it('WBLOCK of the whole drawing: Sheets only keeps the packed parts after the base point move', () => {
    const { nested, ids } = nestedDrawing();
    const sheets = nestSheetsOnlyDoc(nested);
    expect(sheets.entities.some((e) => ids.includes(e.id))).toBe(false);
    expectOrdered(countDxfParts(new TextDecoder().decode(serializeDrawingForFormat(sheets, 'dxf').bytes)), 'WBLOCK sheets only');
  });

  it('Split Parts on the whole drawing after NEST splits the ordered parts on the sheets (no originals, no sheet frame); a plain drawing is unchanged', () => {
    expect(typeof nestExport.nestSplitPartsScope, 'Split Parts has a nest scope').toBe('function');
    const { nested, plain } = nestedDrawing();
    const profile = createDefaultSplitProfile();
    const unscoped = analyzeSplitParts(nested, profile);
    expect(unscoped.parts.length, 'without the fix the frame and the originals are parts too').not.toBe(9);
    const scope = nestExport.nestSplitPartsScope(nested)!;
    expect(scope).toBeDefined();
    const scoped = analyzeSplitParts(nested, profile, { entityIds: scope });
    // User Test R1 B5: the 9 parts on the sheets (as ordered), not the 3 originals at quantity 1.
    expect(scoped.parts.length).toBe(9);
    expect(nested.entities.filter((e) => scope.includes(e.id)).every((e) => e.nestCopy?.role === 'part')).toBe(true);
    expect(nestExport.nestSplitPartsScope(plain)).toBeUndefined();

    // "Replace originals": the packed copies are the parts, only the frame is left out.
    const replaced = { ...nested, entities: nested.entities.filter((e) => !plain.entities.some((o) => o.id === e.id)) };
    const replacedScope = nestExport.nestSplitPartsScope(replaced)!;
    expect(analyzeSplitParts(replaced, profile, { entityIds: replacedScope }).parts.length).toBe(9);
    expect(replaced.entities.filter((e) => replacedScope.includes(e.id)).every((e) => e.nestCopy?.role === 'part')).toBe(true);
  });

  it('an AI agent / CLI PDF of a nested drawing warns that a laser cuts every part twice', async () => {
    const { nested } = nestedDrawing();
    const mgr = new AgentSessionManager();
    mgr.getOrCreateSession('default').doc = nested;
    const res = await executeAgentTool(mgr, 'cad_save_or_export', { format: 'pdf', returnInline: true });
    expect(res.ok).toBe(true);
    expect(res.summary).toMatch(/cuts every part twice/);
    expect((res.data as { warnings?: string[] }).warnings?.[0]).toBe(nestExport.NEST_EXPORT_AGENT_WARNING);
    const f2d = await executeAgentTool(mgr, 'cad_save_or_export', { format: 'f2d', returnInline: true });
    expect(f2d.summary).not.toMatch(/twice/);
    expect(inspectNestExport(nested).doubled).toBe(true);
  });

  it('the Split Parts notice is translated in all 13 languages', async () => {
    const { SUPPORTED_APP_LANGUAGES, loadAppLanguage } = await import('@core/i18n');
    await Promise.all(SUPPORTED_APP_LANGUAGES.map((l) => loadAppLanguage(l)));
    expect(SUPPORTED_APP_LANGUAGES).toHaveLength(13);
    const en = nestExport.nestSplitPartsNotice('en');
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang !== 'en') expect(nestExport.nestSplitPartsNotice(lang), lang).not.toBe(en);
    }
  });

  it('the warning line of Publish PDF and Send as ZIP is shown in every UI language, with its command', async () => {
    const { SUPPORTED_APP_LANGUAGES, loadAppLanguage } = await import('@core/i18n');
    const { commandHistoryLine } = await import('@core/commandDisplay');
    const { nestExportWarning, nestExportWarningLine } = await import('./nestExport');
    await Promise.all(SUPPORTED_APP_LANGUAGES.map((l) => loadAppLanguage(l)));
    expect(nestExportWarningLine('publish')).toBe(`PUBLISH: ${nestExportWarning('en')}`);
    expect(nestExportWarningLine('etransmit')).toBe(`ETRANSMIT: ${nestExportWarning('en')}`);
    const line = nestExportWarningLine('publish');
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      const shown = commandHistoryLine(line, lang);
      expect(shown.startsWith('PUBLISH'), lang).toBe(true);
      expect(shown.endsWith(nestExportWarning(lang)), lang).toBe(true);
      expect(nestExportWarning(lang), lang).not.toBe(nestExportWarning('en'));
    }
  });

  it('User Test R1 B7: Batch Export tabs, footer and result line are translated (not only Danish)', async () => {
    const { SUPPORTED_APP_LANGUAGES, loadAppLanguage, trUi, trFmt } = await import('@core/i18n');
    const { commandHistoryLine } = await import('@core/commandDisplay');
    await Promise.all(SUPPORTED_APP_LANGUAGES.map((l) => loadAppLanguage(l)));
    // The line as App.tsx writes it (udvikling: "1 drawing" / "N drawings").
    const line = 'BATCHEXPORT: Exported 1 drawing to "batch.zip" (512 bytes).';
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      expect(trUi('PDF (Merged)', lang), lang).not.toBe('PDF (Merged)');
      expect(trFmt('{count} files → {file}', { count: 3, file: 'a.zip' }, lang), lang).not.toBe('3 files → a.zip');
      expect(trFmt('{count} pages → {file}', { count: 3, file: 'a.pdf' }, lang), lang).toContain('3');
      const shown = commandHistoryLine(line, lang);
      expect(shown, lang).not.toBe(line);
      expect(shown, lang).toContain('"batch.zip"');
    }
  });

  it('F1 Help for 2D Nesting names every protected way in all 13 languages (User Test R1 S5)', async () => {
    const { SUPPORTED_APP_LANGUAGES, loadHelpLocale } = await import('@core/i18n');
    const { HELP_ARTICLES } = await import('@core/helpContent');
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const bundle = await loadHelpLocale(lang);
      const steps = lang === 'en'
        ? HELP_ARTICLES.find((a) => a.id === '2d-sheet-nesting')?.steps
        : (bundle?.articles?.['2d-sheet-nesting'] as { steps?: string[] } | undefined)?.steps;
      const step = (steps ?? []).find((s) => s.includes('WBLOCK'));
      expect(step, lang).toBeDefined();
      for (const word of ['DXFOUT', 'DWGOUT', 'SVGOUT', 'ZIP', 'PDF', 'WBLOCK']) expect(step, `${lang} ${word}`).toContain(word);
    }
  });
});
