import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  flattenDocument2DWithStats,
  makeBaseProps,
  overkillDocument,
  purgeDocument,
  type CadEntity,
} from '@core/index';
import { startCommand } from './commandRunner';
import {
  findTextMatches,
  replaceAllTextMatches,
  replaceSingleTextMatch,
} from '../components/Wave1ToolPanels';
import { boundsToPaddedWindow, fitWindowAroundPanels, visiblePaneSpan } from '../libs/ui/fitAroundPanels';
import { classifyWorkspaceTier } from '../hooks/useWorkspaceLayout';
import { isToolPanelId } from '../components/ToolDock';

describe('Wave 1A UX core engine & helpers', () => {
  it('centres extents between flyouts without counting rails or pinned panels twice', () => {
    const left = { left: 34, right: 299 };
    const right = { left: 700, right: 990 };
    expect(visiblePaneSpan(34, 956, [left])).toEqual({ width: 691, offset: 132.5 });
    expect(visiblePaneSpan(34, 956, [right])).toEqual({ width: 666, offset: -145 });
    expect(visiblePaneSpan(34, 956, [left, right])).toEqual({ width: 401, offset: -12.5 });
    expect(visiblePaneSpan(299, 401, [left, right])).toEqual({ width: 401, offset: 0 });
    expect(visiblePaneSpan(34, 200, [left])).toEqual({ width: 200, offset: 0 });
  });

  it('distinguishes a clean result from missing input', () => {
    const doc = createBlankDocument('Empty');
    expect(startCommand('OVERKILL', doc, new Set()).executed).toBe(true);
    expect(startCommand('CUTLIST', doc, new Set()).outcome?.summary).toContain('closed');
    expect(startCommand('IMAGECLIP', doc, new Set()).outcome?.summary).toContain('IMAGEATTACH');
  });

  it('OVERKILL keeps one rectangle even when its twin starts on another corner or runs backwards', () => {
    const doc = createBlankDocument('Rectangles');
    const vertices = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 20 }, { x: 0, y: 20 }];
    const rect = { ...makeBaseProps(doc), type: 'polyline' as const, closed: true, vertices, id: 'original' };
    doc.entities = [
      rect, { ...rect, id: 'copy' },
      { ...rect, id: 'reverse', vertices: [vertices[1], vertices[0], vertices[3], vertices[2]] },
      { ...rect, id: 'open', closed: false }, { ...rect, id: 'wide', width: 1 },
      { ...rect, id: 'arc', vertices: [{ ...vertices[0], bulge: 0.1 }, ...vertices.slice(1)] },
      { ...rect, id: 'styled', ltscale: 2 }, { ...rect, id: 'part', cutListMeta: { partName: 'Panel' } },
    ];
    const scoped = overkillDocument(doc, 1e-3, new Set(['copy', 'reverse']));
    expect(scoped.removedEntities.map(e => e.id)).toEqual(['reverse']);
    const result = startCommand('OVERKILL', doc, new Set());
    expect(result.outcome?.removedEntities?.map(e => e.id)).toEqual(['copy', 'reverse']);
    const next = result.docPatch!(doc);
    expect(next.entities).toEqual([rect, ...doc.entities.slice(3)]);
    expect(startCommand('OVERKILL', next, new Set()).docPatch).toBeUndefined();
  });

  it('overkillDocument supports selection scope and returns removedEntities + mergedIds', () => {
    const doc = createBlankDocument('OverkillScope');
    const l1: CadEntity = { ...makeBaseProps(doc), id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } };
    const l2: CadEntity = { ...makeBaseProps(doc), id: 'l2', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } };
    const l3: CadEntity = { ...makeBaseProps(doc), id: 'l3', type: 'line', p1: { x: 0, y: 50 }, p2: { x: 100, y: 50 } };
    const l4: CadEntity = { ...makeBaseProps(doc), id: 'l4', type: 'line', p1: { x: 0, y: 50 }, p2: { x: 100, y: 50 } };
    doc.entities = [l1, l2, l3, l4];

    // Selection scope only touches l1/l2, leaving l3/l4 untouched
    const scoped = overkillDocument(doc, 1e-3, new Set(['l1', 'l2']));
    expect(scoped.removedCount).toBe(1);
    expect(scoped.removedEntities.map((e) => e.id)).toEqual(['l2']);
    expect(scoped.doc.entities.map((e) => e.id)).toEqual(['l1', 'l3', 'l4']);

    // Whole drawing removes both duplicate pairs
    const full = overkillDocument(doc);
    expect(full.removedCount).toBe(2);
    expect(full.doc.entities.map((e) => e.id)).toEqual(['l1', 'l3']);

    // Re-running on clean doc returns same reference (no-op)
    const clean = overkillDocument(full.doc);
    expect(clean.removedCount).toBe(0);
    expect(clean.mergedCount).toBe(0);
    expect(clean.doc).toBe(full.doc);
  });

  it('startCommand OVERKILL emits structured outcome + undoLabel and honors selection scope', () => {
    const doc = createBlankDocument('OverkillCmd');
    const l1: CadEntity = { ...makeBaseProps(doc), id: 'a1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } };
    const l2: CadEntity = { ...makeBaseProps(doc), id: 'a2', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } };
    doc.entities = [l1, l2];

    const res = startCommand('OVERKILL', doc, new Set());
    expect(res.pushUndo).toBe(true);
    expect(res.undoLabel).toContain('Overkill');
    expect(res.outcome?.cmd).toBe('OVERKILL');
    expect(res.outcome?.zero).toBe(false);
    expect(res.outcome?.removedEntities?.length).toBe(1);

    const nextDoc = res.docPatch!(doc);
    const noop = startCommand('OVERKILL', nextDoc, new Set());
    expect(noop.pushUndo).toBe(false);
    expect(noop.docPatch).toBeUndefined();
    expect(noop.outcome?.zero).toBe(true);
  });

  it('purgeDocument supports selective layer/block filters for PurgePanel', () => {
    const doc = createBlankDocument('PurgeFilter');
    doc.layers.push(
      { name: 'UNUSED_A', color: '#ffffff', visible: true, locked: false, frozen: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
      { name: 'UNUSED_B', color: '#ffffff', visible: true, locked: false, frozen: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
    );
    doc.blocks.OLD_A = { name: 'OLD_A', basePoint: { x: 0, y: 0 }, entities: [] };
    doc.blocks.OLD_B = { name: 'OLD_B', basePoint: { x: 0, y: 0 }, entities: [] };

    const partial = purgeDocument(doc, { layers: new Set(['UNUSED_A']), blocks: new Set(['OLD_B']) });
    expect(partial.removedLayers).toEqual(['UNUSED_A']);
    expect(partial.removedBlocks).toEqual(['OLD_B']);
    expect(partial.doc.layers.some((l) => l.name === 'UNUSED_B')).toBe(true);
    expect(partial.doc.blocks.OLD_A).toBeDefined();
    expect(partial.doc.blocks.OLD_B).toBeUndefined();
  });

  it('flattenDocument2DWithStats detects real non-zero Z values and avoids no-op Undo', () => {
    const cleanDoc = createBlankDocument('Flat2D');
    cleanDoc.entities = [{ ...makeBaseProps(cleanDoc), id: 'f1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }];
    const cleanStats = flattenDocument2DWithStats(cleanDoc);
    expect(cleanStats.changedIds).toEqual([]);
    expect(cleanStats.doc).toBe(cleanDoc);

    const cmdNoop = startCommand('FLATTEN', cleanDoc, new Set());
    expect(cmdNoop.pushUndo).toBe(false);
    expect(cmdNoop.outcome?.zero).toBe(true);

    const dirtyDoc = createBlankDocument('DirtyZ');
    const entWithZ = {
      ...makeBaseProps(dirtyDoc),
      id: 'z1',
      type: 'line' as const,
      p1: { x: 0, y: 0, z: 12.5 } as unknown as { x: number; y: number },
      p2: { x: 10, y: 0 },
    };
    dirtyDoc.entities = [entWithZ];
    const dirtyStats = flattenDocument2DWithStats(dirtyDoc);
    expect(dirtyStats.changedIds).toEqual(['z1']);
    const cmdFix = startCommand('FLATTEN', dirtyDoc, new Set());
    expect(cmdFix.pushUndo).toBe(true);
    expect(cmdFix.outcome?.zero).toBe(false);
    expect(cmdFix.outcome?.changedIds).toEqual(['z1']);
  });

  it('findTextMatches & replaceSingleTextMatch handle multiple occurrences accurately', () => {
    const doc = createBlankDocument('FindDoc');
    doc.entities = [
      { ...makeBaseProps(doc), id: 't1', type: 'text', position: { x: 0, y: 0 }, text: 'M8 BOLT AND M8 NUT', height: 5, rotation: 0, align: 'left' },
      { ...makeBaseProps(doc), id: 't2', type: 'text', position: { x: 50, y: 0 }, text: 'm8 washer', height: 5, rotation: 0, align: 'left' },
    ];

    const matches = findTextMatches(doc, 'M8', false);
    expect(matches.length).toBe(3);
    expect(matches[0].entityId).toBe('t1');
    expect(matches[1].entityId).toBe('t1');
    expect(matches[2].entityId).toBe('t2');

    // Replace only the 2nd occurrence in t1
    const single = replaceSingleTextMatch(doc, matches[1], 'M10');
    expect(single.changed).toBe(true);
    const t1After = single.doc.entities.find((e) => e.id === 't1');
    expect(t1After?.type === 'text' ? t1After.text : '').toBe('M8 BOLT AND M10 NUT');

    // Replace all remaining case-insensitive M8
    const all = replaceAllTextMatches(single.doc, 'M8', 'M12', false);
    expect(all.count).toBe(2);
    expect(all.changedIds.sort()).toEqual(['t1', 't2']);
  });

  it('fitWindowAroundPanels avoids overlay obstacles and workspace tiers classify 1280 vs 1920 cleanly', () => {
    const win = boundsToPaddedWindow({ minX: 50, minY: 50, maxX: 50, maxY: 50 }, 20);
    expect(win[1].x - win[0].x).toBeGreaterThanOrEqual(20);

    const pane = { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 };
    const rightPanel = { left: 680, top: 20, right: 990, bottom: 780 };
    const fitted = fitWindowAroundPanels([{ x: 0, y: 0 }, { x: 100, y: 100 }], pane, [rightPanel]);
    // Window center shifts right in world space so the geometry renders centered in the unobstructed left 680px
    expect((fitted[0].x + fitted[1].x) / 2).toBeGreaterThan(50);

    expect(classifyWorkspaceTier(700)).toBe('mobile');
    expect(classifyWorkspaceTier(1280)).toBe('compact');
    expect(classifyWorkspaceTier(1366)).toBe('compact');
    expect(classifyWorkspaceTier(1440)).toBe('wide');
    expect(classifyWorkspaceTier(1920)).toBe('wide');

    expect(isToolPanelId('preflight')).toBe(true);
    expect(isToolPanelId('find')).toBe(true);
    expect(isToolPanelId('purge')).toBe(true);
    expect(isToolPanelId('plot')).toBe(false);
  });
});
