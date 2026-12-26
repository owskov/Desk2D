// indsaet-med-punkt-01: Desk2D's own copy is placed on the cursor with a ghost (K5 of finde-ux-20261225-2354).
import { describe, expect, it } from 'vitest';
import { BlockDefinition, CadEntity, createBlankDocument, LineEntity } from '@core/index';
import { commandHistoryLine, commandOptionLabel, commandPrompt } from '@core/commandDisplay';
import { untranslatedPromptWords } from '@core/commandPromptText';
import { appHistoryLine } from '@core/appHistoryText';
import { APP_LANGUAGES, loadAppLanguage } from '@core/i18n';
import { runCadScript } from '../libs/scripting/scriptRunner';
import { computeCommandPreview, handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';
import {
  createPastePlacementState,
  PASTE_GHOST_SAMPLE,
  PASTE_PLACE_CMD,
  PASTEORIG_SAME_DRAWING,
} from './pastePlacement';
import { cpuNow } from '../test-support/cpuTime';

const base = { color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };
const line = (id: string, x1: number, y1: number, x2: number, y2: number): LineEntity =>
  ({ ...base, id, layer: 'PLATE', type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });

const plate = (): CadEntity[] => [
  line('a', 50000, 30000, 50100, 30000), line('b', 50100, 30000, 50100, 30050),
  line('c', 50100, 30050, 50000, 30050), line('d', 50000, 30050, 50000, 30000),
  { ...base, id: 'h', layer: 'PLATE', type: 'circle', center: { x: 50050, y: 30025 }, radius: 10 } as CadEntity,
];

describe('paste on the cursor (indsaet-med-punkt-01)', () => {
  it('puts the lower-left corner of the copy on the cursor and shows the unit conversion on the canvas', () => {
    const doc = createBlankDocument();
    const state = createPastePlacementState({
      entities: plate(), blocks: {}, unitNotice: 'PASTE: Scaled 10: centimeters to millimeters.', offerOriginal: true,
    }, doc)!;
    expect(state.name).toBe(PASTE_PLACE_CMD);
    expect(state.placeAnchor).toEqual({ x: 50000, y: 30000 });
    expect(state.numbers?.slice(0, 2)).toEqual([100, 50]);
    expect(state.notice).toBe('PASTE: Scaled 10: centimeters to millimeters.');
    expect(state.options?.map((o) => o.keyword)).toEqual(['O']);
    expect(state.prompt).toBe('PASTECLIP: Click to place the 5 copied objects (OSNAP on), or type x,y. Esc cancels:');

    // The ghost follows the cursor; the dashed frame is the copy's extents.
    const preview = computeCommandPreview(state, { x: 200, y: 0 }, doc);
    const ghostLine = preview.entities.find((e) => e.id === 'a') as LineEntity;
    expect(ghostLine.p1).toEqual({ x: 200, y: 0 });
    expect(preview.rubberBands).toHaveLength(4);
    expect(preview.rubberBands.every((b) => b.dashed)).toBe(true);
    expect(preview.rubberBands[1].p2).toEqual({ x: 300, y: 50 });
    // Nothing is copied or changed by a preview: the drawing stays empty.
    expect(doc.entities).toHaveLength(0);
  });

  it('a click or a typed x,y asks the host to paste the copy moved there; nothing changes the drawing itself', () => {
    const doc = createBlankDocument();
    const state = createPastePlacementState({ entities: plate(), blocks: {}, offerOriginal: false }, doc)!;
    const click = handleCommandPoint(state, { x: 200, y: 0 }, doc, 1);
    expect(click.nextState).toBeNull();
    expect(click.exportAction).toBe('pasteClipAt');
    expect(click.pastePlacement).toEqual({ dx: 200 - 50000, dy: -30000 });
    expect(click.docPatch).toBeUndefined();

    const typed = handleCommandInput(state, '300,100', doc, null, 1);
    expect(typed.exportAction).toBe('pasteClipAt');
    expect(typed.pastePlacement).toEqual({ dx: 300 - 50000, dy: 100 - 30000 });
  });

  it('Enter / Cancel leave without a trace; "Original position" only for a copy from another drawing', () => {
    const doc = createBlankDocument();
    const same = createPastePlacementState({ entities: plate(), blocks: {}, offerOriginal: false }, doc)!;
    const cancelled = handleCommandInput(same, '', doc, null, 1);
    expect(cancelled.nextState).toBeNull();
    expect(cancelled.docPatch).toBeUndefined();
    expect(cancelled.exportAction).toBeUndefined();
    expect(cancelled.logs).toEqual(['PASTECLIP: Cancelled — nothing was placed.']);
    // In the drawing it came from, O is not a choice (it would cover the originals).
    expect(same.options).toEqual([]);
    expect(handleCommandInput(same, 'O', doc, null, 1).exportAction).toBeUndefined();

    const other = createPastePlacementState({ entities: plate(), blocks: {}, offerOriginal: true }, doc)!;
    const orig = handleCommandInput(other, 'O', doc, null, 1);
    expect(orig.exportAction).toBe('pasteClipAt');
    expect(orig.pastePlacement).toEqual({ dx: 0, dy: 0, original: true });
  });

  it('stays light at 10,000 objects: the ghost is a frame and the largest objects, chosen once', () => {
    const doc = createBlankDocument();
    const many: CadEntity[] = [];
    for (let i = 0; i < 10_000; i++) many.push(line(`l${i}`, i % 100, Math.floor(i / 100), (i % 100) + 0.5, Math.floor(i / 100)));
    many.push(line('long', 0, -10, 500, -10));
    const t0 = cpuNow();
    const state = createPastePlacementState({ entities: many, blocks: {}, offerOriginal: false }, doc)!;
    const setup = cpuNow() - t0;
    expect(state.pendingEntities!.length).toBe(PASTE_GHOST_SAMPLE);
    expect(state.pendingEntities!.some((e) => e.id === 'long')).toBe(true);
    expect(state.placeAnchor).toEqual({ x: 0, y: -10 });
    expect(state.prompt).toContain('10001 copied objects');
    // 200 mouse moves: each only moves the 250 ghost objects.
    const t1 = cpuNow();
    for (let i = 0; i < 200; i++) {
      const p = computeCommandPreview(state, { x: i, y: i }, doc);
      expect(p.entities.length).toBe(PASTE_GHOST_SAMPLE);
    }
    const perMove = (cpuNow() - t1) / 200;
    expect(perMove).toBeLessThan(5);
    expect(setup).toBeLessThan(2000);
  });

  it('shows the outline of a block that is not in this drawing yet', () => {
    const doc = createBlankDocument();
    const block: BlockDefinition = { name: 'BOLT', basePoint: { x: 0, y: 0 }, entities: [line('bl', 0, 0, 10, 4)] } as BlockDefinition;
    const insert = { ...base, id: 'i', layer: '0', type: 'insert', blockName: 'BOLT', position: { x: 20, y: 30 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity;
    const state = createPastePlacementState({ entities: [insert], blocks: { BOLT: block }, offerOriginal: true }, doc)!;
    expect(state.placeAnchor).toEqual({ x: 20, y: 30 });
    expect(state.pendingEntities).toHaveLength(1);
    expect(state.pendingEntities![0].type).toBe('polyline');
    expect(state.prompt).toContain('the copied object (OSNAP on)');
  });

  it('shows the prompt, the option and the PASTEORIG refusal in every UI language', async () => {
    await Promise.all(APP_LANGUAGES.map((l) => loadAppLanguage(l.code)));
    const doc = createBlankDocument();
    const state = createPastePlacementState({ entities: plate(), blocks: {}, offerOriginal: true }, doc)!;
    const one = createPastePlacementState({ entities: plate().slice(0, 1), blocks: {}, offerOriginal: true }, doc)!;
    for (const { code: lang } of APP_LANGUAGES) {
      if (lang === 'en') continue;
      for (const s of [state, one]) {
        const shown = commandPrompt(s, lang);
        expect(shown, `${lang}: ${shown}`).not.toContain('Click to place');
        expect(untranslatedPromptWords(s.prompt, lang), lang).toEqual([]);
      }
      expect(commandOptionLabel('Original position', PASTE_PLACE_CMD, lang), lang).not.toBe('Original position');
      const refusal = appHistoryLine(PASTEORIG_SAME_DRAWING, lang) ?? commandHistoryLine(PASTEORIG_SAME_DRAWING, lang);
      expect(refusal, lang).not.toBe(PASTEORIG_SAME_DRAWING);
      expect(refusal, lang).toMatch(/^PASTEORIG/);
    }
    expect(commandPrompt(state, 'da')).toBe('PASTECLIP: Klik for at placere de 5 kopierede objekter (OSNAP slået til), eller skriv x,y. Esc afbryder:');
  });

  it('keeps scripts and AI as they were: PASTECLIP asks the host and changes nothing itself; PASTEORIG is a command', () => {
    const doc = createBlankDocument();
    expect(startCommand('PASTECLIP', doc, new Set()).exportAction).toBe('pasteClip');
    expect(startCommand('PASTECLIP', doc, new Set()).nextState).toBeNull();
    const orig = startCommand('PASTEORIG', doc, new Set());
    expect(orig.exportAction).toBe('pasteOrig');
    expect(orig.nextState).toBeNull();
    const res = runCadScript('PASTECLIP\nLINE 0,0 10,0\n\n', doc);
    expect(res.error).toBeUndefined();
    expect(res.requestedActions).toEqual(['pasteClip']);
    expect(res.doc.entities).toHaveLength(1);
  });
});
