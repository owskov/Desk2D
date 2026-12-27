import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { addPaperSheet } from '@core/sheetOrder';
import { viewAt, newPaperSheet, createViewportFromRect, sheetScaleLabel } from '@core/paperSheet';
import { changeScale, panView, updateView, clippedView, sheetViews } from './sheetView';

import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000WithReport } from '@dwg/r2000Writer';
import { serializeProject, deserializeProject } from '@export/projectIO';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { HELVETICA_CAP_EM } from '@core/textMetrics';

const doc = createBlankDocument('Plan', 'mm');
doc.entities = [{ ...makeBaseProps(doc), type: 'line', p1: { x: 700, y: 200 }, p2: { x: 1300, y: 600 } }];
const layout = doc.layouts[0];
const vp = createViewportFromRect({ x: 20, y: 20, width: 100, height: 80 }, doc, 0);

describe('viewport scale on the sheet', () => {
  it('uses the edited detail for saved model text and keeps its printed height in both views', () => {
    const main = changeScale(doc, vp, 50);
    const detail = { ...main, id: 'detail', x: 150, width: 80 };
    const sheet = { ...layout, viewports: [main, detail] };
    const source = { ...doc, activeSpace: sheet.id, layouts: [sheet] };
    source.entities = [...doc.entities, {
      ...makeBaseProps(doc), type: 'text', position: { x: 1000, y: 400 },
      text: 'HH', height: 5, paperHeightMm: 2.5, rotation: 0, align: 'left',
    }];
    const scaled = changeScale(source, detail, 10);
    const changed = updateView(source, sheet.id, scaled);
    const moved = updateView(changed, sheet.id, panView(changed, scaled, { x: 2, y: 1 }), true);
    for (const edited of [changed, moved]) {
      const saved = deserializeProject(serializeProject({ ...edited, activeSpace: 'model' }));
      expect(saved.entities[1]).toMatchObject({ height: 25, paperHeightMm: 2.5 });
      expect(edited.entities).toBe(source.entities);
      const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(edited, edited.layouts[0]));
      const sizes = [...pdf.matchAll(/([\d.]+) Tf[^()]*\(HH\) Tj/g)];
      expect(sizes).toHaveLength(2);
      for (const [, size] of sizes) expect(Number(size) * HELVETICA_CAP_EM * 25.4 / 72).toBeCloseTo(2.5, 2);
    }
    expect(deserializeProject(serializeProject(source)).entities[1]).toMatchObject({ height: 125 });
  });
  it('uses the displayed fit centre, keeps a fixed centre and respects locks', () => {
    const fixed = changeScale(doc, vp, 10);
    expect(fixed.camera).toMatchObject({ x: 1000, y: 400 });
    expect(clippedView(doc, fixed)).toBe(false);
    expect(clippedView(doc, changeScale(doc, fixed, 1))).toBe(true);
    const offset = { ...fixed, camera: { ...fixed.camera, x: 1300 } };
    expect(changeScale(doc, offset, 50).camera.x).toBe(1300);
    expect(clippedView(doc, offset)).toBe(true);
    const locked = { ...fixed, locked: true };
    expect(changeScale(doc, locked, 2)).toBe(locked);
    expect(sheetScaleLabel({ ...layout, viewports: [fixed] })).toBe('1:10');
    expect(sheetScaleLabel({ ...layout, viewports: [vp, fixed] })).toBe('AS SHOWN');
  });
  it('picks the top detail inside its clip only, leaving an automatic sheet unchanged', () => {
    const triangle = { ...vp, id: 'detail', clipPolygon: [{ x: 20, y: 20 }, { x: 120, y: 20 }, { x: 20, y: 100 }] };
    expect(viewAt([vp, triangle], { x: 25, y: 25 })).toBe(triangle);
    expect(viewAt([vp, triangle], { x: 110, y: 90 })).toBe(vp);
    const before = JSON.stringify(layout);
    expect(sheetViews(doc, layout)).toHaveLength(1);
    expect(JSON.stringify(layout)).toBe(before);
  });
  it('adds and activates one fitted viewport even without imported sheets', () => {
    const source = { ...doc, layouts: [] };
    const sheet = newPaperSheet(source, 'en', { withViewport: true });
    const next = addPaperSheet(source, sheet);
    expect(next.activeSpace).toBe(sheet.id);
    expect(sheet.autoName).toBe(true);
    expect(newPaperSheet(next, 'en', { name: 'Detail' }).autoName).toBe(false);
    expect(next.layouts[0].viewports).toMatchObject([{ scale: 0, locked: false }]);
    expect(newPaperSheet(next, 'en').name).not.toBe(sheet.name);
    expect(source.layouts).toEqual([]);
  });
  it('pans in paper axes and preserves the camera and scale in native files', async () => {
    const fixed = changeScale(doc, { ...vp, viewTwistAngle: Math.PI / 2 }, 10);
    const moved = panView(doc, fixed, { x: 4, y: 1 });
    expect(moved.camera.x).toBeCloseTo(990);
    expect(moved.camera.y).toBeCloseTo(440);
    const source = { ...doc, activeSpace: layout.id, layouts: [{ ...layout, viewports: [fixed] }] };
    const edited = updateView(source, layout.id, moved, true);
    expect(edited.entities).toBe(doc.entities);
    expect(source.layouts[0].viewports[0]).toBe(fixed);
    const { bytes } = writeDwgR2000WithReport(edited);
    for (const result of [deserializeProject(serializeProject(edited), 'plan.f2d'),
      parseDxf(writeDxf(edited), 'plan.dxf'), (await parseDwg(bytes, 'plan.dwg')).doc]) {
      const back = result.layouts[0].viewports![0];
      expect(back.scale).toBeCloseTo(10);
      expect(back.camera.x).toBeCloseTo(990);
      expect(back.camera.y).toBeCloseTo(440);
    }
  });
});
