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
  /** A new drawing Desk2D made (Quick setup, + New, after closing the last tab), never opened from or saved to a file. */
  newDrawing?: boolean;
  /** Template source name (e.g. a `.f2dt`/`.dwt` file or a chosen template). A template tab is never silently replaced. */
  fromTemplate?: string;
}

/** True while the only open tab is the start drawing and nothing in it has been changed. */
export function isUntouchedStartTab(tabs: readonly StartTabLike[], initialTabId: string): boolean {
  const first = tabs[0];
  return tabs.length === 1 && first.tabId === initialTabId && !first.dirty && !first.editRevision &&
    !first.beditSession && (!first.sourceFileName || first.newDrawing === true) && !first.openedSourceFile && !first.undoStack.length &&
    !first.fromTemplate;
}

/**
 * True while the only open tab is a placeholder an opened file may take the place of: the untouched start drawing,
 * or a new drawing nobody has worked in or saved yet. Quick setup's »Empty drawing« and closing the last tab make
 * such a drawing, and it already carries the name its first save will get (Drawing1.f2d), so it is no file.
 * A drawing started from a template (.f2dt, .dwt, or a chosen template) is never a replaceable placeholder.
 */
export function isReplaceableOnlyTab(tabs: readonly StartTabLike[], initialTabId: string): boolean {
  const first = tabs[0];
  if (tabs.length === 1 && first.fromTemplate) return false;
  if (tabs.length === 1 && first.newDrawing) {
    return !first.dirty && !first.editRevision && !first.beditSession && !first.openedSourceFile && !first.undoStack.length;
  }
  return isUntouchedStartTab(tabs, initialTabId);
}

/** The tab list after opening a file into `tab`: the untouched placeholder gives way, otherwise `tab` is added. */
export function placeOpenedTab<T extends StartTabLike>(prev: readonly T[], tab: T, initialTabId: string): T[] {
  return isReplaceableOnlyTab(prev, initialTabId) ? [tab] : [...prev, tab];
}
