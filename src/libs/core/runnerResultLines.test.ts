import { beforeAll, describe, expect, it } from 'vitest';
import { startCommand } from '../../engine/commandRunner';
import { commandHistoryLine } from './commandDisplay';
import { makeBaseProps } from './entityOps';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from './i18n';
import { createBlankDocument, type CadEntity } from './types';

// #297: the fixed English result lines the command runner writes are shown in the UI language in the command
// history and the outcome bar, with singular and plural. The engine keeps writing English.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
});

describe('JOIN result in English (#297)', () => {
  const join = (segments: Array<[number, number, number, number]>) => {
    const doc = createBlankDocument();
    doc.entities = segments.map(([x1, y1, x2, y2], i): CadEntity => ({
      ...makeBaseProps(doc), id: `l${i}`, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
    }));
    return startCommand('JOIN', doc, new Set(doc.entities.map((e) => e.id)));
  };

  it('writes "1 open polyline" and "2 open polylines" instead of "polyline(s)"', () => {
    const one = join([[0, 0, 10, 0], [10, 0, 10, 10]]);
    expect(one.logs).toEqual(['JOIN: Merged 2 objects into 1 open polyline.']);
    expect(one.outcome?.summary).toBe('Merged 2 objects into 1 open polyline.');
    const two = join([[0, 0, 10, 0], [10, 0, 10, 10], [50, 0, 60, 0], [60, 0, 60, 10]]);
    expect(two.logs).toEqual(['JOIN: Merged 4 objects into 2 open polylines.']);
    expect(two.outcome?.summary).toBe('Merged 4 objects into 2 open polylines.');
    expect(commandHistoryLine(two.logs![0], 'da')).toBe('JOIN: Samlede 4 objekter til 2 åbne polylinjer.');
    expect(commandHistoryLine(one.outcome!.summary, 'de')).toBe('2 Objekte zu 1 offenen Polylinie verbunden.');
  });
});

describe('command runner result lines in the UI language (#297)', () => {
  it('translates result lines in Danish and German with singular and plural', () => {
    expect(commandHistoryLine('MOVE: Displaced 1 object(s) by (10, -5).', 'da')).toBe('MOVE: Flyttede 1 objekt med (10, -5).');
    expect(commandHistoryLine('MOVE: Displaced 3 object(s) by (10, -5).', 'da')).toBe('MOVE: Flyttede 3 objekter med (10, -5).');
    expect(commandHistoryLine('MOVE: Displaced 3 object(s) by (10, -5).', 'de')).toBe('MOVE: 3 Objekte um (10, -5) verschoben.');
    expect(commandHistoryLine('TRIM: Trimmed object.', 'da')).toBe('TRIM: Objekt beskåret.');
    expect(commandHistoryLine('PURGE: Removed 1 unused layer(s) and 4 unused block(s).', 'de'))
      .toBe('PURGE: 1 unbenutzter Layer und 4 unbenutzte Blöcke entfernt.');
    expect(commandHistoryLine('LAYISO: Isolated layer "Walls 2".', 'da')).toBe('LAYISO: Laget "Walls 2" er isoleret.');
    expect(commandHistoryLine('ORTHO: ON.', 'de')).toBe('ORTHO: EIN.');
    expect(commandHistoryLine('SELECT: 1 object(s) selected.', 'da')).toBe('SELECT: 1 objekt valgt.');
    expect(commandHistoryLine('SELECT: 7 object(s) selected.', 'da')).toBe('SELECT: 7 objekter valgt.');
  });

  it('translates the removed-constraint note and the RESTORECORNER hint inside a FILLET line', () => {
    expect(commandHistoryLine('FILLET: Applied radius 5 (removed 1 invalidated constraint(s)). Use RESTORECORNER to restore the sharp corner.', 'da'))
      .toBe('FILLET: Afrunding med radius 5 oprettet. Fjernede bindinger: 1. Brug RESTORECORNER til at genskabe det skarpe hjørne.');
    expect(commandHistoryLine('FILLET: Applied radius 5. Use RESTORECORNER to restore the sharp corner.', 'fr'))
      .not.toMatch(/Applied|Use RESTORECORNER/);
    expect(commandHistoryLine('FILLET: Applied radius 5 (removed 2 invalidated constraint(s)).', 'de'))
      .toBe('FILLET: Radius 5 angewendet (2 ungültig gewordene Abhängigkeiten entfernt).');
  });

  it('translates HATCH and OVERKILL results in the history and their summaries in the outcome bar', () => {
    expect(commandHistoryLine('HATCH: Created ANSI31 hatch (3 loops, associative).', 'de'))
      .toBe('HATCH: Schraffur ANSI31 erstellt (3 Umgrenzungen, assoziativ).');
    expect(commandHistoryLine('Boundary is open (~0.5 mm) — gap marked on canvas.', 'da'))
      .toBe('Konturen er åben (~0.5 mm). Åbningen er markeret på tegningen.');
    expect(commandHistoryLine('HATCH: Boundary is open (~0.5 mm) — gap marked on canvas.', 'da'))
      .toBe('HATCH: Konturen er åben (~0.5 mm). Åbningen er markeret på tegningen.');
    expect(commandHistoryLine('OVERKILL (selection, 4 objects): Removed 2 duplicates and merged 1 overlapping line.', 'da'))
      .toBe('OVERKILL (markering, 4 objekter): Fjernede 2 dubletter og samlede 1 overlappende linje.');
    expect(commandHistoryLine('No duplicates or overlaps found (1 object checked).', 'da'))
      .toBe('Ingen dubletter eller overlap fundet (1 objekt kontrolleret).');
  });

  // One or more lines of each command family, as the command runner writes them.
  const SAMPLES = [
    'ORTHO: ON.', 'GRID: OFF.', 'TEXTSCR: Expanded Command History opened (press F2 or type GRAPHSCR to close).',
    'LAYON: All layers turned On and Thawed.', 'LAYOFF: Turned off layer "Dims".',
    'PURGE: Removed 1 unused layer(s) and 1 unused block(s).', 'PURGE: Removed 3 unused layer(s) and 2 unused block(s).',
    'HATCH: Filled 1 selected boundary loop(s) with SOLID.', 'HATCH: Filled 4 selected boundary loop(s) with ANSI31 (associative).',
    'HATCH: Created ANSI31 hatch (1 loop).', 'HATCH: Created SOLID hatch (2 loops, gap-bridged, associative).',
    'HATCH: Island detection mode set to "Outer".', 'HATCH: No closed boundary found around click point.',
    'PLACETABLE: Nothing to place.', 'PLACEBLOCK: Placed "Door" D1 at (10.00, 20.00), rot 90°, scale 1.',
    'PLACEBLOCK: Finished placing 1 "Door" instance(s).', 'PLACEBLOCK: Finished placing 6 "Door" instance(s).',
    'PLACEBLOCK: Block "Door" no longer exists in drawing.', 'PLACEBLOCK: Rotated to 180°.',
    'LIST: Select at least one object. Esc cancels.', 'CIRCLE (TTR): No tangent circle of radius 4.5 exists.',
    'ARC (SCE): Invalid arc parameters.', 'ARC (Continue): No previous line or arc to continue from.',
    'POLYGON: Enter a whole number of sides from 3 to 128.', 'PLINE: Place at least 3 points to close the polyline.',
    'MOVE: Displaced 1 object(s) by (1, 2).', 'COPY: Placed 5 copied object(s).',
    'ROTATE: Copied & rotated 2 object(s) by 45°.', 'SCALE: Scaled 1 object(s) by 2x.',
    'MIRROR: Mirrored 3 object(s) (source erased).', 'ALIGN: Aligned 2 object(s) with scaling.',
    'OFFSET: Created offset copy at distance 12.5.', 'TRIM: Trimmed object (removed 2 invalidated constraint(s)).',
    'EXTEND: Extended object to boundary.', 'FILLET (Polyline): Rounded polyline corners with radius 3.',
    'FILLET: Cannot apply radius 40 between selected line and arc.', 'FILLET: Sharp corner created.',
    'CHAMFER: Applied distances (2, 3) (removed 1 invalidated constraint(s)).', 'CHAMFER: Lines are parallel.',
    'STRETCH: 1 object(s) selected.', 'STRETCH: Stretched 4 object(s) by (5, 0).', 'BREAK: Resulting pieces: 2.',
    'DIST: Distance = 14.14 mm | Angle = 45° | dX = 10 | dY = 10', 'AREA (Object): Area = 314.16 mm² | Perimeter = 62.83 mm',
    'LENGTHEN (DE=5): Updated arc.', 'LENGTHEN (TOTAL=100): Updated line (removed 1 invalidated constraint(s)).',
    'CENTERMARK: Added center cross lines.', 'DIMARC: Click an Arc entity.', 'DIMARC: That polyline segment is straight. Click an arc or a curved segment.',
    'AUDIT: Deleted 1 broken object. Ctrl+Z restores it.', 'AUDIT: Deleted 3 broken objects. Ctrl+Z restores them.',
    'AUDIT: Selected 2 broken object(s) — nothing deleted. Press Delete to remove them, or AUDIT again.',
    '-LAYER: Created layer(s) Walls, Doors.', '-LAYER: Set color 3 on Walls.', '-LAYER: Set plot=OFF on Walls.',
    'SELECT: 12 object(s) selected.', 'BLOCK: Selected 1 object(s) — enter block name and base point.',
    'PEDIT: Polyline closed (removed 1 invalidated constraint(s)).', 'PEDIT: Set polyline width = 0.5.',
    'PEDIT: Smoothed polyline using Chaikin Spline subdivision (removed 3 constraint(s) on replaced vertices).',
    'OVERKILL (whole drawing): Merged 2 overlapping lines.', 'OVERKILL (selection, 1 object): No duplicates or overlaps found (1 object checked).',
  ];

  it('translates every sample in every language, keeping the command name, numbers and user names', () => {
    for (const lang of OTHER_LANGS) {
      for (const line of SAMPLES) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).not.toBe(line);
        expect(shown, `${lang}: ${line} → ${shown}`).not.toMatch(/\(s\)|\b(objects|selected|removed|constraints?|Created|Placed|Merged)\b/);
        for (const n of line.match(/\d+(?:\.\d+)?/g) ?? []) expect(shown, `${lang}: ${line} → ${shown}`).toContain(n);
        for (const name of line.match(/"[^"]*"|\b(?:ANSI31|SOLID|Walls|Doors)\b/g) ?? []) expect(shown, `${lang}: ${line} → ${shown}`).toContain(name);
        const cmd = /^(-?[A-Z]+(?: \([^)]*\))?)/.exec(line)?.[1];
        if (cmd && line.startsWith(`${cmd}:`)) expect(shown.startsWith(cmd.replace(/ \(.*/, '')), `${lang}: ${line} → ${shown}`).toBe(true);
      }
    }
  });

  it('keeps English lines and unknown lines unchanged', () => {
    for (const line of SAMPLES) expect(commandHistoryLine(line, 'en')).toBe(line);
    expect(commandHistoryLine('MOVE: Something new happened.', 'de')).toBe('MOVE: Something new happened.');
  });
});
