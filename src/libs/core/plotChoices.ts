/**
 * The PDF dialog's choices, kept per drawing while the app runs (pdf-dialog-skriftfelt-02).
 *
 * The dialog closes on many ways out: Download, Cancel, Esc, the Pre-Export Check, Layers, Publish PDF, another tab or
 * sheet. Before, every way back started again from the sheet, and a drawing without sheets (most received DXF files)
 * kept nothing at all, so A4 and 1:50 silently became A3 and Fit. Now the choices of the last dialog on a sheet are
 * there again when the dialog opens on the same sheet of the same drawing:
 * - in the same tab, always (also after switching tabs or sheets);
 * - after the drawing was closed and opened again, when a file of the same name is opened and its sheet still has the
 *   settings the choices started from. The dialog then says where the choices come from and offers the defaults.
 * - never in another drawing.
 * Only the page choices are kept (paper, orientation, scale, colour, title block and its fields, PDF options), never
 * the sheet's viewports or objects: those may have changed meanwhile and must not be written back. Nor the 2D Nesting
 * answer (Whole drawing cuts every part twice and is for one file only, so the dialog always starts on Sheets only) nor
 * 1:1 Tiled / Poster Print (`tiledPrint`: tiling is a one-file choice, so PLOT always starts untiled unless the sheet
 * itself has `tiledPrint` saved or the user opened `TILEDPLOT`).
 * When the sheet's settings were changed elsewhere (Page Setup, Update Layout Sheet, Publish PDF, Undo), the sheet wins.
 */
import type { LayoutConfig, PlotAreaChoice } from './types';

/** The page choices the PDF dialog keeps across openings (excludes `tiledPrint`, which is one-file only). */
export const PLOT_CHOICE_FIELDS = [
  'name', 'paperSize', 'orientation', 'scale', 'monochrome', 'plotStyleName', 'autoDarkenLightColors', 'pageMargin', 'showTitleBlock', 'showSheetBorder', 'title', 'autoTitle',
  'drawingNumber', 'author', 'revision', 'material', 'includeLayers', 'pdfA', 'tileOverlapMm', 'tileCropMarks', 'tileScale',
] as const satisfies readonly (keyof LayoutConfig)[];
/** Fields compared on the sheet itself to detect external changes (includes `tiledPrint` so the sheet wins). */
const SHEET_COMPARE_FIELDS = [...PLOT_CHOICE_FIELDS, 'tiledPrint'] as const satisfies readonly (keyof LayoutConfig)[];
type ChoiceField = (typeof PLOT_CHOICE_FIELDS)[number];
/** `tiledPrint` is never remembered; the optional key only lets callers strip it defensively. */
export type PlotChoiceFields = Partial<Pick<LayoutConfig, ChoiceField | 'tiledPrint'>>;

export interface PlotChoices {
  fields: PlotChoiceFields;
  /** The scale as typed ("1:50"). */
  scaleText: string;
  /** Transient plot area choice within the open tab (never carried across closed/reopened files). */
  plotArea?: PlotAreaChoice;
}

/** The tab the dialog belongs to. */
export interface PlotTabRef {
  tabId: string;
  /** The file the tab was opened from or saved to (`Plate.dxf`); none for a new drawing. */
  fileName?: string;
}

export interface PlotRecall {
  choices: PlotChoices;
  /** `tab`: this drawing in this tab. `file`: the last PDF of a closed drawing with this file name. */
  from: 'tab' | 'file';
  fileName?: string;
}

interface SheetMemo {
  choices: PlotChoices;
  /** The sheet's page choices when the dialog opened (JSON); another value means the sheet was changed elsewhere. */
  base: string;
  /** The sheet's page choices as Download would save them (sheet's original `tiledPrint` + remembered fields). */
  saved: string;
  sheetName: string;
}

interface Entry {
  tab: PlotTabRef;
  open: boolean;
  sheets: Map<string, SheetMemo>;
  /** Only a completed model PDF can supply settings outside PLOT. Never shared by file name. */
  modelOutput?: PlotChoiceFields;
  at: number;
}

export function pickPlotChoiceFields(layout: Partial<LayoutConfig>): PlotChoiceFields {
  const out: PlotChoiceFields = {};
  for (const k of PLOT_CHOICE_FIELDS) if (layout[k] !== undefined) (out as Record<string, unknown>)[k] = layout[k];
  return out;
}

// Compare the values shown for a fresh sheet, so automatic titles and populated defaults do not prompt.
export function sheetUpdateForPlot(cfg: LayoutConfig, defaults: LayoutConfig): LayoutConfig | undefined {
  return PLOT_CHOICE_FIELDS.some(k => cfg[k] !== defaults[k]) ? cfg : undefined;
}

const fieldsKey = (layout: Partial<LayoutConfig>) =>
  JSON.stringify(SHEET_COMPARE_FIELDS.map((k) => (k === 'tiledPrint' ? Boolean(layout.tiledPrint) : (layout[k] ?? null))));
const sameFile = (a?: string, b?: string) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());
/** Drawings remembered at most (closed ones go first). */
const MAX_ENTRIES = 40;

export class PlotChoiceMemory {
  private entries = new Map<string, Entry>();
  private openedAt = new Map<string, number>();
  private clock = 0;

  /** Keep names in step with the open tabs (Save As renames a tab) and mark closed tabs. */
  syncTabs(tabs: readonly PlotTabRef[]): void {
    const open = new Map(tabs.map((t) => [t.tabId, t]));
    for (const [id, e] of this.entries) {
      const t = open.get(id);
      if (t) {
        e.tab = { ...t };
        e.open = true;
      } else if (e.open) {
        e.open = false;
        e.at = ++this.clock;
        delete e.modelOutput;
        // A closed drawing without a file can never be opened again.
        if (!e.tab.fileName) this.entries.delete(id);
      }
    }
    for (const id of this.openedAt.keys()) if (!open.has(id)) this.openedAt.delete(id);
    for (const id of open.keys()) if (!this.openedAt.has(id)) this.openedAt.set(id, ++this.clock);
    if (this.entries.size > MAX_ENTRIES) {
      const old = [...this.entries.values()].sort((a, b) => Number(a.open) - Number(b.open) || a.at - b.at);
      for (const e of old.slice(0, this.entries.size - MAX_ENTRIES)) this.entries.delete(e.tab.tabId);
    }
  }

  private entry(tab: PlotTabRef): Entry {
    let e = this.entries.get(tab.tabId);
    if (!e) {
      e = { tab: { ...tab }, open: true, sheets: new Map(), at: ++this.clock };
      this.entries.set(tab.tabId, e);
    }
    e.tab = { ...tab };
    e.at = ++this.clock;
    return e;
  }

  /** The dialog closes: `sheet` is the sheet as it was when the dialog opened. */
  remember(tab: PlotTabRef, sheet: LayoutConfig, choices: PlotChoices): void {
    this.entry(tab).sheets.set(sheet.id, {
      choices,
      base: fieldsKey(sheet),
      saved: fieldsKey({ ...sheet, ...choices.fields }),
      sheetName: sheet.name,
    });
  }

  /** The choices to show when the dialog opens on `sheet` (as it is now), or null for the sheet's own. */
  recall(tab: PlotTabRef, sheet: LayoutConfig): PlotRecall | null {
    const find = (e: Entry) => e.sheets.get(sheet.id) ?? [...e.sheets.values()].find((m) => m.sheetName === sheet.name);
    const usable = (m: SheetMemo | undefined) => {
      if (!m) return false;
      const now = fieldsKey(sheet);
      // Changed elsewhere since: the sheet wins, unless it now holds exactly these choices (saved by Download).
      return now === m.base || now === m.saved;
    };
    const own = this.entries.get(tab.tabId);
    if (own) {
      const m = own.sheets.get(sheet.id);
      if (m) return usable(m) ? { choices: m.choices, from: 'tab' } : null;
    }
    if (!tab.fileName) return null;
    const opened = this.openedAt.get(tab.tabId) ?? Infinity;
    const closed = [...this.entries.values()]
      .filter((e) => !e.open && e.at < opened && e.tab.tabId !== tab.tabId && sameFile(e.tab.fileName, tab.fileName))
      .sort((a, b) => b.at - a.at);
    for (const e of closed) {
      const m = find(e);
      if (m) {
        if (!usable(m)) return null;
        const { plotArea: _dropArea, ...rest } = m.choices;
        return { choices: rest, from: 'file', fileName: e.tab.fileName };
      }
    }
    return null;
  }

  modelOutput(tab: PlotTabRef): PlotChoiceFields | undefined {
    return this.entries.get(tab.tabId)?.modelOutput;
  }

  setModelOutput(tab: PlotTabRef, sheet: LayoutConfig): void {
    const e = this.entry(tab);
    e.modelOutput = pickPlotChoiceFields(sheet);
    // Publishing can change the title block and border without going through PLOT.
    const draft = e.sheets.get(sheet.id);
    if (draft) {
      const { showTitleBlock, showSheetBorder } = sheet;
      draft.choices = { ...draft.choices, fields: { ...draft.choices.fields, showTitleBlock, showSheetBorder } };
    }
  }

  /** Back to the sheet's own settings for this drawing (the dialog's "Use the defaults"). */
  forget(tab: PlotTabRef, sheet: LayoutConfig): void {
    this.entries.get(tab.tabId)?.sheets.delete(sheet.id);
    if (tab.fileName) {
      for (const e of this.entries.values()) {
        if (!e.open && sameFile(e.tab.fileName, tab.fileName)) {
          e.sheets.delete(sheet.id);
          for (const [id, m] of e.sheets) if (m.sheetName === sheet.name) e.sheets.delete(id);
        }
      }
    }
  }
}

/** The memory bound to one tab, as the dialogs get it. */
export interface PlotMemoryHandle {
  recall(sheet: LayoutConfig): PlotRecall | null;
  remember(sheet: LayoutConfig, choices: PlotChoices): void;
  forget(sheet: LayoutConfig): void;
  modelOutput(): PlotChoiceFields | undefined;
  setModelOutput(sheet: LayoutConfig): void;
}

export function bindPlotMemory(memory: PlotChoiceMemory, tab: PlotTabRef): PlotMemoryHandle {
  return {
    recall: (sheet) => memory.recall(tab, sheet),
    remember: (sheet, choices) => memory.remember(tab, sheet, choices),
    forget: (sheet) => memory.forget(tab, sheet),
    modelOutput: () => memory.modelOutput(tab),
    setModelOutput: (sheet) => memory.setModelOutput(tab, sheet),
  };
}
