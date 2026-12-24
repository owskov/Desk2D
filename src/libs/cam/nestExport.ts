// After 2D Nesting the packed copies lie next to their originals. A cutting file of the whole drawing then holds every
// part twice, and a laser cuts every part twice. These helpers let an export see that and write the sheets only.

import type { CadDocument, CadEntity } from '@core/index';
import { trFmt, trUi, type AppLanguage } from '@core/i18n';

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
}

export const NO_NEST_EXPORT: NestExportInfo = { packedParts: 0, originals: 0, doubled: false, sheetMarks: 0, ask: false, key: '' };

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
  for (const e of doc.entities) {
    const tag = e.nestCopy;
    if (tag?.role === 'sheet') sheetMarks++;
    if (tag?.role !== 'part') continue;
    places.add(`${tag.run}:${tag.place ?? e.id}`);
    runs.add(tag.run);
    const live = (tag.sourceIds ?? []).filter((id) => ids.has(id));
    if (live.length === 0) continue;
    originals.add(live.join(','));
  }
  const doubled = originals.size > 0;
  return {
    packedParts: places.size,
    originals: originals.size,
    doubled,
    sheetMarks,
    ask: doubled || sheetMarks > 0,
    key: [...runs].sort().join('|'),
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
export function nestExportWarning(lang: AppLanguage): string {
  return trUi(
    'Warning: the file holds both the original parts and their packed copies, so a laser cuts every part twice. For the sheets only, click Export on the ribbon and choose Sheets only.',
    lang,
  );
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

/** An export that used the answer "Whole drawing" given earlier for this nest: never silent. */
export function nestRememberedWholeNotice(lang: AppLanguage): string {
  return trUi('Exported the whole drawing, as you chose earlier for this nest. For the laser, export the sheets only.', lang);
}

export function nestExportSheetsLabel(lang: AppLanguage): string {
  return trUi('Export sheets only (DXF)', lang);
}

export function nestSheetsExportedLog(fileName: string, info: NestExportInfo, lang: AppLanguage): string {
  return trFmt(
    'Sheets only: “{file}” holds the packed parts ({count}) without the originals and sheet frames.',
    { file: fileName, count: info.packedParts },
    lang,
  );
}

/** CLI and AI agents (English, never a question): the file is written as before, with this warning. */
export const NEST_EXPORT_AGENT_WARNING =
  'Warning: the drawing holds both the original parts and their packed nesting copies, so a laser cuts every part twice. Delete the originals first, or export from the Desk2D app and choose Sheets only.';
