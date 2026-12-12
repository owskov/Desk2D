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
