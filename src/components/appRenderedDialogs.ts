import type { ActiveDialog } from './Dialogs';

/**
 * The dialogs App.tsx draws itself, each with its own backdrop and its own first focus. The shared dialog host in
 * Dialogs.tsx draws nothing for them. Before Rename, Save As and Batch Export were on this list, the host drew a
 * second, empty dialog behind them and took the focus from the name field one frame after opening, so typing a name
 * and pressing Enter did nothing (proeve-work-not-lost-01). appRenderedDialogs.test.ts fails when App draws a dialog
 * that is missing here.
 */
export const APP_RENDERED_DIALOGS = [
  'v4Studio',
  'camStudio',
  'v5Studio',
  'nesting',
  'splitParts',
  'laserClean',
  'aiToLaser',
  'engrave',
  'saveAs',
  'batchExport',
  'renameDrawing',
] as const satisfies readonly Exclude<ActiveDialog, null>[];

const appRendered: ReadonlySet<string> = new Set(APP_RENDERED_DIALOGS);

export const isAppRenderedDialog = (dialog: ActiveDialog): boolean => dialog !== null && appRendered.has(dialog);
