/**
 * Does the drawing already have its own title block (pdf-dialog-skriftfelt-02)?
 *
 * Desk2D's title block is drawn from the sheet's fields; it is not an object in the drawing. A drawing received from
 * someone else usually brings its own, and printing Desk2D's as well gives a PDF with two title blocks that contradict
 * each other (file name, today's date and FIT next to the customer's number, date and scale). The PDF dialog, Publish
 * PDF and the import of a file therefore ask this module, which looks at what prints: model space and the sheet's own
 * objects (paper space), on layers that print.
 *
 * How a title block is told apart from the rest of a drawing:
 * 1. Desk2D's title block written into a DWG/DXF (`DESK2D_TITLEBLOCK_n` with its TITLE and DRAWING_NO attributes):
 *    found.
 * 2. A block reference with attributes, placed at most twice in that space (a title block appears once per sheet; a
 *    door tag or a part balloon is placed many times). Found when the block or its layer is called a title block
 *    (TITLEBLOCK, SCHRIFTFELD, CARTOUCHE, CARIMBO, TEGNINGSHOVED…), or when its tags, prompts and labels name at least
 *    three of the usual title-block fields (title, number, date, scale, revision, drawn by, checked, material, sheet,
 *    project, weight) in any of the app's languages, or two of them inside a frame of at least four lines.
 * 3. A title block drawn as lines and text: short label texts that name at least three of those fields close together
 *    (within 40 text heights), with at least four straight lines over them (frame and grid). A layer called a title
 *    block with text and lines counts too.
 * 4. The sheet's own objects in the band at the bottom of the sheet where Desk2D draws its title block (paper space).
 *
 * Unsure (the choice stays as it is, and the dialog says so): labels for three fields without lines, two fields with a
 * grid, a block with three or more attributes but at most one known field. Notes such as "SCALE 1:2" or a sentence
 * that mentions a date are never labels: a label has at most four words and 32 characters.
 */
import { entityBBox } from './entityOps';
import { isEntityVisible } from './colors';
import { isPristineDefaultLayout, sheetHasOwnTitleArea } from './paperSheet';
import { isDesk2dTitleBlock } from './titleBlockFile';
import type { BlockDefinition, CadDocument, CadEntity, InsertEntity, LayoutConfig } from './types';

export type OwnTitleBlockKind = 'desk2d' | 'attributes' | 'drawn' | 'sheet';

export interface OwnTitleBlockFinding {
  /** `found`: Desk2D's title block is off by default. `unsure`: the choice stays, the dialog says to check. */
  status: 'found' | 'unsure' | 'none';
  kind?: OwnTitleBlockKind;
  /** Block name, when it is a block. */
  name?: string;
  /** Model space or the sheet (paper space). */
  space?: 'model' | 'paper';
}

const NONE: OwnTitleBlockFinding = { status: 'none' };

type Field = 'title' | 'number' | 'date' | 'scale' | 'rev' | 'drawn' | 'checked' | 'material' | 'sheet' | 'project' | 'weight';

/** Title-block field words in the app's languages, upper case without accents and separators. */
const FIELD_WORDS: Record<Field, string[]> = {
  title: ['TITLE', 'TITEL', 'TITRE', 'TITULO', 'TITOLO', 'TYTUL', 'BASLIK', 'BENENNUNG', 'BEZEICHNUNG', 'DESIGNATION', 'BENAEVNELSE',
    'BENAVNELSE', 'DENOMINACION', 'DENOMINAZIONE', 'DENOMINACAO', 'NAZWA', 'DRAWINGTITLE', 'TEGNINGSTITEL'],
  number: ['DWGNO', 'DRAWINGNO', 'DRAWINGNUMBER', 'DWGNR', 'TEGNINGSNR', 'TEGNNR', 'TEGNINGSNUMMER', 'ZEICHNUNGSNR', 'ZEICHNUNGSNUMMER',
    'NUMERO', 'NUMMER', 'NUMBER', 'PARTNO', 'PARTNUMBER', 'ARTNR', 'ARTIKELNR', 'SACHNUMMER', 'NRRYSUNKU', 'CIZIMNO', 'RITNINGSNR',
    'TEGNINGSNUMMER', 'PLANNR', 'NUMERODEPLAN', 'NUMERODISEGNO', 'NUMERODOPLANO', 'TEKENINGNR', 'TEKENINGNUMMER'],
  date: ['DATE', 'DATO', 'DATUM', 'FECHA', 'DATA', 'TARIH'],
  scale: ['SCALE', 'ECHELLE', 'MASSTAB', 'MASTAB', 'MALESTOK', 'MAALESTOK', 'ESCALA', 'SCALA', 'SCHAAL', 'SKALA', 'OLCEK', 'MALESTAV'],
  rev: ['REV', 'REVISION', 'REVISIE', 'REVISIONE', 'REVISAO', 'REWIZJA', 'INDICE', 'INDEX', 'AENDERUNG', 'ANDERUNG', 'AENDERUNGSINDEX',
    'UTGAVA', 'UTGAVE', 'VERSION', 'VERSIONE', 'VERSAO', 'WERSJA'],
  drawn: ['DRAWN', 'DRAWNBY', 'DESSINE', 'DESSINEPAR', 'GEZEICHNET', 'GEZ', 'TEGNET', 'TEGNETAF', 'TEGNETAV', 'DIBUJADO', 'DIBUJADOPOR',
    'DISEGNATO', 'DESENHADO', 'DESENHADOPOR', 'NARYSOWAL', 'RITAD', 'RITADAV', 'AUTHOR', 'AUTEUR', 'AUTOR', 'DESIGNER', 'DESIGNEDBY',
    'KONSTRUKTOR', 'CREATEDBY', 'CIZEN', 'TEKENAAR', 'GETEKEND', 'DRAWNBYNAME'],
  checked: ['CHECKED', 'CHECKEDBY', 'APPROVED', 'APPROVEDBY', 'GEPRUEFT', 'GEPRUFT', 'KONTROLLERET', 'KONTROLLERT', 'VERIFIE', 'VERIFICADO',
    'CONTROLLATO', 'GODKENDT', 'GODKJENT', 'APPROUVE', 'APROBADO', 'APPROVATO', 'SPRAWDZIL', 'GRANSKAD', 'GECONTROLEERD', 'KONTROL', 'ONAY'],
  material: ['MATERIAL', 'MATIERE', 'WERKSTOFF', 'MATERIALE', 'MATERIAAL', 'MALZEME', 'MATERIAU', 'MATERIALI'],
  sheet: ['SHEET', 'FEUILLE', 'BLATT', 'ARK', 'HOJA', 'FOGLIO', 'FOLHA', 'ARKUSZ', 'BLAD', 'PAFTA', 'PLANCHE'],
  project: ['PROJECT', 'PROJET', 'PROJEKT', 'PROYECTO', 'PROGETTO', 'PROJETO', 'CLIENT', 'KUNDE', 'CUSTOMER', 'AUFTRAG', 'OPDRAG',
    'CLIENTE', 'KLIENT', 'MUSTERI', 'OPDRACHTGEVER'],
  weight: ['WEIGHT', 'POIDS', 'GEWICHT', 'VAEGT', 'VAGT', 'PESO', 'MASSE', 'VIKT', 'VEKT', 'AGIRLIK', 'WAGA'],
};
/** Chinese labels (matched inside the text, which has no word breaks). */
const CJK_WORDS: [string, Field][] = [
  ['标题', 'title'], ['名称', 'title'], ['图名', 'title'], ['图号', 'number'], ['日期', 'date'], ['比例', 'scale'], ['版本', 'rev'],
  ['版次', 'rev'], ['设计', 'drawn'], ['制图', 'drawn'], ['绘图', 'drawn'], ['审核', 'checked'], ['校对', 'checked'], ['材料', 'material'],
  ['重量', 'weight'], ['项目', 'project'],
];
const WORD_FIELD = new Map<string, Field>();
for (const [field, words] of Object.entries(FIELD_WORDS) as [Field, string[]][]) for (const w of words) WORD_FIELD.set(w, field);

/** Block and layer names that only ever mean a title block. */
const TITLE_BLOCK_NAMES = ['TITLEBLOCK', 'TITLEBLK', 'TITELBLOK', 'TITELBLOCK', 'TITELFELD', 'SCHRIFTFELD', 'TEGNINGSHOVED', 'TEGNHOVED',
  'CARTOUCHE', 'CARIMBO', 'CAJETIN', 'CARTIGLIO', 'TABLICZKA', 'DRAWINGFRAME', 'ZEICHNUNGSRAHMEN', 'FORMATRAMME', 'TITLEBOX', 'TITELHOVED',
  'ANTET', 'STEMPELVELD', 'TITELVELD'];

function normalize(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/Æ/g, 'AE')
    .replace(/Ø/g, 'O')
    .replace(/ß/g, 'SS')
    .replace(/Ł/g, 'L')
    .replace(/İ|I\u0307|ı/g, 'I');
}

function words(s: string): string[] {
  return normalize(s).split(/[^A-Z0-9]+/).filter(Boolean);
}

/** The title-block fields one label, tag or prompt names. */
function fieldsOf(s: string, out: Set<Field>): void {
  if (!s) return;
  const w = words(s);
  const candidates = new Set(w);
  candidates.add(w.join(''));
  for (let i = 0; i + 1 < w.length; i++) candidates.add(w[i] + w[i + 1]);
  for (const c of candidates) {
    const f = WORD_FIELD.get(c);
    if (f) out.add(f);
  }
  for (const [cjk, f] of CJK_WORDS) if (s.includes(cjk)) out.add(f);
}

/** A label is short: at most four words and 32 characters ("DWG NO.", "Tegnet af", "Échelle :"), never a note. */
function isLabelText(s: string): boolean {
  const t = s.trim();
  if (!t || t.length > 32) return false;
  return words(t).length <= 4 || /[\u4e00-\u9fff]/.test(t);
}

function isTitleBlockName(name: string | undefined): boolean {
  if (!name) return false;
  const n = normalize(name).replace(/[^A-Z0-9]+/g, '');
  if (n === 'TB' || n === 'TITLE' || n === 'TITEL') return true;
  return TITLE_BLOCK_NAMES.some((w) => n.includes(w));
}

function textOf(e: CadEntity): string | null {
  if (e.type === 'text' || e.type === 'mtext') return e.text.replace(/\\[A-Za-z][^;\\]*;|\\P|[{}]/g, ' ');
  return null;
}

/** Straight pieces of lines and polylines (frame and grid of a title block). */
function segmentCount(ents: readonly CadEntity[]): number {
  let n = 0;
  for (const e of ents) {
    if (e.type === 'line') n++;
    else if (e.type === 'polyline') n += Math.max(0, e.vertices.length - (e.closed ? 0 : 1));
  }
  return n;
}


/** Desk2D's own title block (a plain test: the type guard would narrow the reference away). */
const isDesk2d = (e: CadEntity, doc: CadDocument): boolean => isDesk2dTitleBlock(e, doc);

/** What a block reference says about itself: attributes, field names, labels and frame. */
function judgeInsert(e: InsertEntity, doc: CadDocument): OwnTitleBlockFinding {
  if (isDesk2d(e, doc)) return { status: 'found', kind: 'desk2d', name: e.blockName };
  const block: BlockDefinition | undefined = Object.prototype.hasOwnProperty.call(doc.blocks, e.blockName) ? doc.blocks[e.blockName] : undefined;
  if (!block) return NONE;
  const tags = new Set<string>();
  const fields = new Set<Field>();
  for (const a of block.attDefs ?? []) {
    tags.add(a.tag.toUpperCase());
    fieldsOf(a.tag, fields);
    fieldsOf(a.prompt, fields);
  }
  for (const key of Object.keys(e.attributes ?? {})) {
    tags.add(key.toUpperCase());
    fieldsOf(key, fields);
  }
  let texts = 0;
  for (const be of block.entities) {
    const s = textOf(be);
    if (s === null) continue;
    texts++;
    if (isLabelText(s)) fieldsOf(s, fields);
  }
  const attrs = tags.size;
  const named = isTitleBlockName(e.blockName) || isTitleBlockName(e.layer);
  const framed = segmentCount(block.entities) >= 4;
  if (named && (attrs >= 1 || texts >= 1)) return { status: 'found', kind: 'attributes', name: e.blockName };
  if (attrs >= 2 && (fields.size >= 3 || (fields.size >= 2 && framed))) return { status: 'found', kind: 'attributes', name: e.blockName };
  if (named || (attrs >= 3 && fields.size >= 1) || (attrs >= 2 && fields.size >= 2)) return { status: 'unsure', kind: 'attributes', name: e.blockName };
  return NONE;
}

interface Label { x: number; y: number; h: number; fields: Set<Field> }

/** A title block drawn as lines and text in one space. */
function judgeDrawn(ents: readonly CadEntity[], doc: CadDocument): OwnTitleBlockFinding {
  const labels: Label[] = [];
  const lines: { minX: number; minY: number; maxX: number; maxY: number }[] = [];
  const namedLayers = new Map<string, { texts: number; segments: number }>();
  for (const e of ents) {
    const s = textOf(e);
    if (s !== null) {
      if (isLabelText(s)) {
        const fields = new Set<Field>();
        fieldsOf(s, fields);
        if (fields.size) {
          const p = (e as { position: { x: number; y: number } }).position;
          labels.push({ x: p.x, y: p.y, h: Math.abs((e as { height: number }).height) || 0, fields });
        }
      }
    } else if (e.type === 'line' || e.type === 'polyline') {
      lines.push(entityBBox(e, doc, 0, true));
    }
    if ((s !== null || e.type === 'line' || e.type === 'polyline') && isTitleBlockName(e.layer)) {
      const c = namedLayers.get(e.layer) ?? { texts: 0, segments: 0 };
      if (s !== null) c.texts++;
      else c.segments += segmentCount([e]);
      namedLayers.set(e.layer, c);
    }
  }
  for (const c of namedLayers.values()) if (c.texts >= 1 && c.segments >= 2) return { status: 'found', kind: 'drawn' };
  if (labels.length < 2) return NONE;
  const heights = labels.map((l) => l.h).filter((h) => h > 0).sort((a, b) => a - b);
  const h = heights.length ? heights[Math.floor(heights.length / 2)] : 0;
  if (!(h > 0)) return NONE;
  const reach = 40 * h;
  let best: { fields: number; box: { minX: number; minY: number; maxX: number; maxY: number } } | null = null;
  // Few labels in a drawing: the pairwise look stays small (a 100 000-object plan has a handful of short field labels).
  for (const a of labels.slice(0, 400)) {
    const fields = new Set<Field>();
    const box = { minX: a.x, minY: a.y, maxX: a.x, maxY: a.y };
    for (const b of labels) {
      if (Math.abs(b.x - a.x) > reach || Math.abs(b.y - a.y) > reach) continue;
      for (const f of b.fields) fields.add(f);
      box.minX = Math.min(box.minX, b.x); box.minY = Math.min(box.minY, b.y);
      box.maxX = Math.max(box.maxX, b.x); box.maxY = Math.max(box.maxY, b.y);
    }
    if (!best || fields.size > best.fields) best = { fields: fields.size, box };
  }
  if (!best || best.fields < 2) return NONE;
  const pad = 6 * h;
  const b = best.box;
  let grid = 0;
  for (const l of lines) {
    if (l.maxX < b.minX - pad || l.minX > b.maxX + pad || l.maxY < b.minY - pad || l.minY > b.maxY + pad) continue;
    if (++grid >= 4) break;
  }
  if (best.fields >= 3 && grid >= 4) return { status: 'found', kind: 'drawn' };
  if (best.fields >= 3 || grid >= 4) return { status: 'unsure', kind: 'drawn' };
  return NONE;
}

const RANK: Record<OwnTitleBlockFinding['status'], number> = { found: 2, unsure: 1, none: 0 };

function judgeSpace(ents: readonly CadEntity[], doc: CadDocument, space: 'model' | 'paper'): OwnTitleBlockFinding {
  const noPlot = new Set(doc.layers.filter((l) => l.printable === false).map((l) => l.name));
  const shown = ents.filter((e) => !noPlot.has(e.layer) && isEntityVisible(e, doc));
  const placed = new Map<string, number>();
  for (const e of shown) if (e.type === 'insert') placed.set(e.blockName, (placed.get(e.blockName) ?? 0) + 1);
  let best: OwnTitleBlockFinding = NONE;
  for (const e of shown) {
    if (e.type !== 'insert') continue;
    // Placed many times: a symbol (door tag, balloon), never the drawing's title block.
    if ((placed.get(e.blockName) ?? 0) > 2 && !isDesk2d(e, doc)) continue;
    const f = judgeInsert(e, doc);
    if (RANK[f.status] > RANK[best.status]) best = { ...f, space };
    if (best.status === 'found') return best;
  }
  const drawn = judgeDrawn(shown, doc);
  if (RANK[drawn.status] > RANK[best.status]) best = { ...drawn, space };
  return best;
}

const modelCache = new WeakMap<readonly CadEntity[], { blocks: unknown; layers: unknown; value: OwnTitleBlockFinding }>();
const paperCache = new WeakMap<readonly CadEntity[], { blocks: unknown; layers: unknown; key: string; value: OwnTitleBlockFinding }>();

function onSheet(doc: CadDocument, layout: LayoutConfig, paper: readonly CadEntity[]): OwnTitleBlockFinding {
  const key = `${layout.paperSize}|${layout.orientation}`;
  const hit = paperCache.get(paper);
  if (hit && hit.blocks === doc.blocks && hit.layers === doc.layers && hit.key === key) return hit.value;
  let value = judgeSpace(paper, doc, 'paper');
  if (value.status !== 'found' && sheetHasOwnTitleArea(doc, { ...layout, paperEntities: paper.filter((e) => !isDesk2dTitleBlock(e, doc)) })) {
    value = { status: 'found', kind: 'sheet', space: 'paper' };
  }
  paperCache.set(paper, { blocks: doc.blocks, layers: doc.layers, key, value });
  return value;
}

function inModel(doc: CadDocument): OwnTitleBlockFinding {
  const hit = modelCache.get(doc.entities);
  if (hit && hit.blocks === doc.blocks && hit.layers === doc.layers) return hit.value;
  const value = judgeSpace(doc.entities, doc, 'model');
  modelCache.set(doc.entities, { blocks: doc.blocks, layers: doc.layers, value });
  return value;
}

/**
 * The drawing's own title block on this sheet (or the whole model when `layout` is null, as the PDF dialog plots a
 * drawing without sheets). Answers are remembered per drawing content, so dialogs may ask on every render.
 */
export function findOwnTitleBlock(doc: CadDocument, layout: LayoutConfig | null): OwnTitleBlockFinding {
  const paper = layout?.paperEntities;
  const sheet = layout && paper?.length ? onSheet(doc, layout, paper) : NONE;
  if (sheet.status === 'found') return sheet;
  const model = inModel(doc);
  return RANK[model.status] > RANK[sheet.status] ? model : sheet;
}

/**
 * Desk2D's title block on this page is only Desk2D's default, not a choice: a drawing without sheets, or an auto sheet
 * nobody has set up. The PDF dialog, Publish PDF and Batch PDF then turn it off when the drawing has its own.
 */
export function titleBlockIsDefault(doc: CadDocument, layout: LayoutConfig): boolean {
  return doc.layouts.length === 0 || isPristineDefaultLayout(layout);
}

/**
 * Imported sheets that already have a title block, on the sheet or in the model they show, start without Desk2D's,
 * so it is never printed on top of the customer's. Sheets without one keep the default. Called by the DXF and DWG
 * readers for files from other programs (sheets saved by Desk2D keep their own choice).
 */
export function applyOwnTitleBlockDefault(doc: CadDocument, layouts: LayoutConfig[]): void {
  for (const l of layouts) if (l.showTitleBlock && findOwnTitleBlock(doc, l).status === 'found') l.showTitleBlock = false;
}
