import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { createBlankDocument } from '@core/index';
import { PropertiesPanel } from './PropertiesPanel';

function colorField(...colors: string[]) {
  const doc = createBlankDocument();
  doc.entities = colors.map((color, i) => ({
    type: 'circle', id: String(i), center: { x: 10 * i, y: 0 }, radius: 2,
    color, layer: '0', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true,
  }));
  const html = renderToStaticMarkup(createElement(PropertiesPanel, {
    doc, selectedIds: new Set(doc.entities.map(e => e.id)),
    onUpdateEntities() {}, onSelectIds() {}, onClose() {},
  }));
  return html.match(/<label>Color<\/label><select[^>]*>(.*?)<\/select>/)?.[1];
}

it('shows explicit colors outside the palette without changing the preset or mixed selections', () => {
  expect(colorField('#189fc2')).toContain('value="#189fc2" selected="">#189fc2</option>');
  expect(colorField('#189fc2', '#189fc2')).toContain('value="#189fc2" selected=""');
  expect(colorField('#189fc2', 'BYLAYER')).toContain('value="*VARIES*" selected=""');
  expect(colorField('BYLAYER')).toContain('value="BYLAYER" selected=""');
  expect(colorField('BYBLOCK')).toContain('value="BYBLOCK" selected=""');
  expect(colorField('#ff3b30')).toContain('value="#ff3b30" selected="">Red</option>');
});
