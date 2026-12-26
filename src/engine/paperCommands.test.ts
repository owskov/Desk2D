import { beforeAll, describe, expect, it } from 'vitest';
import { loadAppLanguage } from '@core/i18n';
import { createBlankDocument, type CadDocument, type CadEntity } from '@core/types';
import { mergePaperSpaceView, paperPatch, paperSpaceView, PAPER_TEXT_HEIGHT_MM } from '@core/paperSpaceView';
import { commandHistoryLine } from '@core/commandDisplay';
import {
  handleCommandInputInSpace,
  handleCommandPointInSpace,
  paperClickSelection,
  pickPaperEntityAt,
  runsOnSheet,
  sheetEraseLine,
  startCommandInSpace,
} from './paperCommands';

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
