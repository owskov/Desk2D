import { deserializeProject, serializeProject } from '../export/projectIO';
import { exportDocumentToPdf } from '../export/pdfExporter';
import { pdfFileName } from './pdfFileName';
import { describe, expect, it } from 'vitest';
import { handleCommandInput, startCommand } from '../../engine/commandRunner';
import { applyLegibleDimScale, checkDimLegibility, parsePlotScaleText } from './dimLegibility';
import { arctextGlyphs, makeBaseProps } from './entityOps';
import { sheetScaleLabel } from './paperSheet';
import { createBlankDocument, type CadDocument, type CadEntity } from './types';
import { applyUnitChange } from './unitStyleDefaults';

function note(doc: CadDocument, height?: string) {
  let state = startCommand('TEXT', doc, new Set()).nextState!;
  for (const token of ['10,10', height ?? '', '0', 'NORTH']) {
    const action = handleCommandInput(state, token, doc, null, 2);
    doc = action.docPatch?.(doc) ?? doc;
    state = action.nextState!;
  }
  return doc;
}

const check = (d: CadDocument, scale: number) => checkDimLegibility(d, { ...d.layouts[0], scale });

describe('printed annotations', () => {
  it('distinguishes accepted and typed heights, even with identical numbers', () => {
    const d = note(note(createBlankDocument('Door')), '3.5');
    expect(check(d, 10)?.notes).toMatchObject({ small: 2, custom: 1 });
    const fixed = applyLegibleDimScale(d, 10);
    expect(fixed.entities).toMatchObject([{ height: 35 }, { height: 3.5 }]);
    expect(check(fixed, 10)?.notes).toMatchObject({ small: 1, custom: 1 });
    expect(check(applyLegibleDimScale(fixed, 10, true), 10)).toBeNull();
    expect(note(fixed).entities.at(-1)).toMatchObject({ height: 35 });
  });

  it('does not compound model heights', () => {
    let d = note(createBlankDocument('Door'));
    for (const scale of [10, 1, 10, 1, 50, 1, 0.2, 1]) {
      d = applyLegibleDimScale(d, scale);
      expect(d.entities[0]).toMatchObject({ height: Number((3.5 * scale).toPrecision(12)) });
      expect(check(d, scale)).toBeNull();
      expect(d.dimStyle.scale).toBe(scale);
    }
  });

  it('checks multi-line and curved notes, leaders and tables, excluding frozen and correctly sized annotative text', () => {
    const d = createBlankDocument('Door');
    d.settings.annotativeScale = 10;
    const b = { ...makeBaseProps(d), position: { x: 0, y: 0 }, text: 'NOTE', height: 3.5, standardHeight: 3.5, rotation: 0 };
    d.entities = [
      { ...b, id: 'm', type: 'mtext', lineSpacing: 1, width: 35 },
      { ...b, id: 'a', type: 'arctext', center: b.position, radius: 30, startAngle: 0, endAngle: 3, side: 'convex' },
      { ...b, id: 'l', type: 'leader', points: [b.position,{ x: 0, y: 30 }], textHeight: 2.5, standardHeight: 2.5, arrowSize: 2.5 },
      { ...b, id: 't', type: 'table', cols: 1, rows: 1, cells: [['XYZ']], rowHeights: [7], colWidths: [35], textHeight: 2.8, standardHeight: 2.8 },
      { ...b, id: 'p', type: 'text', annotative: true },
      { ...b, id: 'off', type: 'text', visible: false },
    ] as CadEntity[];
    expect(check(d, 10)?.notes?.small).toBe(4);
    const fixed = applyLegibleDimScale(d, 10);
    expect(fixed.entities).toMatchObject([{height:35,width:350}, {height:35}, {textHeight:25,arrowSize:25}, {textHeight:28,rowHeights:[70]}, {height:3.5}, {height:3.5}]);
    expect(check(fixed, 10)).toBeNull();
    expect(check(fixed, 1)?.notes?.large).toBe(5);
  });

  it('keeps the baseline on the inside of a small arc when enlarging letters', () => {
    const d = createBlankDocument('Inside');
    d.entities = [{
      ...makeBaseProps(d), type: 'arctext', text: 'F', height: 3.5, standardHeight: 3.5,
      center: { x: 600, y: 1100 }, radius: 12, startAngle: 0, endAngle: Math.PI,
      side: 'concave', offsetFromArc: 1.4,
    }];
    const fixed = applyLegibleDimScale(d, 10).entities[0];
    if (fixed.type !== 'arctext') throw new Error('Missing arc text');
    expect(arctextGlyphs(fixed)).toHaveLength(1);
    expect(fixed.offsetFromArc).toBe(1.4);
    expect(fixed.height).toBe(35);
  });

  it('uses the unit baseline after DIMSCALE and unit changes', () => {
    const doc = createBlankDocument('Door');
    const d = applyUnitChange(doc, { units: 'cm' }).doc;
    const state = startCommand('DIMSCALE', d, new Set()).nextState!;
    const scaled = handleCommandInput(state, '10', d, null, 2).docPatch!(d);
    expect(scaled.settings.textHeight).toBe(3.5);
    expect(note(scaled).entities[0]).toMatchObject({height:3.5});
  });

  it('keeps accepted, typed and fixed paper heights distinct through F2D and PDF', () => {
    const d = note(note(createBlankDocument('Door')), '3.5');
    d.entities.push({ ...d.entities[0], id: 'paper', paperHeightMm: 3.5 });
    const reopen = (doc: CadDocument) => deserializeProject(serializeProject(doc), 'Door.f2d');
    const before = reopen(d);
    expect(check(before, 10)?.notes).toMatchObject({ automatic: 1, custom: 1, small: 2 });
    const fixed = applyLegibleDimScale(before, 10);
    expect(fixed.entities[2]).toEqual(before.entities[2]);
    // F2D projects fixed paper heights back to the current model scale.
    const after = reopen(fixed);
    expect(after.entities).toMatchObject([{ height: 35, standardHeight: 35 }, { height: 3.5 }, { height: 35, paperHeightMm: 3.5 }]);
    expect(check(after, 10)?.notes).toMatchObject({ automatic: 0, custom: 1, small: 1 });
    const layout = { ...after.layouts[0], scale: 10, showTitleBlock: false };
    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(after, layout));
    const heights = [...pdf.matchAll(/\/F1\s+([\d.]+)\s+Tf/g)].map(m => Number(m[1]) * 0.718 * 25.4 / 72);
    expect(heights.filter(h => Math.abs(h - 3.5) < 0.01)).toHaveLength(2);
    expect(heights.filter(h => Math.abs(h - 0.35) < 0.01)).toHaveLength(1);
    expect(applyLegibleDimScale(after, 10, true).entities[2]).toEqual(after.entities[2]);
  });

  it('writes and reads enlargement ratios', () => {
    const layout = createBlankDocument('Detail').layouts[0];
    expect(sheetScaleLabel({...layout, scale: 0.2})).toBe('5:1');
    expect(pdfFileName({ drawing: 'Detail', layout: { ...layout, scale: 0.2, paperSize: 'A4' } })).toBe('Detail_5-1_A4.pdf');
    expect(parsePlotScaleText('5:1')).toBe(0.2);
  });
});
