import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument } from '@core/index';
import { commandHistoryLine } from '../libs/core/commandDisplay';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState, type CommandActionResult } from './commandRunner';

// laast-lag-besked-01 (UX finde-ux-20261224-2111 K1): MOVE on an object on a locked layer asked to "select at least
// 1 object" while the status bar said "1 selected". Every edit command now says the object is on a locked layer,
// names the layer and offers to unlock it; with only some objects locked it runs on the rest and gives the count.

const LOCKED = 'A-RUMSNAMN';
const refusal = (cmd: string) => `${cmd}: The object is on the locked layer "${LOCKED}" (read-only). Unlock the layer to edit it.`;
const skipped = (cmd: string) => `${cmd}: 1 object on a locked layer was skipped.`;

/** a: (0,0)-(100,0) on the locked layer · b: (100,0)-(100,100) on B-VAEG · c: (0,20)-(100,20) on B-VAEG. */
function drawing(lockB = false): CadDocument {
  const doc = createBlankDocument();
  doc.layers = [
    ...doc.layers,
    { ...doc.layers[0], name: LOCKED, locked: true },
    { ...doc.layers[0], name: 'B-VAEG', locked: lockB },
  ];
  const base = makeBaseProps(doc);
  doc.entities = [
    { ...base, id: 'a', layer: LOCKED, type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...base, id: 'b', layer: 'B-VAEG', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 100 } },
    { ...base, id: 'c', layer: 'B-VAEG', type: 'line', p1: { x: 0, y: 20 }, p2: { x: 100, y: 20 } },
  ];
  return doc;
}

const NOUN_FIRST = ['MOVE', 'COPY', 'ROTATE', 'SCALE', 'MIRROR', 'ERASE', 'EXPLODE', 'ARRAY', 'JOIN'];

describe('noun-first: the chosen objects are all on a locked layer', () => {
  for (const cmd of NOUN_FIRST) {
    it(`${cmd} names the layer, offers the unlock and does not ask to select again`, () => {
      const doc = drawing();
      const res = startCommand(cmd, doc, new Set(['a']));
      expect(res.nextState).toBeNull();
      expect(res.docPatch).toBeUndefined();
      expect(res.openDialog).toBeUndefined();
      expect(res.logs).toEqual([refusal(cmd)]);
      expect(res.outcome?.lockedLayers).toEqual([LOCKED]);
      expect(res.outcome?.tone).toBe('warn');
      expect(commandHistoryLine(res.logs![0], 'da')).toBe(
        `${cmd}: Objektet ligger på det låste lag "${LOCKED}" (skrivebeskyttet). Lås laget op for at redigere det.`,
      );
    });
  }

  it('names every locked layer and the count when several are chosen', () => {
    const doc = drawing(true);
    const res = startCommand('MOVE', doc, new Set(['a', 'b', 'c']));
    expect(res.logs).toEqual([
      `MOVE: The 3 selected objects are on locked layers (read-only): "${LOCKED}", "B-VAEG". Unlock the layers to edit them.`,
    ]);
    expect(res.outcome?.lockedLayers).toEqual([LOCKED, 'B-VAEG']);
  });
});

describe('noun-first: only some of the chosen objects are locked', () => {
  for (const cmd of NOUN_FIRST) {
    it(`${cmd} runs on the rest and gives the count`, () => {
      const doc = drawing();
      const res = startCommand(cmd, doc, new Set(['a', 'b', 'c']));
      expect(res.logs?.[0]).toBe(skipped(cmd));
      expect(res.outcome?.lockedLayers).toBeUndefined();
      const ran = Boolean(res.docPatch) || res.openDialog === 'array' || (res.nextState?.entityIds ?? []).length > 0 || res.nextState === null;
      expect(ran).toBe(true);
      expect(res.nextState?.entityIds ?? []).not.toContain('a');
    });
  }

  it('says nothing about locks when nothing is locked', () => {
    const doc = drawing();
    const res = startCommand('MOVE', doc, new Set(['b', 'c']));
    expect(res.logs ?? []).toEqual([]);
    expect(res.nextState?.entityIds).toEqual(['b', 'c']);
  });
});

function step(state: ActiveCommandState | null, r: CommandActionResult) {
  return r.nextState ?? state;
}

describe('verb-first: clicking an object on a locked layer', () => {
  const PICKS: Array<[string, string[]]> = [
    ['MOVE', []], ['COPY', []], ['ROTATE', []], ['SCALE', []], ['MIRROR', []], ['ARRAY', []], ['JOIN', []],
    ['ERASE', []], ['EXPLODE', []], ['TRIM', []], ['EXTEND', []], ['FILLET', []], ['CHAMFER', []], ['BREAK', []],
    ['OFFSET', []], ['LENGTHEN', ['DE']],
  ];
  for (const [cmd, keys] of PICKS) {
    it(`${cmd} names the layer and offers the unlock`, () => {
      const doc = drawing();
      let state = startCommand(cmd, doc, new Set()).nextState!;
      for (const k of keys) state = step(state, handleCommandInput(state, k, doc, null, 2))!;
      if (cmd === 'LENGTHEN') state = step(state, handleCommandInput(state, '5', doc, null, 2))!;
      const res = handleCommandPoint(state, { x: 50, y: 0 }, doc, 2);
      expect(res.logs).toEqual([refusal(cmd)]);
      expect(res.docPatch).toBeUndefined();
      expect(res.outcome?.lockedLayers).toEqual([LOCKED]);
      expect(res.nextState?.name).toBe(cmd);
    });
  }

  it('MATCHPROP may read a locked source but not change a locked destination', () => {
    const doc = drawing();
    let state = startCommand('MATCHPROP', doc, new Set()).nextState!;
    state = step(state, handleCommandPoint(state, { x: 50, y: 0 }, doc, 2))!;
    expect(state.entityIds).toEqual(['a']);
    const intoUnlocked = handleCommandPoint(state, { x: 100, y: 50 }, doc, 2);
    expect(intoUnlocked.docPatch).toBeDefined();
    let back = startCommand('MATCHPROP', doc, new Set()).nextState!;
    back = step(back, handleCommandPoint(back, { x: 100, y: 50 }, doc, 2))!;
    const intoLocked = handleCommandPoint(back, { x: 50, y: 0 }, doc, 2);
    expect(intoLocked.docPatch).toBeUndefined();
    expect(intoLocked.logs).toEqual([refusal('MATCHPROP')]);
  });

  it('a box over locked and unlocked objects selects the rest and gives the count', () => {
    const doc = drawing();
    const state = startCommand('MOVE', doc, new Set()).nextState!;
    const res = handleCommandPoint(state, { x: -10, y: -10 }, doc, 2, { selectBoxTo: { x: 110, y: 30 }, selectBoxCrossing: false });
    expect(res.nextState?.entityIds).toEqual(['c']);
    expect(res.logs).toEqual(['MOVE: 1 object(s) selected.', skipped('MOVE')]);
  });

  it('ALL leaves out the locked objects and says how many', () => {
    const doc = drawing();
    const state = startCommand('MOVE', doc, new Set()).nextState!;
    const res = handleCommandInput(state, 'ALL', doc, null, 2);
    expect(res.nextState?.entityIds).toEqual(['b', 'c']);
    expect(res.logs).toContain(skipped('MOVE'));
  });

  it('STRETCH over objects that are all locked names the layer', () => {
    const doc = drawing();
    let state = startCommand('STRETCH', doc, new Set()).nextState!;
    state = step(state, handleCommandPoint(state, { x: -5, y: -5 }, doc, 2))!;
    const res = handleCommandPoint(state, { x: 5, y: 5 }, doc, 2);
    expect(res.logs).toEqual([refusal('STRETCH')]);
    expect(res.outcome?.lockedLayers).toEqual([LOCKED]);
  });

  it('Enter with nothing picked after a locked click still says why', () => {
    const doc = drawing();
    let state = startCommand('MOVE', doc, new Set()).nextState!;
    state = step(state, handleCommandPoint(state, { x: 50, y: 0 }, doc, 2))!;
    const res = handleCommandInput(state, '', doc, null, 2);
    expect(res.logs).toEqual(['MOVE: Cancelled (select at least 1 object).']);
  });
});

describe('LAYULK with an object on a locked layer selected', () => {
  it('unlocks that layer, not the current one', () => {
    const doc = drawing();
    const res = startCommand('LAYULK', doc, new Set(['a']));
    const after = res.docPatch!(doc);
    expect(after.layers.find((l) => l.name === LOCKED)?.locked).toBe(false);
    expect(res.logs).toEqual([`LAYULK: Unlocked layer "${LOCKED}".`]);
  });
});

describe('-LAYER name lists take * and ? like the layer filter', () => {
  it('Unlock E-* unlocks every E- layer and nothing that only contains E-', () => {
    const doc = createBlankDocument();
    doc.layers = [
      ...doc.layers,
      ...['E-STIK', 'E-KABEL', 'VE-KANAL', 'XREF-GRANNE-E-SKEL'].map((name) => ({ ...doc.layers[0], name, locked: true })),
    ];
    let state = startCommand('-LAYER', doc, new Set()).nextState!;
    state = handleCommandInput(state, 'U', doc, null, 2).nextState!;
    const res = handleCommandInput(state, 'E-*', doc, null, 2);
    const after = res.docPatch!(doc);
    const locked = Object.fromEntries(after.layers.map((l) => [l.name, l.locked]));
    expect(locked).toMatchObject({ 'E-STIK': false, 'E-KABEL': false, 'VE-KANAL': true, 'XREF-GRANNE-E-SKEL': true });
    // A name without wildcards is that layer only, as before.
    state = startCommand('-LAYER', doc, new Set()).nextState!;
    state = handleCommandInput(state, 'U', doc, null, 2).nextState!;
    const exact = handleCommandInput(state, 'e-stik', doc, null, 2).docPatch!(doc);
    expect(Object.fromEntries(exact.layers.filter((l) => l.name.includes('E-')).map((l) => [l.name, l.locked]))).toEqual({
      'E-STIK': false, 'E-KABEL': true, 'VE-KANAL': true, 'XREF-GRANNE-E-SKEL': true,
    });
  });
});
