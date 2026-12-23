/**
 * Paste from the system clipboard when Desk2D's own clipboard is empty.
 *
 * Desk2D's Copy/Paste keeps objects in app memory, so Ctrl+V after copying in another program used to
 * answer only "Clipboard is empty." in the command history. These helpers decide what the system
 * clipboard holds and which visible guidance to show. Plain DXF or SVG text is pasted through the
 * existing parsers; everything else gets a message with a 1-click way to open the file instead.
 */
import { formatUi, trBi } from './i18n';
import type { AppLanguage } from './i18n';
import type { BlockDefinition, CadDocument, CadEntity, Layer } from './types';

/** Larger text is never parsed from the clipboard (same cap as the SVG importer). */
export const EXTERNAL_PASTE_MAX_CHARS = 10_000_000;

export type ExternalPasteText = 'dxf' | 'svg';

/** What the system clipboard offered to a Ctrl+V. */
export type ExternalPasteContent =
  /** Nothing in the system clipboard either. */
  | 'empty'
  /** Content from another program that Desk2D cannot paste (CAD objects, images, plain text …). */
  | 'foreign'
  /** The browser did not let Desk2D see the system clipboard (Paste button, PASTE command). */
  | 'unknown';

const DXF_START = /^\s*0\s*\r?\n\s*(SECTION|ENTITIES)\s*\r?\n/;
const DXF_SECTION_NAME = /(?:^|\n)\s*2\s*\r?\n\s*(HEADER|CLASSES|TABLES|BLOCKS|ENTITIES|OBJECTS)\s*(?:\r?\n|$)/;
const SVG_START = /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i;

/** Plain DXF or SVG source text, or null for anything else. */
export function classifyClipboardText(text: string | null | undefined): ExternalPasteText | null {
  if (!text || text.length > EXTERNAL_PASTE_MAX_CHARS) return null;
  if (DXF_START.test(text) && DXF_SECTION_NAME.test(text.slice(0, 4096))) return 'dxf';
  if (SVG_START.test(text) && /<\/svg\s*>\s*$/i.test(text)) return 'svg';
  return null;
}

interface DataTransferLike {
  readonly types?: ArrayLike<string> | readonly string[];
  readonly files?: { readonly length: number };
  getData(format: string): string;
}

/** Read a paste event's data: importable text, or what kind of content blocked the paste. */
export function readPasteEventData(
  data: DataTransferLike | null | undefined,
): { kind: ExternalPasteText; text: string } | { kind: ExternalPasteContent } {
  if (!data) return { kind: 'unknown' };
  let text = '';
  try {
    text = data.getData('text/plain') ?? '';
  } catch {
    text = '';
  }
  const textKind = classifyClipboardText(text);
  if (textKind) return { kind: textKind, text };
  const types = Array.from(data.types ?? []);
  const hasFiles = (data.files?.length ?? 0) > 0;
  return { kind: text.trim().length > 0 || types.length > 0 || hasFiles ? 'foreign' : 'empty' };
}

/**
 * Text Desk2D also puts on the system clipboard when it copies objects. A later Ctrl+V compares the system
 * clipboard with it: the same text means nothing newer was copied elsewhere, so Desk2D pastes its own objects;
 * anything else is newer content from another program and wins. Pasted into another program it says what it is.
 */
export function ownCopyClipboardText(count: number, lang: AppLanguage): string {
  return formatUi(trBi('Desk2D objects ({count}). Paste them in Desk2D with Ctrl+V.', 'Desk2D-objekter ({count}). Indsæt dem i Desk2D med Ctrl+V.', lang), { count });
}

/** Whether a paste event still holds the text of Desk2D's own last copy (line endings and outer spaces ignored). */
export function isOwnCopyOnClipboard(data: DataTransferLike | null | undefined, ownText: string): boolean {
  if (!data) return false;
  let text = '';
  try {
    text = data.getData('text/plain') ?? '';
  } catch {
    return false;
  }
  return text.replace(/\r\n/g, '\n').trim() === ownText.replace(/\r\n/g, '\n').trim();
}

/** What a Paste from the menu, the ribbon or the PASTE command should paste. */
export type PasteChoice =
  | { use: 'own' }
  | { use: 'text'; kind: ExternalPasteText; text: string }
  | { use: 'help'; content: ExternalPasteContent };

/**
 * Decide from the system clipboard text (null: the browser did not let Desk2D read it) whether to paste Desk2D's
 * own copy, DXF/SVG text copied later in another program, or show guidance. Desk2D's own copy is used while the
 * system clipboard still holds Desk2D's own copy text, when it cannot be read, and always when that text could not
 * be written.
 */
export function choosePasteSource(text: string | null, hasOwn: boolean, ownText: string | null): PasteChoice {
  if (text === null) return hasOwn ? { use: 'own' } : { use: 'help', content: 'unknown' };
  const same = ownText !== null && text.replace(/\r\n/g, '\n').trim() === ownText.replace(/\r\n/g, '\n').trim();
  if (hasOwn && (ownText === null || same)) return { use: 'own' };
  const kind = classifyClipboardText(text);
  if (kind) return { use: 'text', kind, text };
  // Text the browser cannot see (pictures, CAD objects) reads as empty. After Desk2D's own copy, that means its
  // copy text was replaced by something newer from another program.
  return { use: 'help', content: text.trim() === '' && !hasOwn ? 'unknown' : 'foreign' };
}

/** Visible guidance when nothing could be pasted. Every message names the next step. */
export function externalPasteMessage(content: ExternalPasteContent, lang: AppLanguage): string {
  if (content === 'foreign') {
    return trBi(
      'Desk2D can’t paste what was copied in another program. Save it as DXF there, then open the file here.',
      'Desk2D kan ikke indsætte det, der er kopieret i et andet program. Gem det som DXF dér, og åbn filen her.',
      lang,
    );
  }
  if (content === 'empty') {
    return trBi(
      'Nothing to paste. Select objects and press Ctrl+C first. From another program: save as DXF there, then open the file here.',
      'Intet at indsætte. Markér objekter, og tryk først Ctrl+C. Fra et andet program: Gem som DXF dér, og åbn filen her.',
      lang,
    );
  }
  return trBi(
    'Nothing copied in Desk2D. Select objects and press Ctrl+C first. From another program: save as DXF there, then open the file here.',
    'Intet kopieret i Desk2D. Markér objekter, og tryk først Ctrl+C. Fra et andet program: Gem som DXF dér, og åbn filen her.',
    lang,
  );
}

/** Visible result after DXF or SVG text from the clipboard was pasted. */
export function externalPasteDoneMessage(
  kind: ExternalPasteText,
  count: number,
  lang: AppLanguage,
  unitsDiffer = false,
): string {
  const format = kind === 'dxf' ? 'DXF' : 'SVG';
  const done = count === 1
    ? trBi('Pasted 1 object from {format} text on the clipboard.', 'Indsatte 1 objekt fra {format}-tekst i udklipsholderen.', lang)
    : trBi('Pasted {count} objects from {format} text on the clipboard.', 'Indsatte {count} objekter fra {format}-tekst i udklipsholderen.', lang);
  const text = formatUi(done, { format, count });
  if (!unitsDiffer) return text;
  return text + ' ' + trBi(
    'The copied drawing uses other units. Check the size.',
    'Den kopierede tegning bruger andre enheder. Kontrollér størrelsen.',
    lang,
  );
}

/** Visible message when DXF or SVG text was found but held nothing to paste or could not be read. */
export function externalPasteFailedMessage(kind: ExternalPasteText, lang: AppLanguage): string {
  return kind === 'dxf'
    ? trBi(
      'The DXF text on the clipboard has no objects Desk2D can paste. Save it as a .dxf file, then open the file here.',
      'DXF-teksten i udklipsholderen har ingen objekter, Desk2D kan indsætte. Gem den som .dxf-fil, og åbn filen her.',
      lang,
    )
    : trBi(
      'The SVG text on the clipboard has no shapes Desk2D can paste. Save it as an .svg file, then import the file here.',
      'SVG-teksten i udklipsholderen har ingen figurer, Desk2D kan indsætte. Gem den som .svg-fil, og importér filen her.',
      lang,
    );
}

export interface ExternalPastePayload {
  entities: CadEntity[];
  blocks: Record<string, BlockDefinition>;
  layers: Layer[];
  textStyles: NonNullable<CadDocument['textStyles']>;
  dimStyles: NonNullable<CadDocument['dimStyles']>;
}

/**
 * The model-space objects of a drawing parsed from clipboard text, with only the blocks, layers and styles they use.
 * The result goes through Desk2D's normal paste, which gives fresh ids and skips names the target already has.
 */
export function payloadFromDocument(source: CadDocument): ExternalPastePayload {
  const blocks: Record<string, BlockDefinition> = {};
  const layerNames = new Set<string>();
  const styleNames = new Set<string>();
  const dimStyleNames = new Set<string>();
  const visit = (list: readonly CadEntity[]) => {
    for (const e of list) {
      layerNames.add(e.layer);
      if ((e.type === 'text' || e.type === 'mtext') && e.styleName) styleNames.add(e.styleName.toLowerCase());
      if (e.type === 'dimension' && e.styleName) dimStyleNames.add(e.styleName.toLowerCase());
      if (e.type === 'insert' && !blocks[e.blockName] && source.blocks[e.blockName]) {
        blocks[e.blockName] = source.blocks[e.blockName];
        visit(source.blocks[e.blockName].entities);
      }
    }
  };
  visit(source.entities);
  return {
    entities: source.entities,
    blocks,
    layers: source.layers.filter((l) => layerNames.has(l.name)).map((l) => ({ ...l })),
    textStyles: (source.textStyles ?? []).filter((t) => styleNames.has(t.name.toLowerCase())).map((t) => ({ ...t })),
    dimStyles: (source.dimStyles ?? []).filter((d) => dimStyleNames.has(d.name.toLowerCase())).map((d) => ({ ...d })),
  };
}
