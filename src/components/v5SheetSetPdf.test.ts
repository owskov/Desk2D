import { describe, expect, it } from 'vitest';
import { createBlankDocument, enterBlockEditorSession, makeBaseProps, type CadDocument } from '@core/index';
import { createSheetSetProject, parseSheetSet, publishSheetSetToPdf, serializeSheetSet, type SheetSetProject } from '@export/sheetSetOps';
import { resolveSheetSetOutput } from './v5SheetSetPdf';

function fixture() {
  const savedDoc = createBlankDocument('Frame');
  const triangle = createBlankDocument('Triangle');
  const line = (color: string, x: number, y: number, u: number, v: number) => ({
    ...makeBaseProps(savedDoc), type: 'line' as const, color, colorTrueColor: true,
    p1: { x, y }, p2: { x: u, y: v },
  });
  savedDoc.entities = [
    line('#174db3', 0, 0, 180, 0), line('#174db3', 180, 0, 180, 70),
    line('#174db3', 180, 70, 0, 70), line('#174db3', 0, 70, 0, 0),
    line('#174db3', 90, 0, 90, 70),
  ];
  savedDoc.blocks.CROSS = {
    name: 'CROSS', basePoint: { x: 0, y: 0 },
    entities: [line('#ba2032', 0, 0, 40, 40), line('#ba2032', 40, 0, 0, 40)],
  };
  triangle.entities = [
    line('#18743b', 0, 0, 90, 0), line('#18743b', 90, 0, 45, 65), line('#18743b', 45, 65, 0, 0),
  ];
  savedDoc.layouts = savedDoc.layouts.map((layout, i) => ({
    ...layout, name: 'Plan ' + (i + 1), showTitleBlock: false, monochrome: false,
  }));
  triangle.layouts = [{ ...savedDoc.layouts[0], name: 'Triangle plan' }];
  const canvas = { ...savedDoc, entities: enterBlockEditorSession(savedDoc, 'CROSS')!.editingEntities };
  const session = { savedDoc, dirty: false, undoStack: [savedDoc], redoStack: [] };
  const set = (doc: CadDocument) => createSheetSetProject('Plans', [
    { fileName: 'Frame.f2d', doc }, { fileName: 'Triangle.f2d', doc: triangle },
  ]);
  return { savedDoc, canvas, session, triangle, project: set(canvas), normal: set(savedDoc) };
}

// Compare the actual vector content in page order, independently of PDF metadata.
function pages(project: SheetSetProject) {
  const pdf = new TextDecoder('latin1').decode(publishSheetSetToPdf(project, { includeLayers: true }));
  const objects = new Map([...pdf.matchAll(/^(\d+) 0 obj\n(.*?)\nendobj/gms)].map(m => [m[1], m[2]]));
  const kids = pdf.match(/\/Kids \[(.*?)\]/)![1];
  return [...kids.matchAll(/(\d+) 0 R/g)].map(([, id]) => {
    const ref = objects.get(id)!.match(/\/Contents (\d+) 0 R/)![1];
    return objects.get(ref)!;
  });
}

describe('V5 combined drawing PDF during block editing', () => {
  it('uses the in-memory model on both live layouts and keeps the added file with a shared layout id', () => {
    const { savedDoc, canvas, session, triangle, project, normal } = fixture();
    const before = structuredClone({ canvas, session, project });
    expect(resolveSheetSetOutput(normal, savedDoc, null, 'Frame.f2d')).toBe(normal);
    const source = resolveSheetSetOutput(project, canvas, session, 'Frame.f2d');
    if (typeof source === 'string') throw new Error(source);
    expect(source.sheets[0].doc).toBe(savedDoc);
    expect(source.sheets[1].doc).toBe(savedDoc);
    expect(source.sheets[2].doc).toBe(triangle);
    const content = pages(source);
    expect(content.map(page => page.match(/ l S/g)?.length)).toEqual([5, 5, 3]);
    expect(content).toEqual(pages(normal));
    expect(content[0]).not.toEqual(content[1]); // A3 and A4
    expect({ canvas, session, project }).toEqual(before);
  });

  it('embeds the drawing in a saved set so it publishes correctly from another tab', () => {
    const { canvas, session, project, normal } = fixture();
    const source = resolveSheetSetOutput(project, canvas, session, 'Frame.f2d');
    if (typeof source === 'string') throw new Error(source);
    const reopened = parseSheetSet(serializeSheetSet(source));
    expect(reopened.sheets.map(s => s.doc.entities)).toEqual(normal.sheets.map(s => s.doc.entities));
    expect(pages(reopened)).toEqual(pages(normal));
    expect(project.sheets[0].doc).toBe(canvas);
  });

  it('refuses unsaved block changes without committing them or altering history', () => {
    const { canvas, session, project } = fixture();
    session.dirty = true;
    canvas.entities.pop();
    const before = structuredClone({ canvas, session, project });
    expect(resolveSheetSetOutput(project, canvas, session, 'Frame.f2d')).toBe('dirty');
    expect({ canvas, session, project }).toEqual(before);
  });

  it('rejects a missing, mismatched or isolated source and an ambiguous detached copy', () => {
    const { canvas, savedDoc, session, project, triangle } = fixture();
    for (const candidate of [undefined, canvas, triangle, { ...savedDoc, id: 'other' }]) {
      const state = { ...session, savedDoc: candidate as CadDocument };
      expect(resolveSheetSetOutput(project, canvas, state, 'Frame.f2d')).toBe('unverified');
    }
    project.sheets[1].doc = { ...canvas };
    expect(resolveSheetSetOutput(project, canvas, session, 'Frame.f2d')).toBe('unverified');
  });

  it('requires a unique matching layout on every active sheet, even after reordering', () => {
    const { canvas, session, project, savedDoc } = fixture();
    project.sheets.reverse();
    const resolve = () => resolveSheetSetOutput(project, canvas, session, 'Frame.f2d');
    const source = resolve();
    if (typeof source === 'string') throw new Error(source);
    expect(source.sheets.map(s => s.id)).toEqual(project.sheets.map(s => s.id));
    const second = savedDoc.layouts[1];
    savedDoc.layouts[1] = { ...second, name: 'Different' };
    expect(resolve()).toBe('unverified');
    savedDoc.layouts.pop();
    expect(resolve()).toBe('unverified');
    savedDoc.layouts.push(second, { ...second });
    expect(resolve()).toBe('unverified');
  });

  it('leaves sets of other files alone even with pending block edits', () => {
    const { canvas, session, project } = fixture();
    project.sheets = project.sheets.slice(2);
    expect(resolveSheetSetOutput(project, canvas, { ...session, dirty: true }, 'Frame.f2d')).toBe(project);
  });
});
