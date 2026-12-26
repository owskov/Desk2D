// What a row in the Nesting Studio parts list shows as the part's name.
// The size and the holes stand on the line below, so a generated name drops its
// "(90.0×90.0, 1 hole)" ending, and a part from another file shows its own name
// with the file name on a line of its own. The full label stays in the tooltip.

export interface NestPartRowLabel {
  name: string;
  /** File the part comes from, shown on its own line (only when the name is not the file name). */
  file?: string;
}

const GENERATED_LABEL = /^(Part|Disc|Ellipse|Spline|Contour|Block) #\d+ \(/;
const SIZE_ENDING = /\s*\([^()]*×[^()]*\)$/;

export function nestPartRowLabel(opts: {
  /** The label as shown today (custom name, or the localized generated label). */
  shown: string;
  /** The part's raw label from the engine. */
  raw: string;
  /** True when the user renamed the part. */
  custom: boolean;
  /** File name of a part from another file or tab; undefined for the drawing's own parts. */
  sourceName?: string;
  /** The word for "Part" in the UI language, for a file part that only has a number ("#3"). */
  partWord?: string;
}): NestPartRowLabel {
  const { shown, raw, custom, sourceName, partWord = 'Part' } = opts;
  if (custom) return { name: shown };
  if (sourceName && shown.startsWith(sourceName)) {
    const rest = shown.slice(sourceName.length).replace(/^\s*·\s*/, '').trim();
    if (!rest) return { name: sourceName };
    return { name: rest.startsWith('#') ? `${partWord} ${rest}` : rest, file: sourceName };
  }
  if (GENERATED_LABEL.test(raw)) {
    const name = shown.replace(SIZE_ENDING, '').trim();
    if (name) return { name };
  }
  return { name: shown };
}
