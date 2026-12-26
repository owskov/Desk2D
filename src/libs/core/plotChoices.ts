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
 * answer: Whole drawing cuts every part twice and is for one file only, so the dialog always starts on Sheets only.
 * When the sheet's settings were changed elsewhere (Page Setup, Publish PDF, Undo), the sheet wins.
 */
import type { LayoutConfig, PlotAreaChoice } from './types';

/** The page choices the PDF dialog shows. */
export const PLOT_CHOICE_FIELDS = [
  'name', 'paperSize', 'orientation', 'scale', 'monochrome', 'plotStyleName', 'autoDarkenLightColors', 'pageMargin', 'showTitleBlock', 'title', 'autoTitle',
  'drawingNumber', 'author', 'revision', 'includeLayers', 'pdfA', 'tiledPrint', 'tileOverlapMm', 'tileCropMarks', 'tileScale',
] as const satisfies readonly (keyof LayoutConfig)[];
type ChoiceField = (typeof PLOT_CHOICE_FIELDS)[number];
export type PlotChoiceFields = Partial<Pick<LayoutConfig, ChoiceField>>;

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
  sheetName: string;
}

interface Entry {
  tab: PlotTabRef;
  open: boolean;
  sheets: Map<string, SheetMemo>;
  /** Last output settings for Publish, separate from drafts kept even on Cancel. */
  output: Map<string, { base: string; fields: PlotChoiceFields }>;
  /** Desk2D's title block on a drawing without sheets, as last ticked in the PDF dialog or Publish PDF. */
  modelTitleBlock?: boolean;
  at: number;
}

export function pickPlotChoiceFields(layout: Partial<LayoutConfig>): PlotChoiceFields {
  const out: PlotChoiceFields = {};
  for (const k of PLOT_CHOICE_FIELDS) if (layout[k] !== undefined) (out as Record<string, unknown>)[k] = layout[k];
  return out;
}

const fieldsKey = (layout: Partial<LayoutConfig>) => JSON.stringify(PLOT_CHOICE_FIELDS.map((k) => layout[k] ?? null));
const sameFile = (a?: string, b?: string) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());
/** Drawings remembered at most (closed ones go first). */
const MAX_ENTRIES = 40;

export class PlotChoiceMemory {
  private entries = new Map<string, Entry>();
  private clock = 0;

  /** Keep names in step with the open tabs (Save As renames a tab) and mark closed tabs. */
  syncTabs(tabs: readonly PlotTabRef[]): void {
    const open = new Map(tabs.map((t) => [t.tabId, t]));
    for (const [id, e] of this.entries) {
      const t = open.get(id);
      if (t) {
        e.tab = { ...t };
        e.open = true;
      } else {
        e.open = false;
        // A closed drawing without a file can never be opened again.
        if (!e.tab.fileName) this.entries.delete(id);
      }
    }
    if (this.entries.size > MAX_ENTRIES) {
      const old = [...this.entries.values()].sort((a, b) => Number(a.open) - Number(b.open) || a.at - b.at);
      for (const e of old.slice(0, this.entries.size - MAX_ENTRIES)) this.entries.delete(e.tab.tabId);
    }
  }

  private entry(tab: PlotTabRef): Entry {
    let e = this.entries.get(tab.tabId);
    if (!e) {
      e = { tab: { ...tab }, open: true, sheets: new Map(), output: new Map(), at: ++this.clock };
      this.entries.set(tab.tabId, e);
    }
    e.tab = { ...tab };
    e.at = ++this.clock;
    return e;
  }

  /** The dialog closes: `sheet` is the sheet as it was when the dialog opened. */
  remember(tab: PlotTabRef, sheet: LayoutConfig, choices: PlotChoices): void {
    this.entry(tab).sheets.set(sheet.id, { choices, base: fieldsKey(sheet), sheetName: sheet.name });
  }

  /** The choices to show when the dialog opens on `sheet` (as it is now), or null for the sheet's own. */
  recall(tab: PlotTabRef, sheet: LayoutConfig): PlotRecall | null {
    const find = (e: Entry) => e.sheets.get(sheet.id) ?? [...e.sheets.values()].find((m) => m.sheetName === sheet.name);
    const usable = (m: SheetMemo | undefined) => {
      if (!m) return false;
      const now = fieldsKey(sheet);
      // Changed elsewhere since: the sheet wins, unless Update Layout Sheet saved exactly these choices.
      return now === m.base || now === fieldsKey({ ...sheet, ...m.choices.fields });
    };
    const own = this.entries.get(tab.tabId);
    if (own) {
      const m = find(own);
      if (m) return usable(m) ? { choices: m.choices, from: 'tab' } : null;
    }
    if (!tab.fileName) return null;
    const closed = [...this.entries.values()]
      .filter((e) => !e.open && e.tab.tabId !== tab.tabId && sameFile(e.tab.fileName, tab.fileName))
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

  setOutput(tab: PlotTabRef, sheet: LayoutConfig, settings: PlotChoiceFields, defaults: LayoutConfig): void {
    // Dialog defaults (including an automatic title) must not turn a pristine sheet into a publishable one.
    const fields = pickPlotChoiceFields(settings);
    for (const key of PLOT_CHOICE_FIELDS) if (fields[key] === defaults[key]) delete fields[key];
    const output = this.entry(tab).output;
    if (Object.keys(fields).length) output.set(sheet.id, { base: fieldsKey(sheet), fields });
    else output.delete(sheet.id);
  }

  forPublish(tab: PlotTabRef, sheet: LayoutConfig): LayoutConfig {
    const output = this.entries.get(tab.tabId)?.output.get(sheet.id);
    return output && output.base === fieldsKey(sheet) ? { ...sheet, ...output.fields } : sheet;
  }

  /** Desk2D's title block for a drawing without sheets: the last explicit choice, if any. */
  modelTitleBlock(tab: PlotTabRef): boolean | undefined {
    const own = this.entries.get(tab.tabId);
    if (own) return own.modelTitleBlock;
    if (!tab.fileName) return undefined;
    return [...this.entries.values()]
      .filter((e) => !e.open && sameFile(e.tab.fileName, tab.fileName) && e.modelTitleBlock !== undefined)
      .sort((a, b) => b.at - a.at)[0]?.modelTitleBlock;
  }

  setModelTitleBlock(tab: PlotTabRef, on: boolean | undefined): void {
    this.entry(tab).modelTitleBlock = on;
  }

  /** Back to the sheet's own settings for this drawing (the dialog's "Use the defaults"). */
  forget(tab: PlotTabRef, sheet: LayoutConfig): void {
    this.entries.get(tab.tabId)?.output.delete(sheet.id);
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
  setOutput(sheet: LayoutConfig, fields: PlotChoiceFields, defaults: LayoutConfig): void;
  forPublish(sheet: LayoutConfig): LayoutConfig;
  recall(sheet: LayoutConfig): PlotRecall | null;
  remember(sheet: LayoutConfig, choices: PlotChoices): void;
  forget(sheet: LayoutConfig): void;
  modelTitleBlock(): boolean | undefined;
  setModelTitleBlock(on: boolean | undefined): void;
}

export function bindPlotMemory(memory: PlotChoiceMemory, tab: PlotTabRef): PlotMemoryHandle {
  return {
    setOutput: (sheet, fields, defaults) => memory.setOutput(tab, sheet, fields, defaults),
    forPublish: (sheet) => memory.forPublish(tab, sheet),
    recall: (sheet) => memory.recall(tab, sheet),
    remember: (sheet, choices) => memory.remember(tab, sheet, choices),
    forget: (sheet) => memory.forget(tab, sheet),
    modelTitleBlock: () => memory.modelTitleBlock(tab),
    setModelTitleBlock: (on) => memory.setModelTitleBlock(tab, on),
  };
}
