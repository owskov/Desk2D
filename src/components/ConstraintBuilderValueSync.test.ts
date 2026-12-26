import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type LineEntity } from '@core/index';
import { ConstraintBuilderPanel } from './ParametricPanels';

describe('ConstraintBuilderPanel synchronous measured value', () => {
  it('renders the measured value on the initial synchronous render without an async useEffect overwrite', () => {
    const doc = createBlankDocument('SyncMeasure', 'mm');
    const base = makeBaseProps(doc);
    const seg: LineEntity = {
      ...base,
      id: 'l1',
      type: 'line',
      p1: { x: 0, y: 0 },
      p2: { x: 50, y: 0 },
    };
    doc.entities = [seg];

    // renderToStaticMarkup runs only the synchronous render pass (no passive useEffect).
    // If the value input relies on a post-paint useEffect to populate measuredText,
    // value="" is rendered first and then asynchronously overwritten to "50" with the caret
    // collapsed at the end, turning fast user typing (e.g. "24") into "2024".
    const html = renderToStaticMarkup(
      React.createElement(ConstraintBuilderPanel, {
        doc,
        initialTab: 'dim',
        selectedIds: new Set(['l1']),
        uiLang: 'en',
        onClose: () => {},
        onCommitDoc: () => {},
        onLog: () => {},
      }),
    );

    const inputMatch = html.match(/<input[^>]*data-testid="constraint-value-input"[^>]*>/);
    expect(inputMatch).not.toBeNull();
    expect(inputMatch![0]).toContain('value="50"');
  });
});
