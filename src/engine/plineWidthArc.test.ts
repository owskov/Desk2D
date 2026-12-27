import { beforeAll, describe, expect, it } from 'vitest';
import { commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from '@core/i18n';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type PolylineEntity } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { normalizePolylineWidths, polylineWidthBands } from '@geom/index';
import { commandStepCommaRole } from './commandStepComma';
import { computeCommandPreview, handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from './commandRunner';

// tegn-pline-ellipse-01: PLINE Width / Halfwidth with a start and end width per segment, and the arc choices
// Radius, Center, Angle and Second point (K3: R used to give no arc and no useful answer).

function pline(inputs: string[], doc: CadDocument = createBlankDocument()) {
  let state: ActiveCommandState | null = startCommand('PLINE', doc, new Set()).nextState!;
  const logs: string[] = [];
  for (const raw of inputs) {
    const res = handleCommandInput(state!, raw, doc, null, 0);
    logs.push(...(res.logs ?? []));
    if (res.docPatch) doc = res.docPatch(doc);
    state = res.nextState;
    if (!state) break;
  }
  return { doc, state, logs, entity: doc.entities[doc.entities.length - 1] as PolylineEntity | undefined };
}

const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-6);

describe('PLINE Width and Halfwidth', () => {
  it('keeps the old result when no width is chosen (scripts and typed points unchanged)', () => {
    const { entity } = pline(['0,0', '10,0', '10,10', '']);
    expect(entity).toMatchObject({ type: 'polyline', closed: false });
    expect(entity!.width).toBeUndefined();
    expect(entity!.vertices).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]);
  });

  it('one width for every segment is stored as the constant width', () => {
    const { entity } = pline(['0,0', 'W', '3', '', '10,0', '10,10', '']);
    expect(entity!.width).toBe(3);
    expect(entity!.vertices.every((v) => v.startWidth === undefined && v.endWidth === undefined)).toBe(true);
  });

  it('a wide arrow: shaft width 2, head from 6 to 0, start and end width per segment', () => {
    const { entity, logs } = pline(['0,0', 'W', '2', '2', '40,0', 'W', '6', '0', '55,0', '']);
    expect(logs).toEqual(['PLINE created (3 vertices).']);
    expect(entity!.width).toBeUndefined();
    expect(entity!.vertices).toEqual([
      { x: 0, y: 0, startWidth: 2, endWidth: 2 },
      { x: 40, y: 0, startWidth: 6, endWidth: 0 },
      { x: 55, y: 0 },
    ]);
  });

  it('the end width carries on to the next segment, and Enter keeps the shown width', () => {
    const { entity } = pline(['0,0', 'W', '4', '1', '10,0', '20,0', 'W', '', '', '30,0', '']);
    expect(entity!.vertices.slice(0, 3).map((v) => [v.startWidth, v.endWidth])).toEqual([[4, 1], [1, 1], [1, 1]]);
  });

  it('Halfwidth is half the width', () => {
    const { entity } = pline(['0,0', 'H', '1.5', '0.5', '10,0', '']);
    expect(entity!.vertices[0]).toMatchObject({ startWidth: 3, endWidth: 1 });
  });

  it('says what is wrong with a negative width and keeps waiting', () => {
    const p = pline(['0,0', 'W', '-1']);
    expect(p.logs).toEqual(['PLINE: Enter a width of 0 or more.']);
    expect(p.state?.prompt).toBe('PLINE Specify starting width <0>:');
  });

  it('Undo inside PLINE removes one segment and gives back its width; U in the width step goes back', () => {
    const p = pline(['0,0', 'W', '2', '2', '40,0', 'W', '6', '0', '55,0', 'U']);
    expect(p.state!.polyVerts).toEqual([{ x: 0, y: 0, startWidth: 2, endWidth: 2 }, { x: 40, y: 0 }]);
    expect(p.state!.plineWidth).toEqual([6, 0]);
    const q = pline(['0,0', 'W', 'U']);
    expect(q.state!.prompt).toBe('PLINE Specify next point [Arc/Width/Halfwidth/Undo]:');
  });

  it('Close gives the closing segment the current width', () => {
    const { entity } = pline(['0,0', 'W', '1', '1', '10,0', '10,10', 'W', '2', '2', 'C']);
    expect(entity!.closed).toBe(true);
    expect(entity!.vertices.map((v) => [v.startWidth, v.endWidth])).toEqual([[1, 1], [1, 1], [2, 2]]);
  });

  it('the width shows on the segment being drawn', () => {
    const p = pline(['0,0', 'W', '6', '0']);
    const prev = computeCommandPreview(p.state, { x: 15, y: 0 }, p.doc);
    const ghost = prev.entities[0] as PolylineEntity;
    expect(ghost.vertices[0]).toMatchObject({ startWidth: 6, endWidth: 0 });
  });

  it('width steps take one number, so 2,5 follows the decimal comma choice', () => {
    const p = pline(['0,0', 'W']);
    expect(commandStepCommaRole(p.state)).toBe('number-only');
    expect(commandStepCommaRole(pline(['0,0']).state)).toBe('point');
  });

  it('draws tapered segments as filled outlines with a bevel at the corner', () => {
    const e = { vertices: [{ x: 0, y: 0, startWidth: 2, endWidth: 2 }, { x: 10, y: 0, startWidth: 2, endWidth: 2 }, { x: 10, y: 10 }], closed: false };
    const { bands, hairlines } = polylineWidthBands(e);
    expect(hairlines).toHaveLength(0);
    expect(bands).toHaveLength(3);
    expect(bands[0]).toEqual([{ x: 0, y: 1 }, { x: 10, y: 1 }, { x: 10, y: -1 }, { x: 0, y: -1 }]);
  });
});

describe('PLINE arc choices', () => {
  const arcAfter = (inputs: string[]) => pline(['0,0', 'A', ...inputs]);

  it('Radius: a 5 mm arc to an endpoint 10 mm away is a half circle', () => {
    const { entity } = arcAfter(['R', '5', '10,0', '']);
    near(entity!.vertices[0].bulge!, 1);
    expect(entity!.vertices[1]).toEqual({ x: 10, y: 0 });
  });

  it('Radius: an endpoint more than twice the radius away is refused with a reason', () => {
    const p = arcAfter(['R', '5', '20,0']);
    expect(p.logs).toEqual(['PLINE: That endpoint is more than twice the radius away. Pick a nearer point or type R for a larger radius.']);
    expect(p.state!.polyVerts).toHaveLength(1);
  });

  it('Radius continues the direction of the line before it', () => {
    // A line going +x, then R5 to (15,5): the arc must leave tangentially (bending left), so the bulge is positive.
    const { entity } = pline(['0,0', '10,0', 'A', 'R', '5', '15,5', '']);
    expect(entity!.vertices[1].bulge!).toBeGreaterThan(0);
    near(entity!.vertices[1].bulge!, Math.tan(Math.PI / 8));
  });

  it('Center: the endpoint lies on the circle in the direction of the click, counter-clockwise', () => {
    // From (0,0) around (5,0) towards (5,-8): a quarter circle counter-clockwise, ending at (5,-5).
    const { entity } = arcAfter(['CE', '5,0', '5,-8', '']);
    near(entity!.vertices[1].x, 5);
    near(entity!.vertices[1].y, -5);
    near(entity!.vertices[0].bulge!, Math.tan(Math.PI / 8));
  });

  it('Center with a typed included angle', () => {
    const { entity } = arcAfter(['CE', '5,0', '90', '']);
    near(entity!.vertices[1].x, 5);
    near(entity!.vertices[1].y, -5);
    near(entity!.vertices[0].bulge!, Math.tan(Math.PI / 8));
  });

  it('Angle: the included angle and then the endpoint', () => {
    const { entity } = arcAfter(['AN', '-90', '10,0', '']);
    near(entity!.vertices[0].bulge!, -Math.tan(Math.PI / 8));
  });

  it('Second point: the arc through three points', () => {
    const { entity } = arcAfter(['S', '5,5', '10,0', '']);
    near(entity!.vertices[0].bulge!, -1);
    const p = arcAfter(['S', '5,0', '10,0']);
    expect(p.logs).toEqual(['PLINE: The three points are on one line. Pick an end point off that line.']);
  });

  it('an arc choice in line mode, or a word that is no choice, gets an answer instead of silence', () => {
    expect(pline(['0,0', 'R']).logs).toEqual(['PLINE: Radius, Center, Angle and Second point are arc choices. Type A for arc first.']);
    expect(arcAfter(['X']).logs).toEqual(['PLINE: "X" is not a choice here. Type L, R, CE, AN, S, W, H, U, or click a point or enter coordinates, e.g. 10,20.']);
  });

  it('a click while Radius waits for a number says what is missing', () => {
    let p = arcAfter(['R']);
    const res = handleCommandPoint(p.state!, { x: 3, y: 3 }, p.doc, 0);
    expect(res.logs).toEqual(['PLINE: Enter a radius greater than 0.']);
    p = arcAfter(['AN']);
    expect(commandStepCommaRole(p.state)).toBe('number-only');
  });

  it('the old arc keys still work: a clicked endpoint draws the tangent arc as before', () => {
    const { entity } = pline(['0,0', '10,0', 'A', '20,10', '']);
    near(entity!.vertices[1].bulge!, Math.tan(Math.PI / 8));
  });
});

describe('PLINE widths in files', () => {
  const arrow = (): CadDocument => {
    const doc = createBlankDocument();
    const { entity } = pline(['0,0', 'W', '2', '2', '40,0', 'W', '6', '0', '55,0', ''], doc);
    const arc = pline(['0,20', 'W', '1', '3', 'A', 'R', '10', '20,20', ''], doc).entity!;
    return { ...doc, entities: [entity as CadEntity, arc as CadEntity, { ...(entity as PolylineEntity), id: 'c', vertices: entity!.vertices.map((v) => ({ x: v.x, y: v.y + 50 })), width: 4 }] };
  };

  it('DXF keeps start and end width per segment and the constant width', () => {
    const doc = arrow();
    const text = writeDxf(doc);
    expect(text).toMatch(/\n40\n2\n41\n2\n/);
    const back = parseDxf(text).entities.filter((e): e is PolylineEntity => e.type === 'polyline');
    expect(back.map((e) => e.vertices.map(({ startWidth, endWidth }) => [startWidth, endWidth]))).toEqual(
      doc.entities.map((e) => (e as PolylineEntity).vertices.map(({ startWidth, endWidth }) => [startWidth, endWidth])),
    );
    expect(back[2].width).toBe(4);
    expect(writeDxf({ ...doc, entities: parseDxf(text).entities })).toBe(text.replace(/\r/g, ''));
  });

  it('DWG keeps start and end width per segment', async () => {
    const doc = arrow();
    const res = await parseDwg(writeDwgR2000(doc), 'arrow.dwg');
    const back = res.doc.entities.filter((e): e is PolylineEntity => e.type === 'polyline');
    expect(back).toHaveLength(3);
    expect(back[0].vertices.map(({ startWidth, endWidth }) => [startWidth, endWidth])).toEqual([[2, 2], [6, 0], [undefined, undefined]]);
    near(back[1].vertices[0].startWidth!, 1);
    near(back[1].vertices[0].endWidth!, 3);
    expect(back[2].width).toBe(4);
    expect(back[2].vertices[0].startWidth).toBeUndefined();
  });

  it('uniform per-vertex widths from a file become the constant width', () => {
    const out = normalizePolylineWidths([{ x: 0, y: 0, startWidth: 2, endWidth: 2 }, { x: 1, y: 0, startWidth: 2, endWidth: 2 }], false, undefined);
    expect(out).toEqual({ vertices: [{ x: 0, y: 0 }, { x: 1, y: 0 }], width: 2 });
  });
});

describe('PLINE Width and arc texts in every language', () => {
  const OTHER = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
  beforeAll(async () => { await Promise.all(OTHER.map((l) => loadAppLanguage(l))); });

  it('every new step and answer is translated, with the value and keys kept', () => {
    const steps = [
      pline(['0,0', 'W']).state!, pline(['0,0', 'W', '2']).state!, pline(['0,0', 'H']).state!, pline(['0,0', 'H', '1']).state!,
      pline(['0,0', 'A', 'R']).state!, pline(['0,0', 'A', 'R', '5']).state!, pline(['0,0', 'A', 'CE']).state!,
      pline(['0,0', 'A', 'CE', '5,0']).state!, pline(['0,0', 'A', 'AN']).state!, pline(['0,0', 'A', 'AN', '90']).state!,
      pline(['0,0', 'A', 'S']).state!, pline(['0,0', 'A', 'S', '5,5']).state!,
    ];
    const answers = [
      ...pline(['0,0', 'W', '-1']).logs, ...pline(['0,0', 'A', 'R', '0']).logs, ...pline(['0,0', 'A', 'AN', '0']).logs,
      ...pline(['0,0', 'A', 'CE', '0,0']).logs, ...pline(['0,0', 'A', 'S', '0,0']).logs, ...pline(['0,0', 'A', 'R', '5', '20,0']).logs,
      ...pline(['0,0', 'A', 'S', '5,0', '10,0']).logs, ...pline(['0,0', 'R']).logs, ...pline(['0,0', 'A', 'X']).logs,
    ];
    expect(answers).toHaveLength(9);
    for (const lang of OTHER) {
      for (const st of steps) {
        const shown = commandPrompt(st, lang);
        expect(shown, `${lang}: ${st.prompt}`).not.toBe(st.prompt);
        expect(shown).not.toMatch(/Specify/);
      }
      for (const line of answers) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).not.toBe(line);
      }
    }
    expect(commandPrompt(steps[1], 'da')).toBe('PLINE Angiv slutbredde <2>:');
    expect(commandHistoryLine(answers[8], 'de')).toBe('PLINE: „X“ ist hier keine Auswahl. Geben Sie L, R, CE, AN, S, W, H, U ein, oder klicken Sie auf einen Punkt oder geben Sie Koordinaten ein, z. B. 10,20.');
  });
});

describe('TRIM, EXTEND, OFFSET, FILLET, EXPLODE and JOIN on a polyline with width', () => {
  const doc = createBlankDocument();
  const base = makeBaseProps(doc);
  const arrowPl = (): PolylineEntity => ({ ...base, id: 'pl', type: 'polyline', closed: false, vertices: [
    { x: 0, y: 0, startWidth: 2, endWidth: 2 }, { x: 40, y: 0, startWidth: 6, endWidth: 0 }, { x: 55, y: 0 }] });
  const line = (id: string, x: number): CadEntity => ({ ...base, id, type: 'line', p1: { x, y: -10 }, p2: { x, y: 10 } });

  it('TRIM keeps the width on the piece that stays; EXTEND keeps the end segment\'s widths', async () => {
    const { trimEntityAtPoint, extendEntityAtPoint } = await import('@core/modifyOps');
    const pl = arrowPl();
    const d = { ...doc, entities: [pl, line('cut', 20), line('wall', 70)] };
    const trimmed = trimEntityAtPoint(d, pl, { x: 10, y: 0 })!.addEntities[0] as PolylineEntity;
    expect(trimmed.vertices).toEqual([{ x: 20, y: 0, startWidth: 2, endWidth: 2 }, { x: 40, y: 0, startWidth: 6, endWidth: 0 }, { x: 55, y: 0 }]);
    const extended = extendEntityAtPoint(d, pl, { x: 54, y: 0 }) as PolylineEntity;
    expect(extended.vertices).toEqual([{ x: 0, y: 0, startWidth: 2, endWidth: 2 }, { x: 40, y: 0, startWidth: 6, endWidth: 0 }, { x: 70, y: 0 }]);
  });

  it('OFFSET copies the widths; FILLET gives the rounded corner the corner\'s width', async () => {
    const { offsetEntityDetailed, filletPolylineEntity } = await import('@core/modifyOps');
    const square: PolylineEntity = { ...arrowPl(), vertices: [{ x: 0, y: 0, startWidth: 2, endWidth: 2 }, { x: 40, y: 0, startWidth: 3, endWidth: 3 }, { x: 40, y: 30 }] };
    const off = offsetEntityDetailed(square, 5, { x: 10, y: 10 }).entities[0] as PolylineEntity;
    expect(off.vertices.map((v) => [v.startWidth, v.endWidth])).toEqual([[2, 2], [3, 3], [undefined, undefined]]);
    const rounded = filletPolylineEntity(square, 8);
    expect(rounded.vertices.map((v) => [v.startWidth, v.endWidth])).toEqual([[2, 2], [2, 2], [3, 3], [undefined, undefined]]);
    const constant = offsetEntityDetailed({ ...square, vertices: square.vertices.map(({ x, y }) => ({ x, y })), width: 4 }, 5, { x: 10, y: 10 }).entities[0] as PolylineEntity;
    expect(constant.width).toBe(4);
  });

  it('JOIN keeps each piece\'s width; EXPLODE says the width is not kept', async () => {
    const { joinEntitiesForCommand } = await import('@core/entityOps');
    const a: PolylineEntity = { ...arrowPl(), id: 'a', vertices: [{ x: 0, y: 0, startWidth: 1, endWidth: 3 }, { x: 10, y: 0 }] };
    const b: PolylineEntity = { ...arrowPl(), id: 'b', width: 2, vertices: [{ x: 10, y: 0 }, { x: 20, y: 5 }] };
    const joined = joinEntitiesForCommand([a, b]).joined[0] as PolylineEntity;
    expect(joined.vertices.map((v) => [v.startWidth, v.endWidth])).toEqual([[1, 3], [2, 2], [undefined, undefined]]);
    const d = { ...doc, entities: [arrowPl()] };
    const start = startCommand('EXPLODE', d, new Set(['pl']));
    const res = start.nextState ? handleCommandInput(start.nextState, '', d, null, 0) : start;
    const warning = 'Lines and arcs cannot keep the polyline width. Undo to restore it.';
    expect(res.logs).toContain(warning);
    expect(res.outcome).toMatchObject({ summary: warning, tone: 'warn', persistent: true });
  });
});
