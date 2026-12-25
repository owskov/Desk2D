import type { ActiveCommandState } from './commandRunner';

/** Multi-point drawing/selection commands where Ctrl+Z undoes the last placed vertex/step. */
export const STEP_UNDO_CMDS: ReadonlySet<string> = new Set([
  'LINE',
  'PLINE',
  'SPLINE',
  'MLINE',
  'LEADER',
  'REVCLOUD',
  'WIPEOUT',
  'AREA',
  'SKETCH',
  'SPLINECV',
  'LASSO',
  'FENCE',
  'MSTRETCH',
]);

/**
 * Commands that always open a question, confirmation, option menu, preview decision,
 * or value entry on the command line (never a step-0 free-drawing tool).
 */
const QUESTION_PROMPT_CMDS: ReadonlySet<string> = new Set([
  'CONSTRAINT_RESOLVE',
  'AUDIT',
  'GEOMDOCTOR',
  'DOFCHECK',
  'PURE2D',
  'UNITSWITCH',
  'TCOUNT',
  'STROKEFONT',
  'TCASE',
  'GOTOURL',
  'CANNOSCALE',
  'CETRANSPARENCY',
  'HPGAPTOL',
  'SLOTEQUAL',
  'KERFCOMP',
  'DIMAUTOSPACE',
  'SMARTDIM',
  'BOLTHOLES',
  'DIMINSPECT',
  'DIMBREAK',
  'CONSTRAIN_PICK',
  'DRAWORDER',
  'MLEADERALIGN',
  'VPLAYER',
  'ISOPROJECT',
  'RENAME',
  'FINDBLOCKS',
  'UNDO',
  'SELLAYER',
  'SELECTSIMILAR',
  'WORKSHEET',
  'SPLINEDIT',
  'CUTLIST',
  'DELCONSTRAINT',
  '-LAYER',
  'UCS',
  'PLACEENTS',
  'PLACETABLE',
  'ENGRAVEPLACE',
  'PASTEPLACE',
]);

/** Modes that explicitly represent an open confirmation, value, text, or choice question. */
const QUESTION_PROMPT_MODES: ReadonlySet<string> = new Set([
  'CONFIRM',
  'CONFIRM_DELETE',
  'CONFIRM_FIT',
  'LAYMRG_CONFIRM',
  'LAYMRG_TARGET',
  'VALUE',
  'PICK_OR_VALUE',
  'TEXT',
  'EDIT_CELL',
  'FIXOPEN',
  'MATERIAL',
  'NEXT_TAG',
  'NAME',
  'WIDTH',
  'TURNS',
  'TOL',
  'CONTROL',
  'AUTO',
  'REFINE',
  'ALIGNX',
  'TABLE',
  'BASE',
]);

/** Option keywords that signal an explicit confirmation/decision question on the command line. */
const QUESTION_OPTION_KEYWORDS: ReadonlySet<string> = new Set([
  'CANCEL',
  'APPLY',
  'YES',
  'REMOVE',
  'DELETE',
  'CONFIRM',
]);

export type ActiveCommandCtrlZAction = 'step_undo' | 'cancel_only' | 'cancel_and_undo';

/**
 * True when `cmd` is an open command-line question, confirmation, conflict remedy, value entry,
 * option prompt, or cancelable preview — so Ctrl+Z must ONLY close the prompt without undoing
 * the previous drawing step.
 */
export function isOpenCliQuestionPrompt(cmd: ActiveCommandState): boolean {
  if (QUESTION_PROMPT_CMDS.has(cmd.name)) return true;
  if (cmd.mode && QUESTION_PROMPT_MODES.has(cmd.mode)) return true;
  if (cmd.options.some((o) => QUESTION_OPTION_KEYWORDS.has(o.keyword.toUpperCase()))) return true;

  // Multi-step commands that enter a question/option/value phase once a target is picked:
  switch (cmd.name) {
    case 'LAYMRG':
      return cmd.step >= 1 || (cmd.layerMerge?.sources?.length ?? 0) > 0;
    case 'DOGBONE':
      return cmd.step >= 0;
    case '-ARRAY':
      return cmd.step >= 0 && cmd.mode !== 'SELECT';
    case 'PEDIT':
      return cmd.step >= 0;
    case 'XBIND':
    case 'FILLETRAD':
    case 'ARRAYEDIT':
      return cmd.step >= 1;
    case 'ARCTEXT':
      return (cmd.entityIds?.length ?? 0) > 0;
    case 'SKETCHDIM':
      return cmd.step >= 1 || cmd.mode === 'PLACE' || cmd.mode === 'VALUE';
    case 'ATTDEF':
      return cmd.mode === 'NEXT_TAG' || cmd.mode === 'PLACE';
    case 'PDFCLIP':
      return !cmd.options.some((o) => o.keyword === 'OFF');
    default:
      break;
  }

  // Direct dimensional constraints (DCDISTANCE, DCHORIZ, DCVERT, DCRADIUS, DCDIAMETER, DCANGLE)
  // at step >= 1 (waiting for value or 2nd object after 1st target is already chosen).
  if (cmd.name.startsWith('DC') && cmd.step >= 1) return true;

  return false;
}

/**
 * Decide what Ctrl+Z (without `skipActive`) should do while `cmd` is active:
 * - `'step_undo'`: undo the last placed point/vertex inside a multi-point drawing command;
 * - `'cancel_only'`: close/cancel the active command or open CLI prompt WITHOUT undoing the previous drawing step;
 * - `'cancel_and_undo'`: cancel an idle step-0 drawing/editing tool and immediately undo the previous drawing step.
 */
export function classifyActiveCommandCtrlZ(cmd: ActiveCommandState): ActiveCommandCtrlZAction {
  // Literal text-entry mode (e.g. LEADER TEXT) or sub-option prompt (e.g. SKETCH TOL) must cancel rather than submit "U".
  if (cmd.mode === 'TEXT' || cmd.mode === 'TOL' || cmd.mode === 'TURNS') return 'cancel_only';
  if (cmd.name === 'SCALE' && cmd.step === 1) return 'step_undo';
  const hasPlacedSteps =
    cmd.points.length > 0 ||
    (cmd.polyVerts?.length ?? 0) > 1 ||
    (cmd.clickPoints?.length ?? 0) > 0;
  if (hasPlacedSteps && STEP_UNDO_CMDS.has(cmd.name)) return 'step_undo';
  if (hasPlacedSteps) return 'cancel_only';
  if (isOpenCliQuestionPrompt(cmd)) return 'cancel_only';
  return 'cancel_and_undo';
}
