import { resolveCommandName } from './commands';

/**
 * Command words CAD users often type.
 *
 * - `LATER_ALIASES`: words that became built-in aliases after users could already point their own shortcuts at a
 *   LISP command with the same name (shortcut NR → "SU" with `c:SU` loaded). Such a shortcut keeps running the LISP
 *   command; only a word that was built in before it stays the built-in (HUL → CIRCLE).
 * - `UNAVAILABLE_COMMAND_HINTS`: words for things Desk2D does not have. The Command Line says so and names the
 *   closest thing that does the same. It never offers a command that does something else.
 *
 * The lines are English like the rest of the history and are translated when shown (historyRestText.ts).
 * No typed word is stored or counted: the usage counts keep `cli_unknown_cmd` only.
 */
export const LATER_ALIASES: ReadonlySet<string> = new Set([
  'BH', 'SU', 'IN', 'QLEADER', 'MLD', 'CHPROP', 'PROPS', 'PAINTER', 'DIMCENTER', 'DCE', 'JOG', 'DST', 'DIMSTY',
  'AP', 'IAT', 'REGENALL', 'REA', 'REDRAW', 'REDRAWALL', 'DDPTYPE', 'PTYPE', 'DWGUNITS', 'SNAP', 'SN', 'SNAPMODE', 'ISODRAFT', 'ISOMETRIC',
  'RENAME', 'REN',
]);

/** True when a shortcut target names a built-in command that is not one of `LATER_ALIASES`. */
export function isEarlierBuiltinWord(word: string): boolean {
  const key = word.trim().toUpperCase();
  return !LATER_ALIASES.has(key) && resolveCommandName(key) !== null;
}

export const UNAVAILABLE_TEXT = {
  notAvailable: '{name} is not available in Desk2D.',
  textEdit: 'To change a text, select it and edit it in Properties (PROPERTIES or Ctrl+1).',
  hatchEdit: 'To change a hatch, select it and change its pattern, scale or angle in Properties (PROPERTIES or Ctrl+1).',
  color: 'New objects take the color of their layer. Change a layer color in LAYER, or the color of selected objects in PROPERTIES.',
  linetype: 'Set the linetype of a layer in LAYER, or of selected objects in PROPERTIES. The linetype scale (LTSCALE) is in UNITS.',
  draftingSettings: 'Grid and snap spacing are in UNITS. Choose object snap modes with the arrow next to OSNAP in the status bar. Switch snaps with F3 (object snap), F8 (ortho), F9 (grid snap) and F10 (polar).',
  dim: 'Choose the dimension type: DIMLINEAR (DLI), DIMALIGNED (DAL), DIMRADIUS (DRA), DIMDIAMETER (DDI) or DIMANGULAR (DAN).',
  pasteBlock: 'Paste with PASTE (Ctrl+V), then make the pasted objects a block with BLOCK.',
  copyBase: 'COPYCLIP (Ctrl+C) copies without a base point. To copy from a base point within the drawing, use COPY.',
  filter: 'QSELECT selects objects by type, layer or color.',
  scaleText: 'To change the height of a text, select it and change Height in Properties (PROPERTIES or Ctrl+1).',
  limits: 'The drawing has no limits: the grid covers the whole view.',
  textToFront: 'Select the texts and dimensions (for example with QSELECT), then bring them to the front with DRAWORDER.',
  massProp: 'AREA shows the area and perimeter of a closed object or region.',
  dimEdit: 'To change the text of a dimension, select it and type the text in Override in Properties. Oblique extension lines are not available.',
  dimOblique: 'Oblique extension lines are not available. DIMALIGNED measures along a sloped edge, with extension lines at right angles.',
  dimTextEdit: 'To move the value of a dimension, select the dimension, click the grip on the value, then click where it should go. Put value back in place, in Properties, puts it back.',
  tileMode: 'Click the Model tab or a layout tab, or type MSPACE (viewport) or PSPACE (layout).',
  dwgProps: 'With nothing selected, Properties (PROPERTIES or Ctrl+1) shows the drawing overview and its custom properties.',
  noReplacement: 'There is no command that does the same.',
  isocircleWord: 'Draw it with ELLIPSE: pick the center and give the half-axes r × 1.2247 and r × 0.7071 for a circle of radius r.',
  isocircle: 'ELLIPSE: Isocircle (I) is not available. Pick the center and give the half-axes: r × 1.2247 and r × 0.7071 for a circle of radius r.',
} as const;

type HintKey = Exclude<keyof typeof UNAVAILABLE_TEXT, 'notAvailable' | 'isocircle'>;

const HINT_BY_WORD: Readonly<Record<string, HintKey>> = {
  ED: 'textEdit', DDEDIT: 'textEdit', TEXTEDIT: 'textEdit', TEDIT: 'textEdit',
  HE: 'hatchEdit', HATCHEDIT: 'hatchEdit',
  COLOR: 'color', COL: 'color', COLOUR: 'color',
  LT: 'linetype', LTYPE: 'linetype', LINETYPE: 'linetype',
  DS: 'draftingSettings', DSETTINGS: 'draftingSettings', SE: 'draftingSettings', DDRMODES: 'draftingSettings',
  DIM: 'dim',
  PASTEBLOCK: 'pasteBlock', COPYBASE: 'copyBase',
  FI: 'filter', FILTER: 'filter',
  SCALETEXT: 'scaleText', JUSTIFYTEXT: 'noReplacement',
  LIMITS: 'limits', TEXTTOFRONT: 'textToFront', MASSPROP: 'massProp',
  DED: 'dimEdit', DIMEDIT: 'dimEdit', DIMOBLIQUE: 'dimOblique', DIMTEDIT: 'dimTextEdit',
  TI: 'tileMode', TILEMODE: 'tileMode',
  DWGPROPS: 'dwgProps',
  ISOCIRCLE: 'isocircleWord',
};

/** The command word: the first word of what was typed, so "DIMOBLIQUE 30" is DIMOBLIQUE. */
function commandWord(word: string): string {
  return word.trim().split(/\s+/)[0].toUpperCase();
}

/** The command word without the `'`, `_`, `.` and `-` prefixes. */
function commandKey(word: string): string {
  return commandWord(word).replace(/^'+/, '').replace(/^[_.-]+/, '');
}

/**
 * True when the first word is the user's own: a shortcut or a loaded LISP command. Such a word never gets an
 * "is not available" hint, even with more text after it ("DIMOBLIQUE 30" with the shortcut DIMOBLIQUE).
 */
export function isOwnCommandWord(
  word: string,
  userAliases: Readonly<Record<string, string>> | undefined,
  hasLispCommand: (name: string) => boolean,
): boolean {
  const first = commandWord(word);
  const key = commandKey(word);
  if (!key) return false;
  return !!(userAliases?.[first] || userAliases?.[key]) || hasLispCommand(key.replace(/^C:/, ''));
}

/** The closest thing for a word Desk2D does not have, or null. Prefixes like `_` and `.` are ignored. */
export function unavailableCommandHint(word: string): string | null {
  const hint = HINT_BY_WORD[commandKey(word)];
  return hint ? UNAVAILABLE_TEXT[hint] : null;
}

/** The two Command Line lines for an unavailable word, or null when the word is simply unknown. */
export function unavailableCommandLines(word: string): [string, string] | null {
  const hint = unavailableCommandHint(word);
  if (!hint) return null;
  const name = commandKey(word);
  return [UNAVAILABLE_TEXT.notAvailable.replace('{name}', name), hint];
}

export const UNAVAILABLE_COMMAND_WORDS: readonly string[] = Object.keys(HINT_BY_WORD);

export const LAYER_WITH_ARGUMENT_HINT =
  'LAYER opens the Layer Manager without a name. Type -LAYER, then Set or Make, to switch or create a layer.';

/** When the user types LAYER / LA / -LAYER with a layer name after it, point to the command that works on the command line. */
export function layerWithArgumentHint(rawCmd: string): string | null {
  return /^['._-]*la(?:yer)?\s+\S/i.test(rawCmd.trim()) ? LAYER_WITH_ARGUMENT_HINT : null;
}
