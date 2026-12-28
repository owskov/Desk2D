import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type InsertEntity } from '@core/index';
import { commandHistoryLine, commandOptionLabel, commandPrompt, commandChoiceLabel } from '@core/commandDisplay';
import { resolveCommandName } from '@core/commands';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, trUi } from '@core/i18n';
import { handleCommandInput, handleCommandPoint, startCommand, computeCommandPreview, type CommandActionResult } from './commandRunner';

/**
 * blok-beskaering-01 point 4: XCLIP (and CLIP) on an ordinary block — a rectangle or a polygon, Delete, Off/On and
 * Frame, with the mouse and from the command line, each one Undo step.
 */
function drawing(): { doc: CadDocument; ins: InsertEntity } {
  const doc = createBlankDocument();
  doc.blocks.STAIR = {
    name: 'STAIR', basePoint: { x: 0, y: 0 },
    entities: Array.from({ length: 16 }, (_, i) => ({ ...makeBaseProps(doc), type: 'line' as const, p1: { x: i * 10, y: 0 }, p2: { x: i * 10, y: 30 } })),
  };
  const ins: InsertEntity = { ...makeBaseProps(doc), id: 'stair', type: 'insert', blockName: 'STAIR', position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 };
  doc.entities = [ins];
  return { doc, ins };
}
const apply = (doc: CadDocument, r: CommandActionResult) => {
  expect(r.pushUndo).toBe(true);
  return r.docPatch!(doc);
};
const block = (doc: CadDocument) => doc.entities.find((e) => e.id === 'stair') as InsertEntity;

describe('XCLIP on an ordinary block', () => {
  it('CLIP is XCLIP, and a block in the drawing is enough to start it', () => {
    expect(resolveCommandName('CLIP')).toBe('XCLIP');
    const { doc } = drawing();
    const start = startCommand('XCLIP', doc, new Set());
    expect(start.nextState?.mode).toBe('PICKOBJ');
    expect(start.nextState?.prompt).toBe('XCLIP: Click the block, Xref or image to clip, or press Enter for Block STAIR:');
    // Nothing to clip at all: a clear message with the way forward.
    const empty = startCommand('XCLIP', createBlankDocument(), new Set());
    expect(empty.nextState).toBeNull();
    expect(empty.logs?.join(' ')).toMatch(/no block, Xref or image/);
  });

  it('verb-first: click the block, then two corners clip it to a rectangle in one Undo step', () => {
    const { doc } = drawing();
    const picked = handleCommandPoint(startCommand('XCLIP', doc, new Set()).nextState!, { x: 50, y: 15 }, doc, 2);
    expect(picked.nextState?.entityIds).toEqual(['stair']);
    expect(picked.nextState?.options.map((o) => o.keyword)).toEqual(['P', 'F']);
    const c1 = handleCommandPoint(picked.nextState!, { x: -5, y: -5 }, doc, 2);
    const clipped = apply(doc, handleCommandPoint(c1.nextState!, { x: 55, y: 35 }, doc, 2));
    expect(block(clipped).clipPolygon).toEqual([{ x: -5, y: -5 }, { x: 55, y: -5 }, { x: 55, y: 35 }, { x: -5, y: 35 }]);
  });

  it('noun-first: a polygon from the command line (P, corners, Enter), with Undo of a corner and a live preview', () => {
    const { doc } = drawing();
    let s = startCommand('XCLIP', doc, new Set(['stair'])).nextState!;
    expect(s.entityIds).toEqual(['stair']);
    s = handleCommandInput(s, 'P', doc, null, 2).nextState!;
    expect(s.prompt).toBe('XCLIP (Block STAIR): Click the first corner of the clip polygon:');
    for (const p of ['0,-5', '80,-5', '200,200', '40,40']) s = handleCommandInput(s, p, doc, null, 2).nextState!;
    s = handleCommandInput(s, 'U', doc, null, 2).nextState!;
    expect(s.points).toHaveLength(3);
    expect(computeCommandPreview(s, { x: 0, y: 40 }, doc)?.entities?.[0]).toMatchObject({ type: 'polyline', closed: true });
    // Too few corners says so and keeps the command.
    const two = handleCommandInput({ ...s, points: s.points.slice(0, 2) }, '', doc, null, 2);
    expect(two.nextState).not.toBeNull();
    expect(two.logs?.join(' ')).toMatch(/at least 3 corners/);
    s = handleCommandInput(s, '40,35', doc, null, 2).nextState!;
    const r = handleCommandInput(s, '', doc, null, 2);
    expect(r.logs).toEqual(['XCLIP: Applied clip polygon with 4 corners.']);
    expect(block(apply(doc, r)).clipPolygon).toEqual([{ x: 0, y: -5 }, { x: 80, y: -5 }, { x: 200, y: 200 }, { x: 40, y: 35 }]);
  });

  it('Off shows the whole block and keeps the boundary, On clips again, Delete removes it — each one Undo step', () => {
    const { doc, ins } = drawing();
    const rect = [{ x: -5, y: -5 }, { x: 55, y: -5 }, { x: 55, y: 35 }, { x: -5, y: 35 }];
    doc.entities = [{ ...ins, clipPolygon: rect }];
    const s0 = startCommand('XCLIP', doc, new Set(['stair'])).nextState!;
    expect(s0.options.map((o) => o.keyword)).toEqual(['N', 'P', 'OFF', 'D', 'F']);
    const off = apply(doc, handleCommandInput(s0, 'OFF', doc, null, 2));
    expect(block(off).clipPolygon).toBeUndefined();
    expect(block(off).clipFilter?.off).toBe(true);
    const s1 = startCommand('XCLIP', off, new Set(['stair'])).nextState!;
    expect(s1.options.map((o) => o.keyword)).toEqual(['N', 'P', 'ON', 'D', 'F']);
    expect(handleCommandInput(s1, 'OFF', off, null, 2).logs?.join(' ')).toMatch(/no clip that is on/);
    const on = apply(off, handleCommandInput(s1, 'ON', off, null, 2));
    expect(block(on).clipPolygon?.map((p) => ({ x: +p.x.toFixed(9), y: +p.y.toFixed(9) }))).toEqual(rect);
    const gone = apply(on, handleCommandInput(startCommand('XCLIP', on, new Set(['stair'])).nextState!, 'D', on, null, 2));
    expect(block(gone).clipPolygon).toBeUndefined();
    expect(block(gone).clipFilter).toBeUndefined();
  });

  it('Frame shows and hides the clip frames', () => {
    const { doc } = drawing();
    const s = startCommand('XCLIP', doc, new Set(['stair'])).nextState!;
    const shown = apply(doc, handleCommandInput(s, 'F', doc, null, 2));
    expect(shown.settings.clipFrame).toBe(true);
    const hidden = apply(shown, handleCommandInput(startCommand('XCLIP', shown, new Set(['stair'])).nextState!, 'FRAME', shown, null, 2));
    expect(hidden.settings.clipFrame).toBe(false);
  });

  it('says it in every language: prompts, buttons and history', async () => {
    const { doc, ins } = drawing();
    doc.entities = [{ ...ins, clipPolygon: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 30 }] }];
    const pick = startCommand('XCLIP', doc, new Set()).nextState!;
    const first = startCommand('XCLIP', doc, new Set(['stair'])).nextState!;
    let poly = handleCommandInput(first, 'P', doc, null, 2).nextState!;
    const poly0 = poly;
    for (const p of ['0,0', '50,0', '50,30']) poly = handleCommandInput(poly, p, doc, null, 2).nextState!;
    const logs = [
      ...startCommand('XCLIP', createBlankDocument(), new Set()).logs!,
      ...handleCommandPoint(pick, { x: 900, y: 900 }, doc, 2).logs!,
      ...handleCommandInput(first, 'OFF', doc, null, 2).logs!,
      ...handleCommandInput(first, 'F', doc, null, 2).logs!,
      ...handleCommandInput(poly, '', doc, null, 2).logs!,
      ...handleCommandInput({ ...poly, points: poly.points.slice(0, 2) }, '', doc, null, 2).logs!,
    ];
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      await loadAppLanguage(lang);
      for (const s of [pick, first, poly0, poly]) {
        const text = commandPrompt(s, lang);
        expect(text, `${lang} ${s.prompt}`).not.toMatch(/Click the|Pick first corner|clip polygon/);
      }
      // Every button has its word in the language (some are the same word, e.g. Polygonal in German).
      for (const label of ['New boundary', 'Polygonal', 'Delete', 'Off', 'On', 'Frame', 'Undo', 'Close', 'Use suggested']) {
        expect(trUi(`option:XCLIP::${label}`, lang), `${lang} ${label}`).not.toBe(`option:XCLIP::${label}`);
      }
      if (lang === 'da') expect(first.options.map((o) => commandChoiceLabel(o, 'XCLIP', lang))).toEqual(['Ny beskæring', 'Polygon', 'Fra', 'Slet', 'Ramme']);
      else expect(commandOptionLabel('Delete', 'XCLIP', lang)).not.toBe('Delete');
      for (const line of logs) expect(commandHistoryLine(line, lang), `${lang} ${line}`).not.toBe(line);
    }
  });
});
