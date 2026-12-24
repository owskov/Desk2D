import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type Layer } from '@core/index';
import { commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import { loadAppLanguage, type AppLanguage } from '@core/i18n';
import { handleCommandInput, handleCommandPoint, isCommandTextStep, startCommand, type ActiveCommandState, type CommandActionResult } from './commandRunner';

/**
 * laymrg-retning-01 (K3): LAYMRG merged the picked object's layer into the current layer at once, without saying
 * which layer disappears. Italian called the picked layer the "destination"; a tester merged the walls into the text
 * layer. LAYMRG now asks which layer stays, says in plain words what disappears, and merges in one Undo step.
 */

const layer = (name: string, extra: Partial<Layer> = {}): Layer => ({
  name, color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, ...extra,
});
const line = (id: string, layerName: string, y: number): CadEntity => ({
  id, type: 'line', layer: layerName, color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true,
  p1: { x: 0, y }, p2: { x: 100, y },
});

/** Layers 0, Doors, WALLS, TEXT. Lines at y=0 (Doors), 100 (WALLS), 200 (TEXT, spelled "Text"), 300 (0). A block on Doors. */
function drawing(patch: (doc: CadDocument) => void = () => {}): CadDocument {
  const doc = createBlankDocument('Merge', 'mm');
  doc.layers = [layer('0'), layer('Doors'), layer('WALLS'), layer('TEXT')];
  doc.entities = [line('d1', 'Doors', 0), line('d2', 'Doors', 10), line('w1', 'WALLS', 100), line('t1', 'Text', 200), line('z1', '0', 300)];
  doc.blocks = { DOOR: { name: 'DOOR', basePoint: { x: 0, y: 0 }, entities: [line('b1', 'Doors', 0)] } as CadDocument['blocks'][string] };
  doc.currentLayer = '0';
  patch(doc);
  return doc;
}

const input = (state: ActiveCommandState, text: string, doc: CadDocument): CommandActionResult => handleCommandInput(state, text, doc, null, 2);
const click = (state: ActiveCommandState, y: number, doc: CadDocument): CommandActionResult => handleCommandPoint(state, { x: 50, y }, doc, 2);
const apply = (res: CommandActionResult, doc: CadDocument) => (res.docPatch ? res.docPatch(doc) : doc);

describe('LAYMRG shows which layer disappears and which stays', () => {
  it('noun-first: asks which layer stays before it changes anything (Enter = current layer)', () => {
    const doc = drawing();
    const start = startCommand('LAYMRG', doc, new Set(['d1']));
    expect(start.docPatch).toBeUndefined();
    expect(start.nextState?.prompt).toBe('LAYMRG: Merge "Doors" into which layer? Click an object on the layer that stays, or type its name <0>:');
    expect([...start.selection!].sort()).toEqual(['d1', 'd2']);
    expect(isCommandTextStep(start.nextState)).toBe(true);

    const asked = input(start.nextState!, '', doc);
    expect(asked.docPatch).toBeUndefined();
    expect(asked.nextState?.prompt).toBe(
      'LAYMRG: Layer "Doors" disappears and "0" stays. Objects that move: 2 in the drawing, 1 inside a block definition. Merge? [Yes/No] <Yes>:');

    const done = input(asked.nextState!, '', doc);
    expect(done.nextState).toBeNull();
    expect(done.pushUndo).toBe(true);
    const after = apply(done, doc);
    expect(after.layers.map((l) => l.name)).toEqual(['0', 'WALLS', 'TEXT']);
    expect(after.entities.filter((e) => e.id.startsWith('d')).map((e) => e.layer)).toEqual(['0', '0']);
    expect(after.blocks.DOOR.entities[0].layer).toBe('0');
    expect(done.logs).toEqual(['LAYMRG: Merged layer "Doors" into "0".']);
  });

  it('verb-first: click the layer that disappears, then click the layer that stays', () => {
    const doc = drawing();
    const start = startCommand('LAYMRG', doc, new Set());
    expect(start.nextState?.prompt).toBe('LAYMRG: Click an object on the layer to merge away, or type the layer name:');
    const picked = click(start.nextState!, 0, doc);
    expect(picked.nextState?.prompt).toContain('Merging away "Doors"');
    const toTarget = input(picked.nextState!, '', doc);
    const target = click(toTarget.nextState!, 100, doc);
    expect(target.nextState?.prompt).toBe(
      'LAYMRG: Layer "Doors" disappears and "WALLS" stays. Objects that move: 2 in the drawing, 1 inside a block definition. Merge? [Yes/No] <Yes>:');
    const after = apply(input(target.nextState!, 'Y', doc), doc);
    expect(after.entities.find((e) => e.id === 'd1')?.layer).toBe('WALLS');
    expect(after.layers.some((l) => l.name === 'Doors')).toBe(false);
  });

  it('names may be typed in any letter case and are shown as the layer table spells them', () => {
    const doc = drawing();
    const start = startCommand('LAYMRG', doc, new Set());
    const src = input(start.nextState!, 'text', doc);
    const tgt = input(input(src.nextState!, '', doc).nextState!, 'walls', doc);
    expect(tgt.nextState?.prompt).toBe('LAYMRG: Layer "TEXT" disappears and "WALLS" stays. Objects that move: 1 in the drawing. Merge? [Yes/No] <Yes>:');
    const after = apply(input(tgt.nextState!, 'yes', doc), doc);
    expect(after.entities.find((e) => e.id === 't1')?.layer).toBe('WALLS');
  });

  it('No and Esc change nothing', () => {
    const doc = drawing();
    const asked = input(startCommand('LAYMRG', doc, new Set(['d1'])).nextState!, '', doc);
    const no = input(asked.nextState!, 'N', doc);
    expect(no.docPatch).toBeUndefined();
    expect(no.nextState).toBeNull();
    expect(no.logs).toEqual(['LAYMRG: Nothing was merged.']);
  });

  it('several layers merge in one Undo step', () => {
    const doc = drawing();
    const start = startCommand('LAYMRG', doc, new Set(['d1', 't1']));
    expect(start.nextState?.prompt).toContain('Merge "Doors", "TEXT" into which layer?');
    const asked = input(start.nextState!, 'WALLS', doc);
    expect(asked.nextState?.prompt).toContain('Layers "Doors", "TEXT" disappear and "WALLS" stays. Objects that move: 3 in the drawing, 1 inside a block definition.');
    const done = input(asked.nextState!, '', doc);
    expect(done.pushUndo).toBe(true);
    expect(apply(done, doc).layers.map((l) => l.name)).toEqual(['0', 'WALLS']);
  });

  it('layer 0 always stays, but can be the layer that stays', () => {
    const doc = drawing();
    const start = startCommand('LAYMRG', doc, new Set(['z1']));
    expect(start.nextState?.mode).toBe('LAYMRG_SOURCE');
    expect(start.logs?.[0]).toContain('Layer "0" always stays and cannot be merged away');
    const typed = input(start.nextState!, '0', doc);
    expect(typed.logs?.[0]).toContain('always stays');
  });

  it('the current layer can be merged away; the layer that stays becomes current', () => {
    const doc = drawing((d) => { d.currentLayer = 'Doors'; });
    const start = startCommand('LAYMRG', doc, new Set(['d1']));
    expect(start.nextState?.prompt).toBe('LAYMRG: Merge "Doors" into which layer? Click an object on the layer that stays, or type its name:');
    expect(input(start.nextState!, '', doc).docPatch).toBeUndefined();
    const asked = input(start.nextState!, 'WALLS', doc);
    expect(asked.logs).toContain('LAYMRG: "Doors" is the current layer; "WALLS" becomes the current layer.');
    expect(apply(input(asked.nextState!, '', doc), doc).currentLayer).toBe('WALLS');
  });

  it('a locked layer cannot be merged away; a locked target is allowed and explained', () => {
    const doc = drawing((d) => { d.layers[1] = { ...d.layers[1], locked: true }; d.layers[2] = { ...d.layers[2], locked: true }; });
    const start = startCommand('LAYMRG', doc, new Set());
    const refused = input(start.nextState!, 'Doors', doc);
    expect(refused.logs?.[0]).toBe('LAYMRG: Layer "Doors" is locked. Unlock it first (padlock in the layer list, or LAYULK), then merge it away.');
    const src = input(start.nextState!, 'TEXT', doc);
    const asked = input(input(src.nextState!, '', doc).nextState!, 'WALLS', doc);
    expect(asked.logs).toContain('LAYMRG: "WALLS" is locked, so the objects that move there are locked too.');
  });

  it('a frozen layer can be typed; the confirmation says its objects become visible', () => {
    const doc = drawing((d) => { d.layers[3] = { ...d.layers[3], frozen: true }; });
    const start = startCommand('LAYMRG', doc, new Set());
    const src = input(start.nextState!, 'TEXT', doc);
    const asked = input(input(src.nextState!, '', doc).nextState!, '', doc);
    expect(asked.logs).toContain('LAYMRG: "TEXT" is off or frozen; its objects become visible on "0".');
  });

  it('the layer that disappears cannot also be the layer that stays', () => {
    const doc = drawing();
    const start = startCommand('LAYMRG', doc, new Set(['d1']));
    const same = click(start.nextState!, 10, doc);
    expect(same.logs?.[0]).toBe('LAYMRG: "Doors" is a layer you merge away. Choose the layer that stays.');
    expect(same.nextState?.mode).toBe('LAYMRG_TARGET');
  });

  it('shows the prompts and the result in every UI language, with the names unchanged', async () => {
    const langs: AppLanguage[] = ['da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'];
    await Promise.all(langs.map((l) => loadAppLanguage(l)));
    const doc = drawing();
    const asked = input(startCommand('LAYMRG', doc, new Set(['d1'])).nextState!, 'WALLS', doc).nextState!;
    const merged = 'LAYMRG: Merged layer "Doors" into "WALLS".';
    for (const lang of langs) {
      const shown = commandPrompt(asked, lang);
      expect(shown, lang).not.toBe(asked.prompt);
      expect(shown, lang).toContain('Doors');
      expect(shown, lang).toContain('WALLS');
      expect(shown, lang).not.toMatch(/disappears|stays\.|Objects that move/);
      expect(commandHistoryLine(merged, lang), lang).not.toBe(merged);
    }
    // The old Italian prompt called the layer that disappears the "destination".
    expect(commandPrompt(asked, 'it')).not.toMatch(/destinazione/);
  });
});
