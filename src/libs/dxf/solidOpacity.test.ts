import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { cutOutlines, missingOutlines } from '@export/cutOutlines';
import { cleanDocumentForLaser, getDefaultLaserProfile, writeLaserDxf } from '../laser/laserCleanup';
import { parseDxf, writeDxf } from './index';

const loops = [[{ x: 46, y: 85 }, { x: 63, y: 85 }, { x: 63, y: 77 }, { x: 46, y: 77 }]];
function drawing(solidOpacity: number, transparency?: number) {
  const doc = createBlankDocument();
  doc.entities.push({ ...makeBaseProps(doc), id: 'legacy', type: 'hatch', pattern: 'SOLID',
    loops, angle: 0, scale: 1, solidOpacity, transparency });
  return doc;
}

it.each([drawing(0), drawing(0, 0.6), drawing(1, 1)])(
  'keeps fully transparent fills in DXF without exposing a cutting path %#', source => {
    const saved = serializeProject(source);
    for (const doc of [source, deserializeProject(saved)]) {
      const raw = writeDxf(doc);
      const hatch = raw.split('ENTITIES')[1].split(/\r?\nHATCH\r?\n/)[1];
      expect(hatch).toMatch(/\b60\s+1\s/);
      expect(hatch).toMatch(/\b440\s+33554432\s/);
      const reopened = parseDxf(raw);
      expect(reopened.entities).toMatchObject([{ type: 'hatch', visible: false, solidOpacity: 0, loops }]);
      expect(missingOutlines(reopened, new Set())).toEqual([]);
      const profile = getDefaultLaserProfile();
      const clean = cleanDocumentForLaser(cutOutlines(reopened, 'outlines'), profile);
      for (const format of ['R12', 'R2000'] as const) {
        const { text } = writeLaserDxf(clean, { ...profile.output, format });
        expect(text.split('ENTITIES')[1].split('ENDSEC')[0]).not.toContain('CUT');
        expect(parseDxf(text).entities).toEqual([]);
      }
    }
    expect(source.entities).toEqual(JSON.parse(saved).document.entities);
  },
);

it.each([0.001, 0.4, 0.5, 0.999, 1])('keeps visible solid opacity %s over repeated DXF saves', opacity => {
  let doc = drawing(opacity);
  for (let i = 0; i < 2; i++) {
    const raw = writeDxf(doc);
    if (opacity === 0.4) expect(raw).toMatch(/\b440\s+33554534\s/);
    doc = parseDxf(raw);
    expect(doc.entities).toMatchObject([{ type: 'hatch', visible: true, solidOpacity: opacity, loops }]);
    expect(missingOutlines(doc, new Set())).toMatchObject([{ type: 'polyline', vertices: loops[0], closed: true }]);
  }
});

it('keeps object and fill opacity distinct and honors a later native edit', () => {
  const raw = writeDxf(drawing(0.4, 0.5));
  expect(raw).toMatch(/\b440\s+33554483\s/);
  expect(parseDxf(raw).entities).toMatchObject([{ solidOpacity: 0.4, transparency: 0.5 }]);
  const edited = raw.replace('33554483', '33554432');
  expect(parseDxf(edited).entities).toMatchObject([{ visible: false, solidOpacity: 0 }]);
});

it('honors native zero alpha even without a hide flag or application data', () => {
  const raw = writeDxf(drawing(1)).replace(/100\r?\nAcDbHatch/, '440\n33554432\n100\nAcDbHatch');
  const doc = parseDxf(raw);
  expect(doc.entities).toMatchObject([{ type: 'hatch', solidOpacity: 0, loops }]);
  expect(missingOutlines(doc)).toEqual([]);
});
