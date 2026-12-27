import { describe, expect, it } from 'vitest';
import en from '../../locales/ui/en.json';
import de from '../../locales/ui/de.json';
import fr from '../../locales/ui/fr.json';
import nl from '../../locales/ui/nl.json';
import es from '../../locales/ui/es.json';
import pt from '../../locales/ui/pt.json';
import it_ from '../../locales/ui/it.json';

// Language review of the German, French, Dutch, Spanish, Brazilian Portuguese and Italian UI texts.
// These checks catch the kinds of errors that the review found many of: a mixed form of address,
// key names written two ways, names of other CAD programs, and messages that quote a button or tab
// under a different name than the button itself has.
type Dict = Record<string, string>;
const EN = en as Dict;
const LOCALES: Record<string, Dict> = { de, fr, nl, es, pt, it: it_ } as Record<string, Dict>;
// Film texts are maintained separately (video:: keys).
const KEYS = Object.keys(EN).filter((k) => !k.startsWith('video::'));

// A word boundary that also treats accented letters as letters.
const word = (alternatives: string, flags = 'u') => new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`, flags);

function hits(lang: string, re: RegExp, allow: (key: string) => boolean = () => false) {
  const dict = LOCALES[lang];
  return KEYS.filter((k) => !allow(k) && re.test(dict[k] ?? '')).map((k) => `${k} => ${dict[k]}`);
}

describe('form of address', () => {
  // German uses Sie, French vous, Spanish usted, Brazilian Portuguese você; Dutch and Italian use the informal form.
  const MINORITY: Record<string, RegExp> = {
    de: word('du|dich|dir|dein|deine|deinen|deinem|deiner|deines|Du|Dich|Dir|Dein|Deine'),
    fr: word('tu|toi|ton|tes|Tu|Toi|Ton|Tes'),
    nl: word('u|uw|U|Uw'),
    // "pulsa" is also the usted form (usted pulsa), so only unambiguous tú forms are listed.
    es: word('tú|tu|tus|Tú|Tu|Tus|puedes|tienes|quieres|Puedes|Haz clic|haz clic'),
    pt: word('tu|teu|tua|teus|tuas|Tu|Teu|Tua'),
    // "faccia" is also the noun (wall face), so the Lei imperative is not listed.
    it: word('Specificare|Selezionare|Fare clic|Immettere|Indicare|Digitare|Suo|Sua|Suoi|Sue'),
  };
  // Dutch: anonymous block names (*U…), the steel U profile, and the U (Undo) key are not the pronoun.
  const ALLOW: Record<string, (k: string) => boolean> = {
    nl: (k) => /\*U|U-profiel|Druk op U\b/.test((nl as Dict)[k]),
  };
  for (const [lang, re] of Object.entries(MINORITY)) {
    it(`${lang} keeps one form of address`, () => {
      expect(hits(lang, re, ALLOW[lang])).toEqual([]);
    });
  }
});

describe('key names', () => {
  it('names the Enter, Esc and Ctrl keys the same way as the rest of each language', () => {
    expect(hits('de', /Strg\+|Eingabetaste|\(Eingabe\)/)).toEqual([]);
    expect(hits('fr', word('Échap'))).toEqual([]);
    const enterKey = (lang: string, re: RegExp) =>
      KEYS.filter((k) => /\bEnter\b/.test(EN[k]) && re.test(LOCALES[lang][k] ?? '')).map((k) => `${k} => ${LOCALES[lang][k]}`);
    expect(enterKey('es', word('Intro'))).toEqual([]);
    expect(enterKey('it', word('Invio'))).toEqual([]);
    expect(enterKey('fr', word('Entrée'))).toEqual([]);
  });
});

describe('vocabulary', () => {
  it('names no other CAD program', () => {
    const OTHER_CAD = /AutoCAD|BricsCAD|DraftSight|ZWCAD|LibreCAD|QCAD|SolidWorks|Rhino|SketchUp|Fusion 360/;
    for (const lang of Object.keys(LOCALES)) expect(hits(lang, OTHER_CAD), lang).toEqual([]);
  });

  it('uses Brazilian rather than European Portuguese words', () => {
    expect(hits('pt', word('ficheiro|ficheiros|Ficheiro|Ficheiros|ecrã|utilizador|utilizadores|registar|premir|Prima|deteção|detetado|detetada'))).toEqual([]);
  });

  it('translates Explode as dissolve or explode, never as origin', () => {
    const explode = KEYS.filter((k) => /\b[Ee]xplod/.test(EN[k]));
    expect(explode.length).toBeGreaterThan(5);
    expect(explode.filter((k) => /Ursprung|zerleg/.test((de as Dict)[k])).map((k) => (de as Dict)[k])).toEqual([]);
  });
});

describe('quoted buttons and tabs', () => {
  // A message that quotes a UI label ("Click “Exit Trace”") must use that label's own translation,
  // so the user finds the button under the name the message gives.
  const QUOTE = /["“«‘]([^"”»’]{3,40})["”»’]/g;
  const byText = new Map<string, string[]>();
  for (const k of KEYS) {
    const v = EN[k];
    if (v.length < 3 || v.length > 40 || /[{}]/.test(v)) continue;
    byText.set(v, [...(byText.get(v) ?? []), k]);
  }
  for (const [lang, dict] of Object.entries(LOCALES)) {
    it(`${lang} quotes labels under their own names`, () => {
      const wrong: string[] = [];
      for (const k of KEYS) {
        for (const m of EN[k].matchAll(QUOTE)) {
          const labelKeys = (byText.get(m[1]) ?? []).filter((lk) => lk !== k);
          if (!labelKeys.length) continue;
          const names = new Set(labelKeys.map((lk) => dict[lk]));
          // Only labels that have one translation in this language can be checked.
          if (names.size !== 1) continue;
          const [name] = [...names];
          if (!name || name === m[1]) continue;
          if (!dict[k].includes(name)) wrong.push(`${k} => ${dict[k]} (label: ${name})`);
        }
      }
      expect(wrong).toEqual([]);
    });
  }
});

describe('labels that must fit', () => {
  // Measured at 1280×720: a Properties label over about 20 characters pushes its
  // field past the panel edge and adds a sideways scroll bar.
  const PROPERTY_LABEL_MAX = 20;
  for (const [lang, dict] of Object.entries(LOCALES)) {
    it(`${lang} keeps Properties labels short enough to fit`, () => {
      const long = KEYS.filter((k) => k.startsWith('prop::') && dict[k].length > PROPERTY_LABEL_MAX)
        .map((k) => `${k} => ${dict[k]} (${dict[k].length})`);
      expect(long).toEqual([]);
    });
  }
});
