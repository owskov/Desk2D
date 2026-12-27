import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity } from '@core/index';
import { HELP_ARTICLES } from '@core/helpContent';
import { SCRIPTING_HELP_ARTICLES } from '@core/helpScripting';
import { runCadScript } from '../libs/scripting/scriptRunner';

/**
 * F1 Help examples do what F1 says (gns-hjaelp-passer-01). Each case types the example from an English Help line
 * into the engine and checks the result the line promises. The line itself is checked first, so a reworded Help
 * line points here instead of leaving a stale example behind.
 */

const ALL = [...HELP_ARTICLES, ...SCRIPTING_HELP_ARTICLES];

function helpLine(articleId: string, fragment: string): string {
  const art = ALL.find((a) => a.id === articleId);
  const line = [...(art?.steps ?? []), ...(art?.tips ?? []), art?.summary ?? ''].find((l) => l.includes(fragment));
  if (!line) throw new Error(`F1 Help ${articleId} no longer says "${fragment}": update this example`);
  return line;
}

type Line = Extract<CadEntity, { type: 'line' }>;
type Circle = Extract<CadEntity, { type: 'circle' }>;
type Poly = Extract<CadEntity, { type: 'polyline' }>;
const of = <T extends CadEntity['type']>(d: CadDocument, t: T) => d.entities.filter((e) => e.type === t) as Extract<CadEntity, { type: T }>[];
const run = (scr: string, doc: CadDocument = createBlankDocument('Help')) => runCadScript(scr, doc);
const end = (l: Line) => ({ x: Math.round(l.p2.x * 1000) / 1000, y: Math.round(l.p2.y * 1000) / 1000 });
const inInches = (): CadDocument => {
  const doc = createBlankDocument('Inch');
  return { ...doc, units: 'in', settings: { ...doc.settings, units: 'in' } } as CadDocument;
};

describe('F1 Help › Exact Coordinates: the typed examples', () => {
  it('100,50 is absolute, @50,25 relative and @120<45 polar', () => {
    helpLine('coordinates-input', 'type X,Y (for example 100,50)');
    helpLine('coordinates-input', 'prefix with @ (for example @50,25)');
    helpLine('coordinates-input', '@distance<angle in degrees CCW (for example @120<45)');
    expect(end(of(run('LINE 0,0 100,50 \n').doc, 'line')[0])).toEqual({ x: 100, y: 50 });
    expect(end(of(run('LINE 10,10 @50,25 \n').doc, 'line')[0])).toEqual({ x: 60, y: 35 });
    expect(end(of(run('LINE 0,0 @120<45 \n').doc, 'line')[0])).toEqual({ x: 84.853, y: 84.853 });
  });

  it('6-3/4 is 6.75 in an inch drawing, 100-3/4 is 99.25 in mm, and the history says which number was used', () => {
    helpLine('coordinates-input', '6-3/4 and 6 3/4 are 6.75');
    helpLine('coordinates-input', 'In millimetre drawings 100-3/4 is 100 minus 3/4');
    const inch = run('LINE 100,100 @6-3/4<0 \n', inInches());
    expect(end(of(inch.doc, 'line')[0])).toEqual({ x: 106.75, y: 100 });
    expect(inch.logs.join('\n')).toContain('6.75');
    const mm = run('LINE 0,0 @100-3/4<0 \n');
    expect(end(of(mm.doc, 'line')[0])).toEqual({ x: 99.25, y: 0 });
    expect(mm.logs.join('\n')).toContain('99.25');
  });

  it('45-1/2 is 44.5 degrees, in @10<45-1/2 and for TEXT in a script', () => {
    helpLine('coordinates-input', '45-1/2 is 45 minus 1/2 = 44.5');
    const l = of(run('LINE 0,0 @10<45-1/2 \n').doc, 'line')[0];
    expect((Math.atan2(l.p2.y, l.p2.x) * 180) / Math.PI).toBeCloseTo(44.5, 9);
    const t = of(run('TEXT 0,0 2.5 45-1/2 Label\n').doc, 'text')[0];
    expect(t.text).toBe('Label');
    expect((t.rotation * 180) / Math.PI).toBeCloseTo(44.5, 9);
  });

  it('there is no angle lock with <45: it says so and how to type length and angle together', () => {
    helpLine('coordinates-input', 'There is no angle lock with <45');
    const r = run('LINE 0,0 <45 \n');
    expect(r.error).toContain('no angle lock');
    expect(r.error).toContain('@10<45');
  });

  it('a script reads a comma as x,y: a radius of 12,5 is the distance to the point 12,5', () => {
    helpLine('coordinates-input', 'scripts, LISP and AI commands always read a comma as x,y');
    expect(of(run('CIRCLE 0,0 12,5\n').doc, 'circle')[0].radius).toBeCloseTo(13, 9);
  });
});

describe('F1 Help › Drawing 2D Geometry', () => {
  it('CIRCLE supports Center-Radius, Diameter, 2P and 3P', () => {
    helpLine('drawing-geometry', 'CIRCLE (C) supports Center-Radius, Diameter, 2P, 3P, and TTR');
    expect(of(run('CIRCLE 0,0 5\n').doc, 'circle')[0].radius).toBe(5);
    expect(of(run('CIRCLE 0,0 D 20\n').doc, 'circle')[0].radius).toBe(10);
    const p2 = of(run('CIRCLE 2P 0,0 10,0\n').doc, 'circle')[0];
    expect([p2.center.x, p2.center.y, p2.radius]).toEqual([5, 0, 5]);
    const p3 = of(run('CIRCLE 3P 0,0 10,0 5,5\n').doc, 'circle')[0];
    expect(p3.center.x).toBeCloseTo(5, 9);
    expect(p3.radius).toBeCloseTo(5, 9);
  });

  it('RECTANG and POLYGON make closed profiles', () => {
    helpLine('drawing-geometry', 'RECTANG (REC), POLYGON (POL), ELLIPSE (EL), and SPLINE create closed profiles');
    const rect = of(run('RECTANG 0,0 100,50\n').doc, 'polyline')[0];
    expect(rect.closed).toBe(true);
    expect(rect.vertices).toHaveLength(4);
    const hex = of(run('POLYGON 6 0,0 I 50\n').doc, 'polyline')[0];
    expect(hex.closed).toBe(true);
    expect(hex.vertices).toHaveLength(6);
  });

  it('HATCH fills a closed boundary with a standard pattern and stays associative', () => {
    helpLine('drawing-geometry', 'HATCH (H, BH) fills closed boundaries with standard CAD patterns');
    const r = run('RECTANG 0,0 100,100\nHATCH 50,50\n\n');
    expect(of(r.doc, 'hatch')).toHaveLength(1);
    expect(r.logs.join('\n')).toMatch(/ANSI31 hatch \(1 loop, associative\)/);
  });
});

describe('F1 Help › Modifying Geometry', () => {
  it('MOVE, COPY, ROTATE, MIRROR and SCALE transform the selected objects', () => {
    helpLine('editing-modifying', 'Transform selected objects with MOVE (M), COPY (CO), ROTATE (RO), MIRROR (MI), SCALE (SC)');
    expect(of(run('CIRCLE 0,0 5\nMOVE L  0,0 50,0\n').doc, 'circle').map((c) => c.center.x)).toEqual([50]);
    expect(of(run('CIRCLE 0,0 5\nCOPY L  0,0 50,0\n\n').doc, 'circle').map((c) => c.center.x).sort((a, b) => a - b)).toEqual([0, 50]);
    expect(end(of(run('LINE 0,0 10,0 \nROTATE L  0,0 90\n').doc, 'line')[0])).toEqual({ x: 0, y: 10 });
    expect(of(run('LINE 1,0 10,0 \nMIRROR L  0,0 0,10 N\n').doc, 'line').map((l) => l.p2.x).sort((a, b) => a - b)).toEqual([-10, 10]);
    expect(of(run('CIRCLE 0,0 5\nSCALE L  0,0 2\n').doc, 'circle')[0].radius).toBe(10);
  });

  it('OFFSET makes a parallel copy at the typed distance', () => {
    helpLine('editing-modifying', 'Create parallel geometry with OFFSET (O)');
    expect(of(run('CIRCLE 0,0 5\nOFFSET 10 5,0 20,0\n\n').doc, 'circle').map((c) => c.radius).sort((a, b) => a - b)).toEqual([5, 15]);
  });

  it('FILLET rounds the corner between two picked edges of a rectangle', () => {
    helpLine('editing-modifying', 'FILLET (F)');
    const r = run('RECTANG 0,0 150,100\nFILLET R 10\n75,0\n150,50\n');
    const v = of(r.doc, 'polyline')[0].vertices;
    expect(v).toHaveLength(5);
    expect(v.filter((p) => Math.abs(p.bulge ?? 0) > 1e-9)).toHaveLength(1);
    expect(r.logs).toContain('FILLET: Applied radius 10.');
  });

  it('ARRAY makes rectangular copies: -ARRAY in a script gives 12 holes as one associative array', () => {
    helpLine('editing-modifying', 'patterned copies with ARRAY (Rectangular, Polar, or Path)');
    const holes = of(run('CIRCLE 100,100 5\n-ARRAY L  R 2 6 1280 456\n').doc, 'circle');
    expect(holes).toHaveLength(12);
    expect(new Set(holes.map((c) => c.arrayMeta?.arrayId)).size).toBe(1);
    expect(Math.max(...holes.map((c) => c.center.x))).toBe(100 + 5 * 456);
    expect(Math.max(...holes.map((c) => c.center.y))).toBe(100 + 1280);
  });
});

describe('F1 Help › Measuring', () => {
  it('DIST gives distance and angle, AREA area and perimeter, ID the point', () => {
    helpLine('parametric-constraints', 'Run DIST (DI) for point-to-point distance/angle, AREA (AA) for perimeter and area, ID for point coordinates');
    expect(run('DIST 0,0 30,40\n').logs.join('\n')).toMatch(/Distance = 50\.00 mm \| Angle = 53\.13°/);
    expect(run('AREA 0,0 100,0 100,50 0,50 \n').logs.join('\n')).toMatch(/Area = 5000\.00 mm² \| Perimeter = 300\.00 mm/);
    expect(run('ID 12,34\n').logs.join('\n')).toMatch(/X = 12\.00, Y = 34\.00/);
  });
});

describe('F1 Help › Dimensions & Text', () => {
  it('DIMLINEAR places a dimension where the drawing keeps its dimensions and says on which layer', () => {
    helpLine('dimensions-annotation', 'Create associative dimensions with DIMLINEAR (DLI)');
    const r = run('DIMLINEAR 0,0 100,0 50,20\n');
    const dims = of(r.doc, 'dimension');
    expect(dims).toHaveLength(1);
    expect(dims[0].layer).toBe('DIMENSIONS');
    expect(r.logs.join('\n')).toContain('Placed on layer "DIMENSIONS"');
  });
});

describe('F1 Help › Scripts (.scr)', () => {
  it('a command that only opens a dialog stops the script there and says why', () => {
    helpLine('scripts-scr', 'such as -TABLE, stops the script on that line and says why');
    const r = run('-TABLE\nCIRCLE 0,0 5\n');
    expect(r.error).toMatch(/^Line 1: -TABLE opens a dialog/);
    expect(r.doc.entities).toHaveLength(0);
  });

  it('-INSERT TITLE 0,0 1 1 0 places the block; a missing answer stops with the line, the command and its question', () => {
    helpLine('scripts-scr', '-INSERT TITLE 0,0 1 1 0 places the block TITLE at 0,0');
    const r = run('CIRCLE 0,0 5\n-BLOCK TITLE 0,0 W -10,-10 10,10\n\n-INSERT TITLE 0,0 1 1 0\n');
    expect(r.error).toBeUndefined();
    expect(of(r.doc, 'insert')).toMatchObject([{ blockName: 'TITLE', position: { x: 0, y: 0 } }]);
    helpLine('scripts-scr', 'If an answer is missing, the script stops with the line, the command and its question');
    expect(run('-PURGE\nCIRCLE 0,0 5\n').error).toMatch(/^Line 2: -PURGE is still waiting for an answer to "Enter type of unused objects/);
    helpLine('scripts-scr', '-PLOT writes a PDF of Model');
    expect(run('-PLOT N\n\n\n\nplan.pdf\nN\nY\n').requestedHostActions?.map((a) => a.action)).toEqual(['plotPdf']);
  });

  it('-HATCH P ANSI31 2 45 50,50 hatches with that scale and angle; -MTEXT takes its lines', () => {
    helpLine('scripts-scr', '-HATCH P ANSI31 2 45 50,50');
    const r = run('RECTANG 0,0 100,100\n-HATCH P ANSI31 2 45 50,50\n\n-MTEXT 0,-10 80,-30\nFirst\nSecond\n\n');
    expect(r.error).toBeUndefined();
    expect(of(r.doc, 'hatch')).toMatchObject([{ pattern: 'ANSI31', scale: 2, angle: 45 }]);
    expect(of(r.doc, 'mtext').map((m) => m.text)).toEqual(['First\nSecond']);
    helpLine('scripts-scr', 'IMAGEATTACH and other commands that open a file picker are skipped with a note');
    expect(run('IMAGEATTACH\nCIRCLE 0,0 5\n').notices).toHaveLength(1);
  });
});

describe('F1 Help › Settings', () => {
  it('LANGUAGE goes to the next of all 13 languages, and its label, description and message say so', async () => {
    helpLine('v5-studio-production-tools', 'LANGUAGE switches the user interface to the next of the 13 languages');
    const { tryStartV5Command } = await import('./v5Commands');
    const { SUPPORTED_APP_LANGUAGES } = await import('@core/i18n');
    const { COMMAND_CATALOG } = await import('@core/commands');
    const r = tryStartV5Command('LANGUAGE', createBlankDocument('Lang'), new Set());
    expect(r?.exportAction).toBe('toggleLanguage');
    const log = (r?.logs ?? []).join('\n');
    for (const lang of SUPPORTED_APP_LANGUAGES) expect(log).toContain(lang.toUpperCase());
    const def = COMMAND_CATALOG.find((c) => c.name === 'LANGUAGE');
    expect(def?.label).not.toMatch(/EN\/DA/);
    expect(def?.description).not.toMatch(/English and Danish/);
  });
});
