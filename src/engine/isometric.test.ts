import { describe, expect, it } from 'vitest';
import { applyEntityGripMove, computeDimensionGeometry, createBlankDocument, makeBaseProps, type DimensionEntity } from '@core/index';
import { exportDocumentToPdf } from '../libs/export/pdfExporter';
import { importPdfToCadDocument } from '../libs/export/pdfImporter';
import { deserializeProject, serializeProject } from '../libs/export/projectIO';
import { writeDxf } from '../libs/dxf/writer';
import { parseDxf } from '../libs/dxf/parser';
import { writeDwgR2000WithReport } from '../libs/dwg/r2000Writer';
import { parseDwg } from '../libs/dwg/reader';
import { computeCommandPreview, handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

const center = { x: 0, y: 0 };
const rad = Math.PI / 180;
describe('Isometric drafting', () => {
  it.each([['top', 0], ['right', 60], ['left', 120]] as const)('uses the active %s plane for preview and commit', (isoplane, degrees) => {
    const doc = createBlankDocument();
    doc.settings.isometricSnap = true;
    const start = startCommand('ELLIPSE', doc, new Set()).nextState!;
    expect(start.options.map(o => o.keyword)).toContain('I');
    const iso = handleCommandInput(start, 'Isocircle', doc, null, 1).nextState!;
    const size = handleCommandPoint(iso, center, doc, 1).nextState!;
    doc.settings.isoplane = isoplane;
    const axis = (degrees + 30) * rad;
    const end = { x: 10 * Math.cos(axis), y: 10 * Math.sin(axis) };
    const ghost = computeCommandPreview(size, end, doc).entities[0];
    const diameter = handleCommandInput(size, 'D', doc, null, 1).nextState!;
    const byDiameter = handleCommandInput(diameter, '20', doc, null, 1);
    const byRadius = handleCommandInput(size, '10', doc, null, 1);
    const byClick = handleCommandPoint(size, end, doc, 1);
    for (const e of [ghost, ...[byClick, byDiameter, byRadius].map(r => r.docPatch!(doc).entities[0])]) {
      expect(e).toMatchObject({ type: 'ellipse', center, rx: expect.closeTo(Math.sqrt(150), 10),
        ry: expect.closeTo(Math.sqrt(50), 10), rotation: expect.closeTo(degrees * rad, 10) });
    }
  });

  it.each(['linear', 'aligned'] as const)('keeps %s measurements and extension lines through file formats', async dimType => {
    const doc = createBlankDocument();
    const dim: DimensionEntity = { ...makeBaseProps(doc), type: 'dimension', dimType, p1: center,
      p2: { x: 100, y: 0 }, linearDir: 'horizontal', textPos: { x: 50, y: 20 } };
    doc.entities = [dim];
    const start = startCommand('DIMEDIT', doc, new Set([dim.id])).nextState!;
    expect(start).toBeTruthy();
    const angle = handleCommandInput(start, 'O', doc, null, 1).nextState!;
    const edited = handleCommandInput(angle, '30', doc, null, 1);
    expect(edited.pushUndo).toBe(true);
    const changed = edited.docPatch!(doc);
    const dxf = writeDxf(changed);
    expect(dxf).toMatch(/\n\s*52\s+30(?:\.0*)?\s/);
    const dwg = writeDwgR2000WithReport(changed);
    const back = (await parseDwg(dwg.bytes, 'iso.dwg')).doc;
    for (const saved of [changed, deserializeProject(serializeProject(changed)), parseDxf(dxf), back]) {
      const e = saved.entities.find(e => e.type === 'dimension')!;
      expect(e.dimType).toBe(dimType);
      const g = computeDimensionGeometry(e, saved);
      expect(g.value).toBeCloseTo(100);
      expect(g.dimLineStart.x).toBeCloseTo(20 * Math.sqrt(3));
      expect(g.dimLineEnd.x).toBeCloseTo(100 + 20 * Math.sqrt(3));
      expect(g.dimLineEnd.y).toBeCloseTo(20);
    }
  });

  it('picks the dimension first or last, rejects parallel directions and follows a two-point direction', async () => {
    const doc = createBlankDocument();
    const dim: DimensionEntity = { ...makeBaseProps(doc), type: 'dimension', dimType: 'linear',
      p1: center, p2: { x: 90, y: 10 }, linearDir: 'horizontal', textPos: { x: 45, y: 30 } };
    doc.entities = [dim];
    const start = startCommand('DIMEDIT', doc, new Set()).nextState!;
    const pick = handleCommandInput(start, 'Oblique', doc, null, 1).nextState!;
    const selected = handleCommandPoint(pick, { x: 10, y: 30 }, doc, 1).nextState!;
    expect(selected.entityIds).toEqual([dim.id]);
    expect(handleCommandInput(selected, '0', doc, null, 1).docPatch).toBeUndefined();
    const from = handleCommandPoint(selected, center, doc, 1).nextState!;
    const edit = handleCommandPoint(from, { x: -Math.sqrt(3), y: 1 }, doc, 1);
    const changed = edit.docPatch!(doc);
    const e = changed.entities[0] as DimensionEntity;
    const g = computeDimensionGeometry(e, changed);
    expect(g.value).toBeCloseTo(90);
    expect(g.dimLineStart.x).toBeCloseTo(-30 * Math.sqrt(3));
    expect(g.dimLineEnd.x).toBeCloseTo(90 - 20 * Math.sqrt(3));
    const moved = applyEntityGripMove(e, 'textPos', { x: 30, y: 40 }, changed) as DimensionEntity;
    expect(computeDimensionGeometry(moved, changed).dimLineStart.x).toBeCloseTo(-40 * Math.sqrt(3));
    const reset = handleCommandInput(selected, 'P', changed, null, 1).docPatch!(changed);
    expect((reset.entities[0] as DimensionEntity).extensionAngle).toBeUndefined();
    const pdf = exportDocumentToPdf(changed, { ...changed.layouts[0], viewports: [], showTitleBlock: false });
    const vector = (await importPdfToCadDocument(pdf)).doc.entities;
    const extensions = vector.filter(e => e.type === 'line' && distSlope(e.p1, e.p2));
    expect(extensions.length).toBeGreaterThanOrEqual(2);
    function distSlope(a: typeof center, b: typeof center) {
      return Math.abs(a.x - b.x) > 5 && Math.abs((a.y - b.y) / (a.x - b.x) + 1 / Math.sqrt(3)) < 0.001;
    }
  });
});
