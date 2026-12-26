// After 2D Nesting the packed copies lie next to their originals. A cutting file of the whole drawing then holds every
// part twice, and a laser cuts every part twice. These helpers let an export see that and write the sheets only.

import type { CadDocument, CadEntity } from '@core/index';
import { trFmt, trUi, type AppLanguage } from '@core/i18n';
import { historyLine, historyPart } from '@core/historyMessage';
import { NO_LEFT_OUT, addLeftOut, type NestLeftOut } from './nestLeftOut';
import { nestSheetKey, nestSheetNumbers } from './nestSheetCut';
import { nestSheetsSummary } from './nestSheetFiles';

export interface NestExportInfo {
  /** Packed parts (placements) in the drawing. */
  packedParts: number;
  /** Nested originals that are still in the drawing (one part can be several objects). */
  originals: number;
  /** True when a file of the whole drawing would hold both the originals and their packed copies. */
  doubled: boolean;
  /** NEST sheet frames and labels in the drawing (a laser would cut them as well). */
  sheetMarks: number;
  /** Ask before a whole-drawing export: originals are doubled, or sheet frames/labels would be cut. */
  ask: boolean;
  /** The NEST runs involved. An answer is remembered for exactly this key. */
  key: string;
  /** Packed parts per sheet, ordered by NEST run and `nestCopy.sheet` (empty for nests made before sheets were tagged). */
  sheetParts: { sheet: number; parts: number }[];
  /** What the runs left off their sheets: parts that did not fit, text and open lines on the parts. */
  left: NestLeftOut;
}

export const NO_NEST_EXPORT: NestExportInfo = {
  packedParts: 0, originals: 0, doubled: false, sheetMarks: 0, ask: false, key: '', sheetParts: [], left: NO_LEFT_OUT,
};

/** Reads the drawing only: it is never changed. Undo, Save and reopening .f2d give the same answer for the same drawing. */
export function inspectNestExport(doc: Pick<CadDocument, 'entities'>): NestExportInfo {
  let hasPart = false;
  for (const e of doc.entities) {
    if (e.nestCopy?.role === 'part') {
      hasPart = true;
      break;
    }
  }
  if (!hasPart) return NO_NEST_EXPORT;
  const ids = new Set(doc.entities.map((e) => e.id));
  const places = new Set<string>();
  const originals = new Set<string>();
  const runs = new Set<string>();
  let sheetMarks = 0;
  // Places per sheet ("run:sheet"), ordered via the shared `nestSheetNumbers` helper; every part of a run must carry its sheet.
  const perSheet = new Map<string, Set<string>>();
  let untagged = false;
  const leftByRun = new Map<string, NestLeftOut>();
  for (const e of doc.entities) {
    const tag = e.nestCopy;
    const runKey = typeof tag?.run === 'string' && tag.run ? tag.run : '';
    if (tag?.role === 'sheet') {
      sheetMarks++;
      if (tag.left && !leftByRun.has(runKey)) leftByRun.set(runKey, tag.left);
    }
    if (tag?.role !== 'part') continue;
    const place = `${runKey}:${tag.place ?? e.id}`;
    places.add(place);
    if (runKey) runs.add(runKey);
    if (runKey && typeof tag.sheet === 'number') {
      const key = nestSheetKey(tag);
      const set = perSheet.get(key) ?? new Set<string>();
      set.add(place);
      perSheet.set(key, set);
    } else untagged = true;
    const live = (tag.sourceIds ?? []).filter((id) => ids.has(id));
    if (live.length === 0) continue;
    originals.add(live.join(','));
  }
  const doubled = originals.size > 0;
  const sheetNumbers = untagged ? null : nestSheetNumbers(doc);
  const sheetParts = sheetNumbers
    ? [...sheetNumbers.entries()]
        .sort((a, b) => a[1] - b[1])
        .map(([key, sheet]) => ({ sheet, parts: perSheet.get(key)?.size ?? 0 }))
    : [];
  return {
    packedParts: places.size,
    originals: originals.size,
    doubled,
    sheetMarks,
    ask: doubled || sheetMarks > 0,
    key: [...runs].sort().join('|'),
    sheetParts,
    left: [...leftByRun.values()].reduce(addLeftOut, NO_LEFT_OUT),
  };
}

const isPackedPart = (e: CadEntity) => e.nestCopy?.role === 'part';

/** True when the drawing holds parts packed by NEST (their originals may be gone). */
export function hasNestedParts(doc: Pick<CadDocument, 'entities'>): boolean {
  return doc.entities.some(isPackedPart);
}

/**
 * The cutting file: only the packed parts, at their place on the sheets. The originals, the dashed sheet frames, the
 * sheet labels, other drawing content and Paper Space are left out. The drawing itself is not changed.
 */
export function nestSheetsOnlyDoc(doc: CadDocument, suffix = '_sheets'): CadDocument {
  return {
    ...doc,
    name: `${doc.name}${suffix}`,
    entities: doc.entities.filter(isPackedPart),
    layouts: doc.layouts.map((l) => (l.paperEntities?.length ? { ...l, paperEntities: [] } : l)),
  };
}

export type NestExportChoice = 'sheets' | 'whole' | 'cancel';

/** Texts of the question shown when the whole drawing is exported with the mouse. */
export function nestExportQuestionText(info: NestExportInfo, lang: AppLanguage) {
  return {
    title: trUi('Export the sheets only?', lang),
    message: info.doubled
      ? trUi(
        'The drawing holds both the original parts and their packed copies on the sheets. A file of the whole drawing makes the laser cut every part twice.',
        lang,
      )
      : trUi(
        'Besides the packed parts, the drawing holds the sheet frames and labels. A file of the whole drawing makes the laser cut them too.',
        lang,
      ),
    detail: trFmt(
      'Sheets only saves the packed parts ({count}) without the originals and sheet frames. Your drawing is not changed.',
      { count: info.packedParts },
      lang,
    ),
    sheets: trUi('Sheets only (recommended)', lang),
    whole: trUi('Whole drawing', lang),
    cancel: trUi('Cancel', lang),
  };
}

/** Command line, scripts and CLI never stop on a question: they keep writing the whole drawing and say this. */
const NEST_EXPORT_WARNING =
  'Warning: the file holds both the original parts and their packed copies, so a laser cuts every part twice. For the laser, export again and choose Sheets only.';

export function nestExportWarning(lang: AppLanguage): string {
  return trUi(NEST_EXPORT_WARNING, lang);
}

const NEST_WARNING_COMMANDS = { publish: 'PUBLISH', etransmit: 'ETRANSMIT' } as const;

/** The warning as a history line of a dialog ("PUBLISH: Warning: …"), shown in the UI language also after a switch. */
export function nestExportWarningLine(dialog: keyof typeof NEST_WARNING_COMMANDS): string {
  return historyLine('{cmd}: {guidance}', { cmd: NEST_WARNING_COMMANDS[dialog], guidance: historyPart(NEST_EXPORT_WARNING) });
}

/** Shown after Save as DXF/DWG: the drawing file always keeps the whole drawing. */
export function nestSavedWholeNotice(lang: AppLanguage): string {
  return trUi(
    'Saved the whole drawing, with the originals and their packed copies. For the laser, export the sheets only.',
    lang,
  );
}

/** Shown when NEST has placed the copies next to the originals (or replaced them; the frames are still there). */
export function nestAppliedNotice(lang: AppLanguage, doubled = true): string {
  return doubled
    ? trUi('Nesting done. The originals are still in the drawing. For the laser, export the sheets only.', lang)
    : trUi('Nesting done. For the laser, export the sheets only, without the sheet frames and labels.', lang);
}

export function nestExportSheetsLabel(lang: AppLanguage): string {
  return trUi('Export sheets only (DXF)', lang);
}

export function nestSheetsExportedLog(fileName: string, info: NestExportInfo, lang: AppLanguage): string {
  const head = trFmt(
    'Sheets only: “{file}” holds the packed parts ({count}) without the originals and sheet frames.',
    { file: fileName, count: info.packedParts },
    lang,
  );
  const sheets = nestSheetsSummary(info.sheetParts, info.left, lang, 'file');
  return sheets ? `${head} ${sheets}` : head;
}

/** After Apply: the sheets and their parts, and what is not on them (empty for a nest without tagged sheets). */
export function nestAppliedSummary(info: NestExportInfo, lang: AppLanguage): string {
  return nestSheetsSummary(info.sheetParts, info.left, lang, 'sheets');
}

/** CLI and AI agents (English, never a question): the file is written as before, with this warning. */
export const NEST_EXPORT_AGENT_WARNING =
  'Warning: the drawing holds both the original parts and their packed nesting copies, so a laser cuts every part twice. Delete the originals first, or export from the Desk2D app and choose Sheets only.';

/** A remembered or given answer for one drawing of a batch export. */
export interface NestBatchAnswer<T> {
  source: T;
  info: NestExportInfo;
  choice: Exclude<NestExportChoice, 'cancel'>;
}

/**
 * Batch export of several open drawings (DXF, DWG, SVG or PDF): every drawing that a laser would cut twice gets the
 * same question as Export DXF, one drawing at a time. "Sheets only" puts the cutting file of that drawing in its place
 * (named `<name>_sheets`); the drawings themselves are not changed. Returns null when the user cancels, and nothing
 * is written then. Drawings without a nest are passed through unchanged and never asked about.
 */
export async function resolveNestBatchSources<T extends { doc: CadDocument }>(
  sources: readonly T[],
  choose: (source: T, info: NestExportInfo) => Promise<NestExportChoice>,
): Promise<{ sources: T[]; answers: NestBatchAnswer<T>[] } | null> {
  const out: T[] = [];
  const answers: NestBatchAnswer<T>[] = [];
  for (const source of sources) {
    const info = inspectNestExport(source.doc);
    if (!info.ask) {
      out.push(source);
      continue;
    }
    const choice = await choose(source, info);
    if (choice === 'cancel') return null;
    answers.push({ source, info, choice });
    out.push(choice === 'sheets' ? { ...source, doc: nestSheetsOnlyDoc(source.doc) } : source);
  }
  return { sources: out, answers };
}

/**
 * Split Parts on the whole drawing after NEST: split the parts on the sheets, as many as were ordered, and leave out
 * the originals they were packed from and the sheet frames and labels, so every ordered part is cut once (User Test
 * R1 B5). Other drawing content stays in. Without a nest the scope is the whole drawing as before (undefined). A
 * selection is the user's own choice and is never changed.
 */
export function nestSplitPartsScope(doc: Pick<CadDocument, 'entities'>): string[] | undefined {
  if (!doc.entities.some((e) => e.nestCopy)) return undefined;
  const packedFrom = new Set<string>();
  for (const e of doc.entities) if (e.nestCopy?.role === 'part') for (const id of e.nestCopy.sourceIds ?? []) packedFrom.add(id);
  return doc.entities
    .filter((e) => (e.nestCopy ? e.nestCopy.role === 'part' : !packedFrom.has(e.id)))
    .map((e) => e.id);
}

/** Shown in Split Parts when the whole drawing holds a nest. */
export function nestSplitPartsNotice(lang: AppLanguage): string {
  return trUi(
    'After 2D Nesting: the parts on the sheets are split, as many as you ordered. The originals, sheet frames and labels are left out, so every part is cut once.',
    lang,
  );
}
