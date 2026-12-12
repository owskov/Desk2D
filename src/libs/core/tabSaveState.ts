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
