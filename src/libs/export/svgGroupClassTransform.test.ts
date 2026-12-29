import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/parser';
import { cleanDocumentForLaser, getDefaultLaserProfile, writeLaserDxf } from '../laser/laserCleanup';
import { deserializeProject, serializeProject } from './projectIO';
import { importSvgToCadDocument } from './svgImporter';

// Synthetic 120 × 60 mm sheet, with the pivot deliberately off centre.
const stretch = 'transform-origin:40px 30px;transform:scale(2)';
function drawing(css: string, attrs = '', extra = '') {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="60mm" viewBox="0 0 120 60" fill="none" stroke="black" stroke-width="1">
    <style>${css}</style><g class="stretch" ${attrs}><path d="M45 30H65"/></g>${extra}</svg>`;
  return importSvgToCadDocument(svg, 'sheet', { targetUnits: 'mm' }).doc;
}

function check(doc: ReturnType<typeof drawing>, x1: number, x2: number, layer = 'SVG_IMPORT') {
  expect(doc.settings.units).toBe('mm');
  expect(doc.entities).toMatchObject([
    { type: 'line', layer, visible: true, p1: { x: x1, y: 30 }, p2: { x: x2, y: 30 } },
  ]);
}

describe('SVG group transforms in embedded stylesheets', () => {
  it('keeps both ends of a scaled line through F2D and both CUT exports', () => {
    const doc = drawing(`.stretch{${stretch}}`);
    check(doc, 50, 90);
    const bytes = serializeProject(doc);
    check(JSON.parse(bytes).document, 50, 90);
    const reopened = deserializeProject(bytes);
    check(reopened, 50, 90);
    for (const format of ['R12', 'R2000'] as const) {
      const profile = getDefaultLaserProfile();
      profile.output.format = format;
      const { text } = writeLaserDxf(cleanDocumentForLaser(reopened, profile), profile.output, 'sheet');
      expect(text).toContain(format === 'R12' ? 'AC1009' : 'AC1015');
      check(parseDxf(text), 50, 90, 'CUT');
    }
  });

  it.each([
    ['', `style="${stretch}"`, 50, 90],
    [`.stretch{${stretch}}`, 'transform="scale(3)"', 50, 90],
    [`.stretch{${stretch}}`, 'style="transform:none"', 45, 65],
    [`.stretch{${stretch}}`, 'style="transform-origin:50px 30px"', 40, 80],
    [`.stretch{${stretch}!important}`, 'style="transform:none"', 50, 90],
    [`.stretch{${stretch}!important}`, 'style="transform:none!important"', 45, 65],
    ['.stretch{transform:scale(2)}', 'transform-origin="40 30"', 50, 90],
    ['.stretch{transform-origin:40px 30px}', 'style="transform:scale(2)"', 50, 90],
    [`g.stretch{${stretch}}.stretch{transform:none}`, '', 50, 90],
    [`.stretch{${stretch}}.stretch{transform:none}`, '', 45, 65],
    [`.stretch{${stretch};transform:bad}`, 'style="transform-origin:bad"', 50, 90],
    [`.other{${stretch}}`, '', 45, 65],
  ] as const)('resolves %s and %s independently', (css, attrs, x1, x2) => {
    check(drawing(css, attrs), x1, x2);
  });

  it('does not expose hidden paths or transform unrelated siblings', () => {
    const doc = drawing(`.stretch{${stretch}}.off{display:none}`, '',
      '<g class="stretch off"><path d="M30 30H40"/></g><path d="M10 30H20"/>');
    expect(doc.entities).toMatchObject([
      { p1: { x: 50, y: 30 }, p2: { x: 90, y: 30 } },
      { p1: { x: 10, y: 30 }, p2: { x: 20, y: 30 } },
    ]);
  });
});
