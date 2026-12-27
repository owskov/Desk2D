/**
 * Desk2D's title block in DWG and DXF files.
 *
 * On screen and in PDF the title block is drawn from the sheet's Page Setup fields; it is not an object on the sheet.
 * A DWG or DXF file has no place for those fields, so other programs would show an empty sheet. When a file is
 * written, every sheet whose title block shows the user's own fields gets one block with attributes in its paper
 * space (frame, labels and the values as ATTRIBs): the way title blocks are stored in these formats, so other
 * programs show and edit the text. When Desk2D reads the file back it takes the values from that block and removes
 * it, so the sheet never has two title blocks. The exact fields also travel as Desk2D data (DXF layout comment,
 * DWG XDATA), so a sheet with the title block switched off keeps its fields too.
 *
 * A sheet with its own title block (paper objects in Desk2D's title-block band, as in a drawing from another
 * program) never gets ours on top of it.
 */
import type { AppLanguage } from './i18n';
import { formatUi, tUi } from './i18n';
import { aciToHex } from './colors';
import { clearDemoTitleFields, DEFAULT_LAYOUT_TITLE, drawingBaseName, PAPER_SHEET_MARGIN_MM, paperSheetSizeMm, resolveSheetTitle, revisionValue, sheetHasOwnTitleArea, sheetScaleLabel, titleBlockColumns, titleBlockMaterial } from './paperSheet';
import type { BlockAttributeDef, BlockDefinition, CadDocument, CadEntity, InsertEntity, LayoutConfig } from './types';

/** Block names Desk2D writes: `DESK2D_TITLEBLOCK_1`, `DESK2D_TITLEBLOCK_2`, … (one per sheet). */
export const TITLE_BLOCK_PREFIX = 'DESK2D_TITLEBLOCK';
const OUR_NAME = /^DESK2D_TITLEBLOCK_\d+(?:_\d+)?$/i;
const TITLE_HEIGHT_MM = 22;
/** Layer 0 in the standard CAD colour 7: black on paper, white on a dark screen (also when layer 0 has a pale colour). */
const INK = { layer: '0', color: aciToHex(7), colorAci: 7, linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true } as const;

export type TitleField = 'title' | 'drawingNumber' | 'revision' | 'author' | 'material';
/** Page Setup field → attribute tag in the file. MATERIAL is only written when the sheet has a material. */
export const TITLE_FIELD_TAGS: Readonly<Record<TitleField, string>> = {
  title: 'TITLE',
  drawingNumber: 'DRAWING_NO',
  revision: 'REVISION',
  author: 'DRAWN_BY',
  material: 'MATERIAL',
};
const FIELDS = Object.keys(TITLE_FIELD_TAGS) as TitleField[];
/** The Page Setup labels (Sheets › Page Setup), so a message names a field the way the user saw it. */
const FIELD_LABELS: Readonly<Record<TitleField, string>> = {
  title: 'Title',
  drawingNumber: 'Drawing no.',
  revision: 'Revision',
  author: 'Drawn by',
  material: 'Material',
};

/** One line: an attribute holds a single line of text. */
const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, ' ');

/** The values the title block shows (title falls back to the drawing name, as on screen). */
function shownValues(layout: LayoutConfig, docName: string): Record<TitleField, string> {
  const f = clearDemoTitleFields(layout);
  return {
    title: oneLine(resolveSheetTitle(layout, docName)),
    drawingNumber: oneLine(f.drawingNumber ?? ''),
    revision: oneLine(revisionValue(f.revision)),
    author: oneLine(f.author ?? ''),
    material: titleBlockMaterial(layout),
  };
}

const AUTO_PARSER_TITLE = 'Imported_DXF';

/** True when a sheet title stored in file metadata was explicitly entered by the user (not an automatic filename/placeholder). */
export function isStoredUserSheetTitle(title: unknown, autoTitle?: unknown): boolean {
  const t = typeof title === 'string' ? title.trim() : '';
  const a = typeof autoTitle === 'string' ? autoTitle.trim() : '';
  return Boolean(t) && t !== DEFAULT_LAYOUT_TITLE && t !== AUTO_PARSER_TITLE && t !== a;
}

/**
 * The sheet's title is one the user typed. The drawing name, which every sheet shows by default, does not count, and
 * neither does a title a reader or dialog filled in by itself (`autoTitle`), also after Save As or renaming.
 */
export function isUserSheetTitle(layout: Pick<LayoutConfig, 'title' | 'autoTitle'>, docName: string): boolean {
  const title = (layout.title ?? '').trim();
  return isStoredUserSheetTitle(title, layout.autoTitle) && title !== docName.trim() && title !== drawingBaseName(docName);
}

/** Fields the user filled in. */
export function filledTitleFields(layout: LayoutConfig, docName: string): TitleField[] {
  const f = clearDemoTitleFields(layout);
  return FIELDS.filter((k) => (k === 'title' ? isUserSheetTitle(layout, docName) : Boolean((f[k] ?? '').trim())));
}

/**
 * The sheet has its own title block: paper objects (not ours) where Desk2D draws its title block. The same test as
 * the screen and PDF use, so a sheet whose title block PDF leaves out never gets ours in the file either.
 */
export function sheetHasOwnTitleBlock(layout: LayoutConfig, doc: CadDocument): boolean {
  const ents = layout.paperEntities ?? [];
  if (!ents.some((e) => isDesk2dTitleBlock(e, doc))) return sheetHasOwnTitleArea(doc, layout);
  return sheetHasOwnTitleArea(doc, { ...layout, paperEntities: ents.filter((e) => !isDesk2dTitleBlock(e, doc)) });
}

/**
 * Desk2D's title block taken apart in another program: its labels are now loose texts on the sheet. They are the
 * sheet's title block from then on, so Desk2D does not print its own on top of them.
 */
function hasLooseDesk2dLabels(layout: LayoutConfig, doc: CadDocument): boolean {
  const texts = new Set((layout.paperEntities ?? []).flatMap((e) => (e.type === 'text' ? [e.text.trim()] : [])));
  return texts.has('DRAWING TITLE') && texts.has('DWG NO.') && sheetHasOwnTitleArea(doc, layout);
}

/** A sheet gets Desk2D's title block in the file: switched on, the user's own fields, and no title block of its own. */
function writesTitleBlock(layout: LayoutConfig, doc: CadDocument): boolean {
  return layout.showTitleBlock !== false && filledTitleFields(layout, doc.name).length > 0 && !sheetHasOwnTitleBlock(layout, doc);
}

export function isDesk2dTitleBlock(e: CadEntity, doc: CadDocument): e is InsertEntity {
  if (e.type !== 'insert' || !OUR_NAME.test(e.blockName)) return false;
  const block = Object.prototype.hasOwnProperty.call(doc.blocks, e.blockName) ? doc.blocks[e.blockName] : undefined;
  const tags = new Set((block?.attDefs ?? []).map((a) => a.tag.toUpperCase()));
  return tags.has(TITLE_FIELD_TAGS.title) && tags.has(TITLE_FIELD_TAGS.drawingNumber);
}

/**
 * Text that fits its cell in other programs (they do not clip it): a long value gets narrower letters, and a very long
 * one also smaller letters (not below 1.5 mm).
 */
function fitText(value: string, height: number, room: number): { height: number; widthFactor?: number } {
  let em = 0;
  // A generous estimate of the letter widths in other programs' fonts, whose capitals are the text height (Arial
  // capitals and digits 0.78…1.0 × height; CJK letters are square).
  for (const ch of value) em += (ch.codePointAt(0) ?? 0) >= 0x2e80 ? 1 : 0.85;
  if (em * height <= room) return { height };
  const narrow = Math.floor(Math.max(0.3, room / (em * height)) * 1000) / 1000;
  if (em * height * narrow <= room) return { height, widthFactor: narrow };
  return { height: Math.floor(Math.max(1.5, room / (em * 0.3)) * 100) / 100, widthFactor: 0.3 };
}

/** The title block for one sheet, laid out like the one Desk2D draws (paper mm, origin at the sheet's lower left). */
function titleBlockFor(layout: LayoutConfig, doc: CadDocument, name: string, values: Record<TitleField, string>, date: string): BlockDefinition {
  // Not the drawing's defaults (current layer, transparency): the title block is plain ink on layer 0.
  const base = INK;
  const m = PAPER_SHEET_MARGIN_MM;
  const { pw } = paperSheetSizeMm(layout);
  const w = pw - 2 * m;
  const y0 = m, y1 = m + TITLE_HEIGHT_MM, mid = m + TITLE_HEIGHT_MM / 2;
  const x0 = m, x1 = pw - m;
  const cols = titleBlockColumns(layout);
  const c1 = m + w * cols.number, c2 = m + w * cols.scale, c3 = m + w * cols.sheet;
  const cm = cols.material === undefined ? undefined : m + w * cols.material;
  const entities: CadEntity[] = [];
  const line = (ax: number, ay: number, bx: number, by: number) =>
    entities.push({ ...base, id: `${name}-l${entities.length}`, type: 'line', p1: { x: ax, y: ay }, p2: { x: bx, y: by } } as CadEntity);
  line(x0, y0, x1, y0); line(x1, y0, x1, y1); line(x1, y1, x0, y1); line(x0, y1, x0, y0);
  for (const c of [c1, cm, c2, c3]) if (c !== undefined) line(c, y0, c, y1);
  for (const [a, b] of cols.middle) line(m + w * a, mid, m + w * b, mid);
  const text = (x: number, y: number, s: string, height: number) =>
    entities.push({ ...base, id: `${name}-t${entities.length}`, type: 'text', position: { x, y }, text: s, height, rotation: 0, align: 'left' } as CadEntity);
  const attDefs: BlockAttributeDef[] = [];
  const attr = (field: TitleField, x: number, y: number, height: number, room: number) => {
    const fit = fitText(values[field], height, room);
    attDefs.push({
      tag: TITLE_FIELD_TAGS[field], prompt: FIELD_LABELS[field], defaultValue: '', position: { x, y }, height: fit.height, align: 'left', layer: '0',
      ...(fit.widthFactor ? { widthFactor: fit.widthFactor } : {}),
    });
  };
  text(x0 + 3, y1 - 4, 'DRAWING TITLE', 1.8);
  attr('title', x0 + 3, y0 + 7, 5, c1 - x0 - 6);
  const cell = (x: number, top: boolean, label: string, room: number) => {
    text(x + 2, (top ? y1 : mid) - 3.2, label, 1.6);
    return { x: x + 2, y: (top ? mid : y0) + 2, room: room - 4 };
  };
  const no = cell(c1, true, 'DWG NO.', (cm ?? c2) - c1);
  attr('drawingNumber', no.x, no.y, 3, no.room);
  const by = cell(c1, false, 'AUTHOR', (cm ?? c2) - c1);
  attr('author', by.x, by.y, 3, by.room);
  if (cm !== undefined) {
    // A cell of full height: the label at the top, the material in the middle.
    text(cm + 2, y1 - 3.2, 'MATERIAL', 1.6);
    attr('material', cm + 2, mid - 1.5, 3, c2 - cm - 4);
  }
  const sc = cell(c2, true, 'SCALE', c3 - c2);
  text(sc.x, sc.y, sheetScaleLabel(layout), 3);
  const un = cell(c2, false, 'UNITS', c3 - c2);
  text(un.x, un.y, doc.settings.units.toUpperCase(), 3);
  const rev = cell(c3, true, 'REV', x1 - c3);
  attr('revision', rev.x, rev.y, 3, rev.room);
  const dt = cell(c3, false, 'DATE', x1 - c3);
  text(dt.x, dt.y, date, 3);
  return { name, basePoint: { x: 0, y: 0 }, entities, attDefs, description: 'Desk2D title block' };
}

/**
 * The drawing as it goes into a DWG or DXF file: each sheet that shows its title block with the user's fields gets
 * that title block as a block with attributes on the sheet. The drawing itself is not changed. Without such a sheet
 * the same object is returned.
 */
export function withFileTitleBlocks(doc: CadDocument, date = new Date().toISOString().slice(0, 10)): CadDocument {
  const layouts = doc.layouts ?? [];
  if (!layouts.some((l) => writesTitleBlock(l, doc))) return doc;
  const blocks: Record<string, BlockDefinition> = { ...doc.blocks };
  const nextLayouts = layouts.map((layout, i) => {
    if (!writesTitleBlock(layout, doc)) return layout;
    let name = `${TITLE_BLOCK_PREFIX}_${i + 1}`;
    for (let k = 2; Object.keys(blocks).some((b) => b.toUpperCase() === name.toUpperCase()); k++) name = `${TITLE_BLOCK_PREFIX}_${i + 1}_${k}`;
    const values = shownValues(layout, doc.name);
    blocks[name] = titleBlockFor(layout, doc, name, values, date);
    // Only the fields the block has: a sheet without a material is written as before.
    const tags = new Set((blocks[name].attDefs ?? []).map((a) => a.tag));
    const insert = {
      ...INK, id: `${name}-insert`, type: 'insert', blockName: name, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
      attributes: Object.fromEntries(FIELDS.filter((f) => tags.has(TITLE_FIELD_TAGS[f])).map((f) => [TITLE_FIELD_TAGS[f], values[f]])),
    } as InsertEntity;
    return { ...layout, paperEntities: [...(layout.paperEntities ?? []), insert] };
  });
  return { ...doc, blocks, layouts: nextLayouts };
}

/** The sheet's print choices (Page Setup and PDF) a DWG has no place for; the reader starts with Fit and colour. */
const PRINT_SETTINGS = {
  scale: 'number', monochrome: 'boolean', plotStyleName: 'string', includeLayers: 'boolean', pdfA: 'boolean',
  tiledPrint: 'boolean', tileOverlapMm: 'number', tileCropMarks: 'boolean', tileScale: 'number', autoDarkenLightColors: 'boolean',
  pageMargin: 'string', keepTitleBlock: 'boolean', autoName: 'boolean',
} as const;
type PrintSetting = keyof typeof PRINT_SETTINGS;
const READER_DEFAULTS: Partial<Record<PrintSetting, unknown>> = { scale: 0, monochrome: false, pageMargin: 'standard' };
type SheetFields = Pick<LayoutConfig, 'showTitleBlock' | Exclude<TitleField, 'material'>> & Partial<Pick<LayoutConfig, PrintSetting | 'autoTitle' | 'material'>>;

/** The Page Setup fields Desk2D keeps for a sheet in a DWG (as Desk2D data), or null when the reader's defaults are right. */
export function sheetFieldsForFile(layout: LayoutConfig, docName: string): SheetFields | null {
  const print: Partial<Pick<LayoutConfig, PrintSetting>> = {};
  for (const k of Object.keys(PRINT_SETTINGS) as PrintSetting[]) {
    const v = layout[k];
    if (v !== undefined && v !== READER_DEFAULTS[k]) (print as Record<string, unknown>)[k] = v;
  }
  const userTitle = isStoredUserSheetTitle(layout.title, layout.autoTitle);
  if (layout.showTitleBlock !== false && !userTitle && filledTitleFields(layout, docName).length === 0 && !Object.keys(print).length) {
    return null;
  }
  return {
    showTitleBlock: layout.showTitleBlock !== false,
    title: userTitle ? (layout.title ?? '') : '',
    drawingNumber: layout.drawingNumber ?? '',
    revision: layout.revision ?? '',
    author: layout.author ?? '',
    // Only when there is one, so the file of a sheet without a material is the same as before.
    ...(layout.material ? { material: layout.material } : {}),
    ...print,
  };
}

/** Restore the fields Desk2D kept for a sheet (DWG XDATA). Malformed values are ignored. */
export function applySheetFieldsFromFile(layout: LayoutConfig, raw: unknown): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const r = raw as Record<string, unknown>;
  if (typeof r.showTitleBlock === 'boolean') layout.showTitleBlock = r.showTitleBlock;
  const hasUserTitle = isStoredUserSheetTitle(r.title, r.autoTitle);
  for (const f of FIELDS) {
    if (f === 'title') {
      if (hasUserTitle) {
        layout.title = r.title as string;
        delete layout.autoTitle;
      }
    } else if (typeof r[f] === 'string') {
      layout[f] = r[f] as string;
    }
  }
  const target = layout as unknown as Record<string, unknown>;
  for (const [k, type] of Object.entries(PRINT_SETTINGS)) {
    const v = r[k];
    if (k === 'pageMargin') {
      if (v === 'standard' || v === 'full') target[k] = v;
      continue;
    }
    if (typeof v === type && (type !== 'number' || (Number.isFinite(v) && (v as number) >= 0))) target[k] = v;
  }
}

function references(entities: readonly CadEntity[] | undefined, name: string): boolean {
  return (entities ?? []).some((e) => e.type === 'insert' && e.blockName === name);
}

/**
 * After reading a DWG or DXF: take the fields from Desk2D's title block on each sheet and remove it (Desk2D draws its
 * own), so saving again never adds a second one. A value changed in another program wins over the Desk2D data kept
 * with the file; an unchanged one keeps the exact Desk2D value (a title that follows the drawing name, line breaks).
 */
export function restoreFileTitleBlocks(doc: CadDocument): void {
  const found = new Set<string>();
  for (const layout of doc.layouts ?? []) {
    const ours = (layout.paperEntities ?? []).filter((e): e is InsertEntity => isDesk2dTitleBlock(e, doc));
    if (!ours.length) {
      if (layout.showTitleBlock !== false && hasLooseDesk2dLabels(layout, doc)) layout.showTitleBlock = false;
      continue;
    }
    const shown = shownValues(layout, doc.name);
    const attrs = ours[0].attributes ?? {};
    for (const f of FIELDS) {
      const v = attrs[TITLE_FIELD_TAGS[f]];
      if (typeof v === 'string' && v !== shown[f]) layout[f] = v;
    }
    layout.showTitleBlock = true;
    layout.paperEntities = (layout.paperEntities ?? []).filter((e) => !ours.includes(e as InsertEntity));
    for (const e of ours) found.add(e.blockName);
  }
  for (const name of found) {
    const used = references(doc.entities, name) || (doc.layouts ?? []).some((l) => references(l.paperEntities, name)) ||
      Object.values(doc.blocks).some((b) => references(b.entities, name));
    if (!used) delete doc.blocks[name];
  }
}

/** Title-block fields a DWG or DXF cannot keep the way the user sees them, per sheet. */
export interface TitleFieldIssue {
  sheet: string;
  kind: 'ownTitleBlock' | 'oneLine' | 'tooLong';
  fields: TitleField[];
}

/** What other programs will not show: fields on a sheet with its own title block, and line breaks. */
export function titleFieldIssues(doc: CadDocument): TitleFieldIssue[] {
  const out: TitleFieldIssue[] = [];
  for (const layout of doc.layouts ?? []) {
    if (layout.showTitleBlock === false) continue;
    const filled = filledTitleFields(layout, doc.name);
    if (!filled.length) continue;
    if (sheetHasOwnTitleBlock(layout, doc)) {
      out.push({ sheet: layout.name, kind: 'ownTitleBlock', fields: filled });
      continue;
    }
    const broken = filled.filter((f) => /[\r\n]/.test((layout[f] ?? '').trim()));
    if (broken.length) out.push({ sheet: layout.name, kind: 'oneLine', fields: broken });
  }
  return out;
}

const ISSUE_TEXT: Readonly<Record<TitleFieldIssue['kind'], string>> = {
  ownTitleBlock: 'Sheet "{sheet}" has its own objects where the title block goes, so Desk2D\'s title block is not added to the file. Desk2D keeps these fields, but other programs do not show them: {fields}',
  oneLine: 'Sheet "{sheet}": other programs show these title block fields on one line: {fields}',
  tooLong: 'Sheet "{sheet}": these title block fields are too long to store in DWG and are not kept: {fields}',
};

/** The message for one issue, naming the fields with their Page Setup labels in the user's language. */
export function describeTitleFieldIssue(issue: TitleFieldIssue, lang: AppLanguage = 'en'): string {
  const labels = issue.fields.map((f) => tUi(FIELD_LABELS[f], lang, FIELD_LABELS[f]));
  const english = ISSUE_TEXT[issue.kind];
  return formatUi(tUi('app.history::' + english, lang, english), { sheet: issue.sheet, fields: labels.join(', ') });
}

/** Translate an English issue message (as the DWG writer reports it) into the user's language, or null if it is none. */
export function translateTitleFieldNote(note: string, lang: AppLanguage): string | null {
  for (const [kind, english] of Object.entries(ISSUE_TEXT) as [TitleFieldIssue['kind'], string][]) {
    const [before, rest] = english.split('{sheet}');
    const [middle, after] = rest.split('{fields}');
    if (!note.startsWith(before) || !note.endsWith(after)) continue;
    const body = note.slice(before.length, note.length - after.length);
    const cut = body.lastIndexOf(middle);
    if (cut < 0) continue;
    const labels = body.slice(cut + middle.length).split(', ');
    const fields = labels.map((l) => FIELDS.find((f) => FIELD_LABELS[f] === l));
    if (fields.some((f) => !f)) continue;
    return describeTitleFieldIssue({ sheet: body.slice(0, cut), kind, fields: fields as TitleField[] }, lang);
  }
  return null;
}
