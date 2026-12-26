import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { runCadScript } from './scriptRunner';

// script-svar-01 point 2: the dash commands answer in the order AutoCAD LT's console asks (the facit in the report),
// on their own lines or on one line, and build what their dialogs build.

const base = createBlankDocument('Svar');
const circle = (id: string, x: number, y: number, r = 10): CadEntity =>
  ({ ...makeBaseProps(base), id, type: 'circle', center: { x, y }, radius: r }) as CadEntity;
const drawing = (): CadDocument => ({ ...createBlankDocument('Svar'), entities: [circle('c1', 0, 0), circle('c2', 30, 0, 5)] });
const run = (text: string, doc: CadDocument = drawing()) => runCadScript(text, doc);
const inserts = (d: CadDocument) => d.entities.filter((e) => e.type === 'insert') as Array<Extract<CadEntity, { type: 'insert' }>>;

describe('-BLOCK and -INSERT', () => {
  const makeBlock = '-BLOCK\nB1\n0,0\nW -20,-20 40,20\n\n';

  it('-BLOCK takes name, base point and objects on their own lines; the objects leave the drawing', () => {
    const res = run(makeBlock);
    expect(res.error).toBeUndefined();
    expect(res.doc.blocks.B1?.entities).toHaveLength(2);
    expect(res.doc.entities).toHaveLength(0);
  });

  it('-BLOCK over an existing name asks Redefine; N leaves the block alone', () => {
    const res = run(`${makeBlock}CIRCLE 100,100 3\n-BLOCK\nB1\nN\n`);
    expect(res.error).toBeUndefined();
    expect(res.doc.blocks.B1?.entities).toHaveLength(2);
    expect(res.doc.entities).toHaveLength(1);
  });

  it('-INSERT name, point, X, Y and rotation on their own lines places one copy', () => {
    const res = run(`${makeBlock}-INSERT\nB1\n100,50\n2\n\n90\n`);
    expect(res.error).toBeUndefined();
    const [ins] = inserts(res.doc);
    expect(ins).toMatchObject({ blockName: 'B1', position: { x: 100, y: 50 }, scaleX: 2, scaleY: 2 });
    expect(ins.rotation).toBeCloseTo(Math.PI / 2);
  });

  it('-INSERT on one line gives the same copy', () => {
    const lines = run(`${makeBlock}-INSERT\nB1\n100,50\n2\n3\n0\n`);
    const one = run(`${makeBlock}-INSERT B1 100,50 2 3 0\n`);
    expect(one.error).toBeUndefined();
    expect(inserts(one.doc).map(({ id: _id, ...rest }) => rest)).toEqual(inserts(lines.doc).map(({ id: _id, ...rest }) => rest));
    expect(inserts(one.doc)[0]).toMatchObject({ scaleX: 2, scaleY: 3 });
  });

  it('-INSERT S and R before the point skip the later prompts', () => {
    const res = run(`${makeBlock}-INSERT B1 S 4 R 45 10,10\nCIRCLE 0,0 1\n`);
    expect(res.error).toBeUndefined();
    const [ins] = inserts(res.doc);
    expect(ins).toMatchObject({ scaleX: 4, scaleY: 4, position: { x: 10, y: 10 } });
    expect(ins.rotation).toBeCloseTo(Math.PI / 4);
    expect(res.doc.entities.filter((e) => e.type === 'circle')).toHaveLength(1);
  });

  it('-INSERT of a block the drawing lacks stops with its name', () => {
    expect(run('-INSERT\nNOPE\n0,0\n').error).toBe('Line 2: Invalid input "NOPE" for -INSERT: Block "NOPE" is not in this drawing.');
  });

  it('several -INSERT in one run each place a copy', () => {
    const res = run(`${makeBlock}-INSERT B1 0,0 1 1 0\n-INSERT B1 50,0 1 1 0\n`);
    expect(inserts(res.doc).map((e) => e.position.x)).toEqual([0, 50]);
  });
});

describe('-WBLOCK', () => {
  it('asks the host to write the file with the objects, like the WBLOCK dialog', () => {
    const res = run('-WBLOCK\nparts\n\n0,0\nW -20,-20 40,20\n\n');
    expect(res.error).toBeUndefined();
    const wb = res.requestedHostActions?.find((a) => a.action === 'wblock');
    expect(wb?.payload).toMatchObject({ source: 'selection', fileName: 'parts', basePoint: { x: 0, y: 0 } });
    expect((wb?.payload as { entityIds: string[] }).entityIds.sort()).toEqual(['c1', 'c2']);
    expect(res.doc.entities).toHaveLength(2);
  });

  it('* writes the whole drawing; = writes the block with the file name', () => {
    expect(run('-WBLOCK all *\n').requestedHostActions?.[0]?.payload).toMatchObject({ source: 'drawing', fileName: 'all' });
    const res = run('-BLOCK B1 0,0 W -20,-20 40,20\n\n-WBLOCK B1 =\n');
    expect(res.requestedHostActions?.find((a) => a.action === 'wblock')?.payload).toMatchObject({ source: 'block', blockName: 'B1', fileName: 'B1' });
  });
});

describe('-PLOT', () => {
  it('N: layout, page setup, device, file, save and proceed give a PDF of Model', () => {
    const res = run('-PLOT\nN\n\n\nDWG To PDF.pc3\nout.pdf\nN\nY\n');
    expect(res.error).toBeUndefined();
    const plot = res.requestedHostActions?.find((a) => a.action === 'plotPdf');
    expect(plot?.payload).toMatchObject({ fileName: 'out.pdf', plotArea: { kind: 'extents' }, layout: { name: 'Model', paperSize: 'A4' } });
  });

  it('Y: the detailed answers, paper names with spaces on their own line', () => {
    const res = run('-PLOT\nY\nModel\nDWG To PDF.pc3\nISO full bleed A3 (420.00 x 297.00 MM)\nM\nL\nN\nW\n0,0\n100,50\n1:1\nC\nY\nmonochrome.ctb\nY\nA\nC:\\plots\\sheet1\nN\nY\n');
    expect(res.error).toBeUndefined();
    const plot = res.requestedHostActions?.find((a) => a.action === 'plotPdf')?.payload as { layout: Record<string, unknown>; plotArea: unknown; fileName: string };
    expect(plot.fileName).toBe('sheet1.pdf');
    expect(plot.layout).toMatchObject({ paperSize: 'A3', orientation: 'landscape', scale: 1, monochrome: true, pageMargin: 'full' });
    expect(plot.plotArea).toEqual({ kind: 'window', box: { minX: 0, minY: 0, maxX: 100, maxY: 50 } });
  });

  it('a layout or a printer is refused with the reason', () => {
    expect(run('-PLOT N Layout1\n').error).toBe('Line 1: Invalid input "Layout1" for -PLOT: a script plots Model to PDF. Plot the layout "Layout1" with the Plot dialog.');
    expect(run('-PLOT\nN\n\n\nMy Laser\n').error).toBe('Line 5: Invalid input "My Laser" for -PLOT: Desk2D plots to PDF only. Write DWG To PDF.pc3 (or another PDF device) here.');
  });

  it('Proceed = N writes nothing', () => {
    const res = run('-PLOT N\n\n\n\n\nN\nN\n');
    expect(res.error).toBeUndefined();
    expect(res.requestedHostActions?.some((a) => a.action === 'plotPdf') ?? false).toBe(false);
  });
});

describe('-MTEXT', () => {
  it('two corners, then each line is a text line until an empty line', () => {
    const res = run('-MTEXT\n0,0\nH\n5\n100,-20\nFirst line\n  second line\n\nCIRCLE 0,0 1\n');
    expect(res.error).toBeUndefined();
    const mt = res.doc.entities.find((e) => e.type === 'mtext') as Extract<CadEntity, { type: 'mtext' }>;
    expect(mt.text).toBe('First line\n  second line');
    expect(mt.height).toBe(5);
    expect(res.doc.entities.filter((e) => e.type === 'circle')).toHaveLength(3);
  });

  it('W goes straight to the text', () => {
    const res = run('-MTEXT 10,10 W 80\nHello\n\n');
    expect(res.error).toBeUndefined();
    const mt = res.doc.entities.find((e) => e.type === 'mtext') as Extract<CadEntity, { type: 'mtext' }>;
    expect(mt.text).toBe('Hello');
    expect(mt.width).toBe(80);
  });

  it('the text at the end of the script is placed', () => {
    const res = run('-MTEXT 0,0 50,-10\nLast');
    expect(res.error).toBeUndefined();
    expect(res.doc.entities.some((e) => e.type === 'mtext')).toBe(true);
  });
});

describe('-VIEW, -STYLE, -DIMSTYLE and -UNITS', () => {
  it('-VIEW Save and Restore', () => {
    const res = run('-VIEW\nS\nTOP\n-VIEW\nR\nTOP\n');
    expect(res.error).toBeUndefined();
    expect(res.doc.namedViews.map((v) => v.name)).toEqual(['TOP']);
    expect(run('-VIEW R NONE\n').error).toBe('Line 1: Invalid input "NONE" for -VIEW: View "NONE" is not in this drawing.');
  });

  it('-VIEW Window saves the part between the corners', () => {
    const res = run('-VIEW W PART 0,0 100,50\n');
    expect(res.error).toBeUndefined();
    expect(res.doc.namedViews[0]).toMatchObject({ name: 'PART', camera: { x: 50, y: 25 } });
  });

  it('-STYLE name, font, height, width, oblique, backwards, upside-down makes the style current', () => {
    const res = run('-STYLE\nNOTE\narial.ttf\n3.5\n0.8\n0\nN\nN\n');
    expect(res.error).toBeUndefined();
    expect(res.doc.currentTextStyle).toBe('NOTE');
    expect(res.doc.textStyles?.find((s) => s.name === 'NOTE')).toMatchObject({ height: 3.5, widthFactor: 0.8 });
  });

  it('-DIMSTYLE Save and Restore', () => {
    const res = run('-DIMSTYLE\nS\nMINE\n');
    expect(res.error).toBeUndefined();
    expect(res.doc.dimStyle.name).toBe('MINE');
    expect(run('-DIMSTYLE R NONE\n').error).toBe('Line 1: Invalid input "NONE" for -DIMSTYLE: Dimension style "NONE" is not in this drawing.');
  });

  it('-UNITS sets the decimal places', () => {
    const res = run('-UNITS\n2\n3\n1\n0\n0\nN\n');
    expect(res.error).toBeUndefined();
    expect(res.doc.settings.precision).toBe(3);
  });
});
