import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { createBlankDocument, getPreExportCheck, makeBaseProps, translateEntity, type CadDocument, type CadEntity } from '@core/index';
import { trackUnlinkedDimensionsInPatch } from '@core/unlinkedDimensionGuard';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { PreflightDialog } from './CompareDataDialogs';

// Dimensions left behind are tracked in memory for edits in the open session only. In the Pre-Export Check an empty
// result would read as "all dimensions are fine" in a reopened drawing, so the row is shown only when it has findings.
function plate(): CadDocument {
  const doc = createBlankDocument('plate-received');
  const bp = () => ({ ...makeBaseProps(doc), layer: '0' });
  const entities: CadEntity[] = [
    { ...bp(), id: 'outline', type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 160, y: 0 }, { x: 160, y: 90 }, { x: 0, y: 90 }] },
    { ...bp(), id: 'hole1', type: 'circle', center: { x: 30, y: 45 }, radius: 8 },
    {
      ...bp(), id: 'dim_x', type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
      p1: { x: 0, y: 0 }, p2: { x: 30, y: 45 }, textPos: { x: 15, y: 105 },
    },
  ];
  return { ...doc, entities };
}

const moved = (doc: CadDocument): CadDocument => trackUnlinkedDimensionsInPatch(doc, {
  ...doc,
  entities: doc.entities.map((e) => (e.id === 'hole1' ? translateEntity(e, 15, 0) : e)),
}, 'MOVE');

const render = (doc: CadDocument, initialTab?: string) => renderToStaticMarkup(createElement(PreflightDialog, {
  doc, initialTab, onRunHostAction: vi.fn(), selectedIds: new Set<string>(), onClose: vi.fn(), onCommitDoc: vi.fn(), onLog: vi.fn(), onSelectIds: vi.fn(),
} as Parameters<typeof PreflightDialog>[0]));

const unlinkedRow = (html: string) => {
  const start = html.indexOf('data-testid="preflight-unlinkedDims"');
  return start < 0 ? null : html.slice(start, html.indexOf('</li>', start));
};

describe('Pre-Export Check: dimensions left behind', () => {
  it('shows no row and no positive claim when nothing was left behind in this session', () => {
    const doc = plate();
    const html = render(doc);
    expect(unlinkedRow(html)).toBeNull();
    expect(html).not.toContain('No unlinked dimensions were left behind');
    expect(html).toContain('data-testid="preflight-database"');
    // The category and its zero stay in the data.
    expect(getPreExportCheck(doc).find((c) => c.key === 'unlinkedDims')?.count).toBe(0);
  });

  it('warns about the full drawing without presenting a partial count after a hole moved away from its dimension, without a link offer', () => {
    const after = moved(plate());
    const row = unlinkedRow(render(after));
    expect(row).not.toBeNull();
    expect(row).toContain('Check all dimensions and center marks against the geometry, even those not highlighted.');
    expect(row).not.toMatch(/preflight-badge">\d/);
    expect(row).toContain('Select &amp; zoom');
    const fromPlot = render(after, 'plot:unlinkedDims');
    expect(fromPlot).toContain('data-testid="preflight-from-plot"');
    expect(fromPlot).toContain('From the PDF dialog</span>');
    expect(fromPlot).not.toContain('Dimensions and center marks (1)');
    expect(getPreExportCheck(after).find(c => c.key === 'unlinkedDims')?.count).toBe(1);
    expect(row).not.toMatch(/link them|Link dimensions/);
  });

  it('shows no row after the edited drawing is saved and reopened, since the session tracking is not saved', () => {
    const reopened = deserializeProject(serializeProject(moved(plate())));
    const html = render(reopened);
    expect(unlinkedRow(html)).toBeNull();
    expect(html).not.toContain('No unlinked dimensions were left behind');
    expect(getPreExportCheck(reopened).find((c) => c.key === 'unlinkedDims')?.count).toBe(0);
  });
});
