/**
 * Which drawing a dialog or a close question acts on (gns-gem-gendan-01).
 *
 * The active tab can change while a dialog is open: a drawing dropped on the window, opened from Explorer or still
 * loading when the dialog opened gets its own tab and becomes active behind the dialog. A dialog that reads "the
 * current drawing" when the user clicks its button would then write, rename or change that other drawing. Tabs are
 * therefore always found by id, never by position, and a dialog that belongs to one drawing keeps that drawing
 * active: the other drawing stays open in its own tab.
 */

/**
 * Dialogs that act on no single drawing, keep their own drawing by id, or are meant to follow the active drawing.
 * The active tab may change while they are open.
 */
const OWN_TARGET_OR_FOLLOWS_ACTIVE = new Set<string>([
  'saveAs', // keeps saveAsTabId
  'engrave', // keeps engraveTabId
  'batchExport', // lists all tabs and checks the selection before it writes
  'compare', // keeps both tab ids
  'splitParts', // opens its parts in new tabs itself
  'parameters', // side panels (not modal) that always show the active drawing
  'constraints',
  'scripting', // scripts may open new drawings (NEW, OPEN) and go on drawing in them
  'help', // F1 Help runs commands, also NEW
  'defaultApps',
  'update',
  'aliases',
  'calc',
]);

export interface DialogOwner {
  readonly dialog: string;
  readonly tabId: string;
}

/**
 * What to do with an open dialog after a render: `bind` remembers the tab a newly opened dialog belongs to,
 * `return` makes that tab active again because another drawing became active behind the dialog, `keep` changes
 * nothing.
 */
export function dialogTabCheck(owner: DialogOwner | null, dialog: string | null, activeTabId: string): 'bind' | 'return' | 'keep' {
  if (!dialog) return 'keep';
  if (!owner || owner.dialog !== dialog) return 'bind';
  if (owner.tabId === activeTabId || OWN_TARGET_OR_FOLLOWS_ACTIVE.has(dialog)) return 'keep';
  return 'return';
}

interface TabLike {
  readonly tabId: string;
  readonly dirty?: boolean;
  readonly beditSession?: { readonly dirty?: boolean } | null;
}

/**
 * "Discard & Close" for Close All / Close Others may only discard what the question listed. False when a tab with
 * unsaved changes that was not listed would now be discarded, or when the tab to keep is gone.
 */
export function discardMatchesQuestion(listed: ReadonlyArray<{ readonly tabId: string }>, tabs: ReadonlyArray<TabLike>, keepTabId?: string): boolean {
  if (keepTabId !== undefined && !tabs.some((t) => t.tabId === keepTabId)) return false;
  const shown = new Set(listed.map((t) => t.tabId));
  return tabs.every((t) => t.tabId === keepTabId || !(t.dirty || t.beditSession?.dirty) || shown.has(t.tabId));
}
