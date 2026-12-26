import { describe, expect, it } from 'vitest';
import { createBlankDocument, getInsertAttributeRows, type BlockDefinition, type CadDocument, type InsertEntity, type TextEntity } from '@core/index';
import {
  applyPlaceBlockFieldValues,
  computeCommandPreview,
  createPlaceBlockCommandState,
  handleCommandInput,
  handleCommandPoint,
  PLACEBLOCK_FIELD_VALUES,
  type ActiveCommandState,
  type CommandActionResult,
} from './commandRunner';
import { createAttDefPlaceState } from './blockXrefCommands';
import { bomToCsv, buildBom } from '@core/compareDataQa';
import { commandHistoryLine } from '@core/commandDisplay';

/**
 * insert-feltvaerdier-01 (K1): INSERT gave every copy the default values without asking. Measured in AutoCAD LT 2027:
 * -INSERT asks each non-constant field (also a hidden one) with its default, and Enter keeps the default.
 */

const SKILT: BlockDefinition = {
  name: 'SKILT',
  basePoint: { x: 0, y: 0 },
  entities: [{ id: 'l1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true, p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 } }],
  attDefs: [
    { tag: 'NR', prompt: 'Room number', defaultValue: 'Rum 101', position: { x: 10, y: 20 }, height: 2.5 },
    { tag: 'PART', prompt: 'Part number', defaultValue: 'P-7', position: { x: 10, y: 10 }, height: 2.5, invisible: true },
    { tag: 'MAKER', prompt: '', defaultValue: 'ACME', position: { x: 10, y: 0 }, height: 2.5, constant: true },
  ],
};

function drawing(): CadDocument {
  const doc = createBlankDocument('t', 'mm');
  return { ...doc, blocks: { ...doc.blocks, SKILT } };
}
const apply = (doc: CadDocument, res: CommandActionResult) => (res.docPatch ? res.docPatch(doc) : doc);
const copies = (doc: CadDocument) => doc.entities.filter((e): e is InsertEntity => e.type === 'insert').map((e) => e.attributes);

describe('INSERT asks for the field values of each copy', () => {
  it('the first copy gets the values typed in the dialog, each further copy opens the value box at it', () => {
    let doc = drawing();
    const st = createPlaceBlockCommandState('SKILT', 1, 1, 0, undefined, { values: { NR: 'Rum 7', PART: 'P-9' }, ask: true });
    const first = handleCommandPoint(st, { x: 100, y: 100 }, doc, 1);
    expect(first.pushUndo).toBe(true);
    doc = apply(doc, first);
    expect(copies(doc)).toEqual([{ NR: 'Rum 7', PART: 'P-9' }]);
    expect(getInsertAttributeRows(doc.entities[0] as InsertEntity, doc).find((r) => r.name === 'MAKER')?.value).toBe('ACME');
    expect(first.nextState?.mode).toBe('PLACE');

    // Second copy: placed with the last values (Enter keeps them), and the box asks for this copy.
    const second = handleCommandPoint(first.nextState!, { x: 200, y: 100 }, doc, 1);
    doc = apply(doc, second);
    const placedId = (doc.entities[1] as InsertEntity).id;
    expect(second.nextState?.mode).toBe(PLACEBLOCK_FIELD_VALUES);
    expect(second.nextState?.entityIds).toEqual([placedId]);
    expect(copies(doc)[1]).toEqual({ NR: 'Rum 7', PART: 'P-9' });

    // Typed in the box: part of the placement's undo step, the constant field is never changed.
    const typed = applyPlaceBlockFieldValues(second.nextState!, { NR: 'Rum 8', MAKER: 'Other' });
    expect(typed.pushUndo).toBe(false);
    expect(typed.amendsLastStep).toBe(true);
    doc = apply(doc, typed);
    expect(copies(doc)).toEqual([
      { NR: 'Rum 7', PART: 'P-9' },
      { NR: 'Rum 8', PART: 'P-9' },
    ]);
    expect(getInsertAttributeRows(doc.entities[1] as InsertEntity, doc).find((r) => r.name === 'MAKER')?.value).toBe('ACME');
    expect(typed.nextState?.mode).toBe('PLACE');

    // The ghost at the cursor shows the values the next copy gets.
    const ghost = computeCommandPreview(typed.nextState!, { x: 300, y: 100 }, doc).entities[0] as InsertEntity;
    expect(ghost.attributes).toEqual({ NR: 'Rum 8', PART: 'P-9' });

    // The next copy starts from the last values.
    const third = handleCommandPoint(typed.nextState!, { x: 300, y: 100 }, doc, 1);
    doc = apply(doc, third);
    expect(copies(doc)[2]).toEqual({ NR: 'Rum 8', PART: 'P-9' });
  });

  it('a click while the box is open places the next copy, an empty Enter keeps the values, ASK turns the box off', () => {
    let doc = drawing();
    let st = createPlaceBlockCommandState('SKILT', 1, 1, 0, undefined, { values: {}, ask: true });
    for (const x of [0, 100]) {
      const r = handleCommandPoint(st, { x, y: 0 }, doc, 1);
      doc = apply(doc, r);
      st = r.nextState!;
    }
    expect(st.mode).toBe(PLACEBLOCK_FIELD_VALUES);
    // Clicking on: the next copy, box at it.
    const click = handleCommandPoint(st, { x: 200, y: 0 }, doc, 1);
    doc = apply(doc, click);
    expect(click.nextState?.mode).toBe(PLACEBLOCK_FIELD_VALUES);
    expect(click.nextState?.entityIds).toEqual([doc.entities[2].id]);
    // An empty Enter on the command line keeps the values and goes on placing (it does not end the command).
    const enter = handleCommandInput(click.nextState!, '', doc, null, 1);
    expect(enter.nextState?.mode).toBe('PLACE');
    expect(enter.docPatch).toBeUndefined();
    // Off: further copies get the last values without a box.
    const off = handleCommandInput(enter.nextState!, 'ASK', doc, null, 1);
    expect(off.nextState?.blockValues?.ask).toBe(false);
    const quiet = handleCommandPoint(off.nextState!, { x: 300, y: 0 }, doc, 1);
    expect(quiet.nextState?.mode).toBe('PLACE');
    expect(copies(apply(doc, quiet))).toHaveLength(4);
    // The box's own "ask" tick works the same way.
    const stop = applyPlaceBlockFieldValues(click.nextState!, { NR: 'X' }, true);
    expect(stop.nextState?.blockValues).toEqual({ values: { NR: 'X' }, ask: false });
  });

  it('a block with only constant or preset fields never opens the box; the symbol library way never asks', () => {
    let doc = drawing();
    doc = {
      ...doc,
      blocks: {
        ...doc.blocks,
        FIXED: { ...SKILT, name: 'FIXED', attDefs: [SKILT.attDefs![2], { ...SKILT.attDefs![0], otherFlags: 8 }] },
      },
    };
    let st = createPlaceBlockCommandState('FIXED', 1, 1, 0, undefined, { values: {}, ask: true });
    for (const x of [0, 100, 200]) {
      const r = handleCommandPoint(st, { x, y: 0 }, doc, 1);
      doc = apply(doc, r);
      st = r.nextState!;
      expect(st.mode).toBe('PLACE');
    }
    // Symbol library / plain Insert a Copy: no blockValues, defaults as before, no box.
    let lib: ActiveCommandState = { ...createPlaceBlockCommandState('SKILT'), fromSymbolLibrary: true };
    for (const x of [0, 100]) {
      const r = handleCommandPoint(lib, { x, y: 300 }, doc, 1);
      doc = apply(doc, r);
      lib = r.nextState!;
      expect(lib.mode).toBe('PLACE');
    }
    expect(copies(doc).slice(-1)).toEqual([{ NR: 'Rum 101', PART: 'P-7' }]);
    const lastIns = doc.entities.filter((e): e is InsertEntity => e.type === 'insert').slice(-1)[0];
    expect(getInsertAttributeRows(lastIns, doc).find((r) => r.name === 'MAKER')?.value).toBe('ACME');
  });
});

describe('ATTDEF without a block', () => {
  it('places a free field on the drawing shown as its name, then chains NAME=value with spaces', () => {
    let doc = createBlankDocument('t', 'mm');
    const st = createAttDefPlaceState('', { tag: 'NR', prompt: 'Room number', defaultValue: 'Rum 101', height: 2.5 }, undefined, { free: true });
    const placed = handleCommandPoint(st, { x: 10, y: 20 }, doc, 1);
    expect(placed.pushUndo).toBe(true);
    doc = apply(doc, placed);
    const t = doc.entities[0] as TextEntity;
    expect(t).toMatchObject({ type: 'text', text: 'NR', height: 2.5, position: { x: 10, y: 20 }, attDef: { tag: 'NR', prompt: 'Room number', defaultValue: 'Rum 101' } });
    expect(placed.nextState?.mode).toBe('NEXT_TAG');
    const next = handleCommandInput(placed.nextState!, 'NAVN=Kontor 3', doc, null, 1);
    const second = handleCommandPoint(next.nextState!, { x: 10, y: 10 }, doc, 1);
    doc = apply(doc, second);
    expect((doc.entities[1] as TextEntity).attDef).toMatchObject({ tag: 'NAVN', defaultValue: 'Kontor 3' });
    expect((doc.entities[1] as TextEntity).text).toBe('NAVN');
  });
});

describe('the values typed at placement reach the parts list and its CSV', () => {
  it('BOM rows and CSV show each copy with its own values', () => {
    let doc = drawing();
    let st = createPlaceBlockCommandState('SKILT', 1, 1, 0, undefined, { values: { NR: 'Rum 7' }, ask: true });
    let r = handleCommandPoint(st, { x: 0, y: 0 }, doc, 1);
    doc = apply(doc, r);
    r = handleCommandPoint(r.nextState!, { x: 100, y: 0 }, doc, 1);
    doc = apply(doc, r);
    r = applyPlaceBlockFieldValues(r.nextState!, { NR: 'Rum 8', PART: 'P-10' });
    doc = apply(doc, r);
    const bom = buildBom(doc, { includeHidden: true });
    const rows = bom.rows.map((row) => [row.values['attr:NR'], row.values['attr:PART'], row.values['attr:MAKER'], row.values.qty]);
    expect(rows).toEqual(expect.arrayContaining([['Rum 7', 'P-7', 'ACME', 1], ['Rum 8', 'P-10', 'ACME', 1]]));
    const csv = bomToCsv(bom, ['name', 'qty', 'attr:NR', 'attr:PART'], ';');
    expect(csv).toContain('Rum 7');
    expect(csv).toContain('Rum 8');
    expect(csv).toContain('P-10');
  });
});

describe('the free-field prompts in the history', () => {
  it('show in the UI language when they are echoed into the history', () => {
    const doc = createBlankDocument('t', 'mm');
    const st = createAttDefPlaceState('', { tag: 'NR', prompt: 'Room', defaultValue: 'Rum 1', height: 2.5 }, undefined, { free: true });
    expect(commandHistoryLine(st.prompt, 'da')).toBe('ATTDEF: Klik, hvor feltet "NR" skal stå på tegningen (Esc = annullér):');
    const placed = handleCommandPoint(st, { x: 1, y: 1 }, doc, 1);
    expect(commandHistoryLine(placed.nextState!.prompt, 'da')).toBe('ATTDEF: Næste felt: skriv NAME eller NAME=default, eller tryk Enter, når du er færdig:');
  });
});
