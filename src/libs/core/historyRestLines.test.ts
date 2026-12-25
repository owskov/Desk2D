import { beforeAll, describe, expect, it } from 'vitest';
import { commandHistoryLine, danishHistoryLine, drawingCounts } from './commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from './i18n';

// #308: the history lines still in English after #297 — the select step every modify command shares
// ("<CMD>: …", written as `${state.name}: …`), the import details on the "Opened" line, the other fixed lines of
// the command runner and the everyday app lines (clipboard, layers, tabs, views, opening a drawing).
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
});

// Real lines as the engine and the app write them, singular and plural.
const SAMPLES = [
  'SMARTDIM: 1 object(s) selected.', 'ARRAY: 3 object(s) selected.',
  'ARRAY: No object at click point. Click object or press Enter when done.', 'ALIGN: Object is on a locked layer.',
  'MEASUREGEOM: Click a line, polyline, circle, arc, ellipse, or spline.', 'DIMRADIUS: Click a Circle or Arc.',
  'DIMDIAMETER: That polyline segment is straight. Click a circle, an arc or a curved segment.',
  'SELECT: Selected all 1 unlocked visible object(s). Press Enter to continue.',
  'MOVE: Selected all 12 unlocked visible object(s). Press Enter to continue.',
  'SMARTDIM: Selected all 1 unlocked visible object(s). Choose Done or press Enter.',
  'SMARTDIM: Selected all 4 unlocked visible object(s). Choose Done or press Enter.',
  'COPY: No unlocked visible objects in drawing.', 'COPY: Added last object (LINE).',
  'ROTATE: 1 object(s) in previous selection.', 'ROTATE: 7 object(s) in previous selection.',
  'OVERKILL: 1 object(s) picked.', 'OVERKILL: 5 object(s) picked.', 'OVERKILL: Nothing picked — using the whole drawing.',
  'ALIGN: Cancelled (select at least 1 object).', 'JOIN: Cancelled (select at least 2 objects).',
  'MIRROR: Click objects, type x,y / ALL / L / P / W / C, then press Enter.', 'BLOCK: No unlocked visible objects found.',
  'ARRAYBLOCK: No blocks defined in drawing yet.', 'ARRAYBLOCK: Block "Door 90" not found.',
  'DIVIDE: Placed 1 aligned "Chair" block(s).', 'DIVIDE: Placed 6 aligned "Chair" block(s).',
  'MEASURE: Placed 1 point node(s).', 'MEASURE: Placed 9 point node(s).',
  'DIMBASELINE: Create a Linear or Aligned dimension first.', 'LAYLCK: Locked layer "Walls".', 'LAYULK: Unlocked layer "Walls".',
  'Invalid input "maybe" for ORTHO (use ON or OFF).', 'Unknown toggle command "FOO".', 'Unknown command "FOO". Type HELP for all commands.',
  'Unknown command "FOO". Type HELP for all 155+ commands.', 'Regenerating model... done.', 'Layer Properties Manager opened.',
  'Properties Inspector opened.', 'Radius must be > 0.', 'Points must be distinct.', 'Arc points are collinear.',
  'Points are collinear — pick a non-collinear third point.', 'Object is on a locked layer.', 'Cannot explode this entity type.',
  'Exploded into 1 objects.', 'Exploded into 4 objects.', 'M2P first point: (10.00, -5.50)', 'FROM base point: (0.00, 3.25)',
  'XLINE placed at (1.50, 2.00).', 'Bill of materials placed at (10.00, 20.00) — Ctrl+Z to undo.',
  'AREA (Region, 1 boundary loop(s)): Area = 100.00 mm² | Perimeter = 40.00 mm',
  'AREA (Region, 2 boundary loop(s)): Area = 84.29 mm² | Perimeter = 71.42 mm',
  'UCS set to origin (10.00, 20.00), rotation 30.0°.', 'UCS origin moved to (5.00, 5.00).', 'UCS rotated to 45°.',
  'UCS reset to World (0, 0, 0°).', 'UCS origin updated.', 'SPLINE created (5 fit points).',
  'Invalid input: layer name "a<b" contains forbidden DXF characters.', 'Invalid input "zz" for -LAYER color.',
  'Invalid input "abc": specify corner coordinate (x,y).', 'All segments already undone.', 'All polyline segments already undone.',
  'WIPEOUT frames set to ON.', 'WIPEOUT frames set to OFF.',
  'TRACE mode active: base drawing is protected (read-only). Exit Trace to lock or unlock base layers.',
  'TRACE mode active: base drawing is protected (read-only). Exit Trace to edit base geometry.',
  'Command step undone.', 'Save cancelled ("Plan.dwg").', 'OOPS: Nothing recently erased in this drawing to restore.',
  'OOPS: Nothing recently erased in this Block Editor session.', 'OOPS: Restored 1 erased object(s).', 'OOPS: Restored 3 erased object(s).',
  'OOPS: Restored 1 erased object(s) and 1 constraint(s).', 'OOPS: Restored 3 erased object(s) and 2 constraint(s).',
  'COPYCLIP: No objects selected.', 'CUTCLIP: No unlocked objects selected.', 'PASTE: Switch to Model Space to paste geometry.',
  'Clipboard is empty.', 'LAYUNISO: Restored layers to pre-isolation state (preserving new layers).', 'LAYUNISO: All layers turned On.',
  'All layers turned On and Thawed.', 'SELECTALL: Switch to Model Space to select model geometry.',
  'CLOSE cancelled (drawing was not saved).', 'CLOSEALL: Closed 1 drawing tab(s).', 'CLOSEALL: Closed 4 drawing tab(s).',
  'CLOSEOTHERS: Closed 1 other tab(s), kept "Plan.dxf".', 'CLOSEOTHERS: Closed 3 other tab(s), kept "Plan.dxf".',
  'CLOSEOTHERS: Only one tab is open.', 'Close Saved Tabs: Only one tab is open.', 'Close Saved Tabs: All open tabs have unsaved changes.',
  'Closed 1 saved tab(s).', 'Closed 2 saved tab(s).', 'Current layer set to "Walls".', 'LAYERSTATE: Saved snapshot "Print".',
  'LAYERSTATE: Restored snapshot "Print".', 'LAYERSTATE: Deleted snapshot "Print".',
  'Deleted layer "Old" (all entities moved to layer 0).', 'Isolated layer "Walls". (Use LAYUNISO to restore.)',
  'VIEW: Saved named view "Kitchen".', 'VIEW: Restored saved camera view.', 'VIEW: Deleted saved view.',
  'FIND: No matches found for "door".', 'Decoding binary DWG "Plan.dwg"...', 'Decoding binary DWT "A3.dwt"...',
  'Opened drawing "Plan.f2d".', 'Warning: DWG "Plan.dwg" recovered with DWG reader warning/error 64 — drawing may be incomplete.',
];
const NAMES = ['Door 90', 'Chair', 'Walls', 'Plan.dwg', 'Plan.dxf', 'Plan.f2d', 'A3.dwt', 'Print', 'Old', 'Kitchen', 'door', 'FOO', 'maybe', 'LINE', 'a<b', 'zz', 'abc'];
const ENGLISH = /\b(selected|Click|press|Enter when|locked|unlocked|Cancelled|Placed|picked|Nothing|Restored|Closed|Deleted|Saved|Invalid|Unknown|must|collinear|Decoding|Opened|Warning|recovered|undone|frames|placed|created|moved|rotated)\b|\(s\)/;

describe('remaining history lines in the UI language (#308)', () => {
  it('shows the generic select step in German and Danish with singular and plural', () => {
    expect(commandHistoryLine('SELECT: Selected all 1 unlocked visible object(s). Press Enter to continue.', 'de'))
      .toBe('SELECT: Das einzige entsperrte, sichtbare Objekt wurde ausgewählt. Drücken Sie Enter, um fortzufahren.');
    expect(commandHistoryLine('MOVE: Selected all 12 unlocked visible object(s). Press Enter to continue.', 'de'))
      .toBe('MOVE: Alle 12 entsperrten, sichtbaren Objekte ausgewählt. Drücken Sie Enter, um fortzufahren.');
    expect(commandHistoryLine('SELECT: Selected all 1 unlocked visible object(s). Press Enter to continue.', 'da'))
      .toBe('SELECT: Valgte det eneste ulåste, synlige objekt. Tryk Enter for at fortsætte.');
    expect(commandHistoryLine('LIST: Selected all 33 unlocked visible object(s). Press Enter to continue.', 'da'))
      .toBe('LIST: Valgte alle 33 ulåste, synlige objekter. Tryk Enter for at fortsætte.');
    expect(commandHistoryLine('ARRAY: 1 object(s) selected.', 'de')).toBe('ARRAY: 1 Objekt ausgewählt.');
    expect(commandHistoryLine('ARRAY: 3 object(s) selected.', 'de')).toBe('ARRAY: 3 Objekte ausgewählt.');
    expect(commandHistoryLine('DIVIDE: Placed 1 aligned "Chair" block(s).', 'da')).toBe('DIVIDE: Placerede 1 justeret "Chair"-blok.');
    expect(commandHistoryLine('DIVIDE: Placed 6 aligned "Chair" block(s).', 'da')).toBe('DIVIDE: Placerede 6 justerede "Chair"-blokke.');
    expect(commandHistoryLine('JOIN: Cancelled (select at least 2 objects).', 'fr')).toBe('JOIN : annulé (sélectionnez au moins 2 objets).');
    expect(commandHistoryLine('LAYLCK: Locked layer "Walls".', 'es')).toBe('LAYLCK: Capa "Walls" bloqueada.');
  });

  it('shows the import details of the Opened line in German, Danish and Spanish', () => {
    const dwg = `Opened "Plan.dwg" (${drawingCounts(9, 2)}) [AC1015, 2 blocks].`;
    expect(commandHistoryLine(dwg, 'de')).toBe('"Plan.dwg" geöffnet (Objekte: 9, Layer: 2) [AC1015, 2 Blöcke].');
    const dxf = `Opened "B.dxf" (${drawingCounts(4, 7)}) [1 blocks, 2 paper space, 3 skipped unsupported (MESH, 3DSOLID)].`;
    expect(commandHistoryLine(dxf, 'de'))
      .toBe('"B.dxf" geöffnet (Objekte: 4, Layer: 7) [1 Block, 2 im Papierbereich, 3 nicht unterstützte Objekte übersprungen (MESH, 3DSOLID)].');
    expect(commandHistoryLine(dxf, 'es')).toContain('[1 bloque, 2 en el espacio papel, 3 objetos no compatibles omitidos (MESH, 3DSOLID)]');
    expect(commandHistoryLine(dxf, 'da')).toBe('Åbnede "B.dxf" (4 objekter, 7 lag i filen) [1 blok, 2 i papirrum, 3 ikke-understøttede objekter sprunget over (MESH, 3DSOLID)].');
    const inner = `Opened "x.dxf" (${drawingCounts(1, 1)}) [Binary DWG AC1018 detected inside .dxf, 1 skipped non-2D/proxy, partial recovery error 64].`;
    expect(commandHistoryLine(inner, 'de'))
      .toBe('"x.dxf" geöffnet (Objekte: 1, Layer: 1) [binäre DWG AC1018 in der .dxf-Datei erkannt, 1 Nicht-2D-/Proxy-Objekt übersprungen, teilweise wiederhergestellt, Fehlercode 64].');
    expect(danishHistoryLine(inner)).toBe('Åbnede "x.dxf" (1 objekt, 1 lag i filen) [binær DWG AC1018 fundet i .dxf-filen, 1 ikke-2D- eller proxyobjekt sprunget over, delvis gendannelse med fejlkode 64].');
    expect(commandHistoryLine(`Opened "logo.svg" (${drawingCounts(3, 1)}) [Vector SVG].`, 'de')).toBe('"logo.svg" geöffnet (Objekte: 3, Layer: 1) [Vektor-SVG].');
  });

  it('translates every sample line in every language, keeping numbers, names and the command name', () => {
    for (const lang of OTHER_LANGS) {
      for (const line of SAMPLES) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).not.toBe(line);
        const rest = NAMES.reduce((text, name) => text.split(name).join(''), shown).replace(/\b[A-Z][A-Z0-9_-]+\b/g, '');
        expect(rest, `${lang}: ${line} → ${shown}`).not.toMatch(ENGLISH);
        // "Selected all 1 …" reads "Selected the only …", and Danish leaves out "155+" (as before).
        const numbers = line.replace(/"[^"]*"|155\+|Selected all 1 /g, '').match(/\d+(?:\.\d+)?/g) ?? [];
        for (const n of numbers) expect(shown, `${lang}: ${line}`).toContain(n);
        for (const name of line.match(/"[^"]*"/g) ?? []) expect(shown, `${lang}: ${line}`).toContain(name);
        const cmd = /^(-?[A-Z][A-Z0-9_]*):/.exec(line)?.[1];
        if (cmd) expect(shown.startsWith(cmd), `${lang}: ${line} → ${shown}`).toBe(true);
      }
    }
  });

  it('translates every import detail on the Opened line in every language', () => {
    const lines = ['[AC1015, 1 blocks, 1 paper space, 1 skipped non-2D/proxy]', '[AC1015, 4 blocks, 2 paper space, 3 skipped non-2D/proxy, partial recovery error 64]',
      '[1 skipped unsupported (MESH)]', '[5 skipped unsupported (MESH, 3DSOLID, SURFACE, BODY)]', '[Binary DWG AC1015 detected inside .dxf]',
      '[Binary DWT AC1027, 2 blocks]', '[Desk2D template .f2dt]', '[Template .dwt]', '[Vector SVG]']
      .map((details) => `Opened "a.dwg" (${drawingCounts(2, 3)}) ${details}.`);
    for (const lang of OTHER_LANGS) {
      for (const line of lines) {
        const shown = commandHistoryLine(line, lang);
        const details = /\[(.*)\]/.exec(shown)?.[1] ?? '';
        expect(details, `${lang}: ${line} → ${shown}`).not.toMatch(/\b(blocks|paper space|skipped|unsupported|partial|recovery|Binary|detected|inside|Template|Vector)\b/);
        for (const keep of ['AC1015', 'AC1027', 'MESH', '3DSOLID', '64', '.f2dt', '.dwt', 'SVG'].filter((k) => line.includes(k))) {
          expect(shown, `${lang}: ${line}`).toContain(keep);
        }
      }
    }
  });

  it('leaves the English lines as written', () => {
    for (const line of SAMPLES) expect(commandHistoryLine(line, 'en')).toBe(line);
  });
});

// bank-f-033-02: the short drawing results of the command runner ("CIRCLE created (R=25.00).", "LINE closed.",
// "-LAYER finished.") were still English outside Danish. The command, its mode and the sizes stay as written.
const SHORT_SAMPLES = [
  'CIRCLE created (R=25.00).', 'CIRCLE (2P) created (Ø=50.00).', 'CIRCLE (3P) created (R=12.50).', 'CIRCLE (TTR) created (R=5).',
  'ARC created (R=10.00).', 'ARC (Continue) created (R=4.00).', 'ARC (SER) created (R=8.00).', 'ARC (CSL) created (R=3.25).',
  'ELLIPSE created (rx=20.00, ry=10.00).', 'ELLIPSE created (Rx=6.00, Ry=3.00).',
  'POLYGON created (6 sides, R=10.00).', 'POLYGON created (5 sides, R=40).', 'POLYGON (Edge) created (8 sides, edge=12.00).',
  'PLINE created (4 vertices).', 'PLINE closed (5 vertices).', 'LINE closed.', 'TEXT cancelled.', '-LAYER finished.',
  'MLINE created.', 'WIPEOUT created.', 'REVCLOUD created.', 'DIMANGULAR created.', 'DIMARC created.', 'DIMORDINATE created.',
  'Selected 1 objects.', 'Selected 12 objects.', 'LEADER created: "See detail A".',
  'TEXT created: "Room 1".', 'TEXT created: "Room 1" [Standard].',
];
const SHORT_ENGLISH = /\b(created|closed|cancelled|finished|sides|vertices|edge|Selected|objects)\b/;

describe('short command results in the UI language (bank-f-033-02)', () => {
  it('shows the drawing results in German, Danish, French and Polish', () => {
    expect(commandHistoryLine('CIRCLE created (R=25.00).', 'de')).toBe('CIRCLE erstellt (R=25.00).');
    expect(commandHistoryLine('CIRCLE (2P) created (Ø=50.00).', 'fr')).toBe('CIRCLE (2P) créé (Ø=50.00).');
    expect(commandHistoryLine('ARC created (R=10.00).', 'da')).toBe('ARC oprettet (R=10.00).');
    expect(commandHistoryLine('PLINE closed (5 vertices).', 'de')).toBe('PLINE geschlossen (5 Scheitelpunkte).');
    expect(commandHistoryLine('PLINE created (4 vertices).', 'pl')).toBe('Utworzono PLINE (wierzchołki: 4).');
    expect(commandHistoryLine('-LAYER finished.', 'de')).toBe('-LAYER abgeschlossen.');
    expect(commandHistoryLine('-LAYER finished.', 'da')).toBe('-LAYER afsluttet.');
    expect(commandHistoryLine('Selected 1 objects.', 'de')).toBe('1 Objekt ausgewählt.');
    expect(commandHistoryLine('Selected 12 objects.', 'pl')).toBe('Zaznaczono obiekty: 12.');
    expect(commandHistoryLine('DIMANGULAR created.', 'fr')).toBe('DIMANGULAR créée.');
    expect(commandHistoryLine('TEXT created: "Room 1" [Standard].', 'de')).toBe('TEXT erstellt: "Room 1" [Standard].');
    expect(commandHistoryLine('TEXT created: "Room 1".', 'da')).toBe('TEXT oprettet: "Room 1".');
  });

  it('keeps the Danish lines the Danish history already had', () => {
    expect(commandHistoryLine('CIRCLE created (R=25.00).', 'da')).toBe('CIRCLE oprettet (R=25.00).');
    expect(commandHistoryLine('PLINE created (4 vertices).', 'da')).toBe('PLINE oprettet (4 punkter).');
    expect(commandHistoryLine('PLINE closed (5 vertices).', 'da')).toBe('PLINE lukket (5 punkter).');
    expect(commandHistoryLine('POLYGON created (6 sides, R=10.00).', 'da')).toBe('POLYGON oprettet (6 sider, R=10.00).');
    expect(commandHistoryLine('POLYGON (Edge) created (8 sides, edge=12.00).', 'da')).toBe('POLYGON oprettet (8 sider, kantlængde 12.00).');
  });

  it('translates every short sample in every language, keeping the command, numbers and text', () => {
    for (const lang of OTHER_LANGS) {
      for (const line of SHORT_SAMPLES) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).not.toBe(line);
        expect(shown.replace(/"[^"]*"/g, ''), `${lang}: ${line} → ${shown}`).not.toMatch(SHORT_ENGLISH);
        const cmd = /^-?[A-Z][A-Z0-9_]+(?: \([A-Za-z0-9]+\))?(?= )/.exec(line)?.[0];
        if (cmd && cmd !== 'POLYGON (Edge)') expect(shown, `${lang}: ${line}`).toContain(cmd);
        for (const n of line.replace(/"[^"]*"/g, '').match(/\d+(?:\.\d+)?/g) ?? []) expect(shown, `${lang}: ${line}`).toContain(n);
        for (const text of line.match(/"[^"]*"/g) ?? []) expect(shown, `${lang}: ${line}`).toContain(text);
      }
      for (const line of SHORT_SAMPLES) expect(commandHistoryLine(line, 'en')).toBe(line);
    }
  });
});
