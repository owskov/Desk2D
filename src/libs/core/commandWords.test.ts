import { beforeAll, describe, expect, it } from 'vitest';
import { buildCommandAliasMap, COMMAND_CATALOG, resolveCommandName } from './commands';
import { isCommandVisibleInUi } from './featureRegistry';
import {
  isEarlierBuiltinWord,
  isOwnCommandWord,
  LATER_ALIASES,
  UNAVAILABLE_COMMAND_WORDS,
  UNAVAILABLE_TEXT,
  unavailableCommandHint,
  unavailableCommandLines,
} from './commandWords';
import { commandChoiceLabel, commandHistoryLine } from './commandDisplay';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, loadAppLanguage, type AppLanguage } from './i18n';
import { createBlankDocument } from './index';
import { applyDraftingToggle, handleCommandInput, startCommand } from '../../engine/commandRunner';
import { runCadScript } from '../scripting/scriptRunner';

const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
});

// The words CAD users type that now start the Desk2D command doing the same thing.
const NEW_ALIASES: Record<string, string> = {
  BH: 'HATCH', SU: 'SUBTRACT', IN: 'INTERSECT', QLEADER: 'LEADER', MLD: 'LEADER', CHPROP: 'PROPERTIES', PROPS: 'PROPERTIES',
  PAINTER: 'MATCHPROP', DIMCENTER: 'CENTERMARK', DCE: 'CENTERMARK', JOG: 'DIMJOGGED', DST: 'DIMSTYLE', DIMSTY: 'DIMSTYLE',
  AP: 'APPLOAD', IAT: 'IMAGEATTACH', REGENALL: 'REGEN', REA: 'REGEN', REDRAW: 'REGEN', REDRAWALL: 'REGEN',
  DWGUNITS: 'UNITS', DDPTYPE: 'UNITS', PTYPE: 'UNITS', SNAP: 'SNAP', SN: 'SNAP', SNAPMODE: 'SNAP', ISODRAFT: 'ISOPLANE', ISOMETRIC: 'ISOPLANE',
  RENAME: 'RENAME', REN: 'RENAME', LT: 'LINETYPE', LTYPE: 'LINETYPE', LINETYPE: 'LINETYPE',
};

describe('command words CAD users type', () => {
  it('opens the current drawing units with DWGUNITS, preserving custom commands', () => {
    const doc = createBlankDocument();
    expect(startCommand(resolveCommandName('dwgunits')!, doc, new Set())).toMatchObject({
      openDialog: 'units', dialogTab: 'drawingUnits',
    });
    expect(resolveCommandName('DWGUNITS', { DWGUNITS: 'LINE' })).toBe('LINE');
    expect(isEarlierBuiltinWord('DWGUNITS')).toBe(false);
  });

  it('starts the matching command for every new alias, also with the _ and . prefixes', () => {
    for (const [word, cmd] of Object.entries(NEW_ALIASES)) {
      expect(resolveCommandName(word), word).toBe(cmd);
      expect(resolveCommandName(`_${word.toLowerCase()}`), word).toBe(cmd);
      expect(resolveCommandName(`._${word}`), word).toBe(cmd);
    }
    expect(new Set(Object.keys(NEW_ALIASES))).toEqual(LATER_ALIASES);
  });

  it('never changes a word that already worked', () => {
    // The catalog without the new words: every one of them was unknown, and every other word keeps its meaning.
    const before = COMMAND_CATALOG.filter((c) => !LATER_ALIASES.has(c.name)).map((c) => ({
      name: c.name,
      aliases: c.aliases.filter((a) => !LATER_ALIASES.has(a.toUpperCase())),
    }));
    const oldMap = buildCommandAliasMap(before, (name) => isCommandVisibleInUi(name, false));
    for (const word of LATER_ALIASES) expect(oldMap.has(word), word).toBe(false);
    for (const [word, cmd] of oldMap) expect(resolveCommandName(word), word).toBe(cmd);
  });

  it("keeps the user's own shortcuts and LISP commands ahead of the new words", () => {
    expect(resolveCommandName('BH', { BH: 'LINE' })).toBe('LINE');
    expect(resolveCommandName('IN', { IN: 'INSERT' })).toBe('INSERT');
    // A shortcut saved as NR → SU while c:SU was loaded keeps running the LISP command (App: LISP before built-in).
    expect(isEarlierBuiltinWord('SU')).toBe(false);
    expect(isEarlierBuiltinWord('su')).toBe(false);
    // A word that was built in before stays built in (HUL → CIRCLE never turns into c:CIRCLE).
    expect(isEarlierBuiltinWord('CIRCLE')).toBe(true);
    expect(isEarlierBuiltinWord('C')).toBe(true);
    expect(isEarlierBuiltinWord('NUMMERER')).toBe(false);
  });

  it('says clearly that a missing command is not available and names the closest thing', () => {
    expect(unavailableCommandLines('dimedit')).toEqual([
      'DIMEDIT is not available in Desk2D.',
      UNAVAILABLE_TEXT.dimEdit,
    ]);
    expect(unavailableCommandHint('_DDEDIT')).toBe(UNAVAILABLE_TEXT.textEdit);
    expect(unavailableCommandHint('.TILEMODE')).toBe(UNAVAILABLE_TEXT.tileMode);
    expect(unavailableCommandLines('XYZZY')).toBeNull();
    for (const word of ['ED', 'DDEDIT', 'CHPROP', 'COLOR', 'LT', 'BH', 'SU', 'IN', 'DS', 'DIMEDIT', 'DIMOBLIQUE'])
      expect(resolveCommandName(word) !== null || unavailableCommandHint(word) !== null, word).toBe(true);
    // An unavailable word is never also a command, and never one of the new aliases.
    for (const word of UNAVAILABLE_COMMAND_WORDS) {
      expect(resolveCommandName(word), word).toBeNull();
      expect(LATER_ALIASES.has(word), word).toBe(false);
    }
  });

  it('finds the word when the user types more after it, and answers the isocircle as a word of its own', () => {
    expect(unavailableCommandLines('dimoblique 30')).toEqual(['DIMOBLIQUE is not available in Desk2D.', UNAVAILABLE_TEXT.dimOblique]);
    expect(unavailableCommandHint('  _ddedit  ')).toBe(UNAVAILABLE_TEXT.textEdit);
    expect(unavailableCommandLines('isocircle')).toEqual(['ISOCIRCLE is not available in Desk2D.', UNAVAILABLE_TEXT.isocircleWord]);
    expect(UNAVAILABLE_TEXT.isocircleWord).toContain('ELLIPSE');
  });

  it("never answers the user's own word with a hint, also with more text after it (user test round 2)", () => {
    const noLisp = () => false;
    expect(isOwnCommandWord('dimoblique 30', { DIMOBLIQUE: 'DIMALIGNED' }, noLisp)).toBe(true);
    expect(isOwnCommandWord('_dimoblique 30', { DIMOBLIQUE: 'DIMALIGNED' }, noLisp)).toBe(true);
    expect(isOwnCommandWord('dimedit 5', undefined, (k) => k === 'DIMEDIT')).toBe(true);
    expect(isOwnCommandWord('dimoblique 30', { COLOR: 'LINE' }, noLisp)).toBe(false);
    expect(isOwnCommandWord('', { '': 'LINE' }, noLisp)).toBe(false);
    // The message names the word without the _ . ' - prefixes.
    expect(unavailableCommandLines("_ddedit x")?.[0]).toBe('DDEDIT is not available in Desk2D.');
    expect(unavailableCommandLines("'_.colour")?.[0]).toBe('COLOUR is not available in Desk2D.');
  });

  it('shows the UNION, SUBTRACT and INTERSECT buttons in every language (user test round 2)', () => {
    const doc = createBlankDocument();
    for (const cmd of ['UNION', 'SUBTRACT', 'INTERSECT']) {
      const start = startCommand(cmd, doc, new Set());
      const labels = (start.nextState?.options ?? []).map((o) => o.label);
      expect(labels, cmd).toEqual(['Done · Replace originals', 'Keep originals: Off']);
      const kept = handleCommandInput(start.nextState!, 'KEEP', doc, null, 1);
      const all = [...(start.nextState?.options ?? []), ...(kept.nextState?.options ?? [])];
      expect(all.map((o) => o.label), cmd).toContain('Keep originals: On');
      for (const lang of OTHER_LANGS) {
        for (const opt of all) expect(commandChoiceLabel(opt, cmd, lang), `${lang} ${cmd} ${opt.label}`).not.toBe(opt.label);
      }
    }
  });

  it('names the isometric planes in the language of the message (user test round 3)', () => {
    const doc = createBlankDocument();
    let cur = doc;
    for (let i = 0; i < 3; i++) {
      const res = startCommand('ISOPLANE', cur, new Set());
      const line = res.logs![0];
      cur = res.docPatch!(cur);
      for (const lang of OTHER_LANGS) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, lang).not.toBe(line);
        expect(shown, `${lang}: ${shown}`).not.toMatch(/Top → Right → Left/);
        // Dutch keeps the English plane code in brackets next to its own word: "bovenvlak (TOP)".
        expect(shown.replace(/\((?:TOP|RIGHT|LEFT)\)/, ''), `${lang}: ${shown}`).not.toMatch(/\b(?:TOP|RIGHT|LEFT)\b/);
      }
    }
    expect(cur.settings.isometricSnap).toBe(true);
    expect(cur.settings.isoplane).toBe('left');
  });

  it('leaves the commands that changed in udvikling alone (gns-kommandoord-02)', () => {
    const words = new Set([...LATER_ALIASES, ...UNAVAILABLE_COMMAND_WORDS]);
    for (const [word, cmd] of Object.entries({
      REVERSE: 'REVERSE', REV: 'REVERSE', FIND: 'FIND', REPLACE: 'FIND', FINDBLOCKS: 'FINDBLOCKS', OVERKILL: 'OVERKILL',
      OV: 'OVERKILL', NEST: 'NEST', NESTING: 'NEST', NESTREMNANT: 'NESTREMNANT', NESTREM: 'NESTREMNANT', REMNANT: 'NESTREMNANT',
      POLYGON: 'POLYGON', RECTANG: 'RECTANG', PLINE: 'PLINE', RENAMEANONBLOCKS: 'RENAMEANONBLOCKS', RENANON: 'RENAMEANONBLOCKS',
    })) {
      expect(resolveCommandName(word), word).toBe(cmd);
      expect(words.has(word), word).toBe(false);
      expect(unavailableCommandHint(word), word).toBeNull();
    }
    // Every alias of the catalog points at one command only.
    const owners = new Map<string, string>();
    for (const c of COMMAND_CATALOG) for (const a of [c.name, ...c.aliases]) {
      const k = a.toUpperCase();
      if (owners.has(k)) expect(owners.get(k), `${k} used by ${owners.get(k)} and ${c.name}`).toBe(c.name);
      owners.set(k, c.name);
    }
  });

  it('RENAME and REN start Rename in Core, no longer an "is not available" hint (blok-navn-store-bogstaver-01)', () => {
    for (const word of ['RENAME', 'REN', '_rename', '-RENAME']) {
      expect(resolveCommandName(word), word).toBe('RENAME');
      expect(unavailableCommandHint(word), word).toBeNull();
    }
    expect(isCommandVisibleInUi('RENAME', false)).toBe(true);
    expect(Object.keys(UNAVAILABLE_TEXT)).not.toContain('rename');
    expect(resolveCommandName('RENAMEANONBLOCKS')).toBe('RENAMEANONBLOCKS');
  });

  it('describes what the app really does (user test round 1)', () => {
    // The value has its own grip (maal-tekst-udenfor-01), and Properties puts it back.
    expect(UNAVAILABLE_TEXT.dimTextEdit).toMatch(/click the grip on the value, then click where it should go/);
    expect(UNAVAILABLE_TEXT.dimTextEdit).toMatch(/Put value back in place/);
    // Properties with nothing selected shows the drawing overview and custom properties.
    expect(UNAVAILABLE_TEXT.dwgProps).toMatch(/PROPERTIES/);
    expect(UNAVAILABLE_TEXT.dwgProps).not.toMatch(/cannot/);
    // PASTEORIG is a Desk2D command now (indsaet-med-punkt-01), so it has no hint.
    expect(Object.keys(UNAVAILABLE_TEXT)).not.toContain('pasteOrig');
    // Object snap modes are chosen in the status bar.
    expect(UNAVAILABLE_TEXT.draftingSettings).toMatch(/arrow next to OSNAP in the status bar/);
  });

  it('names only Desk2D commands in the hints', () => {
    const named = new Set<string>();
    for (const line of Object.values(UNAVAILABLE_TEXT)) for (const m of line.matchAll(/\b[A-Z]{2,}\b/g)) named.add(m[0]);
    for (const word of ['PROPERTIES', 'LAYER', 'UNITS', 'DIMLINEAR', 'DLI', 'DIMALIGNED', 'DAL', 'DIMRADIUS', 'DRA',
      'DIMDIAMETER', 'DDI', 'DIMANGULAR', 'DAN', 'PASTE', 'BLOCK', 'COPYCLIP', 'COPY', 'QSELECT', 'DRAWORDER', 'AREA',
      'MSPACE', 'PSPACE', 'ELLIPSE', 'OSNAP']) {
      expect(named.has(word), word).toBe(true);
      expect(resolveCommandName(word), word).not.toBeNull();
    }
  });

  it('shows every new line in all 13 languages, without names of other CAD programs', () => {
    const lines = [
      'DIMEDIT is not available in Desk2D.',
      ...Object.entries(UNAVAILABLE_TEXT).filter(([k]) => k !== 'notAvailable').map(([, v]) => v),
      'TRACE mode active: click Exit Trace in the blue bar, then run PURGE on the base drawing.',
    ];
    for (const lang of OTHER_LANGS) {
      for (const line of lines) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).not.toBe(line);
        if (line.startsWith('DIMEDIT')) expect(shown).toContain('DIMEDIT');
      }
    }
    const brands = /autocad|autodesk|bricscad|draftsight|zwcad|librecad|qcad|progecad|gstarcad|solidworks/i;
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const dict = UI_TRANSLATIONS[lang] ?? {};
      for (const line of lines) {
        for (const key of [line, `app.history::${line}`, '{name} is not available in Desk2D.']) {
          const v = dict[key];
          if (typeof v === 'string') expect(brands.test(v), `${lang}: ${v}`).toBe(false);
        }
      }
    }
  });
});

describe('the engine', () => {
  it('answers the ELLIPSE isocircle option with the half-axes and keeps waiting for the center', () => {
    const doc = createBlankDocument();
    const start = startCommand('ELLIPSE', doc, new Set());
    for (const typed of ['I', 'i', 'ISOCIRCLE']) {
      const res = handleCommandInput(start.nextState!, typed, doc, null, 1);
      expect(res.nextState).toBe(start.nextState);
      expect(res.logs).toEqual([UNAVAILABLE_TEXT.isocircle]);
    }
  });

  it('switches the F9 grid snap with SNAP, SN and SNAP ON/OFF', () => {
    const doc = createBlankDocument();
    const was = Boolean(doc.settings.snapEnabled);
    const toggled = applyDraftingToggle('SNAP', undefined, doc);
    expect(toggled.docPatch!(doc).settings.snapEnabled).toBe(!was);
    expect(toggled.logs).toEqual([`SNAP: ${!was ? 'ON' : 'OFF'}.`]);
    expect(applyDraftingToggle('SNAP', 'ON', doc).docPatch!(doc).settings.snapEnabled).toBe(true);
    expect(applyDraftingToggle('SNAP', 'OFF', doc).docPatch!(doc).settings.snapEnabled).toBe(false);
    expect(resolveCommandName('SNAP ON')).toBe('SNAP');
    expect(startCommand('SNAP', doc, new Set()).docPatch!(doc).settings.snapEnabled).toBe(!was);
    expect(commandHistoryLine('SNAP: ON.', 'da')).toBe('SNAP: TIL.');
  });

  it('tells what to do when AUTOCONSTRAINT has nothing to work on and when LAYDEL picks layer 0', () => {
    const empty = createBlankDocument();
    const auto = startCommand('AUTOCONSTRAINT', empty, new Set());
    expect(auto.logs).toEqual(['AUTOCONSTRAINT: Nothing to constrain: draw lines, arcs or circles first.']);
    const doc = { ...empty, entities: [{ id: 'l1', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }] } as typeof empty;
    const del = startCommand('LAYDEL', doc, new Set(['l1']));
    expect(del.logs).toEqual(['LAYDEL: Layer "0" cannot be deleted. Select an object on the layer you want to delete.']);
    for (const lang of OTHER_LANGS) {
      expect(commandHistoryLine(del.logs![0], lang), lang).not.toBe(del.logs![0]);
      expect(UI_TRANSLATIONS[lang]?.['param::Nothing to constrain: draw lines, arcs or circles first.'], lang).toBeTruthy();
    }
  });

  it('names the closest thing in a script that uses an unavailable word, and runs a new alias', () => {
    const doc = createBlankDocument();
    const res = runCadScript('DIMEDIT\n', doc);
    expect(res.error).toBe(`Line 1: Unknown command "DIMEDIT". ${UNAVAILABLE_TEXT.dimEdit}`);
    const ok = runCadScript('_REDRAW\n', doc);
    expect(ok.error).toBeUndefined();
  });
});
