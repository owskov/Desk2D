import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { createBlankDocument, type CadDocument, type CadEntity } from '../libs/core/types';
import { CompareDialog } from './CompareDataDialogs';

// AGENTS.md §7.1: DWG Compare from a blank drawing, with only one other drawing open, must not be a dead end. The
// direction question keeps Compare off until it is answered, so the footer needs another enabled way forward
// (Suite 08 8.1 "[blank] Tools → DWG Compare" flags a disabled footer primary with nothing but Cancel beside it).
const populated = (): CadDocument => {
  const doc = createBlankDocument('Plan A', 'mm');
  doc.entities = [{ id: 'l', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } } as CadEntity];
  return doc;
};

function footer(doc: CadDocument, otherDocs: CadDocument[], onRunHostAction?: (a: string) => void) {
  const html = renderToStaticMarkup(
    createElement(CompareDialog, {
      doc, otherDocs, selectedIds: new Set<string>(), onClose: vi.fn(), onCommitDoc: vi.fn(), onLog: vi.fn(), onSelectIds: vi.fn(),
      onDownloadBlob: vi.fn(), onSetCompareOverlay: vi.fn(), onRunHostAction,
    } as Parameters<typeof CompareDialog>[0]),
  );
  const foot = html.slice(html.indexOf('class="modal-footer"'));
  const buttons = [...foot.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(([, attrs, text]) => ({
    text: text.replace(/<[^>]+>/g, '').trim(),
    primary: /btn-primary/.test(attrs),
    disabled: /\sdisabled(=|\s|$)/.test(attrs),
  }));
  return buttons;
}

const isDeadEnd = (buttons: ReturnType<typeof footer>) =>
  buttons.some((b) => b.primary && b.disabled) &&
  !buttons.some((b) => b.primary && !b.disabled) &&
  !buttons.some((b) => !b.primary && !b.disabled && !/^(Cancel|Close)$/i.test(b.text));

describe('DWG Compare always has a way forward (§7.1)', () => {
  it('a blank drawing with one other open drawing: Compare waits for the direction, and the footer offers to open another drawing', () => {
    const buttons = footer(createBlankDocument('Drawing2', 'mm'), [populated()], vi.fn());
    expect(buttons.find((b) => b.primary)?.disabled).toBe(true);
    expect(isDeadEnd(buttons)).toBe(false);
    expect(buttons.map((b) => b.text)).toContain('Open drawing to compare →');
  });
  it('with no other drawing open, the dialog offers to open one', () => {
    const html = renderToStaticMarkup(
      createElement(CompareDialog, {
        doc: createBlankDocument('Drawing1', 'mm'), otherDocs: [], selectedIds: new Set<string>(), onClose: vi.fn(), onCommitDoc: vi.fn(),
        onLog: vi.fn(), onSelectIds: vi.fn(), onDownloadBlob: vi.fn(), onSetCompareOverlay: vi.fn(), onRunHostAction: vi.fn(),
      } as Parameters<typeof CompareDialog>[0]),
    );
    expect(html).toContain('Open drawing to compare →');
  });
});
