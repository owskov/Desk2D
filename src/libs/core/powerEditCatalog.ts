import { type AppLanguage, trUi, tUi } from './i18n';

/**
 * Single source of truth for the Power Edit & CAD Utilities preview group (`power_edit_tools`):
 * Ribbon groups, button labels, plain-language tooltips and the F1 "when to use" help.
 * `commandHints.test.ts` and `src/engine/powerEditCommands.test.ts` keep it aligned with the feature registry.
 */

export interface PowerEditTool {
  /** Canonical command name. */
  readonly cmd: string;
  /** Full-word Ribbon label (no cryptic abbreviations). */
  readonly label: string;
  /** Icon name understood by `CadIcon`. */
  readonly icon: string;
  /** One sentence: what it does AND when to use it. Shown as tooltip and in F1 Help. */
  readonly when: string;
}

export interface PowerEditRibbonGroup {
  readonly id: string;
  readonly title: string;
  /** Columns of at most 3 compact buttons so the group title always stays inside the Ribbon. */
  readonly columns: readonly (readonly PowerEditTool[])[];
}

export const POWER_EDIT_RIBBON_GROUPS: readonly PowerEditRibbonGroup[] = [
  {
    id: 'pe-select',
    title: 'Power Select',
    columns: [
      [
        { cmd: 'LASSO', label: 'Lasso', icon: 'SPLINE', when: 'Select with a free-form outline instead of a rectangle (Window = fully inside, Crossing = touched).' },
        { cmd: 'FENCE', label: 'Fence', icon: 'PLINE', when: 'Select everything a zig-zag line crosses — handy for picking many parallel lines.' },
        { cmd: 'SELECTSIMILAR', label: 'Similar', icon: 'MATCHPROP', when: 'Pick one object, get all objects of the same type and layer; refine by Size or Color.' },
      ],
      [
        { cmd: 'SELLAYER', label: 'By Layer', icon: 'LAYER', when: 'Click one object (or choose a layer) to select everything on that layer.' },
        { cmd: 'SELOPENCRV', label: 'Open Curves', icon: 'PLINE', when: 'Select all open lines, arcs and polylines — find contours that will not cut or hatch.' },
        { cmd: 'SELCLOSED', label: 'Closed Shapes', icon: 'RECTANG', when: 'Select all closed shapes (circles, closed polylines) — e.g. the parts to nest or laser-cut.' },
      ],
      [
        { cmd: 'SELDUPLICATES', label: 'Duplicates', icon: 'COPY', when: 'Select objects lying exactly on top of another (double lines/holes) so you can delete them before cutting.' },
        { cmd: 'SELZERO', label: 'Zero-Length', icon: 'POINT', when: 'Select invisible zero-length lines left by other programs so you can delete them.' },
      ],
    ],
  },
  {
    id: 'pe-modify',
    title: 'Power Modify',
    columns: [
      [
        { cmd: 'BREAKATPOINT', label: 'Break at Point', icon: 'BREAK', when: 'Split a line, arc or circle in two at one point without removing anything.' },
        { cmd: 'REVERSE', label: 'Reverse Direction', icon: 'MIRROR', when: 'Flip the direction of lines, arcs, polylines or splines — sets the cut direction for laser, plotter and CNC.' },
        { cmd: 'OOPS', label: 'Unerase (Oops)', icon: 'UNDO', when: 'Bring back the last erased objects even after other edits (Ctrl+Z would undo those edits too).' },
      ],
      [
        { cmd: 'MSTRETCH', label: 'Multi-Stretch', icon: 'STRETCH', when: 'Stretch several places at once: drag several crossing windows, then move all caught points the same distance.' },
        { cmd: 'ARRAYEDIT', label: 'Edit Array', icon: 'ARRAY', when: 'Change rows, columns, spacing or count of an array made with Array — in the same Array dialog.' },
        { cmd: 'SPLINEDIT', label: 'Edit Spline', icon: 'SPLINE', when: 'Switch a spline between Fit points (curve passes through) and Control points (curve is pulled towards), close/open or reverse it — the shape stays.' },
      ],
      [
        { cmd: 'FILLETRAD', label: 'Fillet Radius', icon: 'FILLET', when: 'Change the radius of a rounding made with FILLET between two lines.' },
        { cmd: 'RESTORECORNER', label: 'Restore Corner', icon: 'CHAMFER', when: 'Remove a fillet or chamfer again and get the sharp corner back.' },
      ],
    ],
  },
  {
    id: 'pe-draw',
    title: 'Power Draw',
    columns: [
      [
        { cmd: 'SLOT', label: 'Slot', icon: 'DONUT', when: 'Draw a slot (oblong hole with round ends), straight or along an arc.' },
        { cmd: 'SLOTEQUAL', label: 'Equal Slots', icon: 'DONUT', when: 'Give several slots the same width; their centers stay put.' },
        { cmd: 'MIDLINE', label: 'Mid-Line', icon: 'LINE', when: 'Draw a line from its midpoint — it grows equally to both sides (center lines, symmetric parts).' },
      ],
      [
        { cmd: 'SYMOFFSET', label: 'Two-Side Offset', icon: 'OFFSET', when: 'Offset a line to BOTH sides at once, optionally closed with straight or round ends (walls, slots, keyways).' },
        { cmd: 'ISOPROJECT', label: 'Iso Projection', icon: 'XLINE', when: 'Make a slanted 3D-look copy (isometric, dimetric, cabinet, cavalier, cylinder) you place with the mouse — e.g. for assembly instructions.' },
      ],
    ],
  },
  {
    id: 'pe-text-blocks',
    title: 'Text, Blocks & Links',
    columns: [
      [
        { cmd: 'TXTEXP', label: 'Text to Lines', icon: 'EXPLODE', when: 'Turn lettering into engraving strokes. The stroke font changes its look and keeps text with unsupported characters intact.' },
        { cmd: 'TCASE', label: 'Text Case', icon: 'TEXT', when: 'Change text to UPPERCASE, lowercase, Title Case, Sentence case or tOGGLE.' },
        { cmd: 'GOTOURL', label: 'Hyperlink', icon: 'OPEN', when: 'Attach a web link to an object, or open the link it already has.' },
      ],
      [
        { cmd: 'BURST', label: 'Burst Block', icon: 'EXPLODE', when: 'Split a block into loose objects and keep its attribute values as plain text.' },
        { cmd: 'NCOPY', label: 'Copy Nested', icon: 'COPY', when: 'Copy some or all objects out of a block or xref and place the copy with the mouse; the block stays.' },
      ],
    ],
  },
  {
    id: 'pe-cleanup',
    title: 'Cleanup & Scale',
    columns: [
      [
        { cmd: 'CALIBRATE', label: 'PowerScale', icon: 'SCALE', when: 'Scale selected objects so the distance between two clicked points becomes a known length (scanned sketch, imported PDF).' },
        { cmd: 'SIMPLIFYCURVES', label: 'Simplify Curves', icon: 'ARC', when: 'Smooth jagged lines with too many points (scans, PDF or supplier files) within a tolerance you choose; the preview shows the result first.' },
        { cmd: 'FLATTEN', label: 'Flatten Z', icon: 'MOVE', when: 'Remove all Z heights so the drawing is truly flat (3D exports from other programs).' },
      ],
      [
        { cmd: 'PURE2D', label: 'Keep 2D', icon: 'UNITS', when: 'Flatten Z like Flatten Z AND keep future SVG imports flat (setting “Enforce pure 2D”; run again and choose Off to stop).' },
      ],
    ],
  },
];

export const POWER_EDIT_TOOLS: readonly PowerEditTool[] = POWER_EDIT_RIBBON_GROUPS.flatMap((g) => g.columns.flat());

const BY_CMD = new Map(POWER_EDIT_TOOLS.map((t) => [t.cmd, t]));

export function getPowerEditTool(cmd: string): PowerEditTool | undefined {
  return BY_CMD.get(cmd.toUpperCase());
}

export function getLocalizedPowerEditGroupTitle(group: Pick<PowerEditRibbonGroup, 'title'>, lang: AppLanguage = 'en'): string {
  return trUi(group.title, lang, 'powerEditGroup');
}

export function getLocalizedPowerEditLabel(tool: Pick<PowerEditTool, 'label'>, lang: AppLanguage = 'en'): string {
  return trUi(tool.label, lang, 'powerEditLabel');
}

/**
 * Ribbon tooltip: full name and when to use it. With command-learning hints on (the default) it adds the
 * command to type plus the user's own alias(es) for it — never the cryptic built-in short aliases.
 */
export function formatPowerEditTooltip(
  tool: Pick<PowerEditTool, 'label' | 'cmd' | 'when'>,
  hintsEnabled = true,
  customAliases?: Readonly<Record<string, string>>,
  lang: AppLanguage = 'en',
): string {
  const label = trUi(tool.label, lang, 'powerEditLabel');
  const when = trUi(tool.when, lang, 'powerEditWhen');
  const base = `${label} — ${when}`;
  if (!hintsEnabled) return base;
  const aliases = Object.entries(customAliases ?? {}).map(([a, t]) => [a.trim().toUpperCase(), t.trim().toUpperCase()] as const);
  const mine = aliases.filter(([alias, target]) => target === tool.cmd && alias !== tool.cmd).map(([alias]) => alias);
  // A custom alias can re-map the command name itself (e.g. LASSO → LINE): then only show tokens that really start the tool.
  const nameShadowed = aliases.some(([alias, target]) => alias === tool.cmd && target !== tool.cmd);
  const tokens = [...(nameShadowed ? [] : [tool.cmd]), ...mine];
  const typeWord = tUi('cli.hint.prefix', lang);
  const orWord = tUi('cli.hint.or', lang);
  return tokens.length ? `${base} (${typeWord} ${tokens.join(` ${orWord} `)})` : base;
}
