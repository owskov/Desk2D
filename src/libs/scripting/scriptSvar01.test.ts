import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { runCadScript } from './scriptRunner';

// script-svar-01: a script answers the dash commands on the same line or on the lines after, in the order AutoCAD LT's
// console asks for them (the facit is in the report). A missing answer stops the run with the line, the command and
// its question.

const base = createBlankDocument('Svar');
const circle = (id: string, x: number, y: number, r = 10, layer = '0'): CadEntity =>
  ({ ...makeBaseProps(base), id, layer, type: 'circle', center: { x, y }, radius: r }) as CadEntity;
const withUnused = (): CadDocument => ({
  ...createBlankDocument('Svar'),
  layers: [...base.layers, { ...base.layers[0], name: 'OLD' }],
  entities: [circle('c', 0, 0)],
});
const run = (text: string, doc: CadDocument = withUnused()) => runCadScript(text, doc);
const types = (d: CadDocument) => d.entities.map((e) => e.type).sort();

describe('-PURGE', () => {
  it('takes A, * and N on their own lines as answers, and never starts ARC', () => {
    const res = run('-PURGE\nA\n*\nN\nCIRCLE 50,0 5\n');
    expect(res.error).toBeUndefined();
    expect(res.doc.layers.map((l) => l.name)).not.toContain('OLD');
    expect(types(res.doc)).toEqual(['circle', 'circle']);
  });

  it('gives the same drawing with the answers on the same line, and as PURGE', () => {
    const sameLine = run('-PURGE A * N\n');
    const purge = run('PURGE\n');
    expect(sameLine.error).toBeUndefined();
    expect(sameLine.doc.layers.map((l) => l.name)).toEqual(purge.doc.layers.map((l) => l.name));
  });

  it('LA with a name keeps the layers that do not match', () => {
    const doc = { ...withUnused(), layers: [...withUnused().layers, { ...base.layers[0], name: 'KEEP' }] };
    const res = run('-PURGE\nLA\nOLD\nN\n', doc);
    expect(res.doc.layers.map((l) => l.name)).toEqual(expect.arrayContaining(['KEEP']));
    expect(res.doc.layers.map((l) => l.name)).not.toContain('OLD');
  });

  it('asks for each name with Verify = Yes', () => {
    const res = run('-PURGE\nLA\nOLD\nY\nN\n');
    expect(res.error).toBeUndefined();
    expect(res.doc.layers.map((l) => l.name)).toContain('OLD');
    expect(run('-PURGE\nLA\nOLD\nY\nY\n').doc.layers.map((l) => l.name)).not.toContain('OLD');
  });

  it('a missing answer stops with the line, the command and the question', () => {
    const next = run('-PURGE\nCIRCLE 50,0 5\n');
    expect(next.error).toBe(
      'Line 2: -PURGE is still waiting for an answer to "Enter type of unused objects to purge [Blocks/Dimstyles/Groups/LAyers/LTypes/textSTyles/Zero-length geometry/Empty text objects/All]". "CIRCLE" starts a new command, so the answer is missing. Write the answer on the line before it.',
    );
    expect(next.doc.entities).toHaveLength(1);
    const end = run('-PURGE\n');
    expect(end.error).toMatch(/^Line 1: -PURGE is still waiting for an answer to "Enter type of unused objects to purge .*", but the script ended\. Write the answer on a new line at the end\.$/);
  });
});

describe('HATCH and IMAGEATTACH in a script', () => {
  const box = (): CadDocument => ({
    ...createBlankDocument('H'),
    entities: [circle('c', 0, 0, 20)],
  });

  it('HATCH without a point stops at the next command instead of taking it as the answer', () => {
    const res = run('HATCH\nCIRCLE 50,0 5\n', box());
    expect(res.error).toBe('Line 2: HATCH is still waiting for input, so "CIRCLE" was read as part of it. Put an empty line before "CIRCLE" to end HATCH.');
    expect(types(res.doc)).toEqual(['circle']);
    // With its point HATCH works as before.
    expect(types(run('-HATCH 0,0 \nCIRCLE 50,0 5\n', box()).doc)).toEqual(['circle', 'circle', 'hatch']);
  });

  it('IMAGEATTACH is not skipped without a word: the run says so and goes on', () => {
    const res = run('IMAGEATTACH\nCIRCLE 50,0 5\n', box());
    expect(res.error).toBeUndefined();
    expect(res.notices).toEqual(['Line 1: IMAGEATTACH was skipped: it opens a file picker, which a script cannot fill in. Attach the file afterwards with IMAGEATTACH on the command line.']);
    expect(res.requestedActions ?? []).not.toContain('imageAttach');
    expect(types(res.doc)).toEqual(['circle', 'circle']);
  });

  it('IMAGEATTACH with answers on its line stops before they run as commands', () => {
    const res = run('IMAGEATTACH plan.png 0,0 1 0\n', box());
    expect(res.error).toMatch(/^Line 1: IMAGEATTACH opens a dialog, which a script cannot fill in\./);
  });

  it('a script that works today gives the same drawing', () => {
    const script = 'LINE 0,0 100,0 \nCIRCLE 50,50 10\n-LAYER M HOLES C 1 HOLES \nTEXT 0,20 2.5 0 Hello\nPURGE\n';
    const res = run(script, box());
    expect(res.error).toBeUndefined();
    expect(types(res.doc)).toEqual(['circle', 'circle', 'line', 'text']);
  });
});
