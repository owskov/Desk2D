import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type DimensionEntity } from '@core/index';
import { autoDimensionDocument } from '@core/partDimensions';
import { parseDxf } from '@dxf/parser';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';
import { smartDimInput, startSmartDim } from './smartDim';

/**
 * explode-et-niveau-01 (facit S1–S3): SMARTDIM / automatic dimensions and sketch dimensions follow the same layer rule
 * as the other dimension commands (gns-lag-blokke-01): the drawing's own dimension layer, else a dimension layer by
 * name (DIMENSIONS in a new drawing), else the current layer, and the history says so.
 */
const P = (pairs: Array<[number, string | number]>) => pairs.map(([c, v]) => `${c}\n${v}`).join('\n');

/** A received drawing: current layer VAEG, two dimensions on MAAL-KUNDE, a 120×80 plate with two holes on VAEG. */
function received(): CadDocument {
  const layers = ['0', 'VAEG', 'MAAL-KUNDE'];
  const dim = (y: number) => P([[0, 'DIMENSION'], [8, 'MAAL-KUNDE'], [2, '*D' + y], [10, 50], [20, y + 10], [11, 50], [21, y + 12],
    [70, 0], [13, 0], [23, y], [14, 100], [24, y]]);
  const dxf = [
    P([[0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1015'], [9, '$CLAYER'], [8, 'VAEG'], [0, 'ENDSEC']]),
    P([[0, 'SECTION'], [2, 'TABLES'], [0, 'TABLE'], [2, 'LAYER'], [70, layers.length]]),
    ...layers.map((n, i) => P([[0, 'LAYER'], [2, n], [70, 0], [62, i + 1], [6, 'CONTINUOUS']])),
    P([[0, 'ENDTAB'], [0, 'ENDSEC'], [0, 'SECTION'], [2, 'ENTITIES']]),
    P([[0, 'LWPOLYLINE'], [8, 'VAEG'], [90, 4], [70, 1], [10, 0], [20, 0], [10, 120], [20, 0], [10, 120], [20, 80], [10, 0], [20, 80]]),
    P([[0, 'CIRCLE'], [8, 'VAEG'], [10, 30], [20, 40], [40, 5]]),
    P([[0, 'CIRCLE'], [8, 'VAEG'], [10, 90], [20, 40], [40, 5]]),
    dim(200), dim(300),
    P([[0, 'ENDSEC'], [0, 'EOF']]),
  ].join('\n') + '\n';
  return parseDxf(dxf, 'received');
}

function newDrawingPlate(): CadDocument {
  const doc = createBlankDocument('Plate', 'mm');
  doc.entities.push({ ...makeBaseProps(doc), type: 'polyline', closed: true,
    vertices: [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 80 }, { x: 0, y: 80 }] } as CadEntity);
  doc.entities.push({ ...makeBaseProps(doc), type: 'circle', center: { x: 30, y: 40 }, radius: 5 } as CadEntity);
  return doc;
}

const partIds = (doc: CadDocument) => new Set(doc.entities.filter((e) => e.type !== 'dimension').map((e) => e.id));
const newDims = (before: CadDocument, after: CadDocument) =>
  after.entities.filter((e): e is DimensionEntity => e.type === 'dimension' && !before.entities.some((o) => o.id === e.id));

function smartDim(doc: CadDocument) {
  const preview = startSmartDim(doc, partIds(doc)).nextState!;
  expect(preview.name).toBe('SMARTDIM');
  const applied = smartDimInput(preview, 'APPLY', doc);
  return { applied, next: applied.docPatch!(doc) };
}

describe('dimension layer rule for SMARTDIM and sketch dimensions (explode-et-niveau-01)', () => {
  it('S1: SMARTDIM in a received drawing puts its dimensions on the drawing’s dimension layer and says so', () => {
    const doc = received();
    expect(doc.layers.map((l) => l.name)).toEqual(['0', 'VAEG', 'MAAL-KUNDE']);
    const { applied, next } = smartDim(doc);
    const dims = newDims(doc, next);
    expect(dims.length).toBeGreaterThan(0);
    expect(new Set(dims.map((d) => d.layer))).toEqual(new Set(['MAAL-KUNDE']));
    // No new dimension layer (SMARTDIM still adds its CENTER layer for the centre marks, as before).
    expect(next.layers.map((l) => l.name).filter((n) => n !== 'CENTER')).toEqual(['0', 'VAEG', 'MAAL-KUNDE']);
    expect(applied.logs).toContain('SMARTDIM: Placed on layer "MAAL-KUNDE", where this drawing keeps its dimensions (current layer: "VAEG").');
    // The automatic dimensions of the agent tool use the same function and the same rule.
    const plan = autoDimensionDocument(doc, {});
    expect(new Set(newDims(doc, plan.doc).map((d) => d.layer))).toEqual(new Set(['MAAL-KUNDE']));
    expect(plan.notes).toContain('SMARTDIM: Placed on layer "MAAL-KUNDE", where this drawing keeps its dimensions (current layer: "VAEG").');
  });

  it('S2: SMARTDIM in a new drawing still uses DIMENSIONS; an explicit layer is still honoured', () => {
    const doc = newDrawingPlate();
    const { next } = smartDim(doc);
    expect(new Set(newDims(doc, next).map((d) => d.layer))).toEqual(new Set(['DIMENSIONS']));
    const other = received();
    const plan = autoDimensionDocument(other, { layer: 'MY-DIMS' });
    expect(new Set(newDims(other, plan.doc).map((d) => d.layer))).toEqual(new Set(['MY-DIMS']));
    expect(plan.notes.some((n) => n.includes('Placed on layer'))).toBe(false);
  });

  it('S3: a sketch dimension in a received drawing goes on its dimension layer with the same message', () => {
    const doc = received();
    const pick = startCommand('SKETCHDIM', doc, new Set()).nextState!;
    const place = handleCommandPoint(pick, { x: 60, y: 0.5 }, doc, 2).nextState!;
    const value = handleCommandPoint(place, { x: 60, y: -20 }, doc, 2).nextState!;
    const done = handleCommandInput(value, '', doc, null, 2);
    const next = done.docPatch!(doc);
    const dims = newDims(doc, next);
    expect(dims.map((d) => d.layer)).toEqual(['MAAL-KUNDE']);
    expect(done.logs).toContain('SKETCHDIM: Placed on layer "MAAL-KUNDE", where this drawing keeps its dimensions (current layer: "VAEG").');
  });
});
