import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { commandPrompt, commandHistoryLine } from '../libs/core/commandDisplay';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, trFmt, type AppLanguage } from '../libs/core/i18n';
import { CommandOutcomeBar } from '../components/CommandOutcomeBar';
import { UiLanguageProvider } from '../components/UiLanguageContext';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';
import { runAutoLisp, runCadScript } from '../libs/scripting';

const TRANSLATED = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  await Promise.all(TRANSLATED.map((l) => loadAppLanguage(l)));
});

function makeDoc(): CadDocument {
  const doc = createBlankDocument('EraseShiftTest', 'mm');
  doc.layers = [
    ...doc.layers,
    { ...doc.layers[0], name: 'LOCKED_WALL', locked: true },
  ];
  const base = makeBaseProps(doc);
  doc.entities = [
    { ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...base, id: 'l2', type: 'line', p1: { x: 0, y: 40 }, p2: { x: 100, y: 40 } },
    { ...base, id: 'l3', type: 'line', p1: { x: 0, y: 80 }, p2: { x: 100, y: 80 } },
    { ...base, id: 'g1a', type: 'line', p1: { x: 0, y: 120 }, p2: { x: 50, y: 120 }, groupId: 'grp1' },
    { ...base, id: 'g1b', type: 'line', p1: { x: 50, y: 120 }, p2: { x: 100, y: 120 }, groupId: 'grp1' },
    { ...base, id: 'lk1', layer: 'LOCKED_WALL', type: 'line', p1: { x: 0, y: 160 }, p2: { x: 100, y: 160 } },
  ] as CadEntity[];
  doc.groups = { grp1: { name: 'GRP1' } };
  return doc;
}

describe('ERASE Model A verb-first selection (erase-shift-01)', () => {
  it('starts in shared SELECT mode with Erase (DONE) and All options and does not delete on click', () => {
    const doc = makeDoc();
    const start = startCommand('ERASE', doc, new Set());
    expect(start.docPatch).toBeUndefined();
    expect(start.nextState?.name).toBe('ERASE');
    expect(start.nextState?.step).toBe(-1);
    expect(start.nextState?.mode).toBe('SELECT');
    expect(start.nextState?.options).toEqual([
      { label: 'Erase', keyword: 'DONE' },
      { label: 'All', keyword: 'ALL' },
    ]);
    expect(start.nextState?.prompt).toContain('Enter to erase');

    // Click l1 -> selected, NOT deleted
    const pick1 = handleCommandPoint(start.nextState!, { x: 50, y: 0 }, doc, 2);
    expect(pick1.docPatch).toBeUndefined();
    expect(pick1.erasedEntities).toBeUndefined();
    expect(pick1.nextState?.entityIds).toEqual(['l1']);
    expect(Array.from(pick1.selection ?? [])).toEqual(['l1']);
    expect(pick1.nextState?.prompt).toContain('1 object selected');
    expect(pick1.nextState?.prompt).toContain('Enter to erase');

    // Plain click l1 again keeps it selected (only Shift+click removes)
    const pick1Again = handleCommandPoint(pick1.nextState!, { x: 50, y: 0 }, doc, 2);
    expect(pick1Again.nextState?.entityIds).toEqual(['l1']);

    // Click l2 -> both selected
    const pick2 = handleCommandPoint(pick1Again.nextState!, { x: 50, y: 40 }, doc, 2);
    expect(pick2.docPatch).toBeUndefined();
    expect(pick2.nextState?.entityIds).toEqual(['l1', 'l2']);
    expect(pick2.nextState?.prompt).toContain('2 objects selected');

    // Shift+click l1 -> removed, l2 stays
    const shiftRemove = handleCommandPoint(pick2.nextState!, { x: 50, y: 0 }, doc, 2, { shiftKey: true });
    expect(shiftRemove.docPatch).toBeUndefined();
    expect(shiftRemove.nextState?.entityIds).toEqual(['l2']);
    expect(Array.from(shiftRemove.selection ?? [])).toEqual(['l2']);
    expect(shiftRemove.nextState?.prompt).toContain('1 object selected');

    // Enter deletes l2 in a single undo step and populates OOPS buffer
    const done = handleCommandInput(shiftRemove.nextState!, '', doc, null, 2);
    expect(done.nextState).toBeNull();
    expect(done.pushUndo).toBe(true);
    expect(done.erasedEntities?.map((e) => e.id)).toEqual(['l2']);
    const after = done.docPatch!(doc);
    expect(after.entities.map((e) => e.id)).toEqual(['l1', 'l3', 'g1a', 'g1b', 'lk1']);
  });

  it('supports Window, Crossing, Shift+Window, and Shift+Crossing box selection (including groups)', () => {
    const doc = makeDoc();
    let state = startCommand('ERASE', doc, new Set()).nextState!;

    // Window L->R enclosing l1, l2, and group g1a+g1b (not l3 at y=80? Wait: y=-10..130 encloses l1, l2, l3, g1a, g1b)
    const winAdd = handleCommandPoint(state, { x: -10, y: -10 }, doc, 2, {
      selectBoxTo: { x: 110, y: 50 },
      selectBoxCrossing: false,
    });
    expect(winAdd.nextState?.entityIds?.sort()).toEqual(['l1', 'l2']);
    state = winAdd.nextState!;

    // Crossing R->L touching l3 and g1a (brings whole group grp1 = g1a + g1b)
    const crossAdd = handleCommandPoint(state, { x: 60, y: 130 }, doc, 2, {
      selectBoxTo: { x: 20, y: 70 },
      selectBoxCrossing: true,
    });
    expect(crossAdd.nextState?.entityIds?.sort()).toEqual(['g1a', 'g1b', 'l1', 'l2', 'l3']);
    state = crossAdd.nextState!;

    // Shift+Crossing removes grp1 (both members) and l3
    const shiftCross = handleCommandPoint(state, { x: 60, y: 130 }, doc, 2, {
      selectBoxTo: { x: 20, y: 70 },
      selectBoxCrossing: true,
      shiftKey: true,
    });
    expect(shiftCross.nextState?.entityIds?.sort()).toEqual(['l1', 'l2']);
    state = shiftCross.nextState!;

    // Shift+Window removes l1 only
    const shiftWin = handleCommandPoint(state, { x: -10, y: -10 }, doc, 2, {
      selectBoxTo: { x: 110, y: 10 },
      selectBoxCrossing: false,
      shiftKey: true,
    });
    expect(shiftWin.nextState?.entityIds).toEqual(['l2']);

    // DONE chip deletes l2
    const done = handleCommandInput(shiftWin.nextState!, 'DONE', doc, null, 2);
    expect(done.nextState).toBeNull();
    expect(done.erasedEntities?.map((e) => e.id)).toEqual(['l2']);
  });

  it('prefers the selected line on Shift+click when two lines overlap', () => {
    const doc = createBlankDocument('Stack', 'mm');
    const base = makeBaseProps(doc);
    doc.entities = [
      { ...base, id: 'a', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...base, id: 'b', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    ] as CadEntity[];
    let state = startCommand('ERASE', doc, new Set()).nextState!;
    state = { ...state, entityIds: ['a'] };
    const res = handleCommandPoint(state, { x: 50, y: 0 }, doc, 2, { shiftKey: true });
    expect(res.nextState?.entityIds).toEqual([]);
  });

  it('supports ALL, L, and P like MOVE (select first, Enter deletes in one step)', () => {
    const doc = makeDoc();

    // ALL selects all unlocked objects, stays in SELECT, Shift+click removes one, Enter deletes rest
    const sAll = handleCommandInput(startCommand('ERASE', doc, new Set()).nextState!, 'ALL', doc, null, 2);
    expect(sAll.docPatch).toBeUndefined();
    expect(sAll.nextState?.mode).toBe('SELECT');
    expect(sAll.nextState?.entityIds?.sort()).toEqual(['g1a', 'g1b', 'l1', 'l2', 'l3']);
    expect(sAll.logs?.some((l) => l.includes('locked layer'))).toBe(true);
    const afterRemove = handleCommandPoint(sAll.nextState!, { x: 50, y: 0 }, doc, 2, { shiftKey: true });
    const doneAll = handleCommandInput(afterRemove.nextState!, '', doc, null, 2);
    expect(doneAll.erasedEntities?.map((e) => e.id).sort()).toEqual(['g1a', 'g1b', 'l2', 'l3']);

    // L selects last unlocked object (g1b, because lk1 is locked), Enter deletes it
    const sLast = handleCommandInput(startCommand('ERASE', doc, new Set()).nextState!, 'L', doc, null, 2);
    expect(sLast.docPatch).toBeUndefined();
    expect(sLast.nextState?.entityIds).toEqual(['g1b']);
    const doneLast = handleCommandInput(sLast.nextState!, '', doc, null, 2);
    expect(doneLast.erasedEntities?.map((e) => e.id)).toEqual(['g1b']);

    // P selects previous selection (excluding locked), Enter deletes it
    const prev = new Set(['l1', 'l3', 'lk1']);
    const sPrev = handleCommandInput(startCommand('ERASE', doc, new Set()).nextState!, 'P', doc, null, 2, prev);
    expect(sPrev.docPatch).toBeUndefined();
    expect(sPrev.nextState?.entityIds?.sort()).toEqual(['l1', 'l3']);
    const donePrev = handleCommandInput(sPrev.nextState!, '', doc, null, 2, prev);
    expect(donePrev.erasedEntities?.map((e) => e.id).sort()).toEqual(['l1', 'l3']);
  });

  it('refuses locked-layer objects on click, locked-only box, and locked-only ALL with layer name', () => {
    const doc = makeDoc();
    const start = startCommand('ERASE', doc, new Set()).nextState!;

    // Click locked object
    const clickLocked = handleCommandPoint(start, { x: 50, y: 160 }, doc, 2);
    expect(clickLocked.nextState?.entityIds).toEqual([]);
    expect(clickLocked.outcome?.lockedLayers).toEqual(['LOCKED_WALL']);
    expect(clickLocked.logs?.[0]).toContain('LOCKED_WALL');

    // Box over ONLY locked object
    const boxLocked = handleCommandPoint(start, { x: -10, y: 150 }, doc, 2, {
      selectBoxTo: { x: 110, y: 170 },
      selectBoxCrossing: false,
    });
    expect(boxLocked.nextState?.entityIds).toEqual([]);
    expect(boxLocked.outcome?.lockedLayers).toEqual(['LOCKED_WALL']);
    expect(boxLocked.logs?.[0]).toContain('LOCKED_WALL');

    // ALL when every visible object is locked
    const allLockedDoc: CadDocument = { ...doc, entities: doc.entities.filter((e) => e.id === 'lk1') };
    const allLocked = handleCommandInput(startCommand('ERASE', allLockedDoc, new Set()).nextState!, 'ALL', allLockedDoc, null, 2);
    expect(allLocked.outcome?.lockedLayers).toEqual(['LOCKED_WALL']);
    expect(allLocked.logs?.[0]).toContain('LOCKED_WALL');
  });

  it('keeps noun-first ERASE unchanged (deletes pre-selected objects immediately)', () => {
    const doc = makeDoc();
    const res = startCommand('ERASE', doc, new Set(['l1', 'l2']));
    expect(res.nextState).toBeNull();
    expect(res.pushUndo).toBe(true);
    expect(res.erasedEntities?.map((e) => e.id).sort()).toEqual(['l1', 'l2']);
    expect(res.docPatch!(doc).entities.map((e) => e.id)).toEqual(['l3', 'g1a', 'g1b', 'lk1']);
  });

  it('keeps .scr scripts and AutoLISP ERASE commands working as before', () => {
    const scrAll = runCadScript('LINE 0,0 100,0 \nLINE 0,50 100,50 \nERASE ALL\n\n', createBlankDocument('S'));
    expect(scrAll.error).toBeFalsy();
    expect(scrAll.doc.entities).toHaveLength(0);

    const scrLast = runCadScript('LINE 0,0 100,0 \nLINE 0,50 100,50 \nERASE L \nOOPS\n', createBlankDocument('S'));
    expect(scrLast.error).toBeFalsy();
    expect(scrLast.doc.entities).toHaveLength(2);

    const scrPoints = runCadScript('LINE 0,0 100,0 \nLINE 0,50 100,50 \nLINE 0,100 100,100 \nERASE 50,0 50,50 \nOOPS\n', createBlankDocument('S'));
    expect(scrPoints.error).toBeFalsy();
    expect(scrPoints.doc.entities).toHaveLength(3);
    expect(scrPoints.logs.some((l) => /Restored 2 erased object/.test(l))).toBe(true);

    const scrWin = runCadScript('LINE 0,0 100,0 \nLINE 0,50 100,50 \nERASE W -5,-5 105,5 \n', createBlankDocument('S'));
    expect(scrWin.error).toBeFalsy();
    expect(scrWin.doc.entities).toHaveLength(1);

    const lisp = runAutoLisp(
      '(command "LINE" "0,0" "100,0" "")(command "LINE" "0,50" "100,50" "")(setq ss (ssget "W" \'(-5 -5) \'(105 5)))(command "ERASE" ss "")',
      createBlankDocument('L'),
      new Map(),
    );
    expect(lisp.error).toBeFalsy();
    expect(lisp.doc.entities).toHaveLength(1);
  });

  it('translates ERASE selection prompts and messages in all 12 non-English languages', () => {
    const doc = makeDoc();
    const s0 = startCommand('ERASE', doc, new Set()).nextState!;
    const s1 = handleCommandPoint(s0, { x: 50, y: 0 }, doc, 2).nextState!;
    const s2 = handleCommandPoint(s1, { x: 50, y: 40 }, doc, 2).nextState!;
    for (const lang of TRANSLATED) {
      for (const st of [s0, s1, s2]) {
        const shown = commandPrompt(st, lang);
        expect(shown, `${lang}: ${st.prompt}`).not.toBe(st.prompt);
        expect(shown, `${lang}: ${st.prompt}`).toMatch(/^ERASE /);
        expect(shown, `${lang}: ${st.prompt}`).not.toMatch(/\b(Select objects|object selected|objects selected|press Enter to erase|to remove)\b/);
      }
      const allLog = commandHistoryLine('ERASE: Selected all 3 unlocked visible object(s). Press Enter to erase.', lang);
      expect(allLog, `${lang} allLog`).not.toContain('Selected all');
      expect(allLog, `${lang} allLog`).not.toContain('Press Enter to erase');
    }
  });

  it('re-translates an open locked-layer unlock toast button when switching UI language (UT R1 bug 1)', () => {
    const labelForLang = (lang: AppLanguage) => trFmt('Unlock layer "{v0}"', { v0: 'LAYER_7' }, lang);
    const outcome = {
      id: 1,
      cmd: 'ERASE',
      summary: 'ERASE: The object is on the locked layer "LAYER_7" (read-only). Unlock the layer to edit it.',
      tone: 'warn' as const,
      zero: true,
      persistent: true,
      extraAction: {
        label: labelForLang('da'),
        labelForLang,
        tone: 'primary' as const,
        testId: 'outcome-unlock-layers-btn',
        onClick: () => {},
      },
    };
    const renderIn = (lang: AppLanguage) =>
      renderToStaticMarkup(
        createElement(
          UiLanguageProvider,
          { lang, children: createElement(CommandOutcomeBar, { outcome, canUndoTop: false, uiLang: lang, onDismiss: () => {} }) },
        ),
      );
    const daHtml = renderIn('da');
    expect(daHtml).toContain('Lås laget &quot;LAYER_7&quot; op');
    const enHtml = renderIn('en');
    expect(enHtml).toContain('Unlock layer &quot;LAYER_7&quot;');
    expect(enHtml).not.toContain('Lås laget');
  });
});
