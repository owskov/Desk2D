/**
 * laser-lagnavne-01: every layer name the old word lists knew gets exactly the same answer from the shared
 * 13-language list. The old rules are frozen in `layerRoles.legacy.fixture.ts`; this test compares them name by name
 * on thousands of names built from every old word (alone, in capitals, with numbers, paper sizes, part names,
 * camelCase and pairs of words).
 */
import { describe, expect, it } from 'vitest';
import * as legacy from './layerRoles.legacy.fixture';
import * as now from './layerRoles';
import * as cutNow from '../core/cutLayerNames';
import { LAYER_NAME_WORDS, layerWordsOf, type LayerWordRole } from '../core/layerNameWords';

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

function oldWords(): string[] {
  const words = new Set<string>([
    ...legacy.CUT_WORDS, ...legacy.HOLE_WORDS,
    ...Object.values(legacy.NAME_WORDS).flat(), ...Object.values(legacy.WHOLE_NAME_WORDS).flat(),
    ...legacy.SUBSTRING_WORDS.map(([w]) => w),
    ...legacy.SCORE_WORDS, ...legacy.ENGRAVE_WORDS, ...legacy.IGNORE_WORDS, ...legacy.ENGRAVE_LAYER_EXTRA_WORDS,
    ...legacy.STRONG_TITLE_COMPOUNDS, ...legacy.BEND_NOTE_WORDS,
    'part', 'plate', 'plade', 'layer', 'lag', 'ebene', 'x', '0', 'a3', 'door', 'frame', 'arm', 'bracket',
  ]);
  return [...words];
}

function corpus(): string[] {
  const words = oldWords();
  const names = new Set<string>(['0', 'Defpoints', 'A3_RAMME', 'H_FRAME', 'U_FOLD', 'T_STAMP', 'CUT_BEND', 'HOLE_DIM', 'HOLE_ENGRAVE', 'LASER_ENGRAVE', 'ISO_TITLE_BLOCK', 'DIN_SCHRIFTFELD', 'AM_7_DIM_ISO', 'PLADE_BUKKELINJER2', 'TEKST-1', 'MyBendLines', 'konturLinien']);
  for (const w of words) {
    const W = w.toUpperCase();
    for (const n of [w, W, cap(w), `${W}_2`, `A3_${W}`, `PART_${W}`, `${W}_PLATE`, `${W}-1A`, `my${cap(w)}Layer`, `X${W}`, `${W}${W}`, `PLADE_${W}2`, ` ${W} `, `${W}.${W}`]) names.add(n);
  }
  const a = words.filter((_, i) => i % 5 === 0);
  const b = words.filter((_, i) => i % 7 === 3);
  for (const x of a) for (const y of b) names.add(`${x.toUpperCase()}_${y.toUpperCase()}`);
  return [...names];
}

const COLORS = [undefined, 'BYLAYER', '#ff0000', '#0000ff', '#00ff00', '#ff00ff', '#888888'];
const OPTIONS = [{}, { ignoreHiddenLayers: true, ignoreTextAndAnnotations: true }, { ignoreMarkLayers: true }];

function answers(m: typeof legacy | typeof now, cut: { tokenizeCadName: (n: string) => string[]; hasCutWord: (n?: string) => boolean; hasHoleWord: (n?: string) => boolean }, name: string): string {
  const parts: unknown[] = [
    cut.tokenizeCadName(name), cut.hasCutWord(name), cut.hasHoleWord(name),
    m.classifyCadName(name), m.classifyCadName(name, true), m.layerRoleByName(name),
    m.isMarkLayerName(name), m.isEngraveLayerName(name), m.isStrongTitleBlockName(name), m.isBendNoteText(`${name} 90`),
  ];
  for (const color of COLORS) for (const o of OPTIONS) for (const visible of [true, false]) for (const textOnly of [false, true]) {
    const role = m.classifyLayerAutoRole(name, visible, color, textOnly, o);
    // ailaser-ukendt-lag-01, the one intended change: a word for holes now wins over the layer colour (OTWORY in green
    // is cut, not engraved), wherever the name alone already said cut.
    const holeWins = m === legacy && holeNameWinsColour(name) && m.classifyLayerAutoRole(name, visible, undefined, textOnly, o) === 'cut';
    parts.push(holeWins ? 'cut' : role);
  }
  return JSON.stringify(parts);
}

const HOLE_ONLY = new Set(layerWordsOf('hole'));
/** A name whose only clue is a word for holes (no dimension, title block, thread … category). */
const holeNameWinsColour = (name: string): boolean =>
  legacy.classifyCadName(name) === null && legacy.tokenizeCadName(name).some((t) => HOLE_ONLY.has(t));

/** Words the old layer-name rules did not know (bend notes such as »bøj« were text words only). */
function newWords(): Set<string> {
  const known = new Set<string>([
    ...legacy.CUT_WORDS, ...legacy.HOLE_WORDS,
    ...Object.values(legacy.NAME_WORDS).flat(), ...Object.values(legacy.WHOLE_NAME_WORDS).flat(),
    ...legacy.SUBSTRING_WORDS.map(([w]) => w), ...legacy.ENGRAVE_WORDS,
  ]);
  const shared = (Object.keys(LAYER_NAME_WORDS) as LayerWordRole[]).flatMap((role) => layerWordsOf(role, ['words', 'whole', 'inside', 'weak']));
  return new Set(shared.filter((w) => !known.has(w)));
}

describe('the shared word list keeps every old answer', () => {
  it('gives the same answer for every name built from the old words', () => {
    const added = newWords();
    const all = corpus();
    // A name with a word the old rules did not know is meant to change (»BØJNING« is now a bend layer).
    const names = all.filter((name) => !legacy.tokenizeCadName(name).some((t) => added.has(t)));
    expect(names.length).toBeGreaterThan(5000);
    expect(all.length - names.length).toBeLessThan(200);
    const changed: string[] = [];
    for (const name of names) {
      const before = answers(legacy, legacy, name);
      const after = answers(now, cutNow, name);
      if (before !== after) changed.push(`${name}: ${before} → ${after}`);
    }
    expect(changed.slice(0, 20)).toEqual([]);
  });
});
