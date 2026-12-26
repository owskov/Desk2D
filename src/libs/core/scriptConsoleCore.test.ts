import { beforeAll, describe, expect, it } from 'vitest';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, trFmt, trUi, type AppLanguage } from './i18n';
import { SCRIPT_EXAMPLE_PHRASES, fileLineCount, jsErrorNoteText, scriptErrorText } from './scriptConsoleText';
import { createBlankDocument } from './types';
import { runAutoLisp, runCadScript } from '@scripting/index';

// core-find-scripts-01: Scripts & Macros becomes a standard tool, so a first-time user meets its errors in their
// own language. Found in the walk-through: a JavaScript error showed "Line 2: TypeError: …" in English in a
// Danish or German UI, the error said nothing about the drawing or what to do next, and the .scr example said
// "50 mm" also in a drawing in inches.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

describe('Scripts console errors for a first-time user', () => {
  beforeAll(async () => {
    await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
  });

  it('shows "Line N:" in the UI language also when the engine error itself stays as written', () => {
    const js = "Line 2: SyntaxError: Unexpected token ';'";
    expect(scriptErrorText(js, 'en')).toBe(js);
    expect(scriptErrorText(js, 'da')).toBe("Linje 2: SyntaxError: Unexpected token ';'");
    for (const lang of OTHER_LANGS) {
      const shown = scriptErrorText(js, lang);
      expect(shown, lang).toBe(trFmt('Line {line}: {error}', { line: '2', error: "SyntaxError: Unexpected token ';'" }, lang, 'tekstfejl'));
      expect(shown, lang).toContain("SyntaxError: Unexpected token ';'");
    }
  });

  it('says that nothing in the drawing changed and which line to fix', () => {
    expect(jsErrorNoteText("Line 2: SyntaxError: Unexpected token ';'", 'en')).toBe(
      'Nothing in the drawing was changed. Fix line 2 and click Run JavaScript again.',
    );
    expect(jsErrorNoteText('Macro failed.', 'en')).toBe('Nothing in the drawing was changed.');
    // The time-out message already says the drawing is unchanged; no second note (User Test r3).
    expect(jsErrorNoteText('Macro stopped after 10 s. Is there an endless loop (while/for without an end), or does it build up too much data? Your drawing is unchanged.', 'en')).toBe('');
    expect(jsErrorNoteText("Line 2: SyntaxError: Unexpected token ';'", 'da')).toBe(
      'Tegningen er ikke ændret. Ret linje 2, og klik på Kør JavaScript igen.',
    );
    for (const lang of OTHER_LANGS) {
      const note = jsErrorNoteText('Line 3: TypeError: radius must be a finite number', lang);
      expect(note, lang).not.toContain('Fix line');
      expect(note, lang).toContain('3');
      expect(note, lang).toContain(trUi('Run JavaScript', lang));
      expect(jsErrorNoteText('Macro failed.', lang), lang).toBe(trUi('Nothing in the drawing was changed.', lang, 'script'));
    }
  });

  // User test round 1 (B2): a first script "LINE 0,-150 50,-150" then "CIRCLE 25,-170 5" said only
  // 'Invalid input "CIRCLE" for LINE'. The cause is that LINE still waits for a point; say so and how to end it.
  it('says that a command is still waiting when the next line starts another command', () => {
    const res = runCadScript('LINE 0,-150 50,-150\nCIRCLE 25,-170 5\n', createBlankDocument('T', 'mm'));
    expect(res.error).toBe('Line 2: LINE is still waiting for input, so "CIRCLE" was read as part of it. Put an empty line before "CIRCLE" to end LINE.');
    expect(scriptErrorText(res.error!, 'da')).toBe('Linje 2: LINE venter stadig på input, så "CIRCLE" blev læst som en del af den. Sæt en tom linje før "CIRCLE" for at afslutte LINE.');
    const ok = runCadScript('LINE 0,-150 50,-150\n\nCIRCLE 25,-170 5\n', createBlankDocument('T', 'mm'));
    expect(ok.error).toBeFalsy();
    expect(ok.doc.entities.map((e) => e.type).sort()).toEqual(['circle', 'line']);
  });

  // User test round 1 (B3): the errors a beginner meets most stayed English in Danish and German.
  it('shows the common script and LISP errors in the UI language', () => {
    const doc = createBlankDocument('T', 'mm');
    const loop = runAutoLisp('(while T (setq a 1))', doc).error!;
    const unknownCmd = runAutoLisp('(command "CIRKEL" \'(0 0) 5)', doc).error!;
    const noFn = runAutoLisp('(cirkel 1)', doc).error!;
    const scr = runCadScript('CIRKLE 0,0 5\n', doc).error!;
    const scrNone = runCadScript('QQQQQQQQ\n', doc).error!;
    expect(scr).toMatch(/Unknown command "CIRKLE"\. Did you mean /);
    for (const error of [loop, unknownCmd, noFn, scr, scrNone]) {
      for (const lang of OTHER_LANGS) {
        const shown = scriptErrorText(error, lang);
        expect(shown, `${lang}: ${error}`).not.toBe(error);
        expect(shown, `${lang}: ${error}`).not.toMatch(/Execution step limit|unknown command|Unknown command|Did you mean|no function definition/);
      }
    }
    expect(scriptErrorText('Unknown command "CIRKLE". Did you mean CIRCLE or CIRCLE3P?', 'da')).toBe('Ukendt kommando "CIRKLE". Mente du CIRCLE eller CIRCLE3P?');
  });

  it('a LISP error also says that nothing in the drawing changed and which line to fix', () => {
    expect(jsErrorNoteText('Line 4: no function definition: CIRKEL', 'en', 'Run LISP')).toBe(
      'Nothing in the drawing was changed. Fix line 4 and click Run LISP again.',
    );
  });

  // User test round 1 (suggestion): a 2-line file was announced as "3 lines".
  it('counts the lines of a loaded file like the editor does', () => {
    expect(fileLineCount('LINE 0,0 120,0\r\nCIRCLE 60,40 15\r\n')).toBe(2);
    expect(fileLineCount('LINE 0,0 120,0\nCIRCLE 60,40 15')).toBe(2);
    expect(fileLineCount('a\n\nb\n')).toBe(3);
    expect(fileLineCount('')).toBe(0);
  });

  // User test round 2: BUG-1 "Invalid input … for CIRCLE" and BUG-2 the JS time-out stayed English;
  // BUG-3 "CIRCLE 0,0" ended as a success that drew nothing; BUG-4 "1 command ran before the error" on line 1.
  it('translates invalid input and the JavaScript time-out', () => {
    const timeOut = 'Macro stopped after 10 s. Is there an endless loop (while/for without an end), or does it build up too much data? Your drawing is unchanged.';
    for (const lang of OTHER_LANGS) {
      expect(scriptErrorText('Line 1: Invalid input "abc" for CIRCLE.', lang), lang).not.toMatch(/Invalid input|Line 1/);
      expect(scriptErrorText(timeOut, lang), lang).not.toMatch(/Macro stopped|endless loop/);
      expect(scriptErrorText(timeOut, lang), lang).toContain('10');
    }
  });

  it('a command still waiting at the end of the script is an error, not a success', () => {
    const doc = createBlankDocument('T', 'mm');
    const res = runCadScript('CIRCLE 0,0\n', doc);
    expect(res.error).toBe('Line 1: CIRCLE ended without drawing anything because it was still waiting for input. Add the missing value to this line.');
    expect(scriptErrorText(res.error!, 'da')).toBe('Linje 1: CIRCLE sluttede uden at tegne noget, fordi den stadig ventede på input. Tilføj den manglende værdi i denne linje.');
    expect(runCadScript('CIRCLE 0,0', doc).error).toBe(res.error);
    expect(runCadScript('CIRCLE 0,0 5\nLINE 0,0\n\nCIRCLE 9,9 2\n', doc).error).toBe('Line 2: LINE ended without drawing anything because it was still waiting for input. Add the missing value to this line.');
    expect(runCadScript('LINE 0,0 10,0\n', doc).error).toBeFalsy();
    expect(runCadScript('CIRCLE 0,0 5\n', doc).error).toBeFalsy();
  });

  it('counts only the commands that ran before the error, and drops the replaced input line', () => {
    const doc = createBlankDocument('T', 'mm');
    expect(runCadScript('CIRCLE 0,0 abc\n', doc).commandsBeforeError).toBe(0);
    expect(runCadScript('CIRCLE 0,0 5\nCIRCLE 0,0 abc\n', doc).commandsBeforeError).toBe(1);
    const waiting = runCadScript('LINE 0,-150 50,-150\nCIRCLE 25,-170 5\n', doc);
    expect(waiting.logs).not.toContain('Invalid input "CIRCLE" for LINE.');
    // The error line is shown once, not again as an output line (User Test r3).
    const bad = runCadScript('CIRCLE 10,10 abc\n', doc);
    expect(bad.error).toBe('Line 1: Invalid input "abc" for CIRCLE.');
    expect(bad.logs).not.toContain('Invalid input "abc" for CIRCLE.');
    expect(runCadScript('LINE 0,0 abc\n', doc).logs).not.toContain('Invalid input "abc" for LINE.');
  });

  it('example comments name no unit, so they are true in a drawing in inches too', () => {
    for (const phrase of SCRIPT_EXAMPLE_PHRASES) expect(phrase).not.toMatch(/\d\s*(mm|cm|inch|in|")(?![a-z])/);
  });
});

// The panel puts a .scr error in the command history once ("Run Script: …"), also when part of the script ran
// (User Test final check: "Script stopped: …" repeated the same error).
const PANEL_SOURCE = import.meta.glob('../../components/ScriptConsolePanel.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
describe('script errors in the command history', () => {
  it('a .scr error is logged once, by reportError', () => {
    const src = Object.values(PANEL_SOURCE)[0];
    const finishScr = src.slice(src.indexOf('const finishScr = '), src.indexOf('const finishScrRef'));
    expect(finishScr).toContain('reportError(errText');
    expect(finishScr).not.toMatch(/onLog\(\[`Script stopped:/);
  });
});
