import { describe, expect, it } from 'vitest';
import { createBlankDocument, isClosedCurveEntity, resolveSnap, snapApertureWorld, type CadDocument, type CadEntity } from '@core/index';
import { arcSweepCCW, type Point2D } from '@geom/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { handleCommandInput, handleCommandPoint, isObjectPickStep, startCommand, type ActiveCommandState } from './commandRunner';

const style = { id: 'target', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 } as const;
const center = { x: 0, y: 0 };

function click(doc: CadDocument, state: ActiveCommandState, rawWorldPt: Point2D, zoom = 1) {
  const snap = isObjectPickStep(state) ? null : resolveSnap(rawWorldPt, doc, zoom, state.basePoint);
  return handleCommandPoint(state, snap?.point ?? rawWorldPt, doc, 10 / zoom, { rawWorldPt, endSnap: snap, snapAperture: snapApertureWorld(zoom) });
}

async function reopen(doc: CadDocument) {
  return [
    deserializeProject(serializeProject(doc)),
    parseDxf(writeDxf(doc)),
    (await parseDwg(writeDwgR2000(doc), 'curve.dwg')).doc,
  ];
}

for (const curve of [
  { ...style, type: 'circle', center, radius: 30 },
  { ...style, type: 'ellipse', center, rx: 200, ry: 30, rotation: 0 },
] satisfies CadEntity[]) {
  const x = curve.type === 'circle' ? curve.radius : curve.rx;
  const near = curve.type === 'circle' ? { x: 29.85, y: 3 } : { x: 199.4, y: 3.3 };
  const doc = createBlankDocument();
  doc.entities = [curve];
  const start = () => startCommand('BREAK', doc, new Set()).nextState!;

  describe('BREAK on a closed ' + curve.type, () => {
    it('keeps the entire curve on a repeated pixel near a quadrant, including after save and reopen', async () => {
      const first = click(doc, start(), near).nextState!;
      const result = click(doc, first, near);
      const after = result.docPatch?.(doc) ?? doc;
      for (const saved of await reopen(after)) {
        const entity = saved.entities[0];
        expect(saved.entities).toHaveLength(1);
        expect.soft(entity.type).toBe(curve.type);
        expect.soft(isClosedCurveEntity(entity)).toBe(true);
        if (entity.type === 'circle') expect(entity.radius).toBeCloseTo(x);
        if (entity.type === 'ellipse') {
          expect(entity.rx).toBeCloseTo(x);
          expect(entity.ry).toBeCloseTo(30);
        }
      }
      expect(first.points[0]).toEqual({ x, y: 0 });
      expect(result.docPatch).toBeUndefined();
      expect(result.pushUndo).toBeFalsy();
      expect(result.logs?.[0]).toContain('two different');
    });

    it('rejects small unsnapped motion across the seam but allows it when zoomed in', () => {
      const free = { ...doc, settings: { ...doc.settings, osnapEnabled: false, polar: false } };
      for (const zoom of [1, 20]) {
        const first = click(free, start(), { x, y: 1 }, zoom).nextState!;
        const result = click(free, first, { x, y: -1 }, zoom);
        expect(Boolean(result.docPatch)).toBe(zoom === 20);
      }
    });

    it('checks projected cuts even when the clicks are far apart, and respects precise typed input', () => {
      const state = startCommand('BREAK', doc, new Set([style.id])).nextState!;
      const first = click(doc, state, near).nextState!;
      const projected = handleCommandPoint(first, { x: x + 20, y: 1 }, doc, 10, { snapAperture: 14 });
      expect(projected.docPatch).toBeUndefined();
      const typed = handleCommandInput(first, x + ',1', doc, null, 10);
      expect(typed.docPatch).toBeDefined();
    });

    it('still refuses a single BREAKATPOINT cut', () => {
      const state = startCommand('BREAKATPOINT', doc, new Set()).nextState!;
      const result = click(doc, state, near);
      expect(result.docPatch).toBeUndefined();
      expect(result.logs?.[0]).toContain('Use BREAK with two points');
    });

    it('keeps a three-quarter arc after two distinct snaps, directly or via F, in all formats', async () => {
      for (const override of [false, true]) {
        let state = start();
        if (override) {
          const picked = click(doc, state, { x: -x, y: 0 }).nextState!;
          state = handleCommandInput(picked, 'F', doc, null, 10).nextState!;
        }
        const first = click(doc, state, near).nextState!;
        const result = click(doc, first, { x: 2, y: 30 });
        expect(result.pushUndo).toBe(true);
        const after = result.docPatch!(doc);
        for (const saved of [after, ...await reopen(after)]) {
          expect(saved.entities).toHaveLength(1);
          const arc = saved.entities[0];
          if (arc.type !== 'arc' && arc.type !== 'ellipse') throw Error(arc.type);
          expect(arc.startAngle).toBeCloseTo(Math.PI / 2, 4);
          expect(arcSweepCCW(arc.startAngle!, arc.endAngle!)).toBeCloseTo(1.5 * Math.PI, 4);
        }
      }
    });
  });
}

const corners = [center, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
for (const curve of [
  { ...style, type: 'polyline', closed: true, vertices: corners },
  { ...style, type: 'spline', closed: true, points: corners, mode: 'fit', degree: 3 },
] satisfies CadEntity[]) {
  it('requires two cuts on a closed ' + curve.type + ' only for BREAK', () => {
    const doc = createBlankDocument();
    doc.entities = [curve];
    const state = startCommand('BREAK', doc, new Set()).nextState!;
    const first = handleCommandPoint(state, center, doc, 5).nextState!;
    const result = handleCommandPoint(first, center, doc, 5);
    expect(result.docPatch).toBeUndefined();
    expect(result.logs?.[0]).toContain('two different');
    const split = startCommand('BREAKATPOINT', doc, new Set([style.id])).nextState!;
    const opened = handleCommandPoint(split, center, doc, 5).docPatch!(doc);
    expect(opened.entities).toMatchObject([{ type: curve.type, closed: false }]);
  });
}

it('picks the raw rim even if a nearby endpoint attracts the snap, and protects a repeated click if the snap changes', () => {
  const doc = createBlankDocument();
  doc.entities = [
    { ...style, type: 'circle', center, radius: 50 },
    { ...style, id: 'other', type: 'line', p1: { x: 62, y: 0 }, p2: { x: 90, y: 0 } },
  ];
  const state = startCommand('BREAK', doc, new Set()).nextState!;
  const meta = { rawWorldPt: { x: 50, y: 0 }, snapAperture: 14 };
  const first = handleCommandPoint(state, { x: 62, y: 0 }, doc, 10, meta).nextState!;
  expect(first.entityIds).toEqual([style.id]);
  expect(handleCommandPoint(first, { x: 0, y: 50 }, doc, 10, meta).docPatch).toBeUndefined();
});
