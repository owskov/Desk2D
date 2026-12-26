import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { runCadScript } from './scriptRunner';

// script-svar-01 point 3: -HATCH P also takes the pattern's scale and angle; -GROUP says what it takes when an
// option is unknown.

const base = createBlankDocument('Svar');
const square = (id: string, x: number, size = 20): CadEntity =>
  ({
    ...makeBaseProps(base),
    id,
    type: 'polyline',
    closed: true,
    vertices: [{ x, y: 0 }, { x: x + size, y: 0 }, { x: x + size, y: size }, { x, y: size }],
  }) as CadEntity;
const drawing = (): CadDocument => ({ ...createBlankDocument('Svar'), entities: [square('s1', 0), square('s2', 50)] });
const run = (text: string, doc: CadDocument = drawing()) => runCadScript(text, doc);
const hatches = (d: CadDocument) => d.entities.filter((e) => e.type === 'hatch') as Array<Extract<CadEntity, { type: 'hatch' }>>;

describe('-HATCH P', () => {
  it('pattern, scale and angle on their own lines, then the point', () => {
    const res = run('-HATCH\nP\nANSI31\n2\n45\n10,10\n\n');
    expect(res.error).toBeUndefined();
    expect(hatches(res.doc)[0]).toMatchObject({ pattern: 'ANSI31', scale: 2, angle: 45 });
  });

  it('the same on one line', () => {
    const res = run('-HATCH P ANSI31 2 45 10,10\n\n');
    expect(res.error).toBeUndefined();
    expect(hatches(res.doc)[0]).toMatchObject({ pattern: 'ANSI31', scale: 2, angle: 45 });
  });

  it('Enter keeps the scale and the angle', () => {
    const doc = drawing();
    const res = run('-HATCH P ANSI31\n\n\n10,10\n\n', doc);
    expect(res.error).toBeUndefined();
    expect(hatches(res.doc)[0]).toMatchObject({ pattern: 'ANSI31', scale: doc.settings.hatchScale, angle: doc.settings.hatchAngle });
  });

  it('a script that gives the point right after the pattern hatches as before', () => {
    const doc = drawing();
    const res = run('-HATCH P ANSI31 10,10\n\nCIRCLE 100,100 3\n', doc);
    expect(res.error).toBeUndefined();
    expect(hatches(res.doc)[0]).toMatchObject({ pattern: 'ANSI31', scale: doc.settings.hatchScale });
    expect(res.doc.entities.some((e) => e.type === 'circle')).toBe(true);
  });

  it('a scale of 0 is refused', () => {
    expect(run('-HATCH P ANSI31 0 0 10,10\n').error).toMatch(/^Line 1: Invalid input "0" for HATCH: the scale must be greater than 0\.$/);
  });
});

describe('-GROUP', () => {
  it('C, name, description and objects make a named group', () => {
    const res = run('-GROUP\nC\nPARTS\nTwo squares\nW -5,-5 80,30\n\n');
    expect(res.error).toBeUndefined();
    const groups = Object.values(res.doc.groups ?? {});
    expect(groups.map((g) => g.name)).toEqual(['PARTS']);
  });

  it('E ungroups by name', () => {
    const res = run('-GROUP C PARTS "" W -5,-5 80,30\n\n-GROUP E PARTS\n');
    expect(res.error).toBeUndefined();
    expect(Object.keys(res.doc.groups ?? {})).toHaveLength(0);
  });

  it.each(['Order', 'A', 'XYZ'])('an option it does not answer ("%s") says what it takes', (opt) => {
    expect(run(`-GROUP ${opt}\n`).error).toBe(
      `Line 1: Invalid input "${opt}" for -GROUP: in a script, -GROUP takes Create (C), Unnamed (U) or Explode (E). To group objects, write -GROUP C, the name, the description and the objects.`,
    );
  });

  it('a name already in use is refused', () => {
    expect(run('-GROUP C PARTS "" W -5,-5 80,30\n\n-GROUP C PARTS\n').error).toBe('Line 3: Invalid input "PARTS" for -GROUP: A group named "PARTS" already exists.');
  });
});
