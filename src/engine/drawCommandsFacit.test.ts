import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument } from '@core/index';
import type { Point2D } from '@geom/index';
import { commandHistoryLine } from '@core/commandDisplay';
import { parseCadInput } from '@core/coords';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from '@core/i18n';
import {
  computeCommandPreview,
  handleCommandInput,
  handleCommandPoint,
  startCommand,
  type ActiveCommandState,
  type CommandActionResult,
} from './commandRunner';

// gns-tegn-01: the drawing commands checked against a list of expected results written before reading the code.
// Each block below is a result that differed from that list.
const PLINE_ZERO = 'PLINE: Zero-length segment ignored — specify a distinct next point.';
const SPLINE_SAME = 'SPLINE: Fit point ignored — it is the same as the previous point.';
const XLINE_SAME = 'XLINE: Pick a through point away from the first point.';
const RAY_SAME = 'RAY: Pick a through point away from the start point.';
const ELLIPSE_ZERO = 'ELLIPSE: Major and minor axis radii must be greater than 0.';
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
});

/** Run a command with typed input ('' = Enter) and return the new entities, the messages and the live state. */
function run(cmd: string, inputs: string[]) {
  let doc: CadDocument = createBlankDocument();
  let state: ActiveCommandState | null = startCommand(cmd, doc, new Set()).nextState ?? null;
  const logs: string[] = [];
  let last: CommandActionResult | undefined;
  for (const input of inputs) {
    if (!state) throw new Error(`${cmd} ended before "${input}"`);
    last = handleCommandInput(state, input, doc, null, 0);
    if (last.docPatch) doc = last.docPatch(doc);
    logs.push(...(last.logs ?? []));
    state = last.nextState ?? null;
  }
  return { doc, entities: doc.entities, logs, state, last };
}

const near = (a: Point2D[], b: Point2D[]) => {
  expect(a).toHaveLength(b.length);
  a.forEach((p, i) => {
    expect(p.x).toBeCloseTo(b[i].x, 9);
    expect(p.y).toBeCloseTo(b[i].y, 9);
  });
};

describe('PLINE ignores a point on top of the last vertex, like LINE', () => {
  it.each([
    ['line mode', ['0,0', '0,0', '10,0', '']],
    ['line mode, later vertex', ['0,0', '10,0', '10,0', '10,10', '']],
    ['arc mode', ['0,0', '10,0', 'A', '10,0', '20,10', '']],
  ])('%s: no zero-length segment, and a message', (_what, inputs) => {
    const r = run('PLINE', inputs);
    expect(r.logs).toContain(PLINE_ZERO);
    const pl = r.entities[0];
    if (pl?.type !== 'polyline') throw new Error('Expected a polyline');
    for (let i = 1; i < pl.vertices.length; i++) {
      expect(Math.hypot(pl.vertices[i].x - pl.vertices[i - 1].x, pl.vertices[i].y - pl.vertices[i - 1].y)).toBeGreaterThan(1e-6);
    }
  });

  it('keeps the state unchanged so the next point continues', () => {
    const r = run('PLINE', ['0,0', '10,0']);
    const same = handleCommandInput(r.state!, '10,0', r.doc, null, 0);
    expect(same.nextState).toBe(r.state);
    expect(same.docPatch).toBeUndefined();
  });
});

describe('SPLINE ignores a fit point on top of the previous one', () => {
  it('two clicks on one point make no spline', () => {
    const r = run('SPLINE', ['0,0', '0,0', '']);
    expect(r.logs).toContain(SPLINE_SAME);
    expect(r.entities).toHaveLength(0);
  });

  it('a repeated point in the middle is dropped', () => {
    const r = run('SPLINE', ['0,0', '5,5', '5,5', '10,0', '']);
    expect(r.entities[0]).toMatchObject({ type: 'spline', points: [{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 }] });
  });
});

describe('XLINE and RAY need a through point away from the first point', () => {
  it.each([
    ['XLINE', XLINE_SAME],
    ['RAY', RAY_SAME],
  ])('%s: the same point twice makes nothing and says so', (cmd, msg) => {
    const r = run(cmd, ['5,5', '5,5']);
    expect(r.entities).toHaveLength(0);
    expect(r.logs).toEqual([msg]);
    expect(r.state?.points).toEqual([{ x: 5, y: 5 }]);
    const next = run(cmd, ['5,5', '5,5', '5,15', '']);
    expect(next.entities).toMatchObject([{ type: cmd.toLowerCase(), origin: { x: 5, y: 5 }, dir: { x: 0, y: 1 } }]);
  });
});

describe('ELLIPSE refuses an axis endpoint on the center at once', () => {
  it('stays on the axis endpoint step with a message', () => {
    const r = run('ELLIPSE', ['0,0', '0,0']);
    expect(r.logs).toEqual([ELLIPSE_ZERO]);
    expect(r.state?.step).toBe(1);
    expect(run('ELLIPSE', ['0,0', '0,0', '10,0', '3']).entities[0]).toMatchObject({ type: 'ellipse', rx: 10, ry: 3 });
  });
});

describe('POLYGON orientation', () => {
  const s = Math.SQRT1_2 * 10;
  it('typed radius, 4 sides inscribed: an upright square with a horizontal bottom edge', () => {
    const pl = run('POLYGON', ['4', '0,0', 'I', '10']).entities[0];
    if (pl?.type !== 'polyline') throw new Error('Expected a polygon');
    near(pl.vertices, [{ x: s, y: s }, { x: -s, y: s }, { x: -s, y: -s }, { x: s, y: -s }]);
  });

  it('typed radius, 4 sides circumscribed: edges 10 from the center (a 20 x 20 square)', () => {
    const pl = run('POLYGON', ['4', '0,0', 'C', '10']).entities[0];
    if (pl?.type !== 'polyline') throw new Error('Expected a polygon');
    near(pl.vertices, [{ x: 10, y: 10 }, { x: -10, y: 10 }, { x: -10, y: -10 }, { x: 10, y: -10 }]);
  });

  it.each([3, 5, 7, 8])('typed radius, %i sides: the lowest edge is horizontal', (n) => {
    const pl = run('POLYGON', [String(n), '0,0', '10']).entities[0];
    if (pl?.type !== 'polyline') throw new Error('Expected a polygon');
    const minY = Math.min(...pl.vertices.map((v) => v.y));
    expect(pl.vertices.filter((v) => Math.abs(v.y - minY) < 1e-9)).toHaveLength(2);
  });

  it('typed radius, 6 sides: unchanged, first corner at 0°', () => {
    const pl = run('POLYGON', ['6', '0,0', '10']).entities[0];
    if (pl?.type !== 'polyline') throw new Error('Expected a polygon');
    expect(pl.vertices[0].x).toBe(10);
    expect(pl.vertices[0].y).toBe(0);
  });

  it('circumscribed click: the picked point is the midpoint of an edge, and the preview matches', () => {
    const doc = createBlankDocument();
    let st = startCommand('POLYGON', doc, new Set()).nextState!;
    st = handleCommandInput(st, '4', doc, null, 0).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 0).nextState!;
    st = handleCommandInput(st, 'C', doc, null, 0).nextState!;
    const pick = { x: 10, y: 0 };
    const drawn = handleCommandPoint(st, pick, doc, 0).docPatch!(doc).entities[0];
    const ghost = computeCommandPreview(st, pick, doc).entities[0];
    if (drawn.type !== 'polyline' || ghost.type !== 'polyline') throw new Error('Expected polygons');
    near(drawn.vertices, [{ x: 10, y: -10 }, { x: 10, y: 10 }, { x: -10, y: 10 }, { x: -10, y: -10 }]);
    expect(ghost.vertices).toEqual(drawn.vertices);
  });

  it('inscribed click: unchanged, a corner on the picked point', () => {
    const pl = run('POLYGON', ['4', '0,0', '10,0']).entities[0];
    if (pl?.type !== 'polyline') throw new Error('Expected a polygon');
    near(pl.vertices, [{ x: 10, y: 0 }, { x: 0, y: 10 }, { x: -10, y: 0 }, { x: 0, y: -10 }]);
  });
});

describe('RECTANG names a fillet or chamfer only when the corners were cut', () => {
  it('a fillet too large for the sides draws sharp corners and does not claim F=10', () => {
    const r = run('RECTANG', ['F', '10', '0,0', '10,5']);
    expect(r.entities[0]).toMatchObject({ type: 'polyline', closed: true });
    expect(r.logs).toContain('RECTANG created (10.00 x 5.00).');
  });

  it('a fillet that fits is still named', () => {
    expect(run('RECTANG', ['F', '1', '0,0', '10,5']).logs).toContain('RECTANG created (10.00 x 5.00, F=1).');
  });
});

describe('coordinates with too many commas', () => {
  it('"20,5,3,25" is no point (it would quietly become 20,5)', () => {
    expect(parseCadInput('20,5,3,25').kind).not.toBe('point');
    const r = run('LINE', ['10,10', '20,5,3,25', '']);
    expect(r.entities).toHaveLength(0);
    expect(r.logs[0]).toContain('Invalid input');
  });

  it('x,y and x,y,z stay points', () => {
    expect(parseCadInput('20,5')).toMatchObject({ kind: 'point', point: { x: 20, y: 5 } });
    expect(parseCadInput('20,5,3')).toMatchObject({ kind: 'point', point: { x: 20, y: 5 } });
  });
});

describe('the new messages in all 13 languages', () => {
  it.each([PLINE_ZERO, SPLINE_SAME, XLINE_SAME, RAY_SAME])('%s', (line) => {
    const cmd = line.split(':')[0];
    expect(commandHistoryLine(line, 'en')).toBe(line);
    for (const lang of OTHER_LANGS) {
      const shown = commandHistoryLine(line, lang);
      expect(shown, lang).not.toBe(line);
      expect(shown, lang).toMatch(new RegExp(`^${cmd}\\s?[:：]`));
    }
  });
});
