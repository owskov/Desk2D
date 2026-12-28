import { beforeAll, describe, expect, it } from 'vitest';
import {
  APP_LANGUAGES,
  type AppLanguage,
  createBlankDocument,
  loadAppLanguage,
  RIBBON_COMMAND_LOCATIONS,
  trUi,
  withTypedCommaMode,
} from '@core/index';
import { commandPrompt } from '@core/commandDisplay';
import { collectButtons } from '../components/ribbonInventory';
import { computeCommandPreview, handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';
import { runCadScript } from '../libs/scripting/scriptRunner';
import { runAutoLisp } from '../libs/scripting/lisp';

const LANGS = APP_LANGUAGES.map((l) => l.code) as AppLanguage[];

describe('Ribbon placement for DONUT, RAY, XLINE, BREAK & unambiguous BREAK/DIVIDE names', () => {
  beforeAll(async () => {
    for (const lang of LANGS) await loadAppLanguage(lang);
  });

  it('places DONUT, RAY and XLINE exclusively under Home -> Draw · More curves (not Insert)', () => {
    for (const preview of [false, true]) {
      const buttons = collectButtons('en', preview).filter((b) => b.at === 'ribbon');
      for (const cmd of ['DONUT', 'RAY', 'XLINE'] as const) {
        const hits = buttons.filter((b) => b.cmd === cmd);
        expect(hits, `${cmd} (preview=${preview}) must have exactly one Ribbon home`).toHaveLength(1);
        expect(hits[0].tab).toBe('home');
        expect(hits[0].slideId).toBe('ribbon-draw-more');
        expect(RIBBON_COMMAND_LOCATIONS[cmd]).toEqual([{ location: 'home' }]);
      }
    }
  });

  it('places BREAK on Home -> Modify near TRIM with exactly one Ribbon home', () => {
    for (const preview of [false, true]) {
      const buttons = collectButtons('en', preview).filter((b) => b.at === 'ribbon');
      const hits = buttons.filter((b) => b.cmd === 'BREAK');
      expect(hits, `BREAK (preview=${preview}) must have exactly one Ribbon home`).toHaveLength(1);
      expect(hits[0].tab).toBe('home');
      expect(hits[0].group).toBe('Modify');
      expect(RIBBON_COMMAND_LOCATIONS.BREAK).toEqual([{ location: 'home' }]);
    }
  });

  it('uses distinct, non-confusable BREAK and DIVIDE names across all 13 languages', () => {
    const forbiddenDivideLabels: Partial<Record<AppLanguage, string[]>> = {
      da: ['Opdel'],
      de: ['Teilen'],
      no: ['Del opp'],
      pl: ['Podziel'],
    };
    for (const lang of LANGS) {
      const ribbon = collectButtons(lang, false).filter((b) => b.at === 'ribbon' && b.tab === 'home');
      const br = ribbon.find((b) => b.cmd === 'BREAK');
      const div = ribbon.find((b) => b.cmd === 'DIVIDE');
      expect(br, `${lang}: BREAK missing on Home`).toBeTruthy();
      expect(div, `${lang}: DIVIDE missing on Home`).toBeTruthy();
      expect(br!.label.trim().length, `${lang}: empty BREAK label`).toBeGreaterThan(0);
      expect(div!.label.trim().length, `${lang}: empty DIVIDE label`).toBeGreaterThan(0);
      expect(br!.label.toLowerCase(), `${lang}: BREAK and DIVIDE must not share a label`).not.toBe(div!.label.toLowerCase());
      expect(trUi('Break', lang, 'cmdLabel'), `${lang}: F1 Help cmdLabel::Break must match Ribbon`).toBe(br!.label);
      expect(trUi('Divide', lang, 'cmdLabel'), `${lang}: F1 Help cmdLabel::Divide must match Ribbon`).toBe(div!.label);
      for (const bad of forbiddenDivideLabels[lang] ?? []) {
        expect(div!.label, `${lang}: DIVIDE must not use confusable label "${bad}"`).not.toBe(bad);
      }
    }
    // Danish BREAK description must say Bryd, not Opdel
    expect(trUi('cmdDesc::Break line, circle, or arc between two picked points', 'da')).toMatch(/^Bryd\b/i);

    // New DONUT diameter prompts translate cleanly in all 12 non-English languages
    for (const lang of LANGS) {
      if (lang === 'en') continue;
      const pIn = commandPrompt({ name: 'DONUT', prompt: 'DONUT Specify inside diameter <10>:' }, lang);
      const pOut = commandPrompt({ name: 'DONUT', prompt: 'DONUT Specify outside diameter <20>:' }, lang);
      expect(pIn, `${lang}: inside diameter prompt not translated`).not.toContain('Specify inside diameter');
      expect(pIn, `${lang}: inside diameter prompt missing <10>`).toContain('<10>');
      expect(pOut, `${lang}: outside diameter prompt not translated`).not.toContain('Specify outside diameter');
      expect(pOut, `${lang}: outside diameter prompt missing <20>`).toContain('<20>');
    }
  });
});

describe('DONUT diameter-first interactive flow, live preview, defaults and script compatibility', () => {
  it('asks for inside and outside diameters before placement, remembers them, previews at cursor, and ends on Enter', () => {
    let doc = createBlankDocument('DonutFlow', 'mm');
    const s0 = startCommand('DONUT', doc, new Set());
    expect(s0.nextState?.mode).toBe('IN');
    expect(s0.nextState?.prompt).toContain('<10>');

    // No ring ghost before diameters are confirmed
    expect(computeCommandPreview(s0.nextState!, { x: 50, y: 50 }, doc).entities).toHaveLength(0);

    // Clicking the canvas interactively before confirming diameters does not stamp a wrong-size ring
    const strayClick = handleCommandPoint(s0.nextState!, { x: 50, y: 50 }, doc, 1);
    expect(strayClick.docPatch).toBeUndefined();
    expect(strayClick.nextState?.mode).toBe('IN');

    // Enter inside diameter 12
    const s1 = handleCommandInput(s0.nextState!, '12', doc, null, 1);
    expect(s1.nextState?.mode).toBe('OUT');
    expect(s1.nextState?.prompt).toContain('<20>');
    expect(computeCommandPreview(s1.nextState!, { x: 50, y: 50 }, doc).entities).toHaveLength(0);

    // Enter outside diameter 24 -> persists defaults and enters placement mode
    const s2 = handleCommandInput(s1.nextState!, '24', doc, null, 1);
    expect(s2.nextState?.mode).toBeUndefined();
    expect(s2.docPatch).toBeTruthy();
    doc = s2.docPatch!(doc);
    expect(doc.settings.donutInner).toBe(12);
    expect(doc.settings.donutOuter).toBe(24);

    // Live ghost preview follows cursor with the chosen diameters
    const prev = computeCommandPreview(s2.nextState!, { x: 100, y: 80 }, doc);
    expect(prev.entities).toHaveLength(1);
    expect(prev.entities[0]).toMatchObject({
      type: 'donut',
      center: { x: 100, y: 80 },
      innerRadius: 6,
      outerRadius: 12,
    });

    // Stamp two rings continuously, then finish with Enter
    const p1 = handleCommandPoint(s2.nextState!, { x: 100, y: 80 }, doc, 1);
    doc = p1.docPatch!(doc);
    expect(p1.nextState?.name).toBe('DONUT');
    const p2 = handleCommandPoint(p1.nextState!, { x: 150, y: 80 }, doc, 1);
    doc = p2.docPatch!(doc);
    const done = handleCommandInput(p2.nextState!, '', doc, null, 1);
    expect(done.nextState).toBeNull();
    expect(doc.entities.filter((e) => e.type === 'donut')).toHaveLength(2);

    // Next DONUT run remembers 12 and 24; two Enters accept both defaults
    const r0 = startCommand('DONUT', doc, new Set());
    expect(r0.nextState?.prompt).toContain('<12>');
    const r1 = handleCommandInput(r0.nextState!, '', doc, null, 1);
    expect(r1.nextState?.mode).toBe('OUT');
    expect(r1.nextState?.prompt).toContain('<24>');
    const r2 = handleCommandInput(r1.nextState!, '', doc, null, 1);
    expect(r2.nextState?.mode).toBeUndefined();
    const prev2 = computeCommandPreview(r2.nextState!, { x: 0, y: 0 }, doc);
    expect(prev2.entities[0]).toMatchObject({ type: 'donut', innerRadius: 6, outerRadius: 12 });
  });

  it('rejects negative/zero outer diameter or outer < inner and allows inner=0 solid dots', () => {
    let doc = createBlankDocument('DonutEdge', 'mm');
    const s0 = startCommand('DONUT', doc, new Set()).nextState!;
    const s1 = handleCommandInput(s0, '0', doc, null, 1).nextState!;
    expect(s1.mode).toBe('OUT');
    const badZero = handleCommandInput(s1, '0', doc, null, 1);
    expect(badZero.nextState?.mode).toBe('OUT');
    const s2 = handleCommandInput(s1, '10', doc, null, 1);
    doc = s2.docPatch!(doc);
    const placed = handleCommandPoint(s2.nextState!, { x: 10, y: 20 }, doc, 1);
    doc = placed.docPatch!(doc);
    expect(doc.entities[0]).toMatchObject({ type: 'donut', innerRadius: 0, outerRadius: 5 });

    // Outside smaller than inside is rejected
    const b0 = startCommand('DONUT', doc, new Set()).nextState!;
    const b1 = handleCommandInput(b0, '20', doc, null, 1).nextState!;
    const badSmall = handleCommandInput(b1, '10', doc, null, 1);
    expect(badSmall.nextState?.mode).toBe('OUT');
  });

  it('rejects comma-pair "12,5" in typed separator mode during DONUT diameter entry', () => {
    const doc = createBlankDocument('DonutComma', 'mm');
    const s0 = startCommand('DONUT', doc, new Set()).nextState!;
    const { result } = withTypedCommaMode('separator', () => handleCommandInput(s0, '12,5', doc, null, 1));
    expect(result.docPatch).toBeUndefined();
    expect(result.nextState?.mode).toBe('IN');
  });

  it('preserves backward compatibility for .scr and AutoLISP scripts (point-first, D-first, and diameter-first)', () => {
    // 1. Old .scr point-first order
    const scrOld = runCadScript('DONUT\n50,50\n100,50\n\n', createBlankDocument('ScrOld', 'mm'));
    const oldDonuts = scrOld.doc.entities.filter((e) => e.type === 'donut');
    expect(oldDonuts).toHaveLength(2);
    expect(oldDonuts[0]).toMatchObject({ center: { x: 50, y: 50 }, innerRadius: 5, outerRadius: 10 });
    expect(oldDonuts[1]).toMatchObject({ center: { x: 100, y: 50 }, innerRadius: 5, outerRadius: 10 });

    // 2. Old .scr with D keyword first
    const scrD = runCadScript('DONUT\nD\n12\n24\n30,40\n\n', createBlankDocument('ScrD', 'mm'));
    const dDonuts = scrD.doc.entities.filter((e) => e.type === 'donut');
    expect(dDonuts).toHaveLength(1);
    expect(dDonuts[0]).toMatchObject({ center: { x: 30, y: 40 }, innerRadius: 6, outerRadius: 12 });

    // 3. New .scr diameter-first order
    const scrNew = runCadScript('DONUT\n12\n24\n50,50\n100,50\n\n', createBlankDocument('ScrNew', 'mm'));
    const newDonuts = scrNew.doc.entities.filter((e) => e.type === 'donut');
    expect(newDonuts).toHaveLength(2);
    expect(newDonuts[0]).toMatchObject({ center: { x: 50, y: 50 }, innerRadius: 6, outerRadius: 12 });

    // 4. Old AutoLISP point-first
    const lispOld = runAutoLisp('(command "DONUT" \'(50 50) "")', createBlankDocument('LispOld', 'mm'));
    const loDonuts = lispOld.doc.entities.filter((e) => e.type === 'donut');
    expect(loDonuts).toHaveLength(1);
    expect(loDonuts[0]).toMatchObject({ center: { x: 50, y: 50 }, innerRadius: 5, outerRadius: 10 });

    // 5. New AutoLISP diameter-first
    const lispNew = runAutoLisp('(command "DONUT" 12 24 \'(50 50) "")', createBlankDocument('LispNew', 'mm'));
    const lnDonuts = lispNew.doc.entities.filter((e) => e.type === 'donut');
    expect(lnDonuts).toHaveLength(1);
    expect(lnDonuts[0]).toMatchObject({ center: { x: 50, y: 50 }, innerRadius: 6, outerRadius: 12 });
  });
});
