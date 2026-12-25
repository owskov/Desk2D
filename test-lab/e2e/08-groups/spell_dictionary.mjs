/**
 * Suite 08 group section (8.G) for `spell_dictionary` (Drawing Spell Checker K6 & dictionary overhaul).
 * Verifies with real mouse interactions in English (EN), Swedish (SV), and Dutch (NL):
 *  - Lazy loading: `en-12dicts-2of4brif.txt` is NOT fetched at startup and IS fetched when SPELL opens
 *  - K6 regression: `Weldding` caught (#1 `Welding`), `according`/`brushed`/`main`/`history`/`powder` NOT flagged
 *  - CAD commands (`GRADIENT`, `SUPERHATCH`, `BLEND`), materials (`PTFE`), measurements (`M8x20`) & part numbers (`PN-4021A`) NOT flagged
 *  - Custom replacement (`accordng` -> `according`) via localized Fix button (`Fix` / `Rätta` / `Corrigeren`) never re-flags
 *  - Formatted MTEXT preserves formatting codes, block attributes checked & fixed, locked layers stay read-only, Undo/Redo works
 *  - Non-English drawings (Swedish / Dutch) show the unsupported-language notice instead of flagging every word
 */
import { selectLanguage } from '../select-language.mjs';

const COMMANDS = ['SPELL'];

async function waitForNoToolPanel(page) {
  await page.waitForFunction(() => !document.querySelector('[data-tool-panel]'), null, { timeout: 3000 });
}

async function waitForSpellReady(page) {
  const panel = page.locator('[data-tool-panel="spell"]');
  await panel.waitFor({ timeout: 4000 });
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="spell-loading"]'),
    null,
    { timeout: 6000 },
  );
  return panel;
}

/** Synthetic public test drawing with TEXT, formatted MTEXT, block ATTRIB, foreign note & locked layer. */
function makeSpellTestDxf() {
  const L = [];
  const p = (c, v) => L.push(String(c), String(v));
  p(0, 'SECTION'); p(2, 'HEADER'); p(9, '$INSUNITS'); p(70, 4); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'TABLES');
  p(0, 'TABLE'); p(2, 'LAYER'); p(70, 2);
  p(0, 'LAYER'); p(2, '0'); p(70, 0); p(62, 7); p(6, 'CONTINUOUS');
  p(0, 'LAYER'); p(2, 'LOCKED_NOTES'); p(70, 4); p(62, 3); p(6, 'CONTINUOUS');
  p(0, 'ENDTAB'); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'BLOCKS');
  p(0, 'BLOCK'); p(8, '0'); p(2, 'NOTEBLK'); p(70, 2); p(10, 0); p(20, 0); p(30, 0); p(3, 'NOTEBLK');
  p(0, 'LINE'); p(8, '0'); p(10, 0); p(20, 0); p(30, 0); p(11, 80); p(21, 0); p(31, 0);
  p(0, 'ATTDEF'); p(8, '0'); p(10, 4); p(20, 4); p(30, 0); p(40, 4); p(1, '-'); p(3, 'Note'); p(2, 'NOTE'); p(70, 0);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'ENTITIES');
  p(0, 'TEXT'); p(8, '0'); p(10, 0); p(20, 0); p(30, 0); p(40, 5); p(1, 'Weldding accordng to main drawing history');
  p(0, 'TEXT'); p(8, '0'); p(10, 0); p(20, 15); p(30, 0); p(40, 5); p(1, 'Brushed powder coated finish GRADIENT SUPERHATCH BLEND PN-4021A M8x20 PTFE');
  p(0, 'TEXT'); p(8, '0'); p(10, 0); p(20, 30); p(30, 0); p(40, 5); p(1, 'Alla skarpa kanter ska gradas enligt ritning');
  p(0, 'MTEXT'); p(8, '0'); p(10, 0); p(20, 50); p(30, 0); p(40, 5); p(41, 140); p(71, 1); p(1, '{\\fArial;ALL \\H2.5x;EGDES\\PACCORDING TO MAIN}');
  p(0, 'INSERT'); p(8, '0'); p(66, 1); p(2, 'NOTEBLK'); p(10, 0); p(20, 75); p(30, 0);
  p(0, 'ATTRIB'); p(8, '0'); p(10, 4); p(20, 79); p(30, 0); p(40, 4); p(1, 'CHECK TOLERNACE'); p(2, 'NOTE'); p(70, 0);
  p(0, 'SEQEND'); p(8, '0');
  p(0, 'TEXT'); p(8, 'LOCKED_NOTES'); p(10, 0); p(20, 95); p(30, 0); p(40, 5); p(1, 'POWEDER ON LOCKED');
  p(0, 'ENDSEC'); p(0, 'EOF');
  return L.join('\n') + '\n';
}

async function runSpellDictionaryGroup(ctx, page, dictRequests) {
  const {
    assert,
    recordStep,
    waitRaf,
    clickRibbonTab,
    clickRibbonTool,
    startBlankViaRibbon,
    getActiveDoc,
    submitCli,
  } = ctx;

  const cli = async (...inputs) => {
    for (const s of inputs) await submitCli(page, s);
  };
  const ents = async (type) => (await getActiveDoc(page)).entities.filter((e) => !type || e.type === type);

  // 1. Verify dictionary was NOT fetched before SPELL is opened
  await recordStep('SPELL', 'App startup (before SPELL)', 'Dictionary is lazy-loaded (0 requests before opening SPELL)', async () => {
    await startBlankViaRibbon(page);
    await waitRaf(page);
    assert(
      dictRequests.length === 0,
      `Spell dictionary must not be fetched during startup, saw: ${dictRequests.join(', ')}`,
    );
    return 'Zero dictionary requests before SPELL is opened';
  });

  // 2. English (EN): K6 notes, formatted MTEXT, attributes, CAD exclusions, locked layer, foreign skip, Fix + Undo
  await recordStep('SPELL', 'EN Ribbon Annotate -> Spell', 'Lazy load, K6 fixes, CAD exclusions, MTEXT, attributes, locked layer, foreign skip & Undo', async () => {
    await page.locator('[data-testid="file-open-input"]').setInputFiles({
      name: 'spell-k6-en.dxf',
      mimeType: 'application/dxf',
      buffer: Buffer.from(makeSpellTestDxf(), 'utf8'),
    });
    await page.waitForFunction(
      () => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) >= 6,
      null,
      { timeout: 6000 },
    );
    await waitRaf(page);

    await clickRibbonTab(page, 'Annotate');
    await clickRibbonTool(page, /^Spell$/i);
    const panel = await waitForSpellReady(page);

    assert(
      dictRequests.some((u) => u.includes('en-12dicts-2of4brif.txt')),
      `Expected lazy fetch of en-12dicts-2of4brif.txt when SPELL opened; requests=${JSON.stringify(dictRequests)}`,
    );

    const cardWords = async () =>
      panel.locator('[data-testid="spell-issue-card"] strong').allTextContents();

    const initialWords = await cardWords();
    for (const mustNotFlag of ['according', 'brushed', 'main', 'history', 'powder', 'GRADIENT', 'SUPERHATCH', 'BLEND', 'PN', 'PTFE', 'skarpa', 'kanter', 'gradas', 'ritning']) {
      assert(
        !initialWords.some((w) => w.toLowerCase() === mustNotFlag.toLowerCase()),
        `SPELL falsely flagged "${mustNotFlag}" (flagged: ${initialWords.join(', ')})`,
      );
    }
    assert(initialWords.includes('Weldding'), `SPELL missed "Weldding" (flagged: ${initialWords.join(', ')})`);
    assert(initialWords.includes('accordng'), `SPELL missed "accordng" (flagged: ${initialWords.join(', ')})`);
    assert(initialWords.includes('EGDES'), `SPELL missed "EGDES" in formatted MTEXT (flagged: ${initialWords.join(', ')})`);
    assert(initialWords.includes('TOLERNACE'), `SPELL missed "TOLERNACE" in block attribute (flagged: ${initialWords.join(', ')})`);

    // Foreign note notice is visible
    const langNotice = panel.locator('[data-testid="spell-unsupported-lang"]');
    await langNotice.waitFor({ timeout: 3000 });
    assert(/1 text in another language/i.test(await langNotice.textContent()), 'Missing skipped-foreign-text notice');

    // Fix Weldding via #1 suggestion "→ Welding", verify Undo & Redo
    const weldCard = panel.locator('[data-testid="spell-issue-card"]', { hasText: 'Weldding' });
    const firstSugg = weldCard.locator('button.mini-btn.accent').first();
    assert(/Welding$/.test((await firstSugg.textContent()) ?? ''), `Top suggestion for Weldding was not Welding: ${await firstSugg.textContent()}`);
    await firstSugg.click();
    await waitRaf(page);
    assert((await ents('text')).some((t) => t.text.includes('Welding accordng')), 'Weldding was not replaced with Welding');

    await page.keyboard.press('Control+z');
    await waitRaf(page);
    assert((await ents('text')).some((t) => t.text.includes('Weldding accordng')), 'Undo did not restore Weldding');
    await page.keyboard.press('Control+y');
    await waitRaf(page);
    assert((await ents('text')).some((t) => t.text.includes('Welding accordng')), 'Redo did not re-apply Welding');

    // Fix accordng manually by typing "according" and clicking Fix -> must NOT re-flag "according"!
    const accCard = panel.locator('[data-testid="spell-issue-card"]', { hasText: 'accordng' });
    const fixBtn = accCard.locator('[data-testid="spell-fix-btn"]');
    assert(((await fixBtn.textContent()) ?? '').trim() === 'Fix', `Expected EN button "Fix", got "${await fixBtn.textContent()}"`);
    await accCard.locator('input[name="fix"]').fill('according');
    await fixBtn.click();
    await waitRaf(page);
    assert((await ents('text')).some((t) => t.text === 'Welding according to main drawing history'), 'Manual Fix did not replace accordng -> according');
    const afterAccWords = await cardWords();
    assert(
      !afterAccWords.some((w) => w.toLowerCase() === 'according'),
      `User-fixed "according" was re-flagged! Cards: ${afterAccWords.join(', ')}`,
    );

    // Fix multiline MTEXT EGDES -> EDGES while preserving both lines intact
    const egCard = panel.locator('[data-testid="spell-issue-card"]', { hasText: 'EGDES' });
    await egCard.locator('button.mini-btn.accent', { hasText: /EDGES$/ }).first().click();
    await waitRaf(page);
    const mtexts = await ents('mtext');
    assert(
      mtexts.some((m) => m.text.includes('ALL EDGES') && m.text.includes('ACCORDING TO MAIN')),
      `Multiline MTEXT was not updated cleanly: ${mtexts.map((m) => JSON.stringify(m.text)).join(' | ')}`,
    );

    // Fix block attribute TOLERNACE -> TOLERANCE
    const tolCard = panel.locator('[data-testid="spell-issue-card"]', { hasText: 'TOLERNACE' });
    await tolCard.locator('button.mini-btn.accent', { hasText: /TOLERANCE$/ }).first().click();
    await waitRaf(page);
    const inserts = await ents('insert');
    assert(
      inserts.some((ins) => Object.values(ins.attributes ?? {}).includes('CHECK TOLERANCE')),
      `Block attribute TOLERNACE was not fixed: ${JSON.stringify(inserts.map((i) => i.attributes))}`,
    );

    // Locked-layer card shows read-only notice and never edits locked text
    const lockCard = panel.locator('[data-testid="spell-issue-card"]', { hasText: 'POWEDER' });
    await lockCard.locator('[data-testid="spell-locked-note"]').waitFor({ timeout: 3000 });
    assert((await lockCard.locator('[data-testid="spell-fix-btn"]').count()) === 0, 'Locked-layer card should not offer an editable Fix button');
    assert((await ents('text')).some((t) => t.text === 'POWEDER ON LOCKED'), 'Locked layer text must stay unmodified');

    await panel.locator('.tool-dock-close').click();
    await waitForNoToolPanel(page);
    return 'EN SPELL verified: lazy dictionary, K6 fixes, CAD exclusions, MTEXT, attributes, locked layer, foreign skip & Undo';
  });

  // 3. Swedish (SV): Fix button is "Rätta" (never "Lås"), custom fix works, Swedish drawing skipped cleanly
  await recordStep('SPELL', 'SV Ribbon Anteckna -> Stavning', 'Fix button says Rätta (not Lås); Swedish drawing shows language notice', async () => {
    await startBlankViaRibbon(page);
    await cli('TEXT', '0,0', 'Weldding accordng to main brushed powder history', 'ZOOM', 'E');
    await page.keyboard.press('Escape');
    await waitRaf(page);

    await selectLanguage(page, 'sv');
    await waitRaf(page);

    await clickRibbonTab(page, 'Anteckna');
    await clickRibbonTool(page, /^Stavning$/i);
    const panel = await waitForSpellReady(page);

    const accCard = panel.locator('[data-testid="spell-issue-card"]', { hasText: 'accordng' });
    await accCard.waitFor({ timeout: 3000 });
    const fixBtn = accCard.locator('[data-testid="spell-fix-btn"]');
    const label = ((await fixBtn.textContent()) ?? '').trim();
    assert(label === 'Rätta', `Expected SV Fix button "Rätta", got "${label}"`);
    assert(label !== 'Lås', 'SV Fix button must never say "Lås"');

    await accCard.locator('input[name="fix"]').fill('according');
    await fixBtn.click();
    await waitRaf(page);
    const weldCard = panel.locator('[data-testid="spell-issue-card"]', { hasText: 'Weldding' });
    await weldCard.locator('button.mini-btn.accent', { hasText: /Welding$/ }).first().click();
    await waitRaf(page);
    await panel.locator('[data-testid="spell-clean"]').waitFor({ timeout: 3000 });
    await panel.locator('.tool-dock-close').click();
    await waitForNoToolPanel(page);

    // Purely Swedish drawing: skipped cleanly with notice, 0 typo cards
    await startBlankViaRibbon(page);
    await cli('TEXT', '0,0', 'Alla skarpa kanter ska gradas enligt ritning före ytbehandling', 'ZOOM', 'E');
    await page.keyboard.press('Escape');
    await waitRaf(page);
    await clickRibbonTab(page, 'Anteckna');
    await clickRibbonTool(page, /^Stavning$/i);
    const svPanel = await waitForSpellReady(page);
    await svPanel.locator('[data-testid="spell-unsupported-lang"]').waitFor({ timeout: 3000 });
    assert((await svPanel.locator('[data-testid="spell-issue-card"]').count()) === 0, 'Swedish drawing should produce 0 typo cards');
    await svPanel.locator('.tool-dock-close').click();
    await waitForNoToolPanel(page);
    return 'SV SPELL verified: Rätta button, custom fix non-reflagging, Swedish text skipped with notice';
  });

  // 4. Dutch (NL): Fix button is "Corrigeren" (never "Vastzetten"), panel stays docked, Dutch drawing skipped cleanly
  await recordStep('SPELL', 'NL Ribbon Annoteren -> Spelling', 'Fix button says Corrigeren (not Vastzetten); Dutch drawing shows language notice', async () => {
    await startBlankViaRibbon(page);
    await cli('TEXT', '0,0', 'Weldding accordng to main brushed powder history', 'ZOOM', 'E');
    await page.keyboard.press('Escape');
    await waitRaf(page);

    await selectLanguage(page, 'nl');
    await waitRaf(page);

    await clickRibbonTab(page, 'Annoteren');
    await clickRibbonTool(page, /^Spelling$/i);
    const panel = await waitForSpellReady(page);

    const accCard = panel.locator('[data-testid="spell-issue-card"]', { hasText: 'accordng' });
    await accCard.waitFor({ timeout: 3000 });
    const fixBtn = accCard.locator('[data-testid="spell-fix-btn"]');
    const label = ((await fixBtn.textContent()) ?? '').trim();
    assert(label === 'Corrigeren', `Expected NL Fix button "Corrigeren", got "${label}"`);
    assert(label !== 'Vastzetten', 'NL Fix button must never say "Vastzetten"');

    await accCard.locator('input[name="fix"]').fill('according');
    await fixBtn.click();
    await waitRaf(page);
    assert(await panel.isVisible(), 'Clicking Corrigeren must keep the SPELL panel open (must not collapse/pin)');
    const weldCard = panel.locator('[data-testid="spell-issue-card"]', { hasText: 'Weldding' });
    await weldCard.locator('button.mini-btn.accent', { hasText: /Welding$/ }).first().click();
    await waitRaf(page);
    await panel.locator('[data-testid="spell-clean"]').waitFor({ timeout: 3000 });
    await panel.locator('.tool-dock-close').click();
    await waitForNoToolPanel(page);

    // Purely Dutch drawing: skipped cleanly with notice, 0 typo cards
    await startBlankViaRibbon(page);
    await cli('TEXT', '0,0', 'Alle scherpe randen ontbramen volgens tekening voor de poedercoating', 'ZOOM', 'E');
    await page.keyboard.press('Escape');
    await waitRaf(page);
    await clickRibbonTab(page, 'Annoteren');
    await clickRibbonTool(page, /^Spelling$/i);
    const nlPanel = await waitForSpellReady(page);
    await nlPanel.locator('[data-testid="spell-unsupported-lang"]').waitFor({ timeout: 3000 });
    assert((await nlPanel.locator('[data-testid="spell-issue-card"]').count()) === 0, 'Dutch drawing should produce 0 typo cards');
    await nlPanel.locator('.tool-dock-close').click();
    await waitForNoToolPanel(page);

    await selectLanguage(page, 'en');
    return 'NL SPELL verified: Corrigeren button, custom fix non-reflagging, Dutch text skipped with notice';
  });
}

export default {
  id: 'spell_dictionary',
  title: 'SPELL dictionary, K6 fixes, non-English detection & EN/SV/NL Fix button',
  commands: COMMANDS,
  async run(ctx) {
    const dictRequests = [];
    const { page, context, guards } = await ctx.openWorkflowPage();
    page.on('request', (req) => {
      if (req.url().includes('dictionaries/')) dictRequests.push(req.url());
    });
    try {
      await runSpellDictionaryGroup(ctx, page, dictRequests);
      ctx.assert(
        guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify(guards.telemetry).slice(0, 400)}`,
      );
    } finally {
      await context.close();
    }
  },
};
