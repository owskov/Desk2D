/**
 * The drawing Desk2D starts with (the sample or an empty Drawing1) is a placeholder until the user works in it.
 * Opening a file replaces that placeholder when it is the only tab and still untouched — however the file is
 * opened. Anything the user changed, or a drawing that came from a file, is never replaced.
 */
export interface StartTabLike {
  tabId: string;
  dirty: boolean;
  editRevision: number;
  beditSession?: unknown;
  sourceFileName?: string;
  openedSourceFile?: unknown;
  undoStack: readonly unknown[];
}

/** True while the only open tab is the start drawing and nothing in it has been changed. */
export function isUntouchedStartTab(tabs: readonly StartTabLike[], initialTabId: string): boolean {
  const first = tabs[0];
  return tabs.length === 1 && first.tabId === initialTabId && !first.dirty && !first.editRevision &&
    !first.beditSession && !first.sourceFileName && !first.openedSourceFile && !first.undoStack.length;
}

/** The tab list after opening a file into `tab`: the untouched start drawing gives way, otherwise `tab` is added. */
export function placeOpenedTab<T extends StartTabLike>(prev: readonly T[], tab: T, initialTabId: string): T[] {
  return isUntouchedStartTab(prev, initialTabId) ? [tab] : [...prev, tab];
}
