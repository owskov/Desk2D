/**
 * script-svar-01 point 2: -PLOT in a script writes a PDF of Model with the Plot dialog's writer (exportDocumentToPdf),
 * through the host: in a browser the file goes to the Downloads folder like every PDF from Desk2D (the browser never
 * writes over a file there), on the desktop the save dialog asks where. The answers follow AutoCAD LT's order, with
 * Detailed plot configuration Yes or No.
 */
import type { Point2D } from '@geom/index';
import { tableNameKey, type CadDocument, type LayoutConfig, type PaperSizeName, type PlotAreaChoice } from '@core/index';
import type { ActiveCommandState } from './commandRunner';
import { askRes, invalidAnswer, isEnter, keyword, notInDrawing, pointOf, refuse, unavailable, yesNo, type Data, type Res, type ScriptDashHandler, type ScriptDashPayload } from './scriptDashPrompts';

/** What -PLOT asks the host to write: the page, the area and the file name the script gave. */
export interface ScriptPlotRequest {
  layout: LayoutConfig;
  plotArea?: PlotAreaChoice;
  fileName: string;
}

const PAPER: ReadonlyArray<[RegExp, PaperSizeName]> = [
  [/\bA0\b/i, 'A0'], [/\bA1\b/i, 'A1'], [/\bA2\b/i, 'A2'], [/\bA3\b/i, 'A3'], [/\bA4\b/i, 'A4'],
  [/ARCH\s*D/i, 'ArchD'], [/ANSI\s*D\b/i, 'ANSI D'], [/ANSI\s*C\b/i, 'ANSI C'], [/ANSI\s*B\b/i, 'ANSI B'],
  [/ANSI\s*A\b|LETTER/i, 'Letter'],
];

function paperOf(raw: string): PaperSizeName | null {
  for (const [re, size] of PAPER) if (re.test(raw)) return size;
  return null;
}

const defaultPaper = (doc: CadDocument): PaperSizeName => (doc.settings.units === 'in' || doc.settings.units === 'ft' ? 'Letter' : 'A4');

function plotInput(state: ActiveCommandState, sd: ScriptDashPayload, raw: string, doc: CadDocument): Res {
  const name = state.name;
  const d = sd.data;
  const next = (key: string, prompt: string, data: Data, def?: string) => askRes(name, key, prompt, data, def);
  switch (sd.key) {
    case 'detailed': {
      const yes = yesNo(raw, false);
      if (yes === null) return invalidAnswer(state, raw);
      return next('layout', 'Enter a layout name or [?]', { detailed: yes, paper: defaultPaper(doc), orientation: 'landscape', scale: 0, area: 'extents', monochrome: false }, 'Model');
    }
    case 'layout': {
      const t = raw.trim();
      if (t && tableNameKey(t) !== tableNameKey('Model')) {
        return refuse(state, t, `a script plots Model to PDF. Plot the layout "${t}" with the Plot dialog.`);
      }
      if (d.detailed) return next('device', 'Enter an output device name or [?]', d, 'DWG To PDF.pc3');
      return next('pageSetup', 'Enter a page setup name', d, '');
    }
    case 'pageSetup':
      return next('device', 'Enter an output device name or [?]', d, 'DWG To PDF.pc3');
    case 'device': {
      const t = raw.trim();
      if (t && !/pdf/i.test(t)) return refuse(state, t, `Desk2D plots to PDF only. Write DWG To PDF.pc3 (or another PDF device) here.`);
      if (d.detailed) return next('paper', 'Enter paper size or [?]', d, d.paper as string);
      return next('file', 'Enter file name', d, `${doc.name}-Model.pdf`);
    }
    case 'paper': {
      const p = isEnter(raw) ? (d.paper as PaperSizeName) : paperOf(raw);
      if (!p) return refuse(state, raw.trim(), `Desk2D has the paper sizes A0, A1, A2, A3, A4, Letter, ANSI B, ANSI C, ANSI D and Arch D.`);
      return next('units', 'Enter paper units [Inches/Millimeters]', { ...d, paper: p, fullBleed: /full\s*bleed/i.test(raw) }, 'Millimeters');
    }
    case 'units':
      if (!isEnter(raw) && !keyword(raw, ['Inches', 'Millimeters'])) return invalidAnswer(state, raw);
      return next('orientation', 'Enter drawing orientation [Portrait/Landscape]', d, 'Landscape');
    case 'orientation': {
      const o = isEnter(raw) ? 'Landscape' : keyword(raw, ['Portrait', 'Landscape']);
      if (!o) return invalidAnswer(state, raw);
      return next('upsideDown', 'Plot upside down? [Yes/No]', { ...d, orientation: o.toLowerCase() }, 'No');
    }
    case 'upsideDown': {
      const yes = yesNo(raw, false);
      if (yes === null) return invalidAnswer(state, raw);
      if (yes) return unavailable(state, raw.trim());
      return next('area', 'Enter plot area [Display/Extents/Limits/View/Window]', d, 'Display');
    }
    case 'area': {
      const a = isEnter(raw) ? 'Display' : keyword(raw, ['Display', 'Extents', 'Limits', 'View', 'Window']);
      if (!a) return invalidAnswer(state, raw);
      if (a === 'Window') return next('window1', 'Enter lower left corner of window', d);
      if (a === 'View') return next('view', 'Enter view name', d);
      // Display and Limits print what is drawn, as the Plot dialog's Whole drawing.
      return next('scale', 'Enter plot scale (Plotted Millimeters=Drawing Units) or [Fit]', { ...d, area: 'extents' }, 'Fit');
    }
    case 'window1': {
      const p = pointOf(raw, doc);
      if (!p) return invalidAnswer(state, raw);
      return next('window2', 'Enter upper right corner of window', { ...d, w1: p });
    }
    case 'window2': {
      const w1 = d.w1 as Point2D;
      const p = pointOf(raw, doc, w1);
      if (!p) return invalidAnswer(state, raw);
      const box = { minX: Math.min(w1.x, p.x), minY: Math.min(w1.y, p.y), maxX: Math.max(w1.x, p.x), maxY: Math.max(w1.y, p.y) };
      return next('scale', 'Enter plot scale (Plotted Millimeters=Drawing Units) or [Fit]', { ...d, area: 'window', box }, 'Fit');
    }
    case 'view': {
      const v = doc.namedViews.find((x) => tableNameKey(x.name) === tableNameKey(raw.trim()));
      if (!v) return notInDrawing(state, 'View', raw.trim());
      // The part of the drawing the saved view shows, at its zoom (1000 px wide, as -VIEW Window saves it).
      const half = 500 / Math.max(1e-12, v.camera.zoom);
      const box = { minX: v.camera.x - half, minY: v.camera.y - half, maxX: v.camera.x + half, maxY: v.camera.y + half };
      return next('scale', 'Enter plot scale (Plotted Millimeters=Drawing Units) or [Fit]', { ...d, area: 'window', box }, 'Fit');
    }
    case 'scale': {
      const t = raw.trim();
      if (isEnter(raw) || /^F(IT)?$/i.test(t)) return next('offset', 'Enter plot offset (x,y) or [Center]', { ...d, scale: 0 }, 'Center');
      const m = /^([\d.]+)\s*[:=]\s*([\d.]+)$/.exec(t);
      const paperMm = m ? Number(m[1]) : NaN;
      const units = m ? Number(m[2]) : NaN;
      if (!m || !(paperMm > 0) || !(units > 0)) return invalidAnswer(state, raw);
      return next('offset', 'Enter plot offset (x,y) or [Center]', { ...d, scale: units / paperMm }, 'Center');
    }
    case 'offset':
      if (!isEnter(raw) && !/^C(ENTER)?$/i.test(raw.trim()) && !pointOf(raw, doc)) return invalidAnswer(state, raw);
      return next('styles', 'Plot with plot styles? [Yes/No]', d, 'Yes');
    case 'styles': {
      const yes = yesNo(raw, true);
      if (yes === null) return invalidAnswer(state, raw);
      if (!yes) return next('lineweights', 'Plot with lineweights? [Yes/No]', d, 'Yes');
      return next('styleTable', 'Enter plot style table name or [?] (enter . for none)', d, '');
    }
    case 'styleTable': {
      const t = raw.trim();
      const mono = /monochrome|grayscale/i.test(t);
      return next('lineweights', 'Plot with lineweights? [Yes/No]', { ...d, monochrome: mono, ...(t && t !== '.' ? { styleName: t } : {}) }, 'Yes');
    }
    case 'lineweights': {
      if (yesNo(raw, true) === null) return invalidAnswer(state, raw);
      return next('shade', 'Enter shade plot setting [As displayed/legacy Wireframe/legacy Hidden]', d, 'As displayed');
    }
    case 'shade':
      return next('file', 'Enter file name', d, `${doc.name}-Model.pdf`);
    case 'file': {
      const t = raw.trim() || `${doc.name}-Model.pdf`;
      const base = t.replace(/^.*[\\/]/, '').replace(/\.pdf$/i, '');
      if (!base || /[<>:"|?*]/.test(base)) return invalidAnswer(state, raw);
      return next('saveSetup', 'Save changes to page setup? [Yes/No]', { ...d, file: `${base}.pdf` }, 'N');
    }
    case 'saveSetup':
      if (yesNo(raw, false) === null) return invalidAnswer(state, raw);
      return next('proceed', 'Proceed with plot [Yes/No]', d, 'Y');
    case 'proceed': {
      const yes = yesNo(raw, true);
      if (yes === null) return invalidAnswer(state, raw);
      if (!yes) return { nextState: null, logs: ['PLOT: Not plotted (Proceed with plot = No).'] };
      const layout: LayoutConfig = {
        id: 'script-plot',
        name: 'Model',
        paperSize: d.paper as PaperSizeName,
        orientation: d.orientation as 'landscape' | 'portrait',
        scale: d.scale as number,
        monochrome: Boolean(d.monochrome),
        showTitleBlock: false,
        title: doc.name,
        author: '',
        drawingNumber: '',
        revision: '',
        ...(d.styleName ? { plotStyleName: d.styleName as string } : {}),
        ...(d.fullBleed ? { pageMargin: 'full' as const } : {}),
      };
      const plotArea: PlotAreaChoice = d.area === 'window' ? { kind: 'window', box: d.box as { minX: number; minY: number; maxX: number; maxY: number } } : { kind: 'extents' };
      return {
        nextState: null,
        exportAction: 'plotPdf',
        plotRequest: { layout, plotArea, fileName: d.file as string },
      };
    }
    default:
      return invalidAnswer(state, raw);
  }
}

export const SCRIPT_DASH_PLOT: ScriptDashHandler = {
  start: (name) => askRes(name, 'detailed', 'Detailed plot configuration? [Yes/No]', {}, 'No'),
  input: plotInput,
};
