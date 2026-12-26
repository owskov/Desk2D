/**
 * Saves run asynchronously (serializing, the native Save dialog, streaming to disk), and the user can keep
 * working on the drawing meanwhile. These rules decide what a finished save may change on its tab.
 */

/** What a save remembers about its tab when it starts. */
export interface TabSaveSnapshot {
  /** Bumped by every edit, including a rename (view-only changes such as zoom do not count). */
  editRevision: number;
  sourceFileName?: string;
}

/**
 * The tab's unsaved mark and file name after a save of `snapshot` wrote `savedFileName`: the mark is cleared
 * only if the tab was not edited meanwhile, and a rename made meanwhile keeps its new name.
 */
export function tabStateAfterSave(
  tab: { dirty: boolean; editRevision: number; sourceFileName?: string },
  snapshot: TabSaveSnapshot,
  savedFileName: string,
): { dirty: boolean; sourceFileName: string | undefined } {
  return {
    dirty: tab.editRevision === snapshot.editRevision ? false : tab.dirty,
    sourceFileName: tab.sourceFileName !== snapshot.sourceFileName ? tab.sourceFileName : savedFileName,
  };
}

/** Edit revision of each tab with unsaved changes (including block-editor drafts), by tab id. */
export function autosaveRevisionsOf(
  tabs: ReadonlyArray<{ tabId: string; dirty: boolean; editRevision: number; beditSession?: { dirty?: boolean } | null }>,
): Map<string, number> {
  const revs = new Map<string, number>();
  for (const t of tabs) if (t.dirty || t.beditSession?.dirty) revs.set(t.tabId, t.editRevision);
  return revs;
}

/**
 * Records that a stored recovery copy holds these tab revisions, so autosave does not write the same drawings
 * again. A newer revision already recorded (from a later copy) is never lowered.
 */
export function recordAutosavedRevisions(saved: Map<string, number>, revisions: Iterable<[string, number]>): void {
  for (const [id, rev] of revisions) if (rev > (saved.get(id) ?? 0)) saved.set(id, rev);
}

interface DrawingTab extends TabSaveSnapshot {
  tabId: string;
  dirty: boolean;
  beditSession?: { dirty?: boolean } | null;
  /** Fingerprint of the file bytes the tab holds (`fileFingerprint`), used to recognise the same file opened again. */
  openedContentHash?: string;
  /** Set until the drawing is first saved: a new drawing that is no file yet (see `startDrawingTab.ts`). */
  newDrawing?: boolean;
  /** Template source name while the drawing has not been saved under its own name yet. */
  fromTemplate?: string;
}

export interface DrawingSave {
  snapshot: DrawingTab;
  fileName: string;
  confirmed: boolean;
  lossless: boolean;
  /**
   * Fingerprint of the bytes this save wrote, when they are known to be the tab's own file from now on. Left out
   * (or null), a settled save forgets the old fingerprint: the same name then counts as "cannot tell", never as
   * the same file. That keeps a same-name file elsewhere from switching to this tab (and its saves).
   */
  contentHash?: string | null;
}

/** Returning the same object means the write did not settle this revision. */
export function applyDrawingSave<T extends DrawingTab>(tab: T, save: DrawingSave): T {
  const { snapshot, confirmed, lossless, fileName } = save;
  if (!confirmed || !lossless || tab.tabId !== snapshot.tabId ||
      tab.editRevision !== snapshot.editRevision || tab.sourceFileName !== snapshot.sourceFileName ||
      tab.beditSession?.dirty || snapshot.beditSession?.dirty) return tab;
  return {
    ...tab,
    ...tabStateAfterSave(tab, snapshot, fileName),
    openedContentHash: save.contentHash ?? undefined,
    newDrawing: undefined,
    fromTemplate: undefined,
  };
}

/** A close-all request must not consume a new tab opened during the write. */
export function canCloseSavedTabs(current: readonly DrawingTab[], expected: readonly DrawingTab[], exact = false): boolean {
  if (!expected.length || (exact && current.length !== expected.length)) return false;
  const byId = new Map(current.map(t => [t.tabId, t]));
  return expected.every(snapshot => {
    const t = byId.get(snapshot.tabId);
    return t && t.editRevision === snapshot.editRevision && !t.dirty && !t.beditSession?.dirty;
  });
}
