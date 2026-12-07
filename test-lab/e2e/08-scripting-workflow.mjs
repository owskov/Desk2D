/**
 * Suite 08 · Scripts & Macros (automation_scripting) L3 workflow.
 *
 * Mouse-first: Ribbon Tools buttons → docked Script Console (never covers the canvas) →
 * .scr holes → LISP command on a PRESELECTION (noun-first) → real JavaScript macro (modern
 * syntax, results revealed on screen) → sandbox isolation under the production CSP →
 * line-numbered errors → 20 runs in a row → ALIASEDIT validation, override guard and alias→LISP.
 *
 * All fixtures are synthetic and defined inline.
 */
import fs from 'node:fs';
import path from 'node:path';
import { assert } from '../harness/runner.mjs';

export const SCRIPTING_FIXTURES = {
  holesScr: '; 6 holes Ø12, 50 mm apart\nCIRCLE 35,60 6\nCIRCLE 85,60 6\nCIRCLE 135,60 6\nCIRCLE 185,60 6\nCIRCLE 235,60 6\nCIRCLE 285,60 6\n',
  numberLsp:
    '(defun c:NUMMERER (/ ss i pt)\n  (setq ss (ssget "I" \'((0 . "CIRCLE"))))\n  (setq i 0)\n  (repeat (sslength ss)\n    (setq pt (cdr (assoc 10 (entget (ssname ss i)))))\n    (entmake (list \'(0 . "TEXT") (cons 10 (list (- (car pt) 3) (+ (cadr pt) 12))) \'(40 . 8) (cons 1 (itoa (1+ i)))))\n    (setq i (1+ i)))\n  (princ (strcat "NUMMERER: " (itoa i) " huller nummereret."))\n  (princ))\n',
  coverJs:
    '// cover 200 x 120 with 3 x 5 vent holes\nconst x0 = 360, y0 = 0;\ncad.addRect(x0, y0, 200, 120);\nlet n = 0;\nfor (let r = 0; r < 3; r++) {\n  for (let c = 0; c < 5; c++) {\n    cad.addCircle(x0 + 40 + c * 30, y0 + 30 + r * 30, 4);\n    n++;\n  }\n}\ncad.addText(x0, y0 - 30, `COVER D-12 (${n} holes)`, 10);\ncad.log(`Cover drawn with ${n} holes.`, JSON.stringify({ n }));\n',
  isolationJs:
    'const probe = ["fetch","XMLHttpRequest","WebSocket","EventSource","indexedDB","caches","navigator","importScripts","Worker","BroadcastChannel","localStorage","document","window","location","postMessage"];\ncad.log("TYPES " + probe.map((n) => n + "=" + typeof globalThis[n]).join(","));\nlet imp = "IMPORT-BLOCKED";\ntry { await import("https://example.com/evil.js"); imp = "IMPORT-OK"; } catch (e) { imp = "IMPORT-BLOCKED"; }\nlet fn = "EVAL-BLOCKED";\ntry { (function(){}).constructor("return 1")(); fn = "EVAL-OK"; } catch (e) { fn = "EVAL-BLOCKED"; }\ncad.log(imp, fn);\n',
};

async function raf(page) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function entityCounts(page) {
  return page.evaluate(() => {
    const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
    const by = {};
    for (const e of d.entities) by[e.type] = (by[e.type] ?? 0) + 1;
    return { total: d.entities.length, by, layers: d.layers.map((l) => l.name), currentLayer: d.currentLayer };
  });
}

async function setEditor(page, code) {
  const ta = page.locator('[data-testid="script-editor"]');
  await ta.fill(code);
}

async function clickRun(page, counter) {
  await page.locator('[data-testid="script-run"]').click();
  counter.n++;
}

async function outputText(page) {
  return (await page.locator('[data-testid="script-output"]').textContent()) ?? '';
}

/** Page coordinates of a world point on the main canvas. */
async function worldToPage(page, wx, wy) {
  const vp = await page.locator('[data-testid="cad-viewport"]').boundingBox();
  const p = await page.evaluate(([x, y]) => window.__DESK2D_TEST__.worldToScreen(x, y, 0), [wx, wy]);
  return { x: vp.x + p.x, y: vp.y + p.y, vp };
}

async function assertWorldPointVisible(page, wx, wy, label) {
  const { x, y, vp } = await worldToPage(page, wx, wy);
  const panel = await page.locator('[data-testid="script-console"]').boundingBox();
  assert(x >= vp.x && x <= vp.x + vp.width && y >= vp.y && y <= vp.y + vp.height, `${label} (${wx},${wy}) is outside the visible canvas`);
  if (panel) assert(!(x >= panel.x && x <= panel.x + panel.width && y >= panel.y && y <= panel.y + panel.height), `${label} is covered by the Script Console`);
}

/**
 * Run the workflow on an already opened Desk2D page with preview features enabled.
 * Returns click counts per task for the owner report.
 */
export async function runScriptingWorkflow(page, { clickRibbonTab, clickRibbonTool, startBlank, shotDir = null } = {}) {
  const shot = async (name) => {
    if (shotDir) await page.screenshot({ path: path.join(shotDir, `${name}.png`) });
  };
  if (shotDir) fs.mkdirSync(shotDir, { recursive: true });
  const clicks = {};

  await startBlank(page);

  // 1) .scr via Ribbon: Tools → Run Script → Load (file chooser) → Run
  const scr = { n: 0 };
  await clickRibbonTab(page, 'Tools'); scr.n++;
  await clickRibbonTool(page, /^Run Script$/); scr.n++;
  await page.waitForSelector('[data-testid="script-console"]', { timeout: 4000 });
  assert((await page.locator('.modal-card').count()) === 0, 'Script Console must not open a blocking modal');
  assert((await page.locator('[data-testid="script-lang-scr"]').getAttribute('aria-selected')) === 'true', 'Run Script must open the .scr tab');
  await page.locator('[data-testid="script-file-input"]').setInputFiles({ name: 'huller.scr', mimeType: 'text/plain', buffer: Buffer.from(SCRIPTING_FIXTURES.holesScr) });
  scr.n += 2; // Load… + pick file in the dialog
  await page.waitForFunction(() => document.querySelector('[data-testid="script-editor"]')?.value.includes('CIRCLE 285,60 6'), null, { timeout: 3000 });
  await clickRun(page, scr);
  await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 6, null, { timeout: 5000 });
  await raf(page);
  await assertWorldPointVisible(page, 285, 60, 'Last scripted hole');
  assert(/Script finished: 6 command\(s\), 6 new objects/.test(await outputText(page)), `Unexpected .scr output: ${await outputText(page)}`);
  clicks.scr = scr.n;
  await shot('01-scr-holes');

  // Ctrl+Z on the canvas undoes the whole script in one step
  await page.locator('[data-testid="cad-viewport"]').click({ position: { x: 20, y: 20 } });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 0, null, { timeout: 3000 });
  await page.keyboard.press('Control+y');
  await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 6, null, { timeout: 3000 });

  // Mistyped command → line number + suggestion, cursor on the line
  await setEditor(page, 'CIRCLE 10,10 5\nCIRCEL 20,20 5\n');
  await clickRun(page, { n: 0 });
  const scrErr = await outputText(page);
  assert(/Line 2: Unknown command "CIRCEL"\. Did you mean CIRCLE/.test(scrErr), `Missing .scr line/suggestion: ${scrErr}`);
  await page.locator('[data-testid="cad-viewport"]').click({ position: { x: 20, y: 20 } });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 6, null, { timeout: 3000 });

  // 2) LISP: load NUMMERER, select 2 holes on the canvas, run the new command (noun-first)
  const lsp = { n: 0 };
  await page.locator('[data-testid="script-lang-lisp"]').click(); lsp.n++;
  await page.locator('[data-testid="script-file-input"]').setInputFiles({ name: 'nummerer.lsp', mimeType: 'text/plain', buffer: Buffer.from(SCRIPTING_FIXTURES.numberLsp) });
  lsp.n += 2;
  await clickRun(page, lsp);
  await page.waitForSelector('[data-testid="script-run-cmd-NUMMERER"]', { timeout: 3000 });
  assert(/New command ready: NUMMERER/.test(await outputText(page)), 'LISP load must explain the new command');
  for (const [i, cx] of [[0, 35], [1, 135]]) {
    const p = await worldToPage(page, cx + 6, 60);
    await page.mouse.click(p.x, p.y, i === 0 ? {} : { modifiers: ['Shift'] });
    lsp.n++;
    await raf(page);
  }
  const selCount = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds?.length ?? -1);
  assert(selCount === 2, `Expected 2 selected holes, got ${selCount}`);
  assert(/2 selected objects/.test((await page.locator('[data-testid="script-selection-info"]').textContent()) ?? ''), 'Console must show the selection');
  await page.locator('[data-testid="script-run-cmd-NUMMERER"]').click(); lsp.n++;
  await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.filter((e) => e.type === 'text').length === 2, null, { timeout: 4000 });
  clicks.lispOnSelection = lsp.n;
  await shot('02-lisp-selection');

  // 3) JavaScript: real JS (const a, b; template strings; JSON) → result revealed
  const js = { n: 0 };
  await page.keyboard.press('Escape');
  await page.locator('[data-testid="script-lang-js"]').click(); js.n++;
  await page.locator('[data-testid="script-file-input"]').setInputFiles({ name: 'cover.js', mimeType: 'text/javascript', buffer: Buffer.from(SCRIPTING_FIXTURES.coverJs) });
  js.n += 2;
  const before = (await entityCounts(page)).total;
  await clickRun(page, js);
  await page.waitForFunction((b) => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === b + 17, before, { timeout: 12000 });
  const jsOut = await outputText(page);
  assert(/Cover drawn with 15 holes\. \{"n":15\}/.test(jsOut), `Template string / JSON did not work: ${jsOut}`);
  await page.waitForTimeout(250);
  await raf(page);
  await assertWorldPointVisible(page, 560, 120, 'Cover corner');
  await assertWorldPointVisible(page, 35, 60, 'First hole');
  clicks.js = js.n;
  await shot('03-js-cover');

  // 4) Isolation under the production CSP
  await setEditor(page, SCRIPTING_FIXTURES.isolationJs);
  await clickRun(page, { n: 0 });
  await page.waitForFunction(() => /IMPORT-/.test(document.querySelector('[data-testid="script-output"]')?.textContent ?? ''), null, { timeout: 12000 });
  const iso = await outputText(page);
  const types = /TYPES ([^\n]*?)(?:IMPORT|$)/.exec(iso)?.[1] ?? '';
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'indexedDB', 'caches', 'navigator', 'importScripts', 'Worker', 'BroadcastChannel', 'localStorage', 'document', 'window', 'location', 'postMessage']) {
    assert(types.includes(`${name}=undefined`), `Sandbox leaks ${name}: ${iso}`);
  }
  assert(/IMPORT-BLOCKED/.test(iso) && /EVAL-BLOCKED/.test(iso), `Sandbox allowed import/eval: ${iso}`);

  // 5) Syntax and runtime errors with line numbers + cursor on the line
  await setEditor(page, 'cad.addLine(0, 0, 10, 0);\nconst a = ;\n');
  await clickRun(page, { n: 0 });
  await page.waitForFunction(() => /Line 2/.test(document.querySelector('[data-testid="script-output"]')?.textContent ?? ''), null, { timeout: 8000 });
  await setEditor(page, 'cad.addLine(0, 0, 10, 0);\n\ncad.addCircle(0, 0, "abc");\n');
  await clickRun(page, { n: 0 });
  await page.waitForFunction(() => /Line 3: TypeError: radius must be a finite number/.test(document.querySelector('[data-testid="script-output"]')?.textContent ?? ''), null, { timeout: 8000 });
  const caretLine = await page.evaluate(() => {
    const ta = document.querySelector('[data-testid="script-editor"]');
    return ta.value.slice(0, ta.selectionStart).split('\n').length;
  });
  assert(caretLine === 3, `Cursor should jump to error line 3, got ${caretLine}`);

  // 6) 20 macro runs in a row (fresh worker each time, no crash / leak)
  await setEditor(page, 'cad.log(cad.getInfo().entityCount);\n');
  for (let i = 0; i < 20; i++) {
    await clickRun(page, { n: 0 });
    await page.waitForFunction(() => /JavaScript finished/.test(document.querySelector('[data-testid="script-output"]')?.textContent ?? ''), null, { timeout: 8000 });
  }

  // 7) JSRUN typed in the command line opens the JS tab (no Studio)
  await page.locator('[data-testid="script-lang-lisp"]').click();
  await page.locator('[data-testid="cli-input"], .cli-input').first().fill('JSRUN');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-testid="script-lang-js"]')?.getAttribute('aria-selected') === 'true', null, { timeout: 3000 });
  assert((await page.locator('.modal-card').count()) === 0, 'JSRUN must not open Desk2D Studio');

  // 8) ALIASEDIT: validation, override guard, alias → LISP command
  const al = { n: 0 };
  await clickRibbonTab(page, 'Tools'); al.n++;
  await clickRibbonTool(page, /^Aliases$/); al.n++;
  await page.waitForSelector('[data-testid="alias-input"]', { timeout: 3000 });
  await page.locator('[data-testid="alias-input"]').fill('HUL'); al.n++;
  await page.locator('[data-testid="alias-target"]').fill('CIRCEL'); al.n++;
  await page.locator('[data-testid="alias-bind"]').click(); al.n++;
  await page.waitForSelector('[data-testid="alias-error"]', { timeout: 2000 });
  assert(/did you mean CIRCLE/i.test((await page.locator('[data-testid="alias-error"]').textContent()) ?? ''), 'Invalid alias target must be rejected with a suggestion');
  await page.locator('[data-testid="alias-error"] button', { hasText: 'Use CIRCLE' }).click(); al.n++;
  await page.locator('[data-testid="alias-bind"]').click(); al.n++;
  clicks.aliasWithTypo = al.n;
  await page.locator('[data-testid="alias-input"]').fill('L');
  assert(/already runs LINE/.test((await page.locator('[data-testid="alias-live-warning"]').textContent()) ?? ''), 'Built-in alias L must be flagged while typing');
  await page.locator('[data-testid="alias-target"]').fill('CIRCLE');
  await page.locator('[data-testid="alias-bind"]').click();
  await page.waitForSelector('[data-testid="alias-override-confirm"]', { timeout: 2000 });
  await page.locator('[data-testid="alias-override-confirm"] button', { hasText: 'Cancel' }).click();
  await page.locator('[data-testid="alias-input"]').fill('NR');
  await page.locator('[data-testid="alias-target"]').fill('NUMMERER');
  await page.locator('[data-testid="alias-bind"]').click();
  await page.waitForFunction(() => /NR now|type NR/.test(document.querySelector('.modal-card')?.textContent ?? ''), null, { timeout: 2000 });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

  // HUL starts CIRCLE; L still starts LINE; NR runs the LISP command on a preselection
  const cli = page.locator('[data-testid="cli-input"], .cli-input').first();
  await cli.fill('HUL');
  await cli.press('Enter');
  await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'CIRCLE', null, { timeout: 3000 });
  await page.keyboard.press('Escape');
  await cli.fill('L');
  await cli.press('Enter');
  await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'LINE', null, { timeout: 3000 });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const texts0 = (await entityCounts(page)).by.text ?? 0;
  const p = await worldToPage(page, 285 + 6, 60);
  await page.mouse.click(p.x, p.y);
  await cli.fill('NR');
  await cli.press('Enter');
  await page.waitForFunction((t) => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.filter((e) => e.type === 'text').length === t + 1, texts0, { timeout: 4000 });
  await shot('04-aliases');

  // 9) Closing keeps the code; F1 help has the scripting guides
  await page.locator('[data-testid="script-console"] [aria-label="Close script console"]').click();
  await clickRibbonTab(page, 'Tools');
  await clickRibbonTool(page, /^JS Macro$/);
  await page.waitForSelector('[data-testid="script-console"]', { timeout: 3000 });
  assert(((await page.locator('[data-testid="script-editor"]').inputValue()) ?? '').includes('cad.getInfo'), 'Script buffer must survive closing the console');

  return clicks;
}
