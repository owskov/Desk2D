import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type LayoutConfig } from '@core/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/index';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { applyOwnTitleBlockDefault } from './titleBlockDetect';
import { titleFieldIssues } from './titleBlockFile';
import { sheetHasOwnTitleArea } from './paperSheet';
import { paperPatch } from './paperSpaceView';

/**
 * papirrum-skriv §5.4.1: a note written at the bottom of a sheet lies in the strip of Desk2D's title block. That note
 * must not make Desk2D think the sheet has a title block of its own: Desk2D's title block stays on screen, in the file
 * and after opening the file again. A sheet from another program with its own title block keeps working as before.
 */
const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true } as const;
const NOTE = { ...base, id: 'rev-note', type: 'text', position: { x: 40, y: 18 }, text: 'REV B: HOLE MOVED', height: 3.5, rotation: 0 } as CadEntity;
const FOREIGN = [
  { ...base, id: 'f1', type: 'polyline', closed: true, vertices: [{ x: 230, y: 10 }, { x: 410, y: 10 }, { x: 410, y: 50 }, { x: 230, y: 50 }] },
  { ...base, id: 'f2', type: 'text', position: { x: 235, y: 30 }, text: 'CARIMBO', height: 4, rotation: 0 },
] as CadEntity[];

const textOf = (e: CadEntity) => (e.type === 'text' ? e.text : '');

/** A Desk2D sheet with its title block and filled fields; the note is written on it as the sheet commands do. */
function sheetWithNote(units: 'mm' | 'in' = 'mm', paper: CadEntity[] = []): CadDocument {
  const doc = createBlankDocument('Sheet note', units);
  const layout: LayoutConfig = {
    ...doc.layouts[0],
    showTitleBlock: true,
    title: 'PUMP BRACKET',
    drawingNumber: 'D-100',
    revision: 'B',
    paperEntities: paper,
  };
  const onSheet: CadDocument = { ...doc, layouts: [layout, ...doc.layouts.slice(1)], activeSpace: layout.id };
  return paperPatch(layout.id, (v) => ({ ...v, entities: [...v.entities, NOTE] }))(onSheet);
}

describe('papirrum-skriv: a note at the bottom of a sheet keeps Desk2D\'s title block', () => {
  it('the sheet remembers that the strip holds the user\'s note, and only then', () => {
    const doc = sheetWithNote();
    expect(doc.layouts[0].keepTitleBlock).toBe(true);
    expect(sheetHasOwnTitleArea(doc, doc.layouts[0])).toBe(false);
    // With the title block switched off the note counts again, as before.
    expect(sheetHasOwnTitleArea(doc, { ...doc.layouts[0], showTitleBlock: false })).toBe(true);
    // A note higher up on the paper changes nothing.
    const high = paperPatch(doc.layouts[1].id, (v) => ({ ...v, entities: [{ ...NOTE, position: { x: 40, y: 150 } }] }))({ ...doc, activeSpace: doc.layouts[1].id });
    expect(high.layouts[1].keepTitleBlock).toBeUndefined();
  });

  it('a sheet that already has its own title block in the strip is not marked', () => {
    const doc = sheetWithNote('mm', FOREIGN);
    expect(doc.layouts[0].keepTitleBlock).toBeUndefined();
    expect(sheetHasOwnTitleArea(doc, doc.layouts[0])).toBe(true);
    expect(titleFieldIssues(doc).map((i) => i.kind)).toEqual(['ownTitleBlock']);
  });

  it('gives no "own title block" warning for the note', () => {
    expect(titleFieldIssues(sheetWithNote())).toEqual([]);
  });

  it.each(['mm', 'in'] as const)('DXF (%s): the title block is written and still on after opening', (units) => {
    const doc = sheetWithNote(units);
    const text = writeDxf(doc);
    expect(text).toContain('DESK2D_TITLEBLOCK');
    const back = parseDxf(text, 'note.dxf');
    const sheet = back.layouts.find((l) => l.name === doc.layouts[0].name)!;
    expect(sheet.showTitleBlock).toBe(true);
    expect(sheet.keepTitleBlock).toBe(true);
    expect(sheetHasOwnTitleArea(back, sheet)).toBe(false);
    expect(sheet.paperEntities?.map(textOf)).toContain(textOf(NOTE));
    expect(back.entities.map(textOf)).not.toContain(textOf(NOTE));
  });

  it.each(['mm', 'in'] as const)('DWG (%s): the title block is written and still on after opening', async (units) => {
    const doc = sheetWithNote(units);
    const { bytes } = serializeDrawingDwg(doc);
    expect(new TextDecoder('latin1').decode(bytes)).toContain('DESK2D_TITLEBLOCK');
    const back = (await parseDwg(bytes, 'note.dwg')).doc;
    const sheet = back.layouts.find((l) => l.name === doc.layouts[0].name)!;
    expect(sheet.showTitleBlock).toBe(true);
    expect(sheetHasOwnTitleArea(back, sheet)).toBe(false);
    expect(sheet.paperEntities?.map(textOf)).toContain(textOf(NOTE));
    expect(back.entities.map(textOf)).not.toContain(textOf(NOTE));
    // The importer's "own title block" default leaves it on.
    applyOwnTitleBlockDefault(back, back.layouts);
    expect(sheet.showTitleBlock).toBe(true);
  });

  it('F2D: the title block stays on and the note stays on the sheet', () => {
    const doc = sheetWithNote();
    const back = deserializeProject(serializeProject(doc), 'note.f2d');
    expect(back.layouts[0].showTitleBlock).toBe(true);
    expect(back.layouts[0].keepTitleBlock).toBe(true);
    expect(back.layouts[0].paperEntities?.map((e) => e.id)).toEqual(['rev-note']);
    expect(back.entities.length).toBe(doc.entities.length);
  });
});
