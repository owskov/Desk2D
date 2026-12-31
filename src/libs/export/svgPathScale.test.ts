import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { deserializeProject, serializeProject } from './projectIO';
import { importSvgToCadDocument } from './svgImporter';

const path = '<path style="transform:scaleX(2)" d="M25 30H45"/>';

function endpoints(doc: CadDocument) {
  expect(doc.settings.units).toBe('mm');
  return doc.entities.map(e => {
    if (e.type !== 'line') throw new Error(`Expected a line, got ${e.type}`);
    return [e.p1.x, e.p1.y, e.p2.x, e.p2.y];
  });
}

describe('SVG path CSS scaleX', () => {
  it.each([
    ['negative scale with a fill-box pivot', '<path style="transform-origin:center;transform-box:fill-box;transform:scaleX(-1)" d="M25 30H45"/>', [25, 30, 45, 30]],
    ['CSS path data', '<path style="d:path(\'M25 30H45\');transform:scaleX(2)" d="M10 30H15"/>', [25, 30, 45, 30]],
    ['use translation', `<defs>${path.replace('<path', '<path id="bar"')}</defs><use href="#bar" x="7"/>`, [32, 30, 52, 30]],
    ['direct', path, [25, 30, 45, 30]],
    ['inside a translated group', `<g transform="translate(7 3)">${path}</g>`, [32, 27, 52, 27]],
    ['preserves the attribute inside a CSS group', `<g style="transform:translateX(7px)">
      <path transform="scale(2 1)" style="transform:scaleX(2)" d="M25 30H45"/></g>`, [57, 30, 97, 30]],
    ['class and CSS priority', `<style>.wide { transform:scaleX(200%) !important }</style>
      <path class="wide" style="transform:scaleX(3)" d="M25 30H45"/>`, [25, 30, 45, 30]],
    ['explicit pivot and last valid declaration',
      '<path style="transform-origin:10px 0;transform:scaleX(2);transform:scaleX(bad)" d="M25 30H45"/>', [25, 30, 45, 30]],
    ['preserves the attribute alongside a valid declaration',
      '<path transform="translate(5)" style="transform:scaleX(2)" d="M25 30H45"/>', [30, 30, 50, 30]],
    ['invalid declaration falls back to the attribute',
      '<path transform="translate(5)" style="transform:scaleX(bad)" d="M25 30H45"/>', [30, 30, 50, 30]],
  ] as const)('%s preserves both lines in mm at import and after reopening', (_, content, scaled) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="60mm" viewBox="0 0 120 60"
      fill="none" stroke="black" stroke-width="1">${content}<path d="M10 45H20"/></svg>`;
    const { doc } = importSvgToCadDocument(svg, 'lines', { targetUnits: 'mm' });
    const expected = [scaled, [10, 15, 20, 15]];
    expect.soft(endpoints(doc)).toEqual(expected);
    expect.soft(endpoints(deserializeProject(serializeProject(doc)))).toEqual(expected);
    expect.soft(endpoints(parseDxf(writeDxf(doc)))).toEqual(expected);
  });
});
