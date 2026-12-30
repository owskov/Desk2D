import { beforeAll, describe, expect, it } from 'vitest';
import { trUi } from '@core/i18n';
import { createBlankDocument, resolveDrawingFileFormat, SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage, type CadDocument, type LayoutConfig } from '@core/index';
import {
  buildDwgExportFeedback,
  buildDxfExportFeedback,
  buildGcodeExportFeedback,
  buildPdfExportFeedback,
  buildPlotPdfFileName,
  buildSaveAsDxfDialogNotice,
  buildSaveAsFeedback,
  buildSvgExportFeedback,
  quickExportCopyOrigin,
  suggestQuickExportFileName,
} from './exportFeedback';

function makeDocWithHiddenLayers(name: string, hiddenCount: number): CadDocument {
  const doc = createBlankDocument(name);
  const layers = [doc.layers[0]];
  for (let i = 1; i <= hiddenCount; i++) {
    layers.push({
      name: `HIDDEN_${i}`,
      color: '#38bdf8',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: false,
      frozen: false,
      locked: false,
      printable: true,
    });
  }
  doc.layers = layers;
  doc.entities = [
    {
      id: 'l1',
      type: 'line',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
      p1: { x: 0, y: 0 },
      p2: { x: 100, y: 0 },
    },
    ...(hiddenCount > 0
      ? [{
          id: 'l2',
          type: 'line' as const,
          layer: 'HIDDEN_1',
          color: 'BYLAYER',
          linetype: 'BYLAYER' as const,
          lineweight: -1,
          ltscale: 1,
          p1: { x: 0, y: 20 },
          p2: { x: 100, y: 20 },
        }]
      : []),
  ];
  return doc;
}

const BASE_LAYOUT: LayoutConfig = {
  id: 'layout-1',
  name: 'Layout1',
  paperSize: 'A4',
  orientation: 'landscape',
  scale: 0,
  monochrome: false,
  showTitleBlock: true,
  title: 'Drawing',
  drawingNumber: 'DWG-01',
  revision: 'A',
  author: '',
  viewports: [],
  paperEntities: [],
};

beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en').map((l) => loadAppLanguage(l)));
});

describe('Quick-export filename and overwrite protection (Req 3 & 6)', () => {
  it('adds _export for File/top-bar quick export of an opened customer DWG/DXF', () => {
    expect(suggestQuickExportFileName({
      docName: 'kontor-etage-da',
      ext: 'dwg',
      openedFileName: 'kontor-etage-da.dwg',
      quickExport: true,
    })).toBe('kontor-etage-da_export.dwg');

    expect(suggestQuickExportFileName({
      docName: 'customer-part',
      ext: 'dxf',
      openedFileName: 'customer-part.dxf',
      quickExport: true,
    })).toBe('customer-part_export.dxf');

    expect(suggestQuickExportFileName({
      docName: 'kontor-etage-da',
      ext: 'dxf',
      openedFileName: 'kontor-etage-da.dwg',
      quickExport: true,
    })).toBe('kontor-etage-da_export.dxf');
  });

  it('never doubles _export and never alters user-named, .f2d, override, or scripted exports', () => {
    expect(suggestQuickExportFileName({
      docName: 'plan_export',
      ext: 'dwg',
      openedFileName: 'plan_export.dwg',
      quickExport: true,
    })).toBe('plan_export.dwg');

    // User's new drawing (not opened from external file)
    expect(suggestQuickExportFileName({
      docName: 'Bracket',
      ext: 'dwg',
      openedFileName: null,
      quickExport: true,
    })).toBe('Bracket.dwg');

    // User's own .f2d project
    expect(suggestQuickExportFileName({
      docName: 'MyProject',
      ext: 'dwg',
      openedFileName: 'MyProject.f2d',
      quickExport: true,
    })).toBe('MyProject.dwg');

    // User renamed an opened customer drawing themselves
    expect(suggestQuickExportFileName({
      docName: 'kontor-etage-rettet',
      ext: 'dwg',
      openedFileName: 'kontor-etage-da.dwg',
      quickExport: true,
    })).toBe('kontor-etage-rettet.dwg');

    // User saved under their own name (userNamed)
    expect(suggestQuickExportFileName({
      docName: 'kontor-etage-da',
      ext: 'dwg',
      openedFileName: 'kontor-etage-da.dwg',
      userNamed: true,
      quickExport: true,
    })).toBe('kontor-etage-da.dwg');

    // Nesting override doc (_sheets) and non-interactive script/CLI/macro export
    expect(suggestQuickExportFileName({
      docName: 'part_sheets',
      ext: 'dxf',
      openedFileName: 'part.dxf',
      hasOverrideDoc: true,
      quickExport: true,
    })).toBe('part_sheets.dxf');

    expect(suggestQuickExportFileName({
      docName: 'kontor-etage-da',
      ext: 'dwg',
      openedFileName: 'kontor-etage-da.dwg',
      quickExport: false,
    })).toBe('kontor-etage-da.dwg');
  });

  it('protects desktop original without triggering a browser file-picker dialog', () => {
    const origin = quickExportCopyOrigin({
      openedFileName: 'kontor-etage-da.dwg',
      saveOriginId: 'orig-123',
      quickExport: true,
    });
    expect(origin).toEqual({
      id: 'orig-123',
      copy: true,
      protectExisting: true,
    });
    expect(origin?.choose).toBeUndefined();
    expect(origin?.handle).toBeUndefined();

    // User's own drawing or non-quick export gets no extra restriction
    expect(quickExportCopyOrigin({ openedFileName: null, quickExport: true })).toBeUndefined();
    expect(quickExportCopyOrigin({ openedFileName: 'MyProject.f2d', quickExport: true })).toBeUndefined();
    expect(quickExportCopyOrigin({ openedFileName: 'kontor.dwg', quickExport: false })).toBeUndefined();
  });
});

describe('Distinct PDF filenames (Req 4)', () => {
  it('gives distinct, Windows-safe names for Fit, scale, portrait, window, selection, and tiled prints', () => {
    const used = new Map<string, string>();
    const fit = buildPlotPdfFileName({ docName: 'Plan', layout: { ...BASE_LAYOUT, scale: 0 }, usedSignatures: used });
    const s50 = buildPlotPdfFileName({ docName: 'Plan', layout: { ...BASE_LAYOUT, scale: 50 }, usedSignatures: used });
    const s50p = buildPlotPdfFileName({ docName: 'Plan', layout: { ...BASE_LAYOUT, scale: 50, orientation: 'portrait' }, usedSignatures: used });
    const win1 = buildPlotPdfFileName({
      docName: 'Plan',
      layout: { ...BASE_LAYOUT, scale: 1 },
      plotArea: { kind: 'window', box: { minX: 0, minY: 0, maxX: 100, maxY: 100 } },
      usedSignatures: used,
    });
    const win2 = buildPlotPdfFileName({
      docName: 'Plan',
      layout: { ...BASE_LAYOUT, scale: 1 },
      plotArea: { kind: 'window', box: { minX: 200, minY: 0, maxX: 300, maxY: 100 } },
      usedSignatures: used,
    });
    const sel = buildPlotPdfFileName({
      docName: 'Plan',
      layout: { ...BASE_LAYOUT, scale: 1 },
      plotArea: { kind: 'selection', ids: ['l1'] },
      usedSignatures: used,
    });
    const tiled = buildPlotPdfFileName({
      docName: 'Plan',
      layout: { ...BASE_LAYOUT, tiledPrint: true, tileScale: 1 },
      tileGrid: { cols: 3, rows: 3, totalSheets: 9, scale: 1 },
      usedSignatures: used,
    });

    const all = [fit, s50, s50p, win1, win2, sel, tiled];
    expect(new Set(all).size).toBe(all.length);
    for (const name of all) {
      expect(name).toMatch(/\.pdf$/);
      expect(name).not.toMatch(/[<>:"/\\|?*]/);
    }
    expect(tiled).toBe('Plan_1-1_A4_tiled_3x3.pdf');
    expect(win1).toBe('Plan_area_1-1_A4.pdf');
    expect(win2).toBe('Plan_area_1-1_A4_2.pdf');
    expect(sel).toBe('Plan_area_1-1_A4_3.pdf');
    expect(s50).toBe('Plan_1-50_A4.pdf');
    expect(fit).toBe('Plan_A4.pdf');
  });

  it('keeps sheet names and separates even nearby windows within the desktop limit', () => {
    const input = { docName: 'Plan', layout: BASE_LAYOUT, lang: 'da' as const, usedSignatures: new Map<string, string>() };
    expect(buildPlotPdfFileName({ ...input, sheet: 'Øst' })).toBe('Plan_Øst_A4.pdf');
    const windowName = (minX: number, docName = 'Plan') => buildPlotPdfFileName({
      ...input, docName, plotArea: { kind: 'window', box: { minX, minY: 0, maxX: 10, maxY: 10 } },
    });
    expect(windowName(0)).toBe('Plan_udsnit_A4.pdf');
    expect(windowName(0.1)).toBe('Plan_udsnit_A4_2.pdf');
    expect(windowName(0)).toBe('Plan_udsnit_A4.pdf');
    windowName(0, 'x'.repeat(200));
    expect(windowName(0.1, 'x'.repeat(200))).toBe('x'.repeat(174) + '_2.pdf');
  });

  it('keeps _sheets_*.pdf convention for nested sheets exports', () => {
    const name = buildPlotPdfFileName({ docName: 'Bracket_sheets', layout: BASE_LAYOUT });
    expect(name).toMatch(/_sheets_.*\.pdf$/);
  });
});

describe('Concise export summary, details list, and log ordering (Req 2)', () => {
  it('DWG: puts long color/detail lines BEFORE the final 1-line summary and notes hidden layers', () => {
    const doc = makeDocWithHiddenLayers('kontor', 3);
    const fb = buildDwgExportFeedback({
      fileName: 'kontor_export.dwg',
      doc,
      version: 'DWG R2000 (AC1015)',
      detailLines: ['DWG colors: layer "WALL" #38bdf8 → cyan (ACI 4)', 'DWG colors: empty layer "NOTES" #94a3b8 → ACI 253'],
      lang: 'da',
    });
    expect(fb.summary).toContain('kontor_export.dwg');
    expect(fb.summary).toContain('AC1015');
    expect(fb.summary).toContain('3 skjulte lag er med som slukkede');
    expect(fb.summary).not.toContain('\n');
    expect(fb.details.length).toBeGreaterThanOrEqual(3);
    expect(fb.logLines.at(-1)).toBe(fb.summary);
    expect(fb.logLines).toEqual([...fb.details, fb.summary]);
  });

  it('DXF: includes version, hidden layer count, keeps Exported ASCII DXF prefix in raw log, and puts summary last', () => {
    const doc = makeDocWithHiddenLayers('part', 1);
    const fb = buildDxfExportFeedback({
      fileName: 'part_export.dxf',
      doc,
      version: 'AC1015',
      detailLines: ['DXF export notice: test detail'],
      lang: 'en',
    });
    expect(fb.summary).toContain('part_export.dxf');
    expect(fb.summary).toContain('DXF AC1015');
    expect(fb.summary).toContain('1 hidden layer included as off');
    expect(fb.rawLogLine).toMatch(/^Exported ASCII DXF "part_export\.dxf"/);
    expect(fb.logLines.at(-1)).toBe(fb.rawLogLine);
    expect(fb.details.length).toBeGreaterThanOrEqual(2);
  });

  it('SVG: concise 1-line summary with format/version and omitted hidden layers when applicable', () => {
    const clean = buildSvgExportFeedback({
      fileName: 'bracket.svg',
      doc: makeDocWithHiddenLayers('bracket', 0),
      detailLines: [],
      lang: 'en',
    });
    expect(clean.summary).toContain('bracket.svg');
    expect(clean.summary).toContain('SVG 1.1');
    expect(clean.summary).not.toContain('cutting file');
    expect(clean.details).toEqual([]);
    expect(clean.tone).toBe('success');

    const withHidden = buildSvgExportFeedback({
      fileName: 'bracket.svg',
      doc: makeDocWithHiddenLayers('bracket', 2),
      detailLines: [],
      lang: 'da',
    });
    expect(withHidden.summary).toContain('bracket.svg');
    expect(withHidden.summary).toContain('SVG 1.1');
    expect(withHidden.summary).toContain('1 skjult lag udeladt');
  });

  it('keeps the effective Fit enlargement in the filename and localized history without losing the Fit setting', () => {
    const input = { docName: '2', layout: BASE_LAYOUT, usedSignatures: new Map<string, string>() };
    const fitScale = 0.2;
    const fileName = buildPlotPdfFileName({ ...input, fitScale });
    expect(fileName).toBe('2_5-1_A4.pdf');
    expect(buildPlotPdfFileName({ ...input, layout: { ...BASE_LAYOUT, scale: fitScale } })).toBe('2_5-1_A4_2.pdf');
    expect(buildPlotPdfFileName({ ...input, fitScale })).toBe(fileName);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const feedback = buildPdfExportFeedback({ fileName, layout: BASE_LAYOUT, fitScale, detailLines: ['detail'], lang });
      expect(feedback.logLines).toEqual(['detail', feedback.summary]);
      expect(feedback.summary).toContain(fileName);
      expect(feedback.summary).toContain('≈5:1');
      expect(feedback.summary).toContain(trUi('Fit', lang) + ' ≈5:1');
      if (lang === 'da') expect(feedback.summary).toContain('Vis alt ≈5:1');
      if (lang === 'en') expect(feedback.summary).toContain('Fit ≈5:1');
    }
  });

  it('PDF: states 9 sheets at 1:1 for tiled print and window/scale for single-sheet print', () => {
    const tiled = buildPdfExportFeedback({
      fileName: 'frame_A4_tiled_3x3_1-1.pdf',
      layout: { ...BASE_LAYOUT, tiledPrint: true, tileScale: 1 },
      tileGrid: { cols: 3, rows: 3, totalSheets: 9, scale: 1 },
      detailLines: [],
      lang: 'da',
    });
    expect(tiled.summary).toContain('frame_A4_tiled_3x3_1-1.pdf');
    expect(tiled.summary).toContain('PDF 1.4');
    expect(tiled.summary).toContain('9 ark i 1:1');
    expect(tiled.logLines.at(-1)).toBe(tiled.summary);

    const win = buildPdfExportFeedback({
      fileName: 'plan_A4_window_1-50.pdf',
      layout: { ...BASE_LAYOUT, scale: 50, pdfA: true },
      plotArea: { kind: 'window', box: { minX: 0, minY: 0, maxX: 50, maxY: 50 } },
      detailLines: ['PDF export notice: test'],
      lang: 'en',
    });
    expect(win.summary).toContain('plan_A4_window_1-50.pdf');
    expect(win.summary).toContain('PDF/A-1b');
    expect(win.summary).toContain('1:50');
    expect(win.summary).toContain('window');
    expect(win.logLines.at(-1)).toBe(win.summary);
  });

  it('G-code: states filename, post/unit format, paths & passes, and puts long warnings in details', () => {
    const fb = buildGcodeExportFeedback({
      fileName: 'plate.nc',
      post: 'GRBL',
      unitLabel: 'G21 mm',
      pathCount: 6,
      passCount: 2,
      sheetCount: 1,
      skippedCount: 0,
      detailLines: ['Dry-run the exported program above the sheet before the first real cut.'],
      lang: 'da',
    });
    expect(fb.summary).toContain('plate.nc');
    expect(fb.summary).toContain('GRBL');
    expect(fb.summary).toContain('G21 mm');
    expect(fb.summary).toMatch(/\b6 baner\b/);
    expect(fb.summary).toMatch(/\b2 gennemløb\b/);
    expect(fb.details.length).toBe(1);
    expect(fb.logLines.at(-1)).toBe(fb.summary);
  });
});

describe('Save As DXF from .f2d and regular Save format lock (Req 5)', () => {
  it('explains tab binding and DXF limitations in the Save As dialog and after Save As', () => {
    const switchedNotice = buildSaveAsDxfDialogNotice({
      currentTabFileName: 'house.f2d',
      targetFileName: 'house.dxf',
      renameTab: true,
      lang: 'en',
    });
    expect(switchedNotice).toContain('house.dxf');
    expect(switchedNotice).toContain('Ctrl+S');
    expect(switchedNotice.toLowerCase()).toMatch(/constraint|variable|trace/);

    const copyNotice = buildSaveAsDxfDialogNotice({
      currentTabFileName: 'house.f2d',
      targetFileName: 'house.dxf',
      renameTab: false,
      lang: 'da',
    });
    expect(copyNotice).toContain('house.f2d');
    expect(copyNotice).toContain('house.dxf');
    expect(copyNotice.toLowerCase()).toMatch(/binding|variab|spor/);

    const postSwitch = buildSaveAsFeedback({
      fileName: 'house.dxf',
      format: 'dxf',
      version: 'DXF AC1015',
      sourceWasF2d: true,
      previousTabFileName: 'house.f2d',
      tabBoundToNewFile: true,
      doc: makeDocWithHiddenLayers('house', 0),
      detailLines: [],
      lang: 'en',
    });
    expect(postSwitch.summary).toContain('house.dxf');
    expect(postSwitch.summary).toContain('DXF AC1015');
    expect(postSwitch.details.join(' ')).toContain('Ctrl+S');
    expect(postSwitch.details.join(' ').toLowerCase()).toMatch(/constraint|variable|trace/);

    const postStay = buildSaveAsFeedback({
      fileName: 'house.dxf',
      format: 'dxf',
      version: 'DXF AC1015',
      sourceWasF2d: true,
      previousTabFileName: 'house.f2d',
      tabBoundToNewFile: false,
      doc: makeDocWithHiddenLayers('house', 0),
      detailLines: [],
      lang: 'da',
    });
    expect(postStay.summary).toContain('house.dxf');
    expect(postStay.summary).toContain('house.f2d');
  });

  it('regular Save never silently switches an .f2d tab to another default format', () => {
    expect(resolveDrawingFileFormat('project.f2d', 'dxf')).toBe('f2d');
    expect(resolveDrawingFileFormat('project.f2d', 'dwg')).toBe('f2d');
    expect(resolveDrawingFileFormat('project.dxf', 'f2d')).toBe('dxf');
    expect(resolveDrawingFileFormat('project.dwg', 'f2d')).toBe('dwg');
  });
});

describe('13-language translation quality (Sie in DE, usted in ES, no competitor names)', () => {
  it('translates export and Save As messages into every supported language', () => {
    const doc = makeDocWithHiddenLayers('plan', 3);
    const enDwg = buildDwgExportFeedback({ fileName: 'plan_export.dwg', doc, version: 'DWG R2000 (AC1015)', detailLines: [], lang: 'en' }).summary;
    const enPdf = buildPdfExportFeedback({
      fileName: 'plan_A4_tiled_3x3_1-1.pdf',
      layout: { ...BASE_LAYOUT, tiledPrint: true, tileScale: 1 },
      tileGrid: { cols: 3, rows: 3, totalSheets: 9, scale: 1 },
      detailLines: [],
      lang: 'en',
    }).summary;
    const enSaveAs = buildSaveAsDxfDialogNotice({ currentTabFileName: 'plan.f2d', targetFileName: 'plan.dxf', renameTab: true, lang: 'en' });

    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const dwg = buildDwgExportFeedback({ fileName: 'plan_export.dwg', doc, version: 'DWG R2000 (AC1015)', detailLines: [], lang }).summary;
      const pdf = buildPdfExportFeedback({
        fileName: 'plan_A4_tiled_3x3_1-1.pdf',
        layout: { ...BASE_LAYOUT, tiledPrint: true, tileScale: 1 },
        tileGrid: { cols: 3, rows: 3, totalSheets: 9, scale: 1 },
        detailLines: [],
        lang,
      }).summary;
      const saveAs = buildSaveAsDxfDialogNotice({ currentTabFileName: 'plan.f2d', targetFileName: 'plan.dxf', renameTab: true, lang });

      expect(dwg, lang).toContain('plan_export.dwg');
      expect(pdf, lang).toContain('plan_A4_tiled_3x3_1-1.pdf');
      expect(saveAs, lang).toContain('plan.dxf');
      if (lang !== 'en') {
        expect(dwg, `dwg ${lang}`).not.toBe(enDwg);
        expect(pdf, `pdf ${lang}`).not.toBe(enPdf);
        expect(saveAs, `saveAs ${lang}`).not.toBe(enSaveAs);
      }
      // Never mention competitor CAD brand names
      for (const s of [dwg, pdf, saveAs]) {
        expect(s, `brand check ${lang}`).not.toMatch(/\b(AutoCAD|BricsCAD|DraftSight|LibreCAD|QCAD|NanoCAD|SolidWorks)\b/i);
      }
      // German uses formal Sie (never informal du/dein); Spanish uses formal usted (never tu/tú)
      if (lang === 'de') {
        for (const s of [dwg, pdf, saveAs]) {
          expect(s).not.toMatch(/\b(du|dich|dir|dein|deine|deinen|deiner|deinem)\b/i);
        }
      }
      if (lang === 'es') {
        for (const s of [dwg, pdf, saveAs]) {
          expect(s).not.toMatch(/\b(tú|te|tu|tus|desmarca|guarda|mantén)\b/i);
        }
      }
    }
  });
});
