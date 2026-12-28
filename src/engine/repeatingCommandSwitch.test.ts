import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, loadAppLanguage, makeBaseProps, SUPPORTED_APP_LANGUAGES } from '@core/index';
import { commandHistoryLine } from '@core/commandDisplay';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from './commandRunner';
import { resolveInterruptingCommand as next } from './symbolDomainCommands';

describe('typing a new command at a repeating pick prompt', () => {
  beforeAll(async () => { await Promise.all(SUPPORTED_APP_LANGUAGES.map(lang => loadAppLanguage(lang))); });

  it.each(['TRIM', 'EXTEND'] as const)('%s keeps completed edits, boundary choices and step undo', name => {
    const doc = createBlankDocument('Profile', 'mm');
    doc.entities = [
      { ...makeBaseProps(doc), id: 'edge', type: 'line', p1: { x: 50, y: -10 }, p2: { x: 50, y: 10 } },
      { ...makeBaseProps(doc), id: 'side', type: 'line', p1: { x: 0, y: 0 }, p2: { x: name === 'TRIM' ? 65 : 35, y: 0 } },
    ];
    for (const selection of [new Set<string>(), new Set(['edge'])]) {
      const first = startCommand(name, doc, selection).nextState!;
      expect(next(first, 'fillet')).toBe('FILLET');
      const boundary = handleCommandInput(first, 'B', doc, null, 0.1).nextState!;
      expect(boundary.mode).toBe('BOUNDARY');
      expect(next(boundary, 'LINE')).toBe('LINE');
      for (const word of ['B', 'boundary', 'Grænse', 'Sınır', '选择边界', 'A', 'ALL', 'L', 'LAST', 'P', 'PREVIOUS', 'U', '', '12', '-5', '0,5', '@1,2', '<45', 'bogus']) {
        expect(next(first, word, { [word.toUpperCase()]: word === 'bogus' ? 'unknown' : 'LINE' }), word).toBeNull();
      }
      const result = handleCommandPoint(first, { x: name === 'TRIM' ? 60 : 32, y: 0 }, doc, 0.1);
      const edited = result.docPatch!(doc);
      expect(edited.entities).toContainEqual(expect.objectContaining({ p2: { x: 50, y: 0 } }));
      const wait = result.nextState!;
      expect(next(wait, 'F')).toBe('FILLET');
      expect(next(wait, 'CORNER', { CORNER: 'FILLET' })).toBe('FILLET');
      expect(next(wait, 'U')).toBeNull();
      expect(wait.commandUndoHistory).toHaveLength(1);
      expect(handleCommandInput(wait, '', edited, null, 0.1).nextState).toBeNull();
    }
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const log = name + ': Finished — starting FILLET.';
      const shown = commandHistoryLine(log, lang);
      expect(shown).toContain('FILLET');
      if (lang !== 'en') expect(shown, lang).not.toBe(log);
    }
  });

  it('respects option aliases and literal or numeric answers while another pick can be abandoned', () => {
    const state = (name: string, mode?: string): ActiveCommandState => ({ name, mode, step: 0, points: [], options: [], prompt: '' });
    for (const [name, word] of [['CHAMFER', 'D'], ['OFFSET', 'LAYER'], ['SYMOFFSET', 'LINE'], ['SYMOFFSET', 'ARC'],
      ['HATCH', 'P'], ['XLINE', 'A'], ['LENGTHEN', 'TOTAL'], ['FILLET', 'P']]) {
      expect(next(state(name), word, { [word]: 'CIRCLE' }), name).toBeNull();
      expect(next(state(name), 'FILLET'), name).toBe('FILLET');
    }
    for (const [name, mode] of [['CHAMFER', 'D1'], ['HATCH', 'WAIT_PAT'], ['OFFSET', 'LAYER'], ['FILLET', 'R'],
      ['ROOMTAG', 'NAME'], ['LENGTHEN', 'WAIT_DELTA'], ['DONUT', 'IN'], ['XLINE', 'A_WAIT']]) {
      expect(next(state(name, mode), 'LINE'), name).toBeNull();
    }
    expect(next({ ...state('TEXT'), step: 1 }, 'LINE')).toBeNull();
    expect(next({ ...state('FILLET'), step: 1, entityIds: ['a'] }, 'TRIM')).toBe('TRIM');
  });
});
