import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createId,
  makeBaseProps,
  countDocumentZ,
  flattenDocument2DWithStats,
  overkillDocument,
  findZDriftEntityIds,
  SUPPORTED_APP_LANGUAGES,
  loadAppLanguage,
  type CadDocument,
} from './index';
import { overkillSummary, commandHistoryLine } from './commandDisplay';
import { startCommand } from '../../engine/commandRunner';

function makeZDoc(): CadDocument {
  const doc = createBlankDocument();
  const base = makeBaseProps(doc);
  doc.entities.push(
    { ...base, id: 'l_z50', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, importedZ: 50 },
    { ...base, id: 'l_z0', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...base, id: 'c_z30', type: 'circle', center: { x: 50, y: 50 }, radius: 10, importedZ: 30 },
    {
      ...base,
      id: 'pl_z15',
      type: 'polyline',
      vertices: [{ x: 0, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 40 }],
      closed: true,
      importedZ: 15,
    },
  );
  return doc;
}

describe('Point 13: FLATTEN clears importedZ and OVERKILL handles Z heights', () => {
  it('FLATTEN counts and removes importedZ in model and blocks in one Undo step', () => {
    const doc = makeZDoc();
    doc.blocks.B = {
      name: 'B',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...makeBaseProps(doc), id: createId(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, importedZ: 25 }],
    };
    expect(findZDriftEntityIds(doc).length).toBe(3);
    const counted = countDocumentZ(doc);
    expect(counted.zValues).toBe(4);
    expect(counted.objects).toBe(4);
    expect(counted.inBlocks).toBe(1);

    const res = startCommand('FLATTEN', doc, new Set());
    expect(res.pushUndo).toBe(true);
    expect(res.docPatch).toBeDefined();
    const flat = res.docPatch!(doc);
    expect(countDocumentZ(flat).zValues).toBe(0);
    expect(findZDriftEntityIds(flat)).toEqual([]);
    expect(flat.entities.every((e) => e.importedZ === undefined)).toBe(true);
    expect(flat.blocks.B.entities.every((e) => e.importedZ === undefined)).toBe(true);

    // After FLATTEN, OVERKILL removes the previously Z-separated duplicate line.
    const ok = overkillDocument(flat);
    expect(ok.removedCount).toBe(1);
    expect(ok.zSkipped).toBe(0);
    expect(ok.doc.entities).toHaveLength(3);
  });

  it('reports only the current result when FLATTEN runs again after removing imported heights', async () => {
    const doc = makeZDoc();
    const first = startCommand('FLATTEN', doc, new Set());
    expect(first.logs?.[0]).toContain('Removed 3 Z values from 3 objects');

    const again = startCommand('FLATTEN', first.docPatch!(doc), new Set());
    expect(again.docPatch).toBeUndefined();
    expect(again.pushUndo).toBe(false);
    const line = again.logs?.[0] ?? '';
    expect(line).toBe('FLATTEN: Nothing to flatten — no non-zero Z values found.');
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      const displayed = commandHistoryLine(line, lang);
      expect(displayed, lang).toMatch(/^FLATTEN.*Z/);
      expect(displayed, lang).not.toMatch(/DXF|DWG/i);
      if (lang !== 'en') expect(displayed, lang).not.toBe(line);
    }
  });

  it('OVERKILL cleans two lines at the same non-zero elevation', () => {
    const doc = createBlankDocument();
    const base = makeBaseProps(doc);
    doc.entities.push(
      { ...base, id: 'a', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, importedZ: 50 },
      { ...base, id: 'b', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, importedZ: 50 },
      { ...base, id: 'c', type: 'line', p1: { x: 0, y: 10 }, p2: { x: 100, y: 10 }, importedZ: 0 },
      { ...base, id: 'd', type: 'line', p1: { x: 0, y: 10 }, p2: { x: 100, y: 10 } },
    );
    const ok = overkillDocument(doc);
    expect(ok.removedCount).toBe(2);
    expect(ok.zSkipped).toBe(0);
    expect(ok.doc.entities).toHaveLength(2);
  });

  it('OVERKILL keeps lines at different elevations separate, reports zSkipped, and mentions FLATTEN in all 13 languages', async () => {
    const doc = makeZDoc();
    const res = startCommand('OVERKILL', doc, new Set());
    expect(res.pushUndo).toBe(false);
    const line = res.logs?.[0] ?? '';
    expect(line).toMatch(/1 object was skipped because of height \(Z\) — run FLATTEN first\./);

    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      const one = commandHistoryLine(
        `OVERKILL (whole drawing): ${overkillSummary(0, 0, 4, 'en', 0, 1)}`,
        lang,
      );
      const many = commandHistoryLine(
        `OVERKILL (whole drawing): ${overkillSummary(1, 0, 5, 'en', 1, 2)}`,
        lang,
      );
      expect(one, `${lang} one`).toContain('FLATTEN');
      expect(many, `${lang} many`).toContain('FLATTEN');
      if (lang !== 'en') {
        expect(one, `${lang} translated`).not.toContain('because of height');
        expect(many, `${lang} translated`).not.toContain('because of height');
      }
    }
  });
});
