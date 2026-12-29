import { describe, expect, it } from 'vitest';
import { parseDxf, writeDxf } from '@dxf/index';
import { coverPlate, floorPlan, line, makeDoc, rectLines } from '@core/cutPathCheck.fixtures';
import { loadAppLanguage } from '@core/i18n';
import { commandOutcomeText } from '@core/commandOutcomeText';
import { getPreExportCheck } from '@core/compareDataQa';
import { startCommand, handleCommandInput } from '../../engine/commandRunner';

const bracket = () => makeDoc([...rectLines(0, 0, 120, 70, 0.2), line({ x: 0, y: 0 }, { x: 120, y: 0 })]);

describe('AUDIT separates file errors from cutting geometry', () => {
  it.each([
    ['bracket', bracket(), 1, 1, 0, true],
    ['plate', coverPlate(), 8, 0, 0, true],
    ['plan', floorPlan(), 0, 0, 600, false],
    ['wiring', makeDoc(Array.from({ length: 14 }, (_, x) => line({ x: x * 3, y: 0 }, { x: x * 3, y: 30 }, '0'))), 0, 0, 28, false],
    ['closed', makeDoc(rectLines(0, 0, 30, 20)), 0, 0, 0, false],
    ['large gap', makeDoc(rectLines(0, 0, 30, 20, 1)), 0, 0, 2, true],
  ] as const)('%s DXF', (_, src, doubles, gaps, open, warn) => {
    const doc = parseDxf(writeDxf(src));
    const a = startCommand('AUDIT', doc, new Set());
    expect(a.docPatch).toBeUndefined();
    expect(a.pushUndo).toBe(false);
    expect(a.outcome?.summary).toContain('File structure');
    expect(a.outcome?.audit?.counts).toMatchObject({ doubles, gaps, open });
    expect(a.outcome?.tone === 'warn').toBe(warn);
    expect(a.logs).toContain(a.outcome?.summary);
    const pre = getPreExportCheck(doc);
    expect(pre.find(c => c.key === 'openEnds')?.count).toBe(gaps + open);
    expect(pre.find(c => c.key === 'doublePaths')?.count).toBe(doubles);
  });

  it('translates both drawing and selection results in every UI language', async () => {
    const doc = bracket();
    for (const lang of ['da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'] as const) {
      await loadAppLanguage(lang);
      for (const ids of [new Set<string>(), new Set(doc.entities.map(e => e.id))]) {
        const result = startCommand('AUDIT', doc, ids).outcome!;
        const text = commandOutcomeText('AUDIT', result.summary, lang);
        expect(text, lang).not.toMatch(/File structure|Double paths|Small gaps|Open ends|selection|[{}]/);
        expect(text.match(/\d+/g)).toEqual(['0', '0', '1', '1', '0']);
      }
    }
  });

  it('carries the exact selection into cleanup, including the original path', () => {
    const src = bracket();
    const ids = new Set(src.entities.map(e => e.id));
    const doc = { ...src, entities: [...src.entities, ...rectLines(200, 0, 50, 30, 0.4)] };
    const a = startCommand('AUDIT', doc, ids);
    ids.clear();
    expect(a.outcome?.audit?.scopeIds).toEqual(src.entities.map(e => e.id));
    expect(a.outcome?.audit?.counts).toMatchObject({ doubles: 1, gaps: 1, open: 0 });
  });

  it('groups a safe repair and its confirmed deletion into one undo step', () => {
    const doc = makeDoc([line({ x: 0, y: 0 }, { x: 5, y: 0 }, 'missing'), line({ x: 0, y: 0 }, { x: 0, y: 0 })]);
    const a = startCommand('AUDIT', doc, new Set());
    const fixed = a.docPatch!(doc);
    expect(a.pushUndo).toBe(true);
    expect(fixed.entities[0].layer).toBe('0');
    const del = handleCommandInput(a.nextState!, 'DELETE', fixed, null, 1);
    expect(del.docPatch!(fixed).entities).toHaveLength(1);
    expect(del.amendsLastStep).toBe(true);
    expect(del.pushUndo).toBe(false);
    expect(doc.entities[0].layer).toBe('missing');
    expect(doc.entities).toHaveLength(2);
  });
});
