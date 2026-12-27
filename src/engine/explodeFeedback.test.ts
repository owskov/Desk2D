import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { commandOutcomeText } from '@core/commandOutcomeText';
import { outcomeAfterEscape } from '@core/commandOutcomePolicy';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage } from '@core/i18n';
import { handleCommandInput, handleCommandPoint, startCommand, type CommandActionResult } from './commandRunner';

function drawing() {
  const doc = createBlankDocument();
  doc.layers.push({ ...doc.layers[0], name: 'Locked', locked: true });
  const base = makeBaseProps(doc);
  const label = { ...base, position: { x: 0, y: 30 }, text: 'ABC', height: 2, rotation: 0 };
  const path = { ...base, type: 'polyline' as const, closed: false, vertices: [{ x: 0, y: 5 }, { x: 10, y: 5 }, { x: 10, y: 10 }] };
  doc.entities = [
    { ...base, id: 'line', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
    { ...base, id: 'circle', type: 'circle', center: { x: 20, y: 0 }, radius: 3 },
    { ...base, id: 'arc', type: 'arc', center: { x: 40, y: 0 }, radius: 3, startAngle: 0, endAngle: 1 },
    { ...label, id: 'text', type: 'text', align: 'left' },
    { ...label, id: 'mtext', type: 'mtext', width: 20, lineSpacing: 1 },
    { ...path, id: 'locked', layer: 'Locked' },
    { ...path, id: 'path' },
    { ...base, id: 'empty', type: 'insert', blockName: 'Missing', position: { x: 80, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
  ];
  return doc;
}

const run = (...ids: string[]) => startCommand('EXPLODE', drawing(), new Set(ids));

function warning(res: CommandActionResult) {
  expect(res.docPatch).toBeUndefined();
  expect(res.pushUndo).toBeFalsy();
  expect(res.outcome).toMatchObject({ cmd: 'EXPLODE', tone: 'warn', zero: true });
  expect(outcomeAfterEscape({ ...res.outcome!, tone: 'warn' })).toBeNull();
  return res.outcome!.summary;
}

describe('EXPLODE feedback', () => {
  it.each(['line', 'circle', 'arc'])('explains why a %s cannot be split and suggests a target', (id) => {
    expect(warning(run(id))).toMatch(/simple.*block.*polyline/i);
  });

  it.each(['text', 'mtext'])('points %s users to TXTEXP', (id) => {
    expect(warning(run(id))).toContain('TXTEXP');
  });

  it('explains mixed selections without suggesting TXTEXP for geometry', () => {
    expect(warning(run('circle', 'line', 'text'))).toMatch(/block.*polyline.*TXTEXP.*text/i);
    expect(warning(run('empty'))).toMatch(/block.*polyline/i);
    expect(warning(run('empty'))).not.toMatch(/simple/);
  });

  it('keeps the unlock action for a locked selection and mentions skipped locks for a mixed refusal', () => {
    const locked = run('locked');
    expect(warning(locked)).toContain('Unlock');
    expect(locked.outcome?.lockedLayers).toEqual(['Locked']);
    expect(warning(run('locked', 'line'))).toMatch(/locked layer/);
  });

  it('keeps picking after a failed click, then succeeds without a warning', () => {
    const doc = drawing();
    doc.entities = doc.entities.filter((e) => ['path', 'line'].includes(e.id));
    const pick = handleCommandPoint(run().nextState!, { x: 5, y: 0 }, doc, 0.1);
    expect(warning(pick)).toContain('polyline');
    expect(pick.nextState?.name).toBe('EXPLODE');
    const ok = handleCommandPoint(pick.nextState!, { x: 5, y: 5 }, doc, 0.1);
    expect(ok.outcome).toBeUndefined();
    expect(ok.logs).toContain('Exploded into 2 objects.');
    expect(ok.pushUndo).toBe(true);
  });

  it('explains ALL with only basic and locked objects', () => {
    const doc = drawing();
    doc.entities = doc.entities.filter((e) => ['line', 'locked'].includes(e.id));
    const res = handleCommandInput(run().nextState!, 'ALL', doc, null, 0);
    expect(warning(res)).toMatch(/polyline.*locked layer/);
  });

  it('names locked layers for PREVIOUS and LAST when no editable object is available', () => {
    const doc = drawing();
    doc.entities = doc.entities.filter((e) => e.id === 'locked');
    for (const keyword of ['PREVIOUS', 'LAST']) {
      const res = handleCommandInput(run().nextState!, keyword, doc, null, 0, new Set(['locked']));
      expect(warning(res)).toContain('Unlock');
      expect(res.outcome?.lockedLayers).toEqual(['Locked']);
    }
  });

  it('counts only the exploded polyline and records one undo step', () => {
    const doc = drawing();
    const res = startCommand('EXPLODE', doc, new Set(['line', 'text', 'path']));
    expect(res.outcome).toBeUndefined();
    expect(res.logs).toEqual(['EXPLODE: Exploded 1 object(s) into 2 entities.']);
    expect(res.pushUndo).toBe(true);
    const next = res.docPatch!(doc);
    expect(next.entities.filter((e) => e.type === 'line')).toHaveLength(3);
    expect(next.entities.some((e) => e.id === 'path')).toBe(false);
    expect(doc.entities.some((e) => e.id === 'path')).toBe(true);
  });

  it('translates each refusal in every UI language', async () => {
    const summaries = [['line'], ['text'], ['line', 'text'], ['empty'], ['line', 'locked']].map((ids) => warning(run(...ids)));
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      await loadAppLanguage(lang);
      for (const summary of summaries) {
        const shown = commandOutcomeText('EXPLODE', summary, lang);
        expect(shown, lang).not.toBe(summary);
        expect(shown, lang).not.toMatch(/Nothing exploded|locked layer|\{\w+\}/);
        if (summary.includes('TXTEXP')) expect(shown).toContain('TXTEXP');
      }
    }
  });
});
