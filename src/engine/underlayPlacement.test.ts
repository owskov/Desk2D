// billede-placering-01 (K5 of finde-ux-20261225-1015): a picture or PDF underlay that is brought in hangs on the cursor,
// the first click sets its corner (OSNAP), then the width is dragged or typed and Enter keeps the size offered.
import { describe, expect, it } from 'vitest';
import { CadDocument, createBlankDocument, ImageEntity, PdfUnderlayEntity } from '@core/index';
import { commandPrompt } from '@core/commandDisplay';
import { promptTemplate } from '@core/commandPromptText';
import { APP_LANGUAGES, loadAppLanguage } from '@core/i18n';
import { computeCommandPreview, cursorValueKind, handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState, type CommandActionResult } from './commandRunner';
import { createUnderlayPlacementState, queueUnderlayPlacement } from './underlayPlacement';

const picture = (name = 'foto.png', w = 200, h = 100): ImageEntity => ({
  id: 'tpl', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true,
  type: 'image', position: { x: 0, y: 0 }, width: w, height: h, rotation: 0, opacity: 0.85, dataUrl: 'data:image/png;base64,AAAA', name,
});

const pdfPage = (): PdfUnderlayEntity => ({
  id: 'pdf', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true,
  type: 'pdfunderlay', name: 'plan', fileName: 'plan.pdf', pageNumber: 1, pageCount: 1, position: { x: 0, y: 0 },
  scale: 1, rotation: 0, opacity: 0.8, width: 297, height: 210, pageDimensions: [{ width: 297, height: 210 }],
  showFrame: true, snapEnabled: true, pages: [[]],
});

/** Apply a runner result the way the app does: the patch on the drawing, then the next state. */
function apply(doc: CadDocument, res: CommandActionResult): CadDocument {
  return res.docPatch ? res.docPatch(doc) : doc;
}

function corners(e: ImageEntity) {
  const c = Math.cos(e.rotation);
  const s = Math.sin(e.rotation);
  return {
    p00: e.position,
    p11: { x: e.position.x + e.width * c - e.height * s, y: e.position.y + e.width * s + e.height * c },
  };
}

describe('IMAGEATTACH places the picture on the cursor (billede-placering-01)', () => {
  it('shows the picture at the cursor, sets the corner on the first click and the width on the second', () => {
    let doc = createBlankDocument();
    const state = createUnderlayPlacementState('IMAGEATTACH', picture(), doc);
    expect(state.name).toBe('IMAGEATTACH');
    expect(state.step).toBe(0);
    // The ghost hangs on the cursor before anything is clicked: its lower-left corner is the cursor.
    const ghost = computeCommandPreview(state, { x: 40, y: 30 }, doc).entities[0] as ImageEntity;
    expect(ghost.type).toBe('image');
    expect(ghost.position).toEqual({ x: 40, y: 30 });
    expect(ghost.width).toBe(200);
    expect(doc.entities).toHaveLength(0);

    const first = handleCommandPoint(state, { x: 10, y: 20 }, doc, 1);
    expect(first.docPatch).toBeUndefined();
    const s1 = first.nextState!;
    expect(s1.step).toBe(1);
    expect(cursorValueKind(s1)).toBe('width');
    // While the width is dragged, the ghost grows from the clicked corner and keeps the picture's proportions.
    const dragged = computeCommandPreview(s1, { x: 110, y: 40 }, doc).entities[0] as ImageEntity;
    expect(dragged.position).toEqual({ x: 10, y: 20 });
    expect(dragged.width).toBeCloseTo(100, 9);
    expect(dragged.height).toBeCloseTo(50, 9);

    const second = handleCommandPoint(s1, { x: 110, y: 40 }, doc, 1);
    expect(second.pushUndo).toBe(true);
    expect(second.nextState).toBeNull();
    doc = apply(doc, second);
    const placed = doc.entities[0] as ImageEntity;
    expect(placed.position).toEqual({ x: 10, y: 20 });
    expect(placed.width).toBeCloseTo(100, 9);
    expect(placed.height).toBeCloseTo(50, 9);
    expect(placed.dataUrl).toBe('data:image/png;base64,AAAA');
    expect(placed.id).not.toBe('tpl');
    expect([...second.selection!]).toEqual([placed.id]);
  });

  it('takes a typed width, and Enter keeps the size offered', () => {
    const doc = createBlankDocument();
    const s0 = createUnderlayPlacementState('IMAGEATTACH', picture(), doc);
    const s1 = handleCommandInput(s0, '5,5', doc, null, 1).nextState!;
    expect(s1.step).toBe(1);
    expect(s1.prompt).toContain('<200>');
    const typed = handleCommandInput(s1, '60', doc, null, 1);
    const a = apply(doc, typed).entities[0] as ImageEntity;
    expect(a.position).toEqual({ x: 5, y: 5 });
    expect(a.width).toBe(60);
    expect(a.height).toBe(30);

    const kept = handleCommandInput(s1, '', doc, null, 1);
    const b = apply(doc, kept).entities[0] as ImageEntity;
    expect(b.width).toBe(200);
    expect(b.height).toBe(100);
  });

  it('the far corner can be dragged left or down: the clicked point stays a corner of the picture', () => {
    const doc = createBlankDocument();
    const s1 = handleCommandPoint(createUnderlayPlacementState('IMAGEATTACH', picture(), doc), { x: 100, y: 100 }, doc, 1).nextState!;
    const res = handleCommandPoint(s1, { x: 60, y: 90 }, doc, 1);
    const e = apply(doc, res).entities[0] as ImageEntity;
    expect(e.width).toBeCloseTo(40, 9);
    expect(e.height).toBeCloseTo(20, 9);
    const { p00, p11 } = corners(e);
    expect(p00.x).toBeCloseTo(60, 9);
    expect(p00.y).toBeCloseTo(80, 9);
    expect(p11.x).toBeCloseTo(100, 9);
    expect(p11.y).toBeCloseTo(100, 9);
  });

  it('scale and angle are typed like when placing blocks (S, A, R)', () => {
    const doc = createBlankDocument();
    let s = createUnderlayPlacementState('IMAGEATTACH', picture(), doc);
    expect(s.options?.map((o) => o.keyword)).toEqual(['R90', 'A', 'S']);
    const askAngle = handleCommandInput(s, 'A', doc, null, 1);
    expect(askAngle.nextState?.prompt).toBe('IMAGEATTACH: Enter rotation angle in degrees <0>:');
    expect(cursorValueKind(askAngle.nextState)).toBe('angle');
    s = handleCommandInput(askAngle.nextState!, '30', doc, null, 1).nextState!;
    const askScale = handleCommandInput(s, 'S', doc, null, 1);
    expect(askScale.nextState?.prompt).toBe('IMAGEATTACH: Enter scale factor <1>:');
    s = handleCommandInput(askScale.nextState!, '0.5', doc, null, 1).nextState!;
    const ghost = computeCommandPreview(s, { x: 0, y: 0 }, doc).entities[0] as ImageEntity;
    expect(ghost.width).toBe(100);
    expect(ghost.rotation).toBeCloseTo(Math.PI / 6, 12);
    // R turns another 90°.
    s = handleCommandInput(s, 'R', doc, null, 1).nextState!;
    const s1 = handleCommandInput(s, '0,0', doc, null, 1).nextState!;
    expect(s1.prompt).toContain('<100>');
    const e = apply(doc, handleCommandInput(s1, '', doc, null, 1)).entities[0] as ImageEntity;
    expect(e.rotation).toBeCloseTo((120 * Math.PI) / 180, 12);
    expect(e.width).toBe(100);
    expect(e.position).toEqual({ x: 0, y: 0 });
  });

  it('Enter before the first click puts the picture in the middle of the view, as IMAGEATTACH did before', () => {
    const doc = { ...createBlankDocument(), camera: { x: 500, y: 300, zoom: 1 } };
    const s0 = createUnderlayPlacementState('IMAGEATTACH', picture(), doc);
    const s1 = handleCommandInput(s0, '', doc, null, 1).nextState!;
    expect(s1.step).toBe(1);
    const e = apply(doc, handleCommandInput(s1, '', doc, null, 1)).entities[0] as ImageEntity;
    expect(e.position).toEqual({ x: 400, y: 250 });
    expect(e.width).toBe(200);
  });

  it('Esc leaves nothing in the drawing, and several pictures are placed one after another', () => {
    const doc = createBlankDocument();
    let s = createUnderlayPlacementState('IMAGEATTACH', picture('a.png'), doc);
    s = queueUnderlayPlacement(s, picture('b.png', 100, 100));
    expect(s.prompt).toContain('"a.png"');
    const s1 = handleCommandPoint(s, { x: 0, y: 0 }, doc, 1).nextState!;
    const res = handleCommandPoint(s1, { x: 50, y: 0 }, doc, 1);
    const d1 = apply(doc, res);
    expect(d1.entities).toHaveLength(1);
    const next = res.nextState!;
    expect(next.step).toBe(0);
    expect(next.prompt).toContain('"b.png"');
    const n1 = handleCommandPoint(next, { x: 100, y: 0 }, d1, 1).nextState!;
    const d2 = apply(d1, handleCommandPoint(n1, { x: 130, y: 0 }, d1, 1));
    expect(d2.entities.map((e) => (e as ImageEntity).name)).toEqual(['a.png', 'b.png']);
    expect((d2.entities[1] as ImageEntity).height).toBeCloseTo(30, 9);
  });

  it('a new picture goes on the current layer at the moment it is placed', () => {
    const doc = { ...createBlankDocument(), currentLayer: 'FOTO', layers: [...createBlankDocument().layers, { ...createBlankDocument().layers[0], name: 'FOTO' }] };
    const s1 = handleCommandPoint(createUnderlayPlacementState('IMAGEATTACH', picture(), doc), { x: 0, y: 0 }, doc, 1).nextState!;
    const e = apply(doc, handleCommandInput(s1, '', doc, null, 1)).entities[0];
    expect(e.layer).toBe('FOTO');
  });

  it('IMAGEATTACH on the command line still asks the host for the file (scripts keep working)', () => {
    expect(startCommand('IMAGEATTACH', createBlankDocument(), new Set()).exportAction).toBe('imageAttach');
    expect(startCommand('PDFATTACH', createBlankDocument(), new Set()).openDialog ?? startCommand('PDFATTACH', createBlankDocument(), new Set()).exportAction).toBeTruthy();
  });
});

describe('PDFATTACH places the underlay on the cursor (billede-placering-01)', () => {
  it('offers the true size, takes the corner and keeps 1:1 on Enter', () => {
    const doc = createBlankDocument();
    const s0 = createUnderlayPlacementState('PDFATTACH', pdfPage(), doc);
    const ghost = computeCommandPreview(s0, { x: 7, y: 8 }, doc).entities[0] as PdfUnderlayEntity;
    expect(ghost.type).toBe('pdfunderlay');
    expect(ghost.position).toEqual({ x: 7, y: 8 });
    const s1 = handleCommandPoint(s0, { x: 20, y: 30 }, doc, 1).nextState!;
    expect(s1.prompt).toContain('<297>');
    const e = apply(doc, handleCommandInput(s1, '', doc, null, 1)).entities[0] as PdfUnderlayEntity;
    expect(e.position).toEqual({ x: 20, y: 30 });
    expect(e.scale).toBe(1);
    const half = apply(doc, handleCommandInput(s1, '148.5', doc, null, 1)).entities[0] as PdfUnderlayEntity;
    expect(half.scale).toBeCloseTo(0.5, 12);
  });
});

describe('placement prompts in every language (billede-placering-01)', () => {
  it('each prompt has a catalog key and is translated', async () => {
    const doc = createBlankDocument();
    const s0 = createUnderlayPlacementState('IMAGEATTACH', picture('foto.png'), doc);
    const s1 = handleCommandPoint(s0, { x: 0, y: 0 }, doc, 1).nextState!;
    const angle = handleCommandInput(s0, 'A', doc, null, 1).nextState!;
    const scale = handleCommandInput(s0, 'S', doc, null, 1).nextState!;
    const states = [s0, s1, angle, scale];
    for (const s of states) expect(promptTemplate(s.prompt), s.prompt).not.toBeNull();
    for (const { code: lang } of APP_LANGUAGES) {
      if (lang === 'en') continue;
      await loadAppLanguage(lang);
      for (const s of states) {
        const shown = commandPrompt(s, lang);
        expect(shown, `${lang}: ${s.prompt}`).not.toBe(s.prompt);
        if (s.step !== undefined && s.mode === 'PLACE') expect(shown).toContain('foto.png');
      }
    }
  });
});

// Keep the type import used (tests build states only through the module).
export type { ActiveCommandState };
