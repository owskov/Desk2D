import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity } from '@core/index';
import { scriptErrorText } from '@core/scriptConsoleText';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from '@core/i18n';
import { runCadScript } from './scriptRunner';
import { runAutoLisp } from './lisp';

// array-fra-script-01 point 3: a dash command Desk2D only has as a dialog dropped the dialog in a script, so the
// answers on the next lines ran as commands ("-PURGE A * N" purged and then started ARC, "-VIEW S V1" became
// STRETCH). Now the run stops at that command and says why; -LAYER, -TEXT and -ARRAY keep their typed prompts.

const doc = (): CadDocument => ({
  ...createBlankDocument('Dash'),
  entities: [{ id: 'c', type: 'circle', layer: '0', center: { x: 0, y: 0 }, radius: 10 }] as CadEntity[],
});
const STOP = 'opens a dialog, which a script cannot fill in. The script stopped here, so the next lines are not run as commands.';

describe('dash commands in a script', () => {
  it.each([
    ['-INSERT FOO 0,0 1 1 0', '-INSERT', 'Desk2D has no typed prompts for -INSERT yet.'],
    ['-BLOCK B1 0,0 L ', '-BLOCK', 'Desk2D has no typed prompts for -BLOCK yet.'],
    ['-MTEXT 0,0 10,10 Hi', '-MTEXT', 'Desk2D has no typed prompts for -MTEXT yet.'],
    ['-VIEW S V1', '-VIEW', 'Desk2D has no typed prompts for -VIEW yet.'],
    ['-PLOT Y', '-PLOT', 'A script can write a file with SAVE, DXFOUT, DWGOUT or SVGOUT. Print or make the PDF in the Plot dialog afterwards.'],
  ])('%s stops at the command and says why', (line, word, hint) => {
    const res = runCadScript(`${line}\nCIRCLE 50,0 3\n`, doc());
    expect(res.error).toBe(`Line 1: ${word} ${STOP} ${hint}`);
    expect(res.doc.entities).toHaveLength(1);
  });

  it('-PURGE A * N stops before it purges anything, so A never starts ARC', () => {
    const before = doc();
    const res = runCadScript('-PURGE A * N\nCIRCLE 50,0 3\n', before);
    expect(res.error).toBe('Line 1: -PURGE takes no options in Desk2D, so "A * N" after it would run as commands. The script stopped here, before -PURGE ran.');
    expect(res.doc.layers).toEqual(before.layers);
    // PURGE alone on its line still runs as before.
    expect(runCadScript('PURGE\nCIRCLE 50,0 3\n', doc()).error).toBeUndefined();
  });

  it('-OSNAP END stops instead of turning object snap off and running END', () => {
    const res = runCadScript('-OSNAP END\n', doc());
    expect(res.error).toBe('Line 1: -OSNAP takes no options in Desk2D, so "END" after it would run as commands. The script stopped here, before -OSNAP ran.');
    expect(runCadScript('OSNAP OFF\nCIRCLE 50,0 3\n', doc()).error).toBeUndefined();
  });

  it('S in HATCH (the settings dialog) stops and points to an internal point', () => {
    const res = runCadScript('-HATCH S L \nCIRCLE 50,0 3\n', doc());
    expect(res.error).toBe(`Line 1: HATCH S ${STOP} In HATCH, S opens the settings. In a script, give a point inside the closed area (x,y) instead.`);
  });

  it('-LAYER, -TEXT and -HATCH with an internal point keep working in the same run', () => {
    const res = runCadScript('-LAYER M HOLES C 1 HOLES \n-TEXT 0,20 2.5 0 Hello\n-HATCH 0,0 \nCIRCLE 50,0 3\n', doc());
    expect(res.error).toBeUndefined();
    expect(res.doc.currentLayer).toBe('HOLES');
    expect(res.doc.entities.map((e) => e.type).sort()).toEqual(['circle', 'circle', 'hatch', 'text']);
  });

  it('LISP: (command "-INSERT" …) and (command "-PURGE" "A" …) stop the same way', () => {
    const ins = runAutoLisp('(command "-INSERT" "FOO" "0,0" 1 1 0)', doc());
    expect(ins.error).toContain(`-INSERT ${STOP}`);
    const purge = runAutoLisp('(command "-PURGE" "A" "*" "N")', doc());
    expect(purge.error).toContain('-PURGE takes no options in Desk2D, so "A * N" after it would run as commands.');
  });
});

describe('the stop messages in every UI language', () => {
  it('are translated with the command word kept as written', async () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      await loadAppLanguage(lang);
      for (const text of [
        `Line 3: -INSERT ${STOP} Desk2D has no typed prompts for -INSERT yet.`,
        `Line 3: -PLOT ${STOP} A script can write a file with SAVE, DXFOUT, DWGOUT or SVGOUT. Print or make the PDF in the Plot dialog afterwards.`,
        `HATCH S ${STOP} In HATCH, S opens the settings. In a script, give a point inside the closed area (x,y) instead.`,
        `ARRAYEDIT ${STOP} For a new array, use -ARRAY: it asks for its values one by one.`,
        'Line 1: -PURGE takes no options in Desk2D, so "A * N" after it would run as commands. The script stopped here, before -PURGE ran.',
      ]) {
        const shown = scriptErrorText(text, lang);
        expect(shown, `${lang}: ${text}`).not.toBe(text);
        expect(shown).not.toMatch(/opens a dialog|takes no options|has no typed prompts|A script can write|For a new array|S opens the settings/);
        const word = /(-INSERT|-PLOT|HATCH S|ARRAYEDIT|-PURGE)/.exec(text)![1];
        expect(shown).toContain(word);
      }
    }
  });
});
