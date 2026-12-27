import { formatUi, trFmt, type AppLanguage } from './i18n';

/**
 * Every ROOMTAG prompt and message, as fixed English sentences with {placeholders}. The command builds its lines
 * from them (`ROOMTAG: ` + sentences), and the command line / outcome strip shows each sentence in the UI language
 * (locale key `roomtag::<sentence>`). Room names, layer names and measurements are copied unchanged.
 */
export const ROOMTAG_TEXT = {
  // results (the order matters: a sentence is matched before any shorter one it starts with)
  tagged: 'Tagged "{name}" — {area}, perimeter {perimeter}.',
  taggedOutlines: 'Tagged "{name}" — {areas}.',
  opening: 'Door opening {widths} closed along the wall face: the area ends at the wall face and the perimeter runs across the opening.',
  openings: 'Door openings {widths} closed along the wall face: the area ends at the wall face and the perimeter runs across the openings.',
  closedToNeighbor: 'Closed {widths} door opening — only this room is measured.',
  closedToNeighbors: 'Closed {widths} door openings — only this room is measured.',
  includedNeighbor: 'Included the next room across the {widths} opening.',
  includedNeighbors: 'Included the connected rooms across the {widths} openings.',
  widePassage: 'Whole area measured across the {widths} opening (wider than {limit}).',
  widePassages: 'Whole area measured across the {widths} openings (wider than {limit}).',
  multiOpenings: 'Whole area measured across {widths} openings — draw a line to split the rooms.',
  next: 'Type the next room name or click another room.',
  layerOff: 'Note: layer {layer} is off — turn it on (Layers) to see the result.',
  layerFrozen: 'Note: layer {layer} is frozen — turn it on (Layers) to see the result.',
  already: 'This room is already tagged — click another room (Undo or erase its tag to re-tag it).',
  noRoom: 'No closed room found here.',
  noRoomHint: 'Click inside an area closed by walls/lines (check for gaps).',
  openEnds: 'The walls stop at the marked points without closing the room: close the gap with a wall or line, or click inside a closed room.',
  gapWide: 'The opening marked on the drawing ({width}) is wider than {limit}: choose Opening width (W) to close wider openings, or close it with a wall or line.',
  gapsWide: 'The openings marked on the drawing ({widths}) are wider than {limit}: choose Opening width (W) to close wider openings, or close them with a wall or line.',
  gapOff: 'The opening marked on the drawing ({width}) is not closed because Opening width is 0: choose Opening width (W), or close it with a wall or line.',
  gapOdd: 'The gap marked on the drawing ({width}) is not between two wall ends: close it with a wall or line.',
  inOpening: 'This point is inside a wall opening, not in a room — click inside the room.',
  inWall: 'This point is inside a wall or a column (too narrow or too small for a room) — click inside the room.',
  nameSet: 'Room name set to "{name}". Click inside the room.',
  widthSet: 'Openings up to {width} are now closed along the wall face.',
  widthOff: 'Openings are no longer closed: a room must be closed by walls/lines.',
  widthBad: 'Type a width such as {example} (0 = close no openings).',
  done1: 'Done (1 room tag).',
  doneN: 'Done ({count} room tags).',
  outline1: '1 room outline selected — type the room name and press Enter.',
  outlineN: '{count} room outlines selected — type the room name and press Enter.',
  notOutline: 'The selection is not a closed room outline — click inside the room instead (any area closed by walls/lines).',
  nothing: 'Nothing tagged.',
  notClosedOutline: 'The selected outline is not a closed room.',
  skipped1: '1 outline skipped (more than one area enclosed). Click inside the room, hide detail layers, or select the boundary and choose Use outline area.',
  skippedN: '{count} outlines skipped (more than one area enclosed). Click inside the room, hide detail layers, or select the boundary and choose Use outline area.',
  alreadyOutline1: '1 room was already tagged (Undo or erase the tag to re-tag).',
  alreadyOutlineN: '{count} rooms were already tagged (Undo or erase the tag to re-tag).',
  usedOutline: 'Used the selected outline area, including everything inside.',
  grossOutline: 'Outline not on the inner wall faces: its own (gross) area was used — click inside the room for the detected area.',
  // prompts
  pick: 'Click inside a room (openings up to {width} are closed) · type a new name or N · Enter/Esc = done:',
  pickNoOpenings: 'Click inside a room (openings are not closed) · type a new name or N · Enter/Esc = done:',
  taggedCount: '{count} tagged',
  askName: 'Type the room name <{name}>:',
  askNameOutline: 'Type the room name for the entire outline <{name}>:',
  askWidth: 'Widest opening to close (0 = none) <{width}>:',
} as const;

export type RoomTagTextKey = keyof typeof ROOMTAG_TEXT;

/** One English sentence with its values filled in (what the command writes). */
export function roomTagSentence(key: RoomTagTextKey, vars: Record<string, string | number> = {}): string {
  return formatUi(ROOMTAG_TEXT[key], vars);
}

/** A command-line line: `ROOMTAG: ` and the sentences. */
export function roomTagLine(...sentences: string[]): string {
  return `ROOMTAG: ${sentences.filter(Boolean).join(' ')}`;
}

const SENTENCES = Object.entries(ROOMTAG_TEXT)
  .filter(([key]) => key !== 'taggedCount')
  .map(([, template]) => {
    const names: string[] = [];
    const source = template
      .split(/(\{\w+\})/)
      .map((part) => {
        const ph = /^\{(\w+)\}$/.exec(part);
        if (ph) {
          names.push(ph[1]);
          return ph[1] === 'count' ? '(\\d+)' : '(.*?)';
        }
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('');
    return { template, names, re: new RegExp(`^${source}(?= |$)`, 's') };
  });

function translateSentences(text: string, lang: AppLanguage): string | null {
  const out: string[] = [];
  let rest = text;
  while (rest.length > 0) {
    let matched = false;
    for (const s of SENTENCES) {
      const m = s.re.exec(rest);
      if (!m) continue;
      const vars: Record<string, string> = {};
      s.names.forEach((name, i) => {
        vars[name] = m[i + 1];
      });
      out.push(trFmt(s.template, vars, lang, 'roomtag'));
      rest = rest.slice(m[0].length).replace(/^ /, '');
      matched = true;
      break;
    }
    if (!matched) return null;
  }
  return out.join(' ');
}

/** A ROOMTAG prompt or message in the UI language, or null when it is not one of them (shown as is). */
export function roomTagText(text: string, lang: AppLanguage): string | null {
  if (lang === 'en' || !text.startsWith('ROOMTAG')) return null;
  const pick = /^ROOMTAG (".*")(?: \((\d+) tagged\))?: (.*)$/s.exec(text);
  if (pick) {
    const body = translateSentences(pick[3], lang);
    if (body === null) return null;
    const count = pick[2] ? ` (${trFmt(ROOMTAG_TEXT.taggedCount, { count: pick[2] }, lang, 'roomtag')})` : '';
    return `ROOMTAG ${pick[1]}${count}: ${body}`;
  }
  if (!text.startsWith('ROOMTAG: ')) return null;
  const body = translateSentences(text.slice('ROOMTAG: '.length), lang);
  return body === null ? null : `ROOMTAG: ${body}`;
}

/** An outcome-strip summary (ROOMTAG sentences without the command prefix) in the UI language. */
export function roomTagSummary(summary: string, lang: AppLanguage): string {
  if (lang === 'en') return summary;
  return translateSentences(summary, lang) ?? summary;
}
