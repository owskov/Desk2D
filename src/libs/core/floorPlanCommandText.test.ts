import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startCommand } from '../../engine/commandRunner';
import { commandHistoryLine, commandOptionLabel, commandPrompt } from './commandDisplay';
import { createBlankDocument } from './index';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, trUi, type AppLanguage } from './i18n';
import { STANDARD_SYMBOL_LIBRARY } from './symbolLibrary';

const others = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  await Promise.all(others.map((l) => loadAppLanguage(l)));
});

// #255: the floor-plan tools (wall, door/window, wall opening, room tag) speak the UI language.
describe('floor-plan command texts', () => {
  const doc = createBlankDocument();
  const prompt = (cmd: string) => startCommand(cmd, doc, new Set()).nextState!;

  it('translates the start prompts of MLINE, WALLOPENING and ROOMTAG in every UI language', () => {
    for (const cmd of ['MLINE', 'WALLOPENING', 'ROOMTAG']) {
      const state = prompt(cmd);
      expect(commandPrompt(state, 'en')).toBe(state.prompt);
      for (const lang of others) {
        const shown = commandPrompt(state, lang);
        expect(shown, `${cmd} ${lang}`).not.toBe(state.prompt);
        expect(shown.startsWith(cmd), `${cmd} ${lang}`).toBe(true);
      }
    }
    expect(commandPrompt(prompt('MLINE'), 'es')).toBe('MLINE (Ancho=150, Justificación=Centro) Precise el punto inicial o [Ancho (W)/Scale/Justify]:'); // button words (oversaet-prompter-rest)
    expect(commandPrompt(prompt('WALLOPENING'), 'es')).toContain('Haga clic en una puerta o ventana');
    expect(commandPrompt(prompt('ROOMTAG'), 'es')).toContain('Haga clic dentro de una estancia');
  });

  it('keeps room names, numbers and option keywords unchanged', () => {
    const next = { prompt: 'MLINE (W=150, top) Specify next point or [Close/Undo] (Enter to finish):' };
    expect(commandPrompt(next, 'de')).toBe('MLINE (Breite=150, Oben) Nächsten Punkt angeben oder [Close/Undo] (Enter beendet):');
    const tagged = { prompt: 'ROOMTAG "Oficina 2" (3 tagged): Click inside a room · type a new name (e.g. Kitchen) or N · Enter/Esc = done:' };
    expect(commandPrompt(tagged, 'es')).toBe('ROOMTAG "Oficina 2" (etiquetadas: 3): Haga clic dentro de una estancia · escriba un nombre nuevo (p. ej. Cocina) o N · Enter/Esc = terminar:');
    const place = { prompt: 'PLACEBLOCK "DOOR-SINGLE-90" (2 placed · scale 10, rot 90°) — Click to place · R rotate 90° · F flip · Esc/Enter done:' };
    expect(commandPrompt(place, 'es')).toBe('PLACEBLOCK "DOOR-SINGLE-90" (colocados: 2 · escala 10, giro 90°) — Haga clic para colocar · R gira 90° · F invierte · Esc/Enter termina:');
    expect(commandPrompt(place, 'da')).toBe('PLACEBLOCK "DOOR-SINGLE-90" (2 placeret · skala 10, vinkel 90°) — Klik for at placere · R drejer 90° · F spejler · Esc/Enter afslutter:');
  });

  it('translates the results in the command history', () => {
    expect(commandHistoryLine('MLINE created.', 'es')).toBe('MLINE creada.');
    expect(commandHistoryLine('WALLOPENING: Done (1 opening).', 'es')).toBe('WALLOPENING: Terminado (huecos: 1).');
    expect(commandHistoryLine('ROOMTAG: Room name set to "Oficina". Click inside the room.', 'es'))
      .toBe('ROOMTAG: Nombre de la estancia: "Oficina". Haga clic dentro de la estancia.');
    expect(commandHistoryLine('ROOMTAG: Tagged "Oficina" — 18.67 m². Type the next room name or click another room.', 'fr'))
      .toBe('ROOMTAG: Pièce "Oficina" étiquetée — 18.67 m². Saisissez le nom de la pièce suivante ou cliquez dans une autre pièce.'); // #258's ROOMTAG text wins over #255 (integration note)
    expect(commandHistoryLine('PLACEBLOCK: Placed "DOOR-SINGLE-90" at (2000.00, 0.00), rot 0°, scale 10.', 'es'))
      .toBe('PLACEBLOCK: "DOOR-SINGLE-90" colocado en (2000.00, 0.00), giro 0°, escala 10.');
    expect(commandHistoryLine('SYMBOLS: Click on the canvas to place "Puerta batiente simple" (live preview & OSNAP · R rotate 90° · F flip · Esc/Enter done).', 'es'))
      .toBe('SYMBOLS: Haga clic en el lienzo para colocar "Puerta batiente simple" (vista previa en vivo y OSNAP · R gira 90° · F invierte · Esc/Enter termina).');
    // Danish PLACEBLOCK lines keep their earlier wording; English is never changed.
    expect(commandHistoryLine('PLACEBLOCK: Done (2 placed).', 'da')).toBe('PLACEBLOCK · Afsluttet (2 placeret).');
    expect(commandHistoryLine('WALLOPENING: Done (2 openings).', 'en')).toBe('WALLOPENING: Done (2 openings).');
    // Lines with extra notes are left as they are rather than half translated.
    expect(commandHistoryLine('TOOLPALETTES: Opened 2D CAD Symbol & Dynamic Block Library.', 'es')).toBe('TOOLPALETTES: Biblioteca de símbolos abierta.');
    const noted = 'ROOMTAG: Tagged "A" — 9 m². Note: layer A-ROOM is off — turn it on (Layers) to see the result. Type the next room name or click another room.';
    // #258 translates the whole ROOMTAG line, note included (integration: 258's ROOMTAG text wins over #255).
    expect(commandHistoryLine(noted, 'es')).toBe('ROOMTAG: Estancia "A" etiquetada — 9 m². Nota: la capa A-ROOM está desactivada — actívela (Capas) para ver el resultado. Escriba el nombre de la siguiente estancia o haga clic en otra estancia.');
  });

  it('labels the option chips in the UI language', () => {
    expect(commandOptionLabel('Width', 'MLINE', 'es')).toBe('Ancho');
    expect(commandOptionLabel('Zero', 'MLINE', 'es')).toBe('Centro');
    expect(commandOptionLabel('Name…', 'ROOMTAG', 'es')).toBe('Nombre…');
    expect(commandOptionLabel('Done (Enter)', 'WALLOPENING', 'zh')).toBe('完成 (Enter)');
    expect(commandOptionLabel('Rotate +90° (R)', 'PLACEBLOCK', 'es')).toBe('Girar +90° (R)');
    expect(commandOptionLabel('Angle…', 'PLACEBLOCK', 'es')).toBe('Ángulo…');
    expect(commandOptionLabel('Scale…', 'PLACEBLOCK', 'fr')).toBe('Échelle…');
    expect(commandOptionLabel('Rotate +90° (R)', 'PLACEBLOCK', 'en')).toBe('Rotate +90° (R)');
  });

  it('names the door grips of the built-in symbols in every UI language', () => {
    const names = new Set(STANDARD_SYMBOL_LIBRARY.flatMap((item) => (item.block.dynamicParams ?? []).map((p) => p.name)));
    expect(names.size).toBeGreaterThan(0);
    for (const name of names) {
      expect(trUi(name, 'en', 'dynamicParam')).toBe(name);
      for (const lang of others) expect(trUi(name, lang, 'dynamicParam'), `${name} ${lang}`).not.toBe(name);
    }
    expect(trUi('Door Width', 'es', 'dynamicParam')).toBe('Ancho de puerta');
  });
});

describe('ROOMTAG default room name', () => {
  afterEach(() => vi.unstubAllGlobals());
  const startIn = (lang: string) => {
    vi.stubGlobal('window', { localStorage: { getItem: () => lang, setItem: () => undefined } });
    return startCommand('ROOMTAG', createBlankDocument(), new Set()).nextState!.prompt;
  };

  it('uses the UI language for the room name typed by nobody', () => {
    expect(startIn('es')).toContain('"Estancia"');
    expect(startIn('fr')).toContain('"Pièce"');
    expect(startIn('da')).toContain('"Rum"');
    expect(startIn('en')).toContain('"Room"');
  });
});
