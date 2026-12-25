import { beforeAll, describe, expect, it } from 'vitest';
import { pt } from '@geom/index';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type PolylineEntity } from '@core/index';
import { applyKerfToolpathPlan, exportDocumentToGcode, findDuplicateOutlines, getKerfPaths, planKerfToolpaths } from '@cam/index';
import { camDuplicateOutlinesText, camSameDepthText } from '../../components/camStudioText';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from '@core/i18n';

beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.map((l) => loadAppLanguage(l)));
});

const rect = (doc: CadDocument, x: number, y: number, w: number, h: number): PolylineEntity => ({
  ...makeBaseProps(doc),
  type: 'polyline',
  closed: true,
  vertices: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
});
const circle = (doc: CadDocument, x: number, y: number, r: number): CadEntity =>
  ({ ...makeBaseProps(doc), type: 'circle', center: pt(x, y), radius: r }) as CadEntity;

describe('gns-cam-laser-01: outlines drawn twice', () => {
  it('finds a part and a hole drawn twice on top of themselves, also with another start point or direction', () => {
    const d0 = createBlankDocument('dup', 'mm');
    const panel = rect(d0, 0, 0, 100, 60);
    const again: PolylineEntity = { ...rect(d0, 0, 0, 100, 60), vertices: [{ x: 100, y: 60 }, { x: 100, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 60 }] };
    const hole = circle(d0, 30, 30, 10);
    const hole2 = circle(d0, 30, 30, 10);
    const other = rect(d0, 200, 0, 100, 60);
    const doc: CadDocument = { ...d0, entities: [panel, again, hole, hole2, other] };
    expect(findDuplicateOutlines(doc, doc.entities.map((e) => e.id))).toEqual([again.id, hole2.id]);
    // A neighbour of the same size elsewhere, or a slightly bigger copy, is not a duplicate
    expect(findDuplicateOutlines(doc, [panel.id, other.id, hole.id])).toEqual([]);
    expect(findDuplicateOutlines({ ...d0, entities: [panel, rect(d0, 0, 0, 100.01, 60)] }, [panel.id, doc.entities[1].id])).toEqual([]);
  });

  it('the Studio job of a duplicated panel really cuts it twice (why the warning is needed)', () => {
    const d0 = createBlankDocument('dup', 'mm');
    const a = rect(d0, 0, 0, 100, 60);
    const b = rect(d0, 0, 0, 100, 60);
    const doc = applyKerfToolpathPlan({ ...d0, entities: [a, b] }, planKerfToolpaths({ ...d0, entities: [a, b] }, undefined, 6));
    const ids = [...getKerfPaths(doc).values()].map((k) => k.kerfId);
    const res = exportDocumentToGcode(doc, ids, { cutDepth: 6, stepDown: 6, holdingTabs: 0, toolDiameter: 6 });
    expect(res.error).toBeUndefined();
    expect((res.gcode.match(/^; Path \d+ \(Outer Profile\)/gm) ?? []).length).toBe(2);
    expect(findDuplicateOutlines(doc, [a.id, b.id])).toEqual([b.id]);
  });
});

describe('gns-cam-laser-01: one cut depth for the whole job', () => {
  it('a Ø35 hinge cup in an 18 mm board is cut through at 18.3 mm (the warning describes real output)', () => {
    const d0 = createBlankDocument('cup', 'mm');
    const doc: CadDocument = { ...d0, entities: [rect(d0, 0, 0, 400, 300), circle(d0, 50, 50, 17.5)] };
    const res = exportDocumentToGcode(doc, undefined, { cutDepth: 18.3, stepDown: 3, holdingTabs: 0 });
    const holeBlock = res.gcode.split('; Path 2')[0].split('; Path 1 (Inner Cutout)')[1];
    expect(holeBlock).toMatch(/^G1 Z-18\.3 /m);
    // The workaround the warning gives: the cup on its own (turned-off) layer is left out of the through-cut file …
    const hinge = { ...doc, layers: [...doc.layers, { ...doc.layers[0], name: 'HINGE', visible: false }], entities: [doc.entities[0], { ...doc.entities[1], layer: 'HINGE' }] };
    const through = exportDocumentToGcode(hinge, undefined, { cutDepth: 18.3, stepDown: 3, holdingTabs: 0 });
    expect(through.gcode).not.toMatch(/Inner Cutout/);
    // … and cut alone with its own depth
    const cup = exportDocumentToGcode(doc, [doc.entities[1].id], { cutDepth: 13, stepDown: 3, holdingTabs: 0 });
    const zs = [...cup.gcode.matchAll(/Z(-[\d.]+)/g)].map((m) => Number(m[1]));
    expect(Math.min(...zs)).toBe(-13);
  });

  it('every UI language has its own text for both messages', () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const depth = camSameDepthText(18.3, 'mm', lang);
      const dup1 = camDuplicateOutlinesText(1, lang);
      const dupN = camDuplicateOutlinesText(3, lang);
      expect(depth).toContain('18.3 mm');
      expect(dupN).toContain('3');
      if (lang !== 'en') {
        expect(depth).not.toBe(camSameDepthText(18.3, 'mm', 'en'));
        expect(dup1).not.toBe(camDuplicateOutlinesText(1, 'en'));
        expect(dupN).not.toBe(camDuplicateOutlinesText(3, 'en'));
      }
    }
  });
});
