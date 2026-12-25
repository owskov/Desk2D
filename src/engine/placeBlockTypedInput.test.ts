import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument } from '@core/index';
import { writtenHistoryLine } from '@core/historyMessage';
import { resolveInterruptingCommand } from './symbolDomainCommands';
import { createPlaceBlockCommandState, handleCommandInput, type ActiveCommandState } from './commandRunner';

// lagpanel-fokus-01 (symbol-tast-xy): typed points while a symbol or an INSERT block waits to be placed.
describe('PLACEBLOCK typed input', () => {
  const setup = () => {
    const doc = createBlankDocument('TypedXY', 'mm');
    const def = {
      name: 'MARK',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...makeBaseProps(doc), id: createId(), type: 'circle' as const, center: { x: 0, y: 0 }, radius: 2 }],
    };
    return { doc, state: createPlaceBlockCommandState('MARK', 1, 1, 0, def) };
  };
  const type = (state: ActiveCommandState, doc: CadDocument, text: string) => {
    const r = handleCommandInput(state, text, doc, { x: 0, y: 0 }, 1);
    return { r, doc: r.docPatch ? r.docPatch(doc) : doc };
  };

  it('places copies at absolute and relative typed points and counts them', () => {
    let { doc, state } = setup();
    for (const [text, x, y] of [['0,0', 0, 0], ['100,50', 100, 50], ['@15,0', 115, 50]] as const) {
      const step = type(state, doc, text);
      expect(step.r.nextState?.name).toBe('PLACEBLOCK');
      doc = step.doc;
      state = step.r.nextState!;
      const last = doc.entities[doc.entities.length - 1];
      expect(last.type === 'insert' && last.position).toEqual({ x, y });
    }
    expect(state.step).toBe(3);
    const done = type(state, doc, '');
    expect(done.r.nextState).toBeNull();
    expect(done.r.logs?.join('\n')).toContain('Finished placing 3 "MARK" instance(s).');
  });

  it('rejects an entry that is no point or option, says why, and keeps placing', () => {
    const { doc, state } = setup();
    expect(resolveInterruptingCommand(state, 'r15,0')).toBeNull();
    const { r } = type(state, doc, 'r15,0');
    expect(r.nextState?.name).toBe('PLACEBLOCK');
    expect(r.docPatch).toBeUndefined();
    const line = r.logs?.join('\n') ?? '';
    expect(line).toContain('"r15,0"');
    expect(line).toContain('@dx,dy');
    expect(writtenHistoryLine(line, 'da')).toContain('"r15,0"');
    expect(writtenHistoryLine(line, 'da')).not.toBe(line);
  });
});
