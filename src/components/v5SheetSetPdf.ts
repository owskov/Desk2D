import type { CadDocument } from '@core/index';
import { paperLayoutsForPublishing } from '@core/paperSheet';
import type { SheetSetProject } from '@export/sheetSetOps';

export interface SheetSetBlockSession {
  savedDoc: CadDocument;
  dirty: boolean;
}

/** Resolve the drawing for both the combined PDF and the embedded .f2dst snapshots. Keep the live draft and the block editor untouched. */
export function resolveSheetSetOutput(
  project: SheetSetProject,
  canvas: CadDocument,
  session: SheetSetBlockSession | null,
  fileName: string,
): SheetSetProject | 'dirty' | 'unverified' {
  if (!session) return project;

  // Only object identity establishes a live sheet. A detached snapshot with the
  // same name and id could be an earlier editor document, not the current model.
  const live = project.sheets.filter(s => s.doc === canvas);
  if (project.sheets.some(s => s.doc !== canvas && s.doc.id === canvas.id && s.fileName === fileName)) {
    return 'unverified';
  }
  if (!live.length) return project;
  if (session.dirty !== false) return 'dirty';

  // BEDIT retains the model's layouts but replaces its entities. savedDoc is
  // the in-memory drawing at entry, including edits made before opening BEDIT.
  const { savedDoc } = session;
  if (!savedDoc || savedDoc === canvas || !canvas.id || savedDoc.id !== canvas.id ||
      savedDoc.layouts !== canvas.layouts) return 'unverified';
  const layouts = paperLayoutsForPublishing(savedDoc);
  for (const sheet of live) {
    const matches = layouts.filter(layout => layout.id === sheet.layoutId);
    if (!sheet.layoutId || matches.length !== 1 ||
        sheet.layoutName !== (savedDoc.layouts.length ? matches[0].name : 'Model')) return 'unverified';
  }

  return {
    ...project,
    sheets: project.sheets.map(sheet => sheet.doc === canvas ? { ...sheet, doc: savedDoc } : sheet),
  };
}
