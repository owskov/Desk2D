import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { createBlankDocument, type CadDocument, type LineEntity } from '@core/index';
import { createBatchItem } from '../libs/batch/batchModel';
import type { BatchFileStudioProps } from './batch/BatchFileStudio';
import { AiToLaserDialog } from './AiToLaserDialog';

// Exercise the real dialog operation (including the worker fallback), without mounting the file picker.
let studio: BatchFileStudioProps<unknown>;
vi.mock('./batch/BatchFileStudio', () => ({
  BatchFileStudio: (props: BatchFileStudioProps<unknown>) => { studio = props; return null; },
}));

async function analyse(selection: boolean) {
  const doc = createBlankDocument('Test', 'mm');
  const dust: LineEntity = {
    type: 'line', id: 'dust', layer: '0', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.1,
    ltscale: 1, visible: true, p1: { x: 50, y: 30 }, p2: { x: 50.1, y: 30.05 },
  };
  const keep = { ...dust, id: 'keep', p2: { x: 100, y: 30 } };
  doc.entities = selection ? [dust, keep] : [dust];
  const applied: CadDocument[] = [];
  renderToStaticMarkup(createElement(AiToLaserDialog, {
    doc, selectedIds: new Set(selection ? [dust.id] : []), uiLang: 'en', laserHeal: true,
    onApplyDoc: (update) => { applied.push(update(doc)); }, onDownload: vi.fn(), onLog: vi.fn(), onClose: vi.fn(),
  }));
  const op = studio.operation;
  // The drawing can also be added explicitly when the studio opens without a selection.
  const item = createBatchItem(selection ? studio.initialSources![0] : {
    kind: 'custom', label: doc.name, data: { doc, scopeIds: null },
  });
  const ctx = { signal: new AbortController().signal, reportProgress: vi.fn() };
  const result = await op.process(item, ctx);
  expect(result.error).toBeUndefined();
  item.result = result.result;
  item.status = 'ready';
  const panel = () => renderToStaticMarkup(op.renderSidePanel!(item, null));
  return { op, item, panel, applied, keep, doc, ctx };
}

it.each([true, false])('allows dust removal without an output file (selection: %s)', async (selection) => {
  const { op, item, panel, applied, keep, doc } = await analyse(selection);
  expect(op.canSave!(item)).toBe(false);
  expect(await op.buildOutput(item)).toBeNull();
  expect(op.applyToDrawing!.canApply(item)).toBe(true);
  expect(panel()).toContain('Dust strokes to remove: 1');
  expect(panel()).not.toContain('Nothing to cut here');
  op.applyToDrawing!.apply(item, { itemCount: 1 });
  expect(applied.map(d => d.entities)).toEqual([selection ? [keep] : []]);
  expect(applied[0].layers).toEqual(doc.layers);
  expect(applied[0].currentLayer).toBe(doc.currentLayer);
});

it('blocks an empty import and distinguishes it from an empty analysis', async () => {
  const { op, item, panel, doc, ctx } = await analyse(false);
  const upload = { ...item, source: { kind: 'file' as const, file: new File([], 'test.svg') } };
  expect(op.applyToDrawing!.canApply(upload)).toBe(false);
  expect(op.canSave!(upload)).toBe(false);
  expect(renderToStaticMarkup(op.renderSidePanel!(upload, null))).toContain('nothing to insert or save');
  doc.entities = [];
  item.result = (await op.process(item, ctx)).result;
  expect(item.result).toBeDefined();
  expect(op.applyToDrawing!.canApply(item)).toBe(false);
  expect(panel()).toContain('Nothing to cut here');
});

it('names Laser-Heal reports independently of the internal batch operation id', async () => {
  const { op } = await analyse(false);
  expect(op.reportBase).toBe('Laser-Heal');
  expect(op.archiveName?.(['door_laser.dxf'])).toBe('door_laser.zip');
});
