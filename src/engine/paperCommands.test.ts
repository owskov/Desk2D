import { beforeAll, describe, expect, it } from 'vitest';
import { loadAppLanguage } from '@core/i18n';
import { createBlankDocument, type CadDocument, type CadEntity } from '@core/types';
import { mergePaperSpaceView, paperPatch, paperSpaceView, PAPER_TEXT_HEIGHT_MM } from '@core/paperSpaceView';
import { commandHistoryLine } from '@core/commandDisplay';
import {
  blockPlacesOnSheet,
  computeCommandPreviewInSpace,
  handleCommandInputInSpace,
  handleCommandPointInSpace,
  paperClickSelection,
  pickPaperEntityAt,
  runsOnSheet,
  sheetEraseLine,
  paperBoxSelection,
  paperGripGhost,
  paperGrips,
  resultInSpace,
  sheetGripMove,
  startCommandInSpace,
} from './paperCommands';
import app from '../App.tsx?raw';
import { createPlaceBlockCommandState, type ActiveCommandState } from './commandRunner';
import { createPlaceEntitiesState } from './sheetCommands';
import { createSheetSetProject, generateSheetSetTocTable } from '@export/sheetSetOps';
import { STANDARD_SYMBOL_LIBRARY } from '@core/symbolLibrary';
import { placementBlockedReason } from './annotatePlacement';

beforeAll(async () => {
  await loadAppLanguage('da');
});

const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 } as const;

/** A drawing with two model lines and a sheet holding a note, a line, a circle and a title block (paper mm). */
function sheetDoc(): CadDocument {
  const doc = createBlankDocument();
  doc.settings = { ...doc.settings, units: 'in', textHeight: 0.25 };
  doc.entities = [
    { ...base, id: 'm1', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...base, id: 'm2', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 0, y: 100 } },
  ] as CadEntity[];
  doc.layers = [...doc.layers, { ...doc.layers[0], name: 'LOCKED', locked: true }];
  doc.blocks = {
    TB: {
      name: 'TB',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'tb-l', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 180, y: 0 } }] as CadEntity[],
    },
  };
  const paper: CadEntity[] = [
    { ...base, id: 'note', type: 'text', layer: '0', position: { x: 50, y: 150 }, text: 'REV B: hole moved', height: 3.5, rotation: 0, align: 'left' },
    { ...base, id: 'pl', type: 'line', layer: '0', p1: { x: 20, y: 100 }, p2: { x: 120, y: 100 } },
    { ...base, id: 'pc', type: 'circle', layer: '0', center: { x: 200, y: 200 }, radius: 10 },
    { ...base, id: 'lk', type: 'line', layer: 'LOCKED', p1: { x: 20, y: 60 }, p2: { x: 120, y: 60 } },
    { ...base, id: 'tb', type: 'insert', layer: '0', blockName: 'TB', position: { x: 230, y: 10 }, scaleX: 1, scaleY: 1, rotation: 0 },
  ] as CadEntity[];
  doc.layouts = [
    { ...doc.layouts[0], id: 'sheet-1', name: 'Sheet 1', paperEntities: paper },
    { ...doc.layouts[0], id: 'sheet-2', name: 'Sheet 2', paperEntities: [] },
  ];
  doc.activeSpace = 'sheet-1';
  return doc;
}

it('places a sheet index once in paper mm, even in an inch drawing, and refuses a different destination', () => {
  const d = sheetDoc();
  const set = createSheetSetProject('Plans', [{ fileName: 'Plans.f2d', doc: d }]);
  const origin = { x: 0, y: 0 };
  const table = generateSheetSetTocTable(paperSpaceView(d)!, set, origin, { scale: 1, textHeightMm: 3 });
  const state = createPlaceEntitiesState('Index', [table], origin, 'Placed.', 'en', d.activeSpace);
  const at = { x: 20, y: 250 };
  expect(computeCommandPreviewInSpace(state, at, d).entities[0]).toMatchObject({ position: at, textHeight: 3 });
  const result = handleCommandPointInSpace(state, at, d, 1);
  expect(result.pushUndo).toBe(true);
  expect(result.zoomAction).toBeUndefined();
  expect(result.nextState).toBeNull();
  const next = result.docPatch!(d);
  expect(next.entities).toBe(d.entities);
  expect(next.layouts[1]).toBe(d.layouts[1]);
  expect(next.layouts[0].paperEntities!.at(-1)).toMatchObject({ type: 'table', position: at, rows: 3, textHeight: 3 });
  for (const activeSpace of ['model', 'sheet-2']) {
    expect(handleCommandPointInSpace(state, at, { ...d, activeSpace }, 1).docPatch).toBeUndefined();
  }
  expect(handleCommandInputInSpace(state, 'CANCEL', d, null, 1).docPatch).toBeUndefined();
});

describe('paperSpaceView: commands on a sheet never change the model', () => {
  it('shows the sheet objects as entities in paper mm, with paper defaults', () => {
    const doc = sheetDoc();
    const view = paperSpaceView(doc)!;
    expect(view.entities.map((e) => e.id)).toEqual(['note', 'pl', 'pc', 'lk', 'tb']);
    expect(view.activeSpace).toBe('model');
    expect(view.settings.units).toBe('mm');
    expect(view.settings.textHeight).toBe(PAPER_TEXT_HEIGHT_MM);
    expect(paperSpaceView(doc)).toBe(view);
    expect(paperSpaceView({ ...doc, activeSpace: 'model' })).toBeNull();
  });

  it('writes a change back to that sheet only, keeping Model Space, settings, UCS and the other sheets', () => {
    const doc = sheetDoc();
    // A change that also tries to touch the model's settings and camera on the view.
    const evil = (d: CadDocument): CadDocument => ({
      ...d,
      entities: [...d.entities, { ...base, id: 'new', type: 'line', layer: '0', p1: { x: 1, y: 1 }, p2: { x: 2, y: 2 } } as CadEntity],
      settings: { ...d.settings, textHeight: 99 },
      camera: { ...d.camera, zoom: 42 },
    });
    const out = paperPatch('sheet-1', evil)(doc);
    expect(out.entities).toBe(doc.entities);
    expect(out.settings).toBe(doc.settings);
    expect(out.camera).toBe(doc.camera);
    expect(out.activeSpace).toBe('sheet-1');
    expect(out.layouts[0].paperEntities!.map((e) => e.id)).toContain('new');
    expect(out.layouts[1]).toBe(doc.layouts[1]);
  });

  it('a patch without a change returns the same drawing', () => {
    const doc = sheetDoc();
    expect(paperPatch('sheet-1', (d) => d)(doc)).toBe(doc);
    expect(mergePaperSpaceView(doc, 'nope', paperSpaceView(doc)!)).toBe(doc);
  });
});

describe('Trin 1: select, erase and LIST on a sheet', () => {
  it('only the sheet commands run on the sheet', () => {
    const doc = sheetDoc();
    expect(runsOnSheet(doc, 'ERASE')).toBe(true);
    expect(runsOnSheet(doc, 'HATCH')).toBe(false);
    expect(runsOnSheet({ ...doc, activeSpace: 'model' }, 'ERASE')).toBe(false);
  });

  it('a click picks any object of the sheet, a click inside a title block picks the block', () => {
    const doc = sheetDoc();
    expect(pickPaperEntityAt(doc, { x: 70, y: 100.5 }, 2)?.id).toBe('pl');
    expect(pickPaperEntityAt(doc, { x: 210, y: 200 }, 2)?.id).toBe('pc');
    expect(pickPaperEntityAt(doc, { x: 55, y: 151 }, 2)?.id).toBe('note');
    expect(pickPaperEntityAt(doc, { x: 300, y: 300 }, 2)).toBeNull();
    // A model object at the same place is never picked from the sheet.
    expect(pickPaperEntityAt(doc, { x: 50, y: 0 }, 2)).toBeNull();
  });

  it('as in Model Space: a click adds, Shift+click adds or removes, a click on empty paper clears', () => {
    expect([...paperClickSelection(new Set(['a']), 'b', false)]).toEqual(['a', 'b']);
    expect([...paperClickSelection(new Set(['a']), 'a', false)]).toEqual(['a']);
    expect([...paperClickSelection(new Set(['a']), 'b', true)]).toEqual(['a', 'b']);
    expect([...paperClickSelection(new Set(['a', 'b']), 'a', true)]).toEqual(['b']);
    expect([...paperClickSelection(new Set(['a']), null, false)]).toEqual([]);
    expect([...paperClickSelection(new Set(['a']), null, true)]).toEqual(['a']);
  });

  it('ERASE of selected sheet objects removes them from the sheet, never from the model, and keeps locked ones', () => {
    const doc = sheetDoc();
    const res = startCommandInSpace('ERASE', doc, new Set(['note', 'lk']));
    expect(res.erasedEntities).toBeUndefined();
    const out = res.docPatch!(doc);
    expect(out.entities).toBe(doc.entities);
    expect(out.layouts[0].paperEntities!.map((e) => e.id)).toEqual(['pl', 'pc', 'lk', 'tb']);
    expect(res.logs?.join('\n')).toContain('from the sheet. (Ctrl+Z to undo.)');
    expect(res.logs?.join('\n')).toMatch(/locked/i);
  });

  it('ERASE verb-first: pick on the sheet, then Enter', () => {
    const doc = sheetDoc();
    const started = startCommandInSpace('ERASE', doc, new Set());
    expect(started.nextState?.mode).toBe('SELECT');
    const picked = handleCommandPointInSpace(started.nextState!, { x: 210, y: 200 }, doc, 2);
    const done = picked.docPatch ? picked : handleCommandInputInSpace(picked.nextState!, '', doc, null, 2);
    const out = done.docPatch!(doc);
    expect(out.entities).toBe(doc.entities);
    expect(out.layouts[0].paperEntities!.some((e) => e.id === 'pc')).toBe(false);
    expect(out.layouts[0].paperEntities!.length).toBe(4);
  });

  it('LIST of a sheet object reports it', () => {
    const doc = sheetDoc();
    const res = startCommandInSpace('LIST', doc, new Set(['note']));
    expect(res.logs?.join('\n')).toContain('REV B: hole moved');
  });

  it('the erase line is said for the sheet and translated', () => {
    expect(sheetEraseLine('ERASE: Deleted 2 objects. (Type OOPS to restore.)')).toBe('ERASE: Deleted 2 objects from the sheet. (Ctrl+Z to undo.)');
    expect(sheetEraseLine('ERASE: Deleted 1 object. (Type OOPS to restore.)')).toBe('ERASE: Deleted 1 object from the sheet. (Ctrl+Z to undo.)');
    expect(commandHistoryLine('ERASE: Deleted 2 objects from the sheet. (Ctrl+Z to undo.)', 'da')).toBe('ERASE: Slettede 2 objekter fra arket. (Ctrl+Z fortryder.)');
  });
});

type Step = { x: number; y: number } | string;

/** Run `name` on the active sheet of `doc` with clicks (paper mm) and typed answers, as the app does. */
function drive(doc: CadDocument, name: string | ActiveCommandState, steps: Step[]): CadDocument {
  let d = doc;
  const first = typeof name === 'string' ? startCommandInSpace(name, d, new Set()) : { nextState: name };
  if ('docPatch' in first && first.docPatch) d = first.docPatch(d);
  let st = first.nextState ?? null;
  for (const s of steps) {
    if (!st) break;
    const res = typeof s === 'string' ? handleCommandInputInSpace(st, s, d, null, 2) : handleCommandPointInSpace(st, s, d, 2);
    if (res.docPatch) d = res.docPatch(d);
    st = res.nextState ?? null;
  }
  return d;
}

/** The objects a command added to sheet 1, after checking that the model and the other sheet stayed as they were. */
function added(before: CadDocument, after: CadDocument): CadEntity[] {
  expect(after.entities).toBe(before.entities);
  expect(after.settings).toBe(before.settings);
  expect(after.layouts[1]).toBe(before.layouts[1]);
  const had = new Set(before.layouts[0].paperEntities!.map((e) => e.id));
  return after.layouts[0].paperEntities!.filter((e) => !had.has(e.id));
}

describe('Trin 2: write and draw on a sheet (paper mm, model never changed)', () => {
  it('the drawing commands run on the sheet; dimensions, hatch, tables and trim stay in the model', () => {
    const doc = sheetDoc();
    for (const c of ['LINE', 'PLINE', 'RECTANG', 'CIRCLE', 'TEXT', 'MTEXT', 'REVCLOUD', 'INSERT', 'PLACEBLOCK']) expect(runsOnSheet(doc, c), c).toBe(true);
    for (const c of ['DIMLINEAR', 'HATCH', 'TABLE', 'TRIM', 'EXTEND', 'OFFSET']) expect(runsOnSheet(doc, c), c).toBe(false);
  });

  it('LINE', () => {
    const doc = sheetDoc();
    const [l] = added(doc, drive(doc, 'LINE', [{ x: 10, y: 250 }, { x: 60, y: 250 }, '']));
    expect(l).toMatchObject({ type: 'line', p1: { x: 10, y: 250 }, p2: { x: 60, y: 250 } });
  });

  it('PLINE', () => {
    const doc = sheetDoc();
    const [p] = added(doc, drive(doc, 'PLINE', [{ x: 10, y: 250 }, { x: 60, y: 250 }, { x: 60, y: 270 }, '']));
    expect(p.type).toBe('polyline');
    expect(p.type === 'polyline' && p.vertices.length).toBe(3);
  });

  it('RECTANG', () => {
    const doc = sheetDoc();
    const [r] = added(doc, drive(doc, 'RECTANG', [{ x: 300, y: 40 }, { x: 380, y: 60 }]));
    expect(r.type === 'polyline' && r.closed && r.vertices.length).toBe(4);
  });

  it('CIRCLE', () => {
    const doc = sheetDoc();
    const [c] = added(doc, drive(doc, 'CIRCLE', [{ x: 300, y: 250 }, '15']));
    expect(c).toMatchObject({ type: 'circle', center: { x: 300, y: 250 }, radius: 15 });
  });

  it('TEXT is 3.5 mm high on the paper, whatever the model\'s units and text height', () => {
    const doc = sheetDoc();
    expect(doc.settings.textHeight).toBe(0.25);
    const started = startCommandInSpace('TEXT', doc, new Set());
    expect(started.nextState?.prompt).toContain(`Height=${PAPER_TEXT_HEIGHT_MM}`);
    const [t] = added(doc, drive(doc, 'TEXT', [{ x: 40, y: 280 }, '', '', 'REV C: NOTE', '']));
    expect(t).toMatchObject({ type: 'text', text: 'REV C: NOTE', height: PAPER_TEXT_HEIGHT_MM, position: { x: 40, y: 280 } });
  });

  it('REVCLOUD around a detail', () => {
    const doc = sheetDoc();
    const [c] = added(doc, drive(doc, 'REVCLOUD', [{ x: 100, y: 100 }, { x: 160, y: 100 }, { x: 160, y: 150 }, { x: 100, y: 150 }, '']));
    expect(c.type === 'polyline' && c.closed).toBe(true);
    expect(c.type === 'polyline' && c.vertices.some((v) => Math.abs(v.bulge ?? 0) > 0)).toBe(true);
  });

  it('INSERT and PLACEBLOCK place a block on the sheet', () => {
    const doc = sheetDoc();
    expect(startCommandInSpace('INSERT', doc, new Set()).openDialog).toBe('insert');
    const [b] = added(doc, drive(doc, createPlaceBlockCommandState('TB', 1, 1, 0), [{ x: 250, y: 120 }]));
    expect(b).toMatchObject({ type: 'insert', blockName: 'TB', position: { x: 250, y: 120 } });
  });

  it('MTEXT opens its dialog; the dialog places on the sheet view (paper mm, 3.5 mm) without a refusal', () => {
    const doc = sheetDoc();
    expect(startCommandInSpace('MTEXT', doc, new Set()).openDialog).toBe('mtext');
    expect(placementBlockedReason(doc)).toMatch(/Model tab/);
    const view = paperSpaceView(doc)!;
    expect(placementBlockedReason(view)).toBeNull();
    expect(view.settings.textHeight).toBe(PAPER_TEXT_HEIGHT_MM);
    expect(view.ucs).toEqual({ origin: { x: 0, y: 0 }, rotation: 0 });
  });

  it('a result made on the sheet is written to the sheet only (field values typed while placing a block)', () => {
    const doc = sheetDoc();
    const res = resultInSpace(doc, 'PLACEBLOCK', { nextState: null, docPatch: (d) => ({ ...d, entities: d.entities.filter((e) => e.id !== 'pc') }) });
    const out = res.docPatch!(doc);
    expect(out.entities).toBe(doc.entities);
    expect(out.layouts[0].paperEntities!.some((e) => e.id === 'pc')).toBe(false);
    expect(resultInSpace({ ...doc, activeSpace: 'model' }, 'PLACEBLOCK', res)).toBe(res);
  });

  it('a locked current layer acts on the sheet as in the model', () => {
    const doc = { ...sheetDoc(), currentLayer: 'LOCKED' };
    const onSheet = added(doc, drive(doc, 'LINE', [{ x: 10, y: 250 }, { x: 60, y: 250 }, ''])).length;
    const inModel = drive({ ...doc, activeSpace: 'model' }, 'LINE', [{ x: 10, y: 250 }, { x: 60, y: 250 }, '']).entities.length - doc.entities.length;
    expect(onSheet).toBe(inModel);
  });
});

/** Run `name` on the sheet with `selected` picked first (noun-first). */
function driveSelected(doc: CadDocument, name: string, selected: string[], steps: Step[]): CadDocument {
  let d = doc;
  const first = startCommandInSpace(name, d, new Set(selected));
  if (first.docPatch) d = first.docPatch(d);
  let st = first.nextState ?? null;
  for (const s of steps) {
    if (!st) break;
    const res = typeof s === 'string' ? handleCommandInputInSpace(st, s, d, null, 2) : handleCommandPointInSpace(st, s, d, 2);
    if (res.docPatch) d = res.docPatch(d);
    st = res.nextState ?? null;
  }
  return d;
}

const byId = (d: CadDocument, id: string) => d.layouts[0].paperEntities!.find((e) => e.id === id);

describe('Trin 3: move, copy, turn, grips and box selection on a sheet', () => {
  it('MOVE moves the selected sheet note by the two points, in paper mm', () => {
    const doc = sheetDoc();
    const out = driveSelected(doc, 'MOVE', ['note'], [{ x: 50, y: 150 }, { x: 70, y: 140 }]);
    expect(out.entities).toBe(doc.entities);
    expect(byId(out, 'note')).toMatchObject({ position: { x: 70, y: 140 } });
    expect(out.layouts[1]).toBe(doc.layouts[1]);
  });

  it('COPY makes a copy on the sheet and keeps the original', () => {
    const doc = sheetDoc();
    const out = driveSelected(doc, 'COPY', ['pc'], [{ x: 200, y: 200 }, { x: 200, y: 150 }, '']);
    expect(out.entities).toBe(doc.entities);
    const circles = out.layouts[0].paperEntities!.filter((e) => e.type === 'circle');
    expect(circles.map((c) => c.type === 'circle' && c.center.y).sort()).toEqual([150, 200]);
  });

  it('ROTATE turns the sheet line about the base point', () => {
    const doc = sheetDoc();
    const out = driveSelected(doc, 'ROTATE', ['pl'], [{ x: 20, y: 100 }, '90']);
    expect(out.entities).toBe(doc.entities);
    const l = byId(out, 'pl');
    expect(l?.type === 'line' && [Math.round(l.p2.x), Math.round(l.p2.y)]).toEqual([20, 200]);
  });

  it('a locked sheet object is not moved', () => {
    const doc = sheetDoc();
    const out = driveSelected(doc, 'MOVE', ['lk'], [{ x: 20, y: 60 }, { x: 40, y: 60 }]);
    expect(byId(out, 'lk')).toEqual(byId(doc, 'lk'));
    expect(out.entities).toBe(doc.entities);
  });

  it('box selection: window takes what is wholly inside, crossing what it touches, Shift adds and removes', () => {
    const doc = sheetDoc();
    const box = { minX: 10, minY: 90, maxX: 130, maxY: 160 };
    expect([...paperBoxSelection(doc, new Set(), box, false, false)].sort()).toEqual(['note', 'pl']);
    const small = { minX: 60, minY: 95, maxX: 70, maxY: 105 };
    expect([...paperBoxSelection(doc, new Set(), small, false, false)]).toEqual([]);
    expect([...paperBoxSelection(doc, new Set(), small, true, false)]).toEqual(['pl']);
    expect([...paperBoxSelection(doc, new Set(['pc', 'pl']), small, true, true)]).toEqual(['pc']);
    // Model objects are never part of a box drawn on the sheet.
    expect([...paperBoxSelection(doc, new Set(), { minX: -5, minY: -5, maxX: 105, maxY: 5 }, true, false)]).toEqual([]);
  });

  it('grips of selected sheet objects move them on the sheet only; locked objects have none', () => {
    const doc = sheetDoc();
    const grips = paperGrips(doc, new Set(['pl', 'lk']));
    expect(grips.length).toBeGreaterThan(0);
    expect(grips.every((g) => g.entityId === 'pl')).toBe(true);
    const end = grips.find((g) => Math.abs(g.point.x - 120) < 1e-9 && Math.abs(g.point.y - 100) < 1e-9)!;
    expect(paperGripGhost(doc, 'pl', end.gripId, { x: 140, y: 110 })).toMatchObject({ p2: { x: 140, y: 110 } });
    const out = sheetGripMove('sheet-1', 'pl', end.gripId, { x: 140, y: 110 })(doc);
    expect(out.entities).toBe(doc.entities);
    expect(byId(out, 'pl')).toMatchObject({ p1: { x: 20, y: 100 }, p2: { x: 140, y: 110 } });
    // A grip of a locked object changes nothing.
    const lkGrip = paperGrips({ ...doc, layers: doc.layers.map((l) => ({ ...l, locked: false })) }, new Set(['lk']))[0];
    expect(sheetGripMove('sheet-1', 'lk', lkGrip.gripId, { x: 0, y: 0 })(doc)).toBe(doc);
  });
});

describe('surface finish symbols stay in Model Space', () => {
  const finishes = STANDARD_SYMBOL_LIBRARY.filter((s) => /^SURFACE-FINISH/.test(s.block.name)).map((s) => s.block);
  const others = STANDARD_SYMBOL_LIBRARY.filter((s) => !/^SURFACE-FINISH/.test(s.block.name)).map((s) => s.block);

  it.each(['in', 'ft', 'mm'] as const)('%s drawing: refused on a sheet, every other library block is placed there', (units) => {
    const doc = sheetDoc();
    doc.settings = { ...doc.settings, units };
    expect(finishes.length).toBeGreaterThan(0);
    for (const block of finishes) {
      expect(blockPlacesOnSheet(doc, block)).toBe(false);
      // A second definition with the same name gets a number in the drawing.
      expect(blockPlacesOnSheet(doc, { ...block, name: `${block.name}_2` })).toBe(false);
    }
    expect(others.filter((block) => !blockPlacesOnSheet(doc, block)).map((b) => b.name)).toEqual([]);
  });

  it('a surface finish copy already on a sheet is still copied with its size', () => {
    const doc = sheetDoc();
    const block = finishes[0];
    doc.blocks = { ...doc.blocks, [block.name]: block };
    doc.layouts = doc.layouts.map((l) => l.id !== doc.activeSpace ? l : { ...l, paperEntities: [...(l.paperEntities ?? []),
      { ...base, id: 'sf', type: 'insert', layer: '0', blockName: block.name, position: { x: 20, y: 20 }, scaleX: 4, scaleY: 4, rotation: 0 } as CadEntity] });
    const start = startCommandInSpace('COPY', doc, new Set(['sf']));
    const from = handleCommandPointInSpace(start.nextState!, { x: 0, y: 0 }, doc, 1);
    const to = handleCommandPointInSpace(from.nextState!, { x: 30, y: 0 }, doc, 1);
    const after = to.docPatch!(doc).layouts.find((l) => l.id === doc.activeSpace)!.paperEntities!;
    const copies = after.filter((e) => e.type === 'insert' && e.blockName === block.name);
    expect(copies.map((e) => (e as { scaleX: number }).scaleX)).toEqual([4, 4]);
  });

  it('INSERT, Insert a Copy and the symbol library all ask the same question before they place on a sheet', () => {
    const between = (from: string, to: string) => app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)));
    for (const path of [
      between('onInsertBlock={(', 'onStartPlaceBlock={('),
      between('onStartPlaceBlock={(', 'onStartPlaceSymbol={('),
      between("onStartCommandState={(state) => {", 'onWBlockExport='),
      between('const handleStartPlaceSymbol = useCallback(', 'const stableStringify'),
    ]) expect(path).toContain('!blockPlacesOnSheet(doc, ');
  });
});
