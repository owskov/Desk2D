// #252: what 12,5 typed on the command line becomes in real commands, for each "Comma on the command line" choice.
import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, withTypedCommaMode, type TypedCommaMode } from '@core/index';
import { promptExpectsNumber } from '../libs/core/commandComma';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState, type CommandActionResult } from './commandRunner';

type Doc = ReturnType<typeof createBlankDocument>;
type Step = { pt: { x: number; y: number } } | { text: string; cursor?: { x: number; y: number } };

function apply(doc: Doc, r: CommandActionResult): { st: ActiveCommandState | null; doc: Doc } {
  return { st: r.nextState ?? null, doc: r.docPatch ? (r.docPatch(doc) as Doc) : doc };
}

/** Run a command; the last step is the typed text, read with `mode` (undefined = script/LISP/AI, no typed mode). */
function runCmd(name: string, steps: Step[], mode: TypedCommaMode | undefined, withLine = false) {
  let doc = createBlankDocument();
  if (withLine) doc.entities = [{ ...makeBaseProps(doc), type: 'line' as const, p1: { x: 100, y: 100 }, p2: { x: 110, y: 100 } } as never];
  let r = apply(doc, startCommand(name, doc, new Set(withLine ? [doc.entities[0].id] : [])));
  doc = r.doc;
  let lastPrompt = '';
  steps.forEach((s, i) => {
    const st = r.st!;
    lastPrompt = st.prompt;
    const call = () => ('pt' in s ? handleCommandPoint(st, s.pt, doc, 0) : handleCommandInput(st, s.text, doc, s.cursor ?? null, 0));
    const res = i === steps.length - 1 && mode ? withTypedCommaMode(mode, call).result : call();
    r = apply(doc, res);
    doc = r.doc;
  });
  return { doc, st: r.st, lastPrompt, added: doc.entities.slice(withLine ? 1 : 0) as Array<Record<string, any>> };
}

describe('comma on the command line in real commands (#252)', () => {
  it('CIRCLE radius: 12,5 is 12.5 with decimal comma, the point (12,5) otherwise', () => {
    const steps: Step[] = [{ pt: { x: 100, y: 100 } }, { text: '12,5', cursor: { x: 120, y: 100 } }];
    const legacy = runCmd('CIRCLE', steps, undefined);
    expect(promptExpectsNumber(legacy.lastPrompt)).toBe(true);
    expect(legacy.added[0].radius).toBeCloseTo(Math.hypot(88, 95), 6);
    expect(runCmd('CIRCLE', steps, 'separator').added[0].radius).toBeCloseTo(legacy.added[0].radius, 9);
    expect(runCmd('CIRCLE', steps, 'decimal').added[0].radius).toBeCloseTo(12.5, 9);
  });

  it('CIRCLE center: 100,100 as a decimal number is refused by the step (the app keeps the text and shows 10,5;20)', () => {
    const doc = createBlankDocument();
    const st = startCommand('CIRCLE', doc, new Set()).nextState!;
    const dec = withTypedCommaMode('decimal', () => handleCommandInput(st, '100,100', doc, null, 0));
    expect(dec.readings).toEqual([{ raw: '100,100', as: 'number', value: 100.1 }]);
    expect((dec.result.logs ?? []).some((l) => l.startsWith('Invalid input'))).toBe(true);
    const sep = withTypedCommaMode('separator', () => handleCommandInput(st, '100,100', doc, null, 0));
    expect((sep.result.logs ?? []).some((l) => l.startsWith('Invalid input'))).toBe(false);
  });

  it('LINE: direct length with decimal comma, the absolute point otherwise; next point is a point step', () => {
    const steps: Step[] = [{ pt: { x: 100, y: 100 } }, { text: '12,5', cursor: { x: 200, y: 100 } }];
    const sep = runCmd('LINE', steps, 'separator');
    expect(promptExpectsNumber(sep.lastPrompt)).toBe(false);
    expect(sep.added[0].p2).toEqual({ x: 12, y: 5 });
    const dec = runCmd('LINE', steps, 'decimal');
    expect(dec.added[0].p2.x).toBeCloseTo(112.5, 9);
    expect(dec.added[0].p2.y).toBeCloseTo(100, 9);
    const semi = runCmd('LINE', [{ pt: { x: 100, y: 100 } }, { text: '10,5;20' }], 'decimal');
    expect(semi.added[0].p2).toEqual({ x: 10.5, y: 20 });
    const rel = runCmd('LINE', [{ pt: { x: 100, y: 100 } }, { text: '@10,5' }], 'separator');
    expect(rel.added[0].p2).toEqual({ x: 110, y: 105 });
    const relDec = runCmd('LINE', [{ pt: { x: 100, y: 100 } }, { text: '@10,5;-2' }], 'decimal');
    expect(relDec.added[0].p2).toEqual({ x: 110.5, y: 98 });
    for (const mode of ['separator', 'decimal'] as const) {
      const polar = runCmd('LINE', [{ pt: { x: 100, y: 100 } }, { text: '@10,5<90' }], mode);
      expect(polar.added[0].p2.x).toBeCloseTo(100, 9);
      expect(polar.added[0].p2.y).toBeCloseTo(110.5, 9);
    }
  });

  it('decimal comma: 12,5,3 and @10,5 are refused, nothing is drawn', () => {
    for (const text of ['12,5,3', '@10,5']) {
      const { result, readings } = withTypedCommaMode('decimal', () => {
        const doc = createBlankDocument();
        const st = apply(doc, handleCommandPoint(startCommand('LINE', doc, new Set()).nextState!, { x: 0, y: 0 }, doc, 0)).st!;
        return handleCommandInput(st, text, doc, null, 0);
      });
      expect(readings.map((r) => r.as)).toEqual(['rejected']);
      expect(result.docPatch).toBeUndefined();
    }
  });

  it('SCALE factor, ROTATE angle', () => {
    const scaleSteps: Step[] = [{ pt: { x: 100, y: 100 } }, { text: '2,5', cursor: { x: 130, y: 100 } }];
    const sDec = runCmd('SCALE', scaleSteps, 'decimal', true);
    expect(promptExpectsNumber(sDec.lastPrompt)).toBe(true);
    expect(sDec.doc.entities[0]).toMatchObject({ p1: { x: 100, y: 100 }, p2: { x: 125, y: 100 } });
    const sSep = runCmd('SCALE', scaleSteps, 'separator', true);
    expect({ ...sSep.doc.entities[0], id: 0 }).toEqual({ ...runCmd("SCALE", scaleSteps, undefined, true).doc.entities[0], id: 0 });
    const rotSteps: Step[] = [{ pt: { x: 100, y: 100 } }, { text: '12,5', cursor: { x: 130, y: 100 } }];
    const rDec = runCmd('ROTATE', rotSteps, 'decimal', true);
    expect(promptExpectsNumber(rDec.lastPrompt)).toBe(true);
    const p2 = (rDec.doc.entities[0] as unknown as { p2: { x: number; y: number } }).p2;
    expect(Math.atan2(p2.y - 100, p2.x - 100) * 180 / Math.PI).toBeCloseTo(12.5, 6);
  });

  it('TEXT height and RECTANG Dimensions read 2,5 / 12,5 as numbers with decimal comma', () => {
    const t = runCmd('TEXT', [{ text: 'H' }, { text: '2,5' }], 'decimal');
    expect(promptExpectsNumber(t.lastPrompt)).toBe(true);
    expect(t.st?.numbers?.[0]).toBeCloseTo(2.5, 9);
    // A proposed height is local until placement, so Undo and Escape cannot leak it to the next label.
    expect(t.doc.settings.textHeight).toBe(createBlankDocument().settings.textHeight);
    const start = apply(t.doc, handleCommandPoint(t.st!, { x: 10, y: 10 }, t.doc, 0));
    const placed = apply(start.doc, handleCommandInput(start.st!, 'Label', start.doc, null, 0));
    expect(placed.doc.settings.textHeight).toBeCloseTo(2.5, 9);
    expect(placed.doc.entities[0]).toMatchObject({ type: 'text', height: 2.5 });
    const rect = runCmd('RECTANG', [{ pt: { x: 0, y: 0 } }, { text: 'D' }, { text: '12,5' }], 'decimal');
    expect(promptExpectsNumber(rect.lastPrompt)).toBe(true);
    expect(rect.st?.prompt).toMatch(/Width=12\.5/);
  });
});

describe('scripts and LISP always read a comma as x,y (#252)', () => {
  it('a .scr and a LISP (command) give the point reading even inside typed decimal input', async () => {
    const { runCadScript, runCadLisp } = await import('@scripting/index');
    const center = { x: 100, y: 100 };
    const expected = Math.hypot(center.x - 12, center.y - 5);
    const scr = withTypedCommaMode('decimal', () => runCadScript('CIRCLE\n100,100\n12,5\n', createBlankDocument())).result;
    const c1 = scr.doc.entities.find((e) => e.type === 'circle') as unknown as { radius: number };
    expect(c1.radius).toBeCloseTo(expected, 9);
    const lisp = withTypedCommaMode('decimal', () => runCadLisp('(command "CIRCLE" "100,100" "12,5")', createBlankDocument())).result;
    const c2 = lisp.doc.entities.find((e) => e.type === 'circle') as unknown as { radius: number };
    expect(c2.radius).toBeCloseTo(expected, 9);
  });

  it('drawing units (inches) do not change how a comma is read', () => {
    const doc = createBlankDocument();
    doc.settings.units = 'in';
    const st = apply(doc, handleCommandPoint(startCommand('CIRCLE', doc, new Set()).nextState!, { x: 0, y: 0 }, doc, 0)).st!;
    const dec = apply(doc, withTypedCommaMode('decimal', () => handleCommandInput(st, '12,5', doc, null, 0)).result).doc;
    expect((dec.entities[0] as unknown as { radius: number }).radius).toBeCloseTo(12.5, 9);
    const sep = apply(doc, withTypedCommaMode('separator', () => handleCommandInput(st, '12,5', doc, null, 0)).result).doc;
    expect((sep.entities[0] as unknown as { radius: number }).radius).toBeCloseTo(13, 9);
  });
});
