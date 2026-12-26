import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, getDocumentSceneIndex, makeBaseProps, overkillDocument, type CadDocument, type CadEntity } from '@core/index';
import { commandHistoryLine } from '@core/commandDisplay';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from '@core/i18n';
import { deserializeProject, serializeProject } from '../libs/export/projectIO';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.map(loadAppLanguage));
});

const origin = { x: 0, y: 0 };
function drawing(...xs: number[]) {
  const doc = createBlankDocument();
  doc.entities = xs.map((x, i) => ({ ...makeBaseProps(doc), type: 'circle', id: String(i), center: { x, y: 0 }, radius: 2 }));
  return doc;
}

function base(doc: CadDocument, cmd: 'MIRROR' | 'COPY' | 'ROTATE', ids: string[]) {
  const start = startCommand(cmd, doc, new Set(ids));
  return handleCommandPoint(start.nextState!, origin, doc, 2).nextState!;
}

function mirror(doc: CadDocument, ids = ['0'], answer = 'N') {
  const axis = handleCommandPoint(base(doc, 'MIRROR', ids), { x: 0, y: 10 }, doc, 2);
  return handleCommandInput(axis.nextState!, answer, doc, null, 2);
}

describe('overlapping copies', () => {
  it('keeps both mirrored holes, reports them in one line and saves all ten objects', () => {
    const doc = drawing(-10, 10, 30, 40, 50, 60, 70, 80);
    const result = mirror(doc, ['0', '1'], '');
    const next = result.docPatch!(doc);
    expect(next.entities.slice(0, 8)).toEqual(doc.entities);
    expect(next.entities.slice(8).map(e => e.type === 'circle' && e.center.x)).toEqual([10, -10]);
    expect(deserializeProject(serializeProject(next)).entities).toHaveLength(10);
    expect(result.pushUndo).toBe(true);
    expect(result.logs).toEqual(['MIRROR: 2 copies lie exactly on top of existing objects. Press Ctrl+Z to undo.']);
    expect(commandHistoryLine(result.logs![0], 'da')).toBe('MIRROR: 2 kopier ligger præcis oven på eksisterende objekter. Ctrl+Z fortryder.');
  });

  it('counts each matching copy once, including unselected targets, with OVERKILL tolerance and style', () => {
    const doc = drawing(-10, -20, 10.0009, 10, 20.0011);
    expect(mirror(doc, ['0', '1']).logs?.[0]).toMatch(/^MIRROR: 1 copy .*Ctrl\+Z/);
    doc.entities[3].visible = false;
    expect(mirror(doc, ['0', '1']).logs?.[0]).toMatch(/^MIRROR: 1 copy /);
    doc.entities[2].layer = 'Other';
    expect(mirror(doc, ['0', '1']).logs).toEqual(['MIRROR: Mirrored 2 object(s).']);
    doc.entities[2].layer = doc.entities[0].layer;
    doc.entities[2].color = '#ff0000';
    expect(mirror(doc).logs).toEqual(['MIRROR: Mirrored 1 object(s).']);
  });

  it('does not inspect distant geometry for a duplicate after the scene has been indexed', () => {
    const doc = drawing(-10, 10, ...Array.from({ length: 9998 }, (_, i) => 100 + i * 10));
    getDocumentSceneIndex(doc);
    let reads = 0;
    for (const e of doc.entities.slice(2)) {
      if (e.type !== 'circle') continue;
      const center = e.center;
      Object.defineProperty(e, 'center', { get() { reads++; return center; } });
    }
    expect(mirror(doc).logs?.[0]).toMatch(/^MIRROR: 1 copy /);
    expect(reads).toBe(0);
  });

  it('does not warn for erase, a clear destination, or copies only coincident with each other', () => {
    expect(mirror(drawing(-10, 10), ['0', '1'], 'Y').logs).toEqual(['MIRROR: Mirrored 2 object(s) (source erased).']);
    expect(mirror(drawing(-10)).logs).toEqual(['MIRROR: Mirrored 1 object(s).']);
    expect(mirror(drawing(-10, -10), ['0', '1']).logs).toEqual(['MIRROR: Mirrored 2 object(s).']);
  });

  it('recognises reversed lines and closed contours but excludes partial overlaps, text and inserts', () => {
    const doc = drawing();
    const props = makeBaseProps(doc);
    doc.entities = [
      { ...props, id: 'a', type: 'line', p1: { x: -5, y: 0 }, p2: { x: 5, y: 0 } },
      { ...props, id: 'b', type: 'line', p1: { x: -5, y: 1 }, p2: { x: 6, y: 1 } },
      { ...props, id: 'p', type: 'polyline', vertices: [{ x: -2, y: 0 }, { x: 2, y: 0 }, { x: 0, y: 2 }], closed: true },
      { ...props, id: 't', type: 'text', position: origin, height: 2, align: 'center', text: 'X', rotation: 0.4 },
      { ...props, id: 'i', type: 'insert', blockName: 'A', position: origin, scaleX: 1, scaleY: 1, rotation: 0.4 },
    ];
    expect(mirror(doc, ['a', 'b', 'p', 't', 'i']).logs?.[0]).toMatch(/^MIRROR: 2 copies /);
  });

  it('checks zero-distance COPY and both ROTATE copy paths without changing the undo contract', () => {
    const doc = drawing(5);
    const rotate = base(doc, 'ROTATE', ['0']);
    const copyMode = handleCommandInput(rotate, 'C', doc, null, 2).nextState!;
    for (const result of [
      handleCommandPoint(base(doc, 'COPY', ['0']), origin, doc, 2),
      handleCommandInput(copyMode, '360', doc, null, 2),
      handleCommandPoint(copyMode, { x: 10, y: 0 }, doc, 2),
    ]) {
      expect(result.pushUndo).toBe(true);
      expect(result.docPatch!(doc).entities).toHaveLength(2);
      expect(result.logs?.[0]).toMatch(/^(COPY|ROTATE): 1 copy .*Ctrl\+Z/);
    }
    expect(handleCommandInput(rotate, '360', doc, null, 2).logs?.[0]).not.toContain('Ctrl+Z');
    expect(handleCommandInput(copyMode, '90', doc, null, 2).logs?.[0]).not.toContain('Ctrl+Z');
  });

  it('uses the same point and arc rules as OVERKILL', () => {
    const doc = drawing();
    const props = makeBaseProps(doc);
    const arc = { ...props, type: 'arc' as const, center: origin, radius: 20, startAngle: 1, endAngle: 2 };
    const entities: CadEntity[] = [{ ...props, id: 'p', type: 'point', position: origin }, { ...arc, id: 'arc' }];
    doc.entities = entities;
    const result = handleCommandPoint(base(doc, 'COPY', ['p', 'arc']), origin, doc, 2);
    expect(overkillDocument(result.docPatch!(doc)).removedCount).toBe(2);
    expect(result.logs?.[0]).toMatch(/^COPY: 2 copies /);
  });

  it('renders the count and undo hint in every UI language', () => {
    const lines = [mirror(drawing(0)), mirror(drawing(-10, 10), ['0', '1'])];
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      for (const [i, result] of lines.entries()) {
        const line = result.logs![0];
        const shown = commandHistoryLine(line, lang);
        if (lang !== 'en') expect(shown, lang).not.toBe(line);
        expect(shown, lang).toContain(String(i + 1));
        expect(shown, lang).toMatch(/(Ctrl|Strg)\+Z/);
      }
    }
  });
});
