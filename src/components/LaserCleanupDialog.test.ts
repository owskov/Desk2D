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
vi.mock('./batch/BatchFileStudio', () => ({
  BatchFileStudio({ operation, initialSources }: BatchFileStudioProps<unknown>) {
    const { items } = appendBatchSources([], [...(initialSources ?? []), { kind: 'file', file: new File([], 'other.dxf') }]);
    return createElement(Fragment, null, operation.renderListTools?.(items, items[row] ?? null));
  },
}));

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
