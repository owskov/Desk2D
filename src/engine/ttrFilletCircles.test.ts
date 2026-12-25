import { describe, expect, it } from 'vitest';
import { circleFromTTR, dist } from '@geom/index';
import { createBlankDocument, makeBaseProps } from '@core/index';
import type { CadDocument, CircleEntity } from '@core/types';
import { handleCommandInput, startCommand } from './commandRunner';

function twoHubsDoc(units: CadDocument['settings']['units'] = 'mm', scale = 1, offset = { x: 0, y: 0 }): CadDocument {
  const doc = createBlankDocument();
  doc.settings.units = units;
  const b = () => makeBaseProps(doc);
  doc.entities = [
    {
      ...b(),
      id: 'hub1',
      type: 'circle',
      center: { x: offset.x + 0 * scale, y: offset.y + 0 * scale },
      radius: 20 * scale,
    },
    {
      ...b(),
      id: 'hub2',
      type: 'circle',
      center: { x: offset.x + 120 * scale, y: offset.y + 30 * scale },
      radius: 12 * scale,
    },
  ];
  return doc;
}

describe('Point A — CIRCLE Tan-Tan-Radius (tangent-point distance selection)', () => {
  it('picks the outer tangent circle over hubs (0,0) R20 and (120,30) R12 at R60 for clicks (0,20) and (120,42)', () => {
    const c1 = { kind: 'circle' as const, center: { x: 0, y: 0 }, radius: 20 };
    const c2 = { kind: 'circle' as const, center: { x: 120, y: 30 }, radius: 12 };
    const res = circleFromTTR(c1, c2, 60, { x: 0, y: 20 }, { x: 120, y: 42 });
    expect(res).not.toBeNull();
    expect(res!.radius).toBeCloseTo(60, 6);
    expect(res!.center.x).toBeCloseTo(54.078228, 4);
    expect(res!.center.y).toBeCloseTo(58.953755, 4);
    expect(dist(res!.center, c1.center)).toBeCloseTo(80, 5);
    expect(dist(res!.center, c2.center)).toBeCloseTo(72, 5);
  });

  it('picks the enclosing tangent circle at R100 when clicking the outer sides of both hubs', () => {
    const c1 = { kind: 'circle' as const, center: { x: 0, y: 0 }, radius: 20 };
    const c2 = { kind: 'circle' as const, center: { x: 120, y: 30 }, radius: 12 };
    const res = circleFromTTR(c1, c2, 100, { x: -16, y: 12 }, { x: 130, y: 37 });
    expect(res).not.toBeNull();
    expect(res!.radius).toBeCloseTo(100, 6);
    expect(dist(res!.center, c1.center)).toBeCloseTo(80, 4);
    expect(dist(res!.center, c2.center)).toBeCloseTo(88, 4);
    expect(res!.center.y).toBeLessThan(0);
  });

  it('picks internal tangency inside a larger circle when clicks lie on the internal tangent points', () => {
    const outer = { kind: 'circle' as const, center: { x: 0, y: 0 }, radius: 50 };
    const inner = { kind: 'circle' as const, center: { x: 20, y: 0 }, radius: 10 };
    const res = circleFromTTR(outer, inner, 15, { x: 35, y: 35 }, { x: 22, y: 10 });
    expect(res).not.toBeNull();
    expect(dist(res!.center, outer.center)).toBeCloseTo(35, 5);
    expect(dist(res!.center, inner.center)).toBeCloseTo(25, 5);
    expect(res!.center.y).toBeGreaterThan(0);
  });

  it('picks the matching line-circle tangent side symmetrically for either primitive order', () => {
    const seg = { kind: 'segment' as const, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } };
    const cir = { kind: 'circle' as const, center: { x: 50, y: 40 }, radius: 15 };
    const left1 = circleFromTTR(seg, cir, 20, { x: 10, y: 0 }, { x: 35, y: 40 });
    const left2 = circleFromTTR(cir, seg, 20, { x: 35, y: 40 }, { x: 10, y: 0 });
    expect(left1).not.toBeNull();
    expect(left2).not.toBeNull();
    expect(left1!.center.x).toBeLessThan(50);
    expect(left1!.center.y).toBeCloseTo(20, 5);
    expect(dist(left1!.center, cir.center)).toBeCloseTo(35, 5);
    expect(left2!.center.x).toBeCloseTo(left1!.center.x, 5);
    expect(left2!.center.y).toBeCloseTo(left1!.center.y, 5);

    const right = circleFromTTR(seg, cir, 20, { x: 90, y: 0 }, { x: 65, y: 40 });
    expect(right).not.toBeNull();
    expect(right!.center.x).toBeGreaterThan(50);
    expect(right!.center.y).toBeCloseTo(20, 5);
  });

  it('handles touching circles, overlapping circles, and impossible radii cleanly', () => {
    const touch1 = { kind: 'circle' as const, center: { x: 0, y: 0 }, radius: 20 };
    const touch2 = { kind: 'circle' as const, center: { x: 40, y: 0 }, radius: 20 };
    const touchRes = circleFromTTR(touch1, touch2, 10, { x: 13, y: 15 }, { x: 27, y: 15 });
    expect(touchRes).not.toBeNull();
    expect(touchRes!.center.x).toBeCloseTo(20, 5);
    expect(touchRes!.center.y).toBeCloseTo(Math.sqrt(500), 4);

    const ov1 = { kind: 'circle' as const, center: { x: 0, y: 0 }, radius: 20 };
    const ov2 = { kind: 'circle' as const, center: { x: 25, y: 0 }, radius: 20 };
    const ovRes = circleFromTTR(ov1, ov2, 10, { x: 8, y: 18 }, { x: 17, y: 18 });
    expect(ovRes).not.toBeNull();
    expect(ovRes!.center.x).toBeCloseTo(12.5, 5);
    expect(ovRes!.center.y).toBeCloseTo(Math.sqrt(900 - 156.25), 4);

    // Disjoint circles separated by 88 units cannot be bridged externally or internally by R=10
    const far1 = { kind: 'circle' as const, center: { x: 0, y: 0 }, radius: 20 };
    const far2 = { kind: 'circle' as const, center: { x: 120, y: 30 }, radius: 12 };
    expect(circleFromTTR(far1, far2, 10, { x: 0, y: 20 }, { x: 120, y: 42 })).toBeNull();
  });

  it.each([
    { label: 'mm', units: 'mm' as const, scale: 1, offset: { x: 0, y: 0 } },
    { label: 'cm', units: 'cm' as const, scale: 0.1, offset: { x: 0, y: 0 } },
    { label: 'm', units: 'm' as const, scale: 0.001, offset: { x: 0, y: 0 } },
    { label: 'in', units: 'in' as const, scale: 1 / 25.4, offset: { x: 0, y: 0 } },
    { label: 'negative coords', units: 'mm' as const, scale: 1, offset: { x: -5000, y: -3000 } },
    { label: 'large UTM coords', units: 'mm' as const, scale: 1, offset: { x: 500000, y: 6200000 } },
  ])('runs CIRCLE TTR via typed coordinates in $label', ({ units, scale, offset }) => {
    const doc = twoHubsDoc(units, scale, offset);
    const tol = 2 * scale;
    let st = startCommand('CIRCLE', doc, new Set()).nextState!;
    st = handleCommandInput(st, 'TTR', doc, null, tol).nextState!;
    st = handleCommandInput(st, `${offset.x},${offset.y + 20 * scale}`, doc, null, tol).nextState!;
    st = handleCommandInput(st, `${offset.x + 120 * scale},${offset.y + 42 * scale}`, doc, null, tol).nextState!;
    const done = handleCommandInput(st, String(60 * scale), doc, null, tol);
    expect(done.pushUndo).toBe(true);
    expect(done.docPatch).toBeDefined();
    const after = done.docPatch!(doc);
    expect(after.entities).toHaveLength(3);
    const created = after.entities[2] as CircleEntity;
    expect(created.type).toBe('circle');
    expect(created.radius).toBeCloseTo(60 * scale, 4);
    expect(created.center.x).toBeCloseTo(offset.x + 54.078228 * scale, 2);
    expect(created.center.y).toBeCloseTo(offset.y + 58.953755 * scale, 2);
  });

  it('allows CIRCLE TTR against locked-layer reference circles and circles inside blocks', () => {
    // Locked layer reference
    const lockedDoc = twoHubsDoc('mm');
    lockedDoc.layers = [...lockedDoc.layers, { ...lockedDoc.layers[0], name: 'REF_LOCK', locked: true }];
    lockedDoc.entities = lockedDoc.entities.map((e) => ({ ...e, layer: 'REF_LOCK' }));
    let st = startCommand('CIRCLE', lockedDoc, new Set()).nextState!;
    st = handleCommandInput(st, 'TTR', lockedDoc, null, 2).nextState!;
    st = handleCommandInput(st, '0,20', lockedDoc, null, 2).nextState!;
    st = handleCommandInput(st, '120,42', lockedDoc, null, 2).nextState!;
    const resLocked = handleCommandInput(st, '60', lockedDoc, null, 2);
    expect(resLocked.docPatch).toBeDefined();
    const createdLocked = resLocked.docPatch!(lockedDoc).entities[2] as CircleEntity;
    expect(createdLocked.center.x).toBeCloseTo(54.078228, 3);
    expect(createdLocked.center.y).toBeCloseTo(58.953755, 3);

    // Block references
    const blkDoc = createBlankDocument();
    const b = () => makeBaseProps(blkDoc);
    blkDoc.blocks['HUB_PAIR'] = {
      name: 'HUB_PAIR',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...b(), id: 'bh1', type: 'circle', center: { x: 0, y: 0 }, radius: 20 },
        { ...b(), id: 'bh2', type: 'circle', center: { x: 120, y: 30 }, radius: 12 },
      ],
    };
    blkDoc.entities = [
      { ...b(), id: 'ins1', type: 'insert', blockName: 'HUB_PAIR', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
    ];
    let bst = startCommand('CIRCLE', blkDoc, new Set()).nextState!;
    bst = handleCommandInput(bst, 'TTR', blkDoc, null, 2).nextState!;
    bst = handleCommandInput(bst, '0,20', blkDoc, null, 2).nextState!;
    bst = handleCommandInput(bst, '120,42', blkDoc, null, 2).nextState!;
    const resBlk = handleCommandInput(bst, '60', blkDoc, null, 2);
    expect(resBlk.docPatch).toBeDefined();
    const createdBlk = resBlk.docPatch!(blkDoc).entities[1] as CircleEntity;
    expect(createdBlk.center.x).toBeCloseTo(54.078228, 3);
    expect(createdBlk.center.y).toBeCloseTo(58.953755, 3);
  });
});
