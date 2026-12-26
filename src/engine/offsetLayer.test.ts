import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  COMMAND_CATALOG,
  createBlankDocument,
  makeBaseProps,
  SUPPORTED_APP_LANGUAGES,
  loadAppLanguage,
  tUi,
  type CadDocument,
  type LineEntity,
} from '@core/index';
import { commandChoiceLabel, commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import { HELP_ARTICLES } from '@core/helpContent';
import { runCadScript } from '@scripting/scriptRunner';
import { runAutoLisp } from '@scripting/lisp';
import {
  computeCommandPreview,
  handleCommandInput,
  handleCommandPoint,
  startCommand,
  type ActiveCommandState,
} from './commandRunner';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => { map.set(k, String(v)); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => { map.clear(); },
    map,
  };
}

function makeLayeredDoc(): CadDocument {
  const doc = createBlankDocument();
  const base0 = doc.layers[0];
  doc.layers.push(
    { ...base0, name: 'WALLS', color: '#ff3b30', linetype: 'DASHED', lineweight: 0.35 },
    { ...base0, name: 'ACTIVE', color: '#3b82f6', linetype: 'CONTINUOUS', lineweight: 0.18 },
    { ...base0, name: 'LOCKED_SRC', color: '#4ade80', locked: true },
    { ...base0, name: 'OFF_SRC', color: '#facc15', visible: false },
    { ...base0, name: 'FROZEN_SRC', color: '#38bdf8', frozen: true },
    { ...base0, name: 'OFF_CUR', color: '#e879f9', visible: false },
  );
  doc.currentLayer = 'ACTIVE';
  const line: LineEntity = {
    ...makeBaseProps(doc),
    id: 'src_wall',
    type: 'line',
    layer: 'WALLS',
    color: 'BYLAYER',
    linetype: 'BYLAYER',
    lineweight: -1,
    p1: { x: 0, y: 0 },
    p2: { x: 100, y: 0 },
  };
  doc.entities.push(line);
  return doc;
}

function runOffset(
  doc: CadDocument,
  steps: Array<string | [number, number]>,
): { doc: CadDocument; state: ActiveCommandState | null; logs: string[]; outcomes: Array<{ summary: string; tone?: string }> } {
  let d = doc;
  const started = startCommand('OFFSET', d, new Set());
  let state = started.nextState;
  const logs = [...(started.logs ?? [])];
  const outcomes: Array<{ summary: string; tone?: string }> = [];
  if (started.docPatch) d = started.docPatch(d);
  if (started.outcome) outcomes.push(started.outcome);
  for (const step of steps) {
    if (!state) break;
    const res = Array.isArray(step)
      ? handleCommandPoint(state, { x: step[0], y: step[1] }, d, 2)
      : handleCommandInput(state, step, d, null, 2);
    if (res.docPatch) d = res.docPatch(d);
    if (res.logs) logs.push(...res.logs);
    if (res.outcome) outcomes.push(res.outcome);
    state = res.nextState;
  }
  return { doc: d, state, logs, outcomes };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OFFSET default layer, persistence, prompts, edge cases & 13 languages (offset-lag-01)', () => {
  it('defaults to Source layer on start, preview, and commit when currentLayer differs', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', { localStorage: storage });

    const doc = makeLayeredDoc();
    const start = startCommand('OFFSET', doc, new Set());
    expect(start.nextState?.prompt).toContain('Layer: Source');
    expect(start.nextState?.options.find((o) => o.keyword === 'Source')?.pressed).toBe(true);
    expect(start.nextState?.options.find((o) => o.keyword === 'Current')?.pressed).toBeFalsy();

    // Preview on step 1 must also be on source layer WALLS
    const afterDist = handleCommandInput(start.nextState!, '10', doc, null, 2);
    expect(afterDist.nextState?.prompt).toContain('Layer: Source');
    const afterPick = handleCommandPoint(afterDist.nextState!, { x: 50, y: 0 }, doc, 2);
    const preview = computeCommandPreview(afterPick.nextState!, { x: 50, y: 20 }, doc);
    expect(preview.entities).toHaveLength(1);
    expect(preview.entities[0].layer).toBe('WALLS');

    // Commit puts new line on WALLS, not ACTIVE
    const committed = handleCommandPoint(afterPick.nextState!, { x: 50, y: 20 }, doc, 2);
    const nextDoc = committed.docPatch!(doc);
    expect(nextDoc.entities).toHaveLength(2);
    expect(nextDoc.entities[1].layer).toBe('WALLS');
    expect(committed.nextState?.prompt).toContain('Layer: Source');
  });

  it('remembers Current layer across subsequent OFFSET runs and simulated restarts', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', { localStorage: storage });

    const doc = makeLayeredDoc();
    const first = runOffset(doc, ['Current', '10', [50, 0], [50, 20]]);
    expect(first.doc.entities).toHaveLength(2);
    expect(first.doc.entities[1].layer).toBe('ACTIVE');

    // Starting OFFSET again (even on a brand-new drawing, as after restart) must remember Current
    const freshDoc = makeLayeredDoc();
    const restarted = startCommand('OFFSET', freshDoc, new Set());
    expect(restarted.nextState?.prompt).toContain('Layer: Current');
    expect(restarted.nextState?.options.find((o) => o.keyword === 'Current')?.pressed).toBe(true);

    const second = runOffset(freshDoc, ['10', [50, 0], [50, 20]]);
    expect(second.doc.entities[1].layer).toBe('ACTIVE');

    // Switching back via L -> Source persists Source again
    const third = runOffset(freshDoc, ['L', 'S', '10', [50, 0], [50, -20]]);
    expect(third.doc.entities[1].layer).toBe('WALLS');
    expect(startCommand('OFFSET', makeLayeredDoc(), new Set()).nextState?.prompt).toContain('Layer: Source');
  });

  it('defaults scripts (.scr) and AutoLISP to Source layer even when user saved Current, without clobbering UI preference', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', { localStorage: storage });

    // User interactively chooses Current
    runOffset(makeLayeredDoc(), ['Current']);
    expect(startCommand('OFFSET', makeLayeredDoc(), new Set()).nextState?.prompt).toContain('Layer: Current');

    // .scr script without layer argument must still place copy on source layer WALLS
    const scrDoc = makeLayeredDoc();
    const scrRes = runCadScript('OFFSET\n10\n50,0\n50,20\n\n', scrDoc);
    expect(scrRes.doc.entities).toHaveLength(2);
    expect(scrRes.doc.entities[1].layer).toBe('WALLS');

    // .scr script that explicitly specifies Current puts copy on ACTIVE
    const scrCurDoc = makeLayeredDoc();
    const scrCurRes = runCadScript('OFFSET\nL\nC\n10\n50,0\n50,20\n\n', scrCurDoc);
    expect(scrCurRes.doc.entities).toHaveLength(2);
    expect(scrCurRes.doc.entities[1].layer).toBe('ACTIVE');

    // AutoLISP without layer argument must place copy on source layer WALLS
    const lispDoc = makeLayeredDoc();
    const lispRes = runAutoLisp('(command "OFFSET" 10 (entlast) \'(50 20) "")', lispDoc);
    expect(lispRes.doc.entities).toHaveLength(2);
    expect(lispRes.doc.entities[1].layer).toBe('WALLS');

    // User's interactive preference must still be Current (unclobbered by scripts)
    expect(startCommand('OFFSET', makeLayeredDoc(), new Set()).nextState?.prompt).toContain('Layer: Current');
  });

  it('refuses locked source layer without unlocking, and warns clearly when copy lands on an off or frozen layer without modifying layer flags', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', { localStorage: storage });

    // 1. Locked source layer: refused, layer remains locked, no copy created
    const lockedDoc = makeLayeredDoc();
    lockedDoc.entities.push({
      ...makeBaseProps(lockedDoc),
      id: 'locked_line',
      type: 'line',
      layer: 'LOCKED_SRC',
      p1: { x: 0, y: 50 },
      p2: { x: 100, y: 50 },
    });
    const lockRes = runOffset(lockedDoc, ['10', [50, 50], [50, 70]]);
    expect(lockRes.doc.entities).toHaveLength(2); // no copy added
    expect(lockRes.doc.layers.find((l) => l.name === 'LOCKED_SRC')?.locked).toBe(true);
    expect(lockRes.logs.some((l) => l.includes('LOCKED_SRC') && /locked/i.test(l))).toBe(true);

    // 2. Source layer turned off after picking (step 0 -> hide -> step 1): does not turn layer on, warns clearly
    const offDoc = makeLayeredDoc();
    const started = startCommand('OFFSET', offDoc, new Set()).nextState!;
    const afterDist = handleCommandInput(started, '10', offDoc, null, 2).nextState!;
    const picked = handleCommandPoint(afterDist, { x: 50, y: 0 }, offDoc, 2).nextState!;
    const hiddenMidCmd: CadDocument = {
      ...offDoc,
      layers: offDoc.layers.map((l) => (l.name === 'WALLS' ? { ...l, visible: false } : l)),
    };
    const placedOff = handleCommandPoint(picked, { x: 50, y: 20 }, hiddenMidCmd, 2);
    const afterOff = placedOff.docPatch!(hiddenMidCmd);
    expect(afterOff.entities).toHaveLength(2);
    expect(afterOff.entities[1].layer).toBe('WALLS');
    expect(afterOff.layers.find((l) => l.name === 'WALLS')?.visible).toBe(false);
    expect(placedOff.logs?.some((l) => l.includes('WALLS') && /not visible|off or frozen/i.test(l))).toBe(true);
    expect(placedOff.outcome?.tone).toBe('warn');

    // 3. Frozen source layer picked via LISP handle: does not thaw, puts on FROZEN_SRC, warns clearly
    const frozenDoc = makeLayeredDoc();
    frozenDoc.entities.push({
      ...makeBaseProps(frozenDoc),
      id: 'frozen_line',
      type: 'line',
      layer: 'FROZEN_SRC',
      p1: { x: 0, y: -40 },
      p2: { x: 100, y: -40 },
    });
    const lispFrozen = runAutoLisp('(command "OFFSET" 10 (entlast) \'(50 -60) "")', frozenDoc);
    expect(lispFrozen.doc.entities).toHaveLength(3);
    expect(lispFrozen.doc.entities[2].layer).toBe('FROZEN_SRC');
    expect(lispFrozen.doc.layers.find((l) => l.name === 'FROZEN_SRC')?.frozen).toBe(true);
    expect(lispFrozen.output.some((l) => l.includes('FROZEN_SRC') && /not visible|off or frozen/i.test(l))).toBe(true);

    // 4. Current mode onto off currentLayer: does not turn layer on, puts on OFF_CUR, warns clearly
    const offCurDoc = makeLayeredDoc();
    offCurDoc.currentLayer = 'OFF_CUR';
    const curOffRes = runOffset(offCurDoc, ['Current', '10', [50, 0], [50, 20]]);
    expect(curOffRes.doc.entities).toHaveLength(2);
    expect(curOffRes.doc.entities[1].layer).toBe('OFF_CUR');
    expect(curOffRes.doc.layers.find((l) => l.name === 'OFF_CUR')?.visible).toBe(false);
    expect(curOffRes.logs.some((l) => l.includes('OFF_CUR') && /not visible|off or frozen/i.test(l))).toBe(true);
  });

  it('preserves BYLAYER inheritance and explicit entity overrides cleanly', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', { localStorage: storage });

    const doc = makeLayeredDoc();
    doc.entities.push({
      ...makeBaseProps(doc),
      id: 'custom_line',
      type: 'line',
      layer: 'WALLS',
      color: '#ff00ff',
      linetype: 'CENTER',
      lineweight: 0.5,
      ltscale: 2,
      p1: { x: 0, y: 100 },
      p2: { x: 100, y: 100 },
    });

    const srcRes = runOffset(doc, ['10', [50, 0], [50, 20], [50, 100], [50, 120]]);
    const copyByLayer = srcRes.doc.entities[2];
    const copyOverride = srcRes.doc.entities[3];
    expect(copyByLayer.layer).toBe('WALLS');
    expect(copyByLayer.color).toBe('BYLAYER');
    expect(copyByLayer.linetype).toBe('BYLAYER');
    expect(copyByLayer.lineweight).toBe(-1);

    expect(copyOverride.layer).toBe('WALLS');
    expect(copyOverride.color).toBe('#ff00ff');
    expect(copyOverride.linetype).toBe('CENTER');
    expect(copyOverride.lineweight).toBe(0.5);
    expect(copyOverride.ltscale).toBe(2);
  });

  it('localizes OFFSET prompts, option labels, hidden-layer warning, command hint, and F1 help across all 13 languages', async () => {
    const offsetMeta = COMMAND_CATALOG.find((c) => c.name === 'OFFSET')!;
    expect(offsetMeta.description.toLowerCase()).toContain('source layer');

    const editHelp = HELP_ARTICLES.find((a) => a.id === 'editing-modifying')!;
    expect(editHelp.steps.some((s) => s.includes('OFFSET') && /source/i.test(s))).toBe(true);

    const startState = startCommand('OFFSET', makeLayeredDoc(), new Set()).nextState!;
    const layerAsk = handleCommandInput(startState, 'L', makeLayeredDoc(), null, 2).nextState!;
    const offDoc = makeLayeredDoc();
    offDoc.currentLayer = 'OFF_CUR';
    const warnLine = runOffset(offDoc, ['Current', '10', [50, 0], [50, 20]]).logs.find((l) => l.includes('OFF_CUR'))!;
    expect(warnLine).toBeTruthy();
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      const shownPrompt = commandPrompt(startState, lang);
      expect(shownPrompt, `${lang} prompt`).toContain('OFFSET');
      const shownLayerAsk = commandPrompt(layerAsk, lang);
      expect(shownLayerAsk, `${lang} layer prompt`).toContain('OFFSET');
      if (lang !== 'en') {
        expect(shownPrompt, `${lang} prompt translated`).not.toBe(startState.prompt);
        expect(shownLayerAsk, `${lang} layer prompt translated`).not.toBe(layerAsk.prompt);
        const srcOpt = startState.options.find((o) => o.keyword === 'Source')!;
        const curOpt = startState.options.find((o) => o.keyword === 'Current')!;
        expect(commandChoiceLabel(srcOpt, 'OFFSET', lang), `${lang} Source chip`).not.toBe('Source layer');
        expect(commandChoiceLabel(curOpt, 'OFFSET', lang), `${lang} Current chip`).not.toBe('Current layer');
        const descKey = `cmdDesc::${offsetMeta.description}`;
        expect(tUi(descKey, lang), `${lang} cmdDesc`).not.toBe(descKey);
        expect(commandHistoryLine(warnLine, lang), `${lang} hidden layer warning`).not.toBe(warnLine);
      }
    }
  });
});
