import { historyLineCount } from './historyMessage';
import type { ArrayEditDetached } from './v4ModifyOps';

/**
 * The history lines after ARRAYEDIT updated an array: the item count, then one line per kind of object that lost
 * its link because the copy it pointed at is gone (arrayedit-vinkelmaal-01). The same lines for the Array dialog
 * and the command line; they are shown in the UI language.
 */
export function arrayEditLogs(check: { itemCount: number; detached?: ArrayEditDetached }): string[] {
  const d = check.detached;
  return [
    historyLineCount(check.itemCount, 'ARRAYEDIT: Updated the array (1 item).', 'ARRAYEDIT: Updated the array ({count} items).'),
    ...(d?.dimensions
      ? [historyLineCount(d.dimensions,
        'ARRAYEDIT: 1 dimension pointed to a copy that no longer exists. It is no longer linked and shows ? instead of a value. Undo (Ctrl+Z) brings it back.',
        'ARRAYEDIT: {count} dimensions pointed to copies that no longer exist. They are no longer linked and show ? instead of a value. Undo (Ctrl+Z) brings them back.')]
      : []),
    ...(d?.hatches
      ? [historyLineCount(d.hatches,
        'ARRAYEDIT: 1 hatch used a copy that no longer exists as its boundary. It keeps its shape and no longer follows that copy.',
        'ARRAYEDIT: {count} hatches used copies that no longer exist as their boundary. They keep their shape and no longer follow those copies.')]
      : []),
    ...(d?.constraints
      ? [historyLineCount(d.constraints,
        'ARRAYEDIT: 1 constraint on a copy that no longer exists was removed.',
        'ARRAYEDIT: {count} constraints on copies that no longer exist were removed.')]
      : []),
  ];
}
