import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { nestParts2D } from '../libs/cam/nestingEngine';
import { appendBatchSources } from '../libs/batch/batchModel';
import type { BatchFileStudioProps } from './batch/BatchFileStudio';
import { LaserCleanupDialog } from './LaserCleanupDialog';

// Keep the Ctrl+A drawing in the batch while a different file is selected.
let row = 0;
let studio: BatchFileStudioProps<unknown>;
vi.mock('./batch/BatchFileStudio', () => ({
  BatchFileStudio(props: BatchFileStudioProps<unknown>) {
    studio = props;
    const { operation, initialSources } = props;
    const { items } = appendBatchSources([], [...(initialSources ?? []), { kind: 'file', file: new File([], 'other.dxf') }]);
    return createElement(Fragment, null, operation.renderListTools?.(items, items[row] ?? null, { addSources: vi.fn() }));
  },
}));

it('explains a refused laser join in the studio and in command history', async () => {
  const doc = createBlankDocument('part', 'mm');
  const points = [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 60 }, { x: 0, y: 60 }];
  points.forEach((p1, i) => doc.entities.push({ ...makeBaseProps(doc), type: 'line', p1,
    p2: points[(i + 1) % points.length], groupId: i ? 'a' : 'b' }));
  const onLog = vi.fn(), onApplyDoc = vi.fn();
  renderToStaticMarkup(createElement(LaserCleanupDialog, {
    doc, selectedIds: new Set(doc.entities.map(e => e.id)), onApplyDoc, onClose: vi.fn(), onLog, onDownload: vi.fn(),
  }));
  const { operation, initialSources } = studio;
  const [item] = appendBatchSources<unknown>([], initialSources!).items;
  const result = await operation.process(item, { signal: new AbortController().signal, reportProgress: vi.fn() });
  item.result = result.result;
  item.status = 'ready';
  expect(operation.applyToDrawing!.canApply(item)).toBe(true);
  expect(operation.applyToDrawing!.apply(item, { itemCount: 1 })).toMatch(/different groups/i);
  expect(onLog).toHaveBeenCalledWith(expect.stringMatching(/different groups/i));
  expect(onApplyDoc).not.toHaveBeenCalled();
});

it('shows the doubles from Ctrl+A only while that drawing is selected', () => {
  const drawing = createBlankDocument('part', 'mm');
  drawing.entities.push({ ...makeBaseProps(drawing), id: 'a', type: 'circle', center: { x: 0, y: 0 }, radius: 20 });
  const { doc } = nestParts2D(drawing, ['a'], { sheetWidth: 200, sheetHeight: 100, spacing: 5, quality: 'fast' });
  const selectedIds = new Set(doc.entities.map(e => e.id));
  const html = () => renderToStaticMarkup(createElement(LaserCleanupDialog, {
    doc, selectedIds, onApplyDoc: vi.fn(), onClose: vi.fn(), onLog: vi.fn(), onDownload: vi.fn(),
  }));
  expect(html()).toContain('laser-nest-selection');
  row = 1;
  expect(html()).not.toContain('laser-nest-selection');
  row = 0;
  expect(html()).toContain('laser-nest-selection');
});
