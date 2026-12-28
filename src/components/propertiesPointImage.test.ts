// billede-placering-01 (User Test r1): an imported survey point showed no coordinates in Properties or LIST, and a
// placed picture had no corner to check. Both now say where they are.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { createBlankDocument, formatEntityListReport, type CadEntity } from '@core/index';
import { PropertiesPanel } from './PropertiesPanel';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
const point = { ...base, type: 'point', id: 'p', position: { x: 2000, y: 3000.25 } } as CadEntity;
const photo = {
  ...base, type: 'image', id: 'i', name: 'foto.png', dataUrl: 'data:image/png;base64,AAAA', position: { x: 12.5, y: -4 },
  width: 40, height: 20, rotation: 0, opacity: 0.85, clipPolygon: [{ x: 20, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 10 }, { x: 20, y: 10 }],
} as CadEntity;

function panel(e: CadEntity, onUpdateEntities: (fn: (e: CadEntity) => CadEntity) => void = () => {}) {
  const doc = createBlankDocument();
  doc.entities = [e];
  return renderToStaticMarkup(createElement(PropertiesPanel, {
    doc, selectedIds: new Set([e.id]), onUpdateEntities, onSelectIds() {}, onClose() {},
  }));
}
const fieldValue = (html: string, label: string) =>
  new RegExp(`<label>${label}</label>(?:(?!<label>).)*?value="([^"]*)"`).exec(html)?.[1];

it('Properties shows where a point is', () => {
  const html = panel(point);
  expect(fieldValue(html, 'Pos X')).toBe('2000');
  expect(fieldValue(html, 'Pos Y')).toBe('3000.25');
});

it('Properties shows the corner a picture was placed at', () => {
  const html = panel(photo);
  expect(fieldValue(html, 'Pos X')).toBe('12.5');
  expect(fieldValue(html, 'Pos Y')).toBe('-4');
});

it('LIST says where a point is', () => {
  const doc = createBlankDocument();
  const lines = formatEntityListReport(point, doc);
  expect(lines.join('\n')).toMatch(/At \(2000\.0+, 3000\.2\d*\)/);
});
