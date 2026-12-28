import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  academyNetwork,
  attachDesk2dPageGuards,
  launchEdgeBrowser,
  submitCli,
  submitCliAllowPreview,
  waitForDesk2dReady,
  worldToPagePoint,
} from '../harness/browser.mjs';
import { startStaticAppServer } from '../harness/staticServer.mjs';
import { LabSuiteRunner, assert } from '../harness/runner.mjs';
import { verifyBuildManifestArtifacts } from '../scripts/build-profiles.mjs';
import { appendHistoryEntry, readAppVersionInfo } from '../harness/historyLedger.mjs';
import { checkFeedbackClientIdDialog } from './feedback-client-id.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const BUILDS = path.join(REPO_ROOT, 'test-lab', '.builds');
const RUNS_DIR = path.join(REPO_ROOT, 'test-lab', 'runs');

/**
 * Derive the exact expected default Core Ribbon tab labels directly from `src/libs/core/featureRegistry.ts`
 * so Suite 07 automatically stays in sync whenever Preview feature groups graduate into Core UI.
 */
function readExpectedDefaultCoreTabs() {
  const regPath = path.join(REPO_ROOT, 'src', 'libs', 'core', 'featureRegistry.ts');
  const text = fs.readFileSync(regPath, 'utf8');
  const policyMatch = text.match(/FEATURE_GRADUATION_POLICY:\s*FeatureGraduationPolicy\s*=\s*'(testlab_and_owner|testlab_only)'/);
  const policy = policyMatch ? policyMatch[1] : 'testlab_and_owner';
  const arrStart = text.indexOf('export const FEATURE_REGISTRY');
  const arrSlice = text.slice(arrStart);
  const groupRe = /\{\s*id:\s*'([^']+)'[\s\S]*?tier:\s*'(core|preview)'[\s\S]*?l3TestLabVerified:\s*(true|false)[\s\S]*?ownerApproved:\s*(true|false)[\s\S]*?ribbonTabs:\s*\[([^\]]*)\]/g;
  const active = new Set(['home', 'insert', 'annotate', 'view', 'output']);
  for (const m of arrSlice.matchAll(groupRe)) {
    const [, , tier, l3Raw, ownerRaw, tabsRaw] = m;
    const l3 = l3Raw === 'true';
    const owner = ownerRaw === 'true';
    const graduated = tier === 'core' || (policy === 'testlab_only' ? l3 : l3 && owner);
    if (!graduated) continue;
    for (const tm of tabsRaw.matchAll(/'([a-z]+)'/g)) active.add(tm[1]);
  }
  const order = ['home', 'insert', 'annotate', 'parametric', 'view', 'tools', 'poweredit', 'output'];
  const labels = {
    home: 'Home',
    insert: 'Insert',
    annotate: 'Annotate',
    parametric: 'Parametric',
    view: 'View',
    tools: 'Tools',
    poweredit: 'Power Edit',
    output: 'Output',
  };
  return order.filter((t) => active.has(t)).map((t) => labels[t]);
}

/**
 * Single source of truth for Suite 07 UI-verified Ribbon tools and modal dialogs.
 * `SUITE07_UI_VERIFIED_COMMANDS` is derived directly from these exact runtime arrays (mapping alias `CAM` -> `GCODEOUT`).
 */
export const SUITE07_RIBBON_HOME_TOOLS = [
  ['Line', 'LINE'],
  ['Pline', 'PLINE'],
  ['Circle', 'CIRCLE'],
  ['Arc', 'ARC'],
  ['Rect', 'RECTANG'],
  ['Array', 'ARRAY'],
];

export const SUITE07_TOOL_PANEL_CLI_COMMANDS = [
  'FIND',
  'VIEW',
  'CAL',
  'COUNT',
  'PREEXPORTAUDIT',
  'QSELECT',
  'TRACE',
  'STYLE',
  'DIMSTYLE',
  'SPELL',
];

export const SUITE07_MODAL_CLI_COMMANDS = [
  'OPTIONS',
  'CHECKUPDATE',
  'PLOT',
  'BLOCK',
  'INSERT',
  'BEDIT',
  'MTEXT',
  'TABLE',
  'PARAMETERS',
  'XREF',
  'DWGCOMPARE',
  'DATAEXTRACTION',
  'TOLERANCE',
  'LAYOUT',
  'ALIASEDIT',
  'CAM',
  'NEST',
  'UNFOLD',
  'WIREREPORT',
  'GEOMCONSTRAINT',
  'DIMCONSTRAINT',
  'ATTDEF',
  'IMAGETRACE',
  'IMPORTPOINTS',
  'SHEETSET',
  'DATALINK',
  'STDPART',
  'TILEDPLOT',
  'AILASER',
  // Laser-Heal (Preview): the same studio with the plan; opened with Preview on like FINGERBOX.
  'LASERHEAL',
  'FINGERBOX',
];

const SUITE07_ALIAS_TO_CANONICAL = { CAM: 'GCODEOUT' };

export const SUITE07_UI_VERIFIED_COMMANDS = Array.from(
  new Set([
    ...SUITE07_RIBBON_HOME_TOOLS.map(([, cmd]) => cmd),
    // View -> Zoom Window ribbon click (7.1) + Side panels / F1 Help / CLI options (7.2 / 7.3 / 7.4)
    'ZOOM',
    'LAYER',
    'PROPERTIES',
    'FILLET',
    'HELP',
    // Symbol Library is a docked, non-modal palette (7.2 palette check)
    'TOOLPALETTES',
    // Docked (non-modal) Script Console, verified in 7.2 side panels
    'JSRUN',
    // Interactive canvas-pick / shared BEDIT, XREF & AI Import commands verified alongside their studio modals
    'DYNBLOCKEDITOR',
    'XATTACH',
    'XCLIP',
    'AIIMPORT',
    // Insert -> Find Blocks (7.27: Ribbon name, prompt chips, fit, contrast, Escape)
    'FINDBLOCKS',
    ...SUITE07_TOOL_PANEL_CLI_COMMANDS,
    ...SUITE07_MODAL_CLI_COMMANDS.map((cmd) => SUITE07_ALIAS_TO_CANONICAL[cmd] ?? cmd),
  ]),
);

async function openUiPage(browser, baseUrl, viewport = { width: 1440, height: 900 }, { academy = false } = {}) {
  const context = await browser.newContext({ viewport, serviceWorkers: academy ? 'block' : undefined });
  const page = await context.newPage();
  const guards = await attachDesk2dPageGuards(page);
  const network = academy ? await academyNetwork(page, baseUrl) : undefined;
  await page.goto(baseUrl + '/', { waitUntil: 'load' });
  await waitForDesk2dReady(page, { requireTestHooks: true });
  return { context, page, guards, network };
}

/**
 * Evaluate WCAG relative luminance & contrast ratio inside the browser DOM for key UI selectors.
 */
async function auditThemeContrast(page, themeLabel) {
  return page.evaluate((label) => {
    const parseRgba = (str) => {
      const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i.exec(str || '');
      if (!m) return null;
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
    };
    const composite = (fg, bg) => ({
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
      a: 1,
    });
    const effectiveBg = (el) => {
      const stack = [];
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const c = parseRgba(getComputedStyle(cur).backgroundColor);
        if (c && c.a > 0) stack.push(c);
        cur = cur.parentElement;
      }
      let out = { r: label === 'light' ? 248 : 13, g: label === 'light' ? 250 : 17, b: label === 'light' ? 252 : 23, a: 1 };
      for (let i = stack.length - 1; i >= 0; i--) out = composite(stack[i], out);
      return out;
    };
    const lum = (c) => {
      const ch = [c.r, c.g, c.b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const contrast = (c1, c2) => {
      const l1 = lum(c1);
      const l2 = lum(c2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const probes = [
      { name: 'brand_title', sel: '.cad-brand strong', min: 4.5 },
      { name: 'active_ribbon_tab', sel: '.ribbon-tab-btn.active', min: 4.5 },
      { name: 'inactive_ribbon_tab', sel: '.ribbon-tab-btn:not(.active)', min: 4.5 },
      { name: 'ribbon_tool_btn', sel: '.cad-tool-btn', min: 4.5 },
      { name: 'cli_prompt', sel: '[data-testid="cli-prompt"]', min: 4.5 },
      { name: 'cli_input', sel: '[data-testid="cli-input"]', min: 4.5 },
      { name: 'cli_log_line', sel: '.cli-log-line', min: 4.5 },
      { name: 'statusbar_active_tab', sel: '.space-tab.active', min: 4.5 },
      { name: 'statusbar_toggle_on', sel: '.st-btn.on', min: 4.5 },
      { name: 'statusbar_toggle_off', sel: '.st-btn:not(.on)', min: 4.5 },
      { name: 'statusbar_coords', sel: '.status-coords', min: 4.5 },
    ];

    const results = [];
    const failures = [];
    let elementsChecked = 0;
    for (const p of probes) {
      const nodes = Array.from(document.querySelectorAll(p.sel)).filter((el) => {
        const r = el.getBoundingClientRect();
        const st = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
      });
      if (nodes.length === 0) {
        failures.push(`${label}/${p.name}: missing visible contrast probe selector "${p.sel}"`);
        continue;
      }
      let minRaw = Infinity;
      let worstFg = '';
      let worstBg = '';
      for (let idx = 0; idx < nodes.length; idx++) {
        const el = nodes[idx];
        elementsChecked++;
        const fgRaw = parseRgba(getComputedStyle(el).color);
        if (!fgRaw) {
          failures.push(`${label}/${p.name}[${idx}]: unparseable computed color "${getComputedStyle(el).color}"`);
          continue;
        }
        const bg = effectiveBg(el);
        const fg = fgRaw.a < 1 ? composite(fgRaw, bg) : fgRaw;
        const rawRatio = contrast(fg, bg);
        if (rawRatio < minRaw) {
          minRaw = rawRatio;
          worstFg = getComputedStyle(el).color;
          worstBg = `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})`;
        }
        // Compare strictly on unrounded WCAG 2.1 AA contrast ratio for EVERY visible match!
        if (rawRatio < p.min) {
          failures.push(`${label}/${p.name}[${idx}] ("${(el.textContent || '').trim().slice(0, 24)}"): contrast ${rawRatio.toFixed(3)}:1 < ${p.min}:1 (fg=${getComputedStyle(el).color}, bg=rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)}))`);
        }
      }
      if (Number.isFinite(minRaw)) {
        results.push({ name: p.name, matchedCount: nodes.length, ratio: Number(minRaw.toFixed(2)), min: p.min, fg: worstFg, bg: worstBg });
      }
    }
    return { results, failures, elementsChecked };
  }, themeLabel);
}

async function auditModalContrast(page, themeLabel, extraSelectors = [], { modalHeader = true } = {}) {
  return page.evaluate(({ label, extra, modalHeader }) => {
    const parseRgba = (str) => {
      const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i.exec(str || '');
      if (!m) return null;
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
    };
    const composite = (fg, bg) => ({
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
      a: 1,
    });
    const effectiveBg = (el) => {
      const stack = [];
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const c = parseRgba(getComputedStyle(cur).backgroundColor);
        if (c && c.a > 0) stack.push(c);
        cur = cur.parentElement;
      }
      let out = { r: label === 'light' ? 248 : 13, g: label === 'light' ? 250 : 17, b: label === 'light' ? 252 : 23, a: 1 };
      for (let i = stack.length - 1; i >= 0; i--) out = composite(stack[i], out);
      return out;
    };
    const lum = (c) => {
      const ch = [c.r, c.g, c.b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const contrast = (c1, c2) => (Math.max(lum(c1), lum(c2)) + 0.05) / (Math.min(lum(c1), lum(c2)) + 0.05);
    const probes = [
      ...(modalHeader ? [{ name: 'modal_header_title', sel: '.modal-card .modal-header h3', min: 4.5 }] : []),
      ...extra,
    ];
    const results = [];
    const failures = [];
    let elementsChecked = 0;
    for (const p of probes) {
      const nodes = Array.from(document.querySelectorAll(p.sel)).filter((el) => {
        const r = el.getBoundingClientRect();
        const st = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
      });
      if (nodes.length === 0) {
        failures.push(`${label}/${p.name}: missing visible modal contrast probe "${p.sel}"`);
        continue;
      }
      let minRaw = Infinity;
      for (let idx = 0; idx < nodes.length; idx++) {
        const el = nodes[idx];
        elementsChecked++;
        const fgRaw = parseRgba(getComputedStyle(el).color);
        const bg = effectiveBg(el);
        const fg = fgRaw && fgRaw.a < 1 ? composite(fgRaw, bg) : fgRaw;
        const rawRatio = fg ? contrast(fg, bg) : 0;
        if (rawRatio < minRaw) minRaw = rawRatio;
        if (rawRatio < p.min) {
          failures.push(`${label}/${p.name}[${idx}]: contrast ${rawRatio.toFixed(3)}:1 < ${p.min}:1`);
        }
      }
      if (Number.isFinite(minRaw)) {
        results.push({ name: p.name, matchedCount: nodes.length, ratio: Number(minRaw.toFixed(2)), min: p.min });
      }
    }
    return { results, failures, elementsChecked };
  }, { label: themeLabel, extra: extraSelectors, modalHeader });
}

export async function runUiUxExperienceSuite({ recordHistory = false, releaseCandidate = false } = {}) {
  const verifiedBuild = verifyBuildManifestArtifacts(['v1-test'], {
    requireLiveWorktreeMatch: releaseCandidate,
  });
  const verInfo = readAppVersionInfo();
  const runner = new LabSuiteRunner('07-ui-ux-experience-e2e', {
    releaseCandidate,
    provenance: {
      appVersion: verInfo.appVersion,
      gitBranch: verInfo.gitBranch,
      commitSha: verifiedBuild.liveProvenance.commitSha,
      gitDirty: verifiedBuild.liveProvenance.gitDirty,
      buildWorktreeFingerprint: verifiedBuild.manifest.worktreeFingerprint,
      liveWorktreeFingerprint: verifiedBuild.liveProvenance.worktreeFingerprint,
      worktreeMatchesBuild: verifiedBuild.worktreeMatchesBuild,
      buildManifestSha256: verifiedBuild.buildManifestSha256,
    },
  });

  console.log('\n=== Suite 07: UI / UX Experience, Layout, Accessibility & Contrast Audit ===');
  const srv = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v1-test') });
  const browser = await launchEdgeBrowser({ headless: true });

  try {
    // 7.1 Ribbon Tabs, Zero Clipped/Overlapping/Unlabelled Controls & Zero Overflow across full 2x2 (1440x900, 1280x720) x (Dark, Light) Matrix
    await runner.test('7.1 Ribbon & toolbar ergonomics across 2x2 (1440x900, 1280x720) x (Dark, Light): zero overflow, overlap, clipping or unlabeled controls', async () => {
      const report = [];
      for (const vp of [
        { label: 'desktop-1440x900', width: 1440, height: 900 },
        { label: 'laptop-1280x720', width: 1280, height: 720 },
      ]) {
        const { context, page, guards } = await openUiPage(browser, srv.baseUrl, { width: vp.width, height: vp.height });
        const tabs = page.locator('.ribbon-tab-btn');
        // 1. Verify default Core mode matches `featureRegistry.ts` graduated tabs (hides non-graduated Preview tabs)
        const expectedDefaultTabs = readExpectedDefaultCoreTabs();
        const defaultTabNames = (await tabs.allInnerTexts()).map((t) => t.trim());
        assert(
          JSON.stringify(defaultTabNames) === JSON.stringify(expectedDefaultTabs),
          `Default Core ribbon tabs mismatch: expected [${expectedDefaultTabs.join(', ')}], got [${defaultTabNames.join(', ')}]`,
        );

        // 2. Enable Preview Features via Settings (OPTIONS) so all 8 Ribbon tabs (incl. preview-only Power Edit) are audited across 2x2 matrix
        await page.locator('[data-testid="ribbon-settings"]').click();
        await page.waitForSelector('[data-testid="settings-preview-features-toggle"]', { timeout: 4000 });
        await page.locator('[data-testid="settings-preview-features-toggle"]').check();
        await page.locator('.modal-footer .btn-primary').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

        const tabCount = await tabs.count();
        assert(tabCount === 8, `Expected 8 ribbon tabs with Preview Features enabled, got ${tabCount}`);

        for (const theme of ['dark', 'light']) {
          if (theme === 'light') {
            await page.locator('.cad-topbar-right .qat-btn', { hasText: /Light|Dark/ }).first().click();
            await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          }

          let totalButtonsAudited = 0;
          const unlabeled = [];
          const clipped = [];
          const overlaps = [];

          for (let i = 0; i < tabCount; i++) {
            await tabs.nth(i).click();
            await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
            const tabName = (await tabs.nth(i).innerText()).trim();

            const audit = await page.evaluate((tName) => {
              const overflowX = document.documentElement.scrollWidth - window.innerWidth;
              const btns = Array.from(document.querySelectorAll('.cad-header button, .cad-statusbar button'));
              const badLabel = [];
              const badClip = [];
              const visibleBoxes = [];
              let visibleCount = 0;
              for (const b of btns) {
                const r = b.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) continue;
                visibleCount++;
                const text = (b.textContent || '').trim();
                const title = (b.getAttribute('title') || '').trim();
                const aria = (b.getAttribute('aria-label') || '').trim();
                const tag = text || title || aria || b.className;
                if (!text && !title && !aria) {
                  badLabel.push(`${tName}:${b.className}`);
                }
                if (r.left < -2 || r.top < -2 || r.right > window.innerWidth + 2 || r.bottom > window.innerHeight + 2) {
                  badClip.push(`${tName}:${tag} rect=${JSON.stringify({ l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), vw: window.innerWidth })}`);
                }
                visibleBoxes.push({ tag, l: r.left, t: r.top, r: r.right, b: r.bottom });
              }
              // Pairwise control-overlap check (allow <= 1px shared hairline border)
              const badOverlap = [];
              for (let a = 0; a < visibleBoxes.length; a++) {
                for (let c = a + 1; c < visibleBoxes.length; c++) {
                  const A = visibleBoxes[a];
                  const B = visibleBoxes[c];
                  const ox = Math.min(A.r, B.r) - Math.max(A.l, B.l);
                  const oy = Math.min(A.b, B.b) - Math.max(A.t, B.t);
                  if (ox > 1.5 && oy > 1.5) {
                    badOverlap.push(`${tName}:${A.tag}<->${B.tag} (${ox.toFixed(1)}x${oy.toFixed(1)}px)`);
                  }
                }
              }
              const containerOverflows = [];
              for (const sel of ['.cad-topbar', '.cad-ribbon-strip', '.cad-statusbar']) {
                const el = document.querySelector(sel);
                if (el) {
                  const st = getComputedStyle(el);
                  const scrollableX = st.overflowX === 'auto' || st.overflowX === 'scroll';
                  if (!scrollableX && el.scrollWidth - el.clientWidth > 2) {
                    containerOverflows.push(`${tName}:${sel} scrollW=${el.scrollWidth} > clientW=${el.clientWidth}`);
                  }
                }
              }
              const canvas = document.querySelector('[data-testid="cad-scene-canvas"]');
              const cr = canvas ? canvas.getBoundingClientRect() : null;
              return {
                overflowX,
                visibleCount,
                badLabel,
                badClip,
                badOverlap,
                containerOverflows,
                canvasW: cr ? Math.round(cr.width) : 0,
                canvasH: cr ? Math.round(cr.height) : 0,
              };
            }, tabName);

            assert(audit.overflowX <= 2, `${vp.label}/${theme} tab=${tabName} horizontal overflow=${audit.overflowX}px`);
            assert(audit.containerOverflows.length === 0, `${vp.label}/${theme} container overflow: ${audit.containerOverflows.join('; ')}`);
            assert(audit.canvasW >= 600 && audit.canvasH >= 320, `${vp.label}/${theme} tab=${tabName} canvas too small (${audit.canvasW}x${audit.canvasH})`);
            totalButtonsAudited += audit.visibleCount;
            unlabeled.push(...audit.badLabel);
            clipped.push(...audit.badClip);
            overlaps.push(...audit.badOverlap);
          }

          // Verify clicking real ribbon buttons (Line, Pline, Circle, Arc, Rect, Array) actually invokes their CAD commands!
          await tabs.nth(0).click();
          for (const [btnLabel, expectedCmd] of SUITE07_RIBBON_HOME_TOOLS) {
            await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: new RegExp(`^${btnLabel}$`) }).first().click();
            await page.waitForFunction((cmd) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === cmd, expectedCmd, { timeout: 3000 });
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 3000 });
          }
          // Verify View -> Zoom Window ribbon button activates ZOOM
          await page.locator('.ribbon-tab-btn', { hasText: /^View$/ }).click();
          await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Zoom Window$/ }).first().click();
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'ZOOM', null, { timeout: 3000 });
          await page.keyboard.press('Escape');
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 3000 });

          assert(unlabeled.length === 0, `${vp.label}/${theme} unlabeled buttons: ${unlabeled.join(', ')}`);
          assert(clipped.length === 0, `${vp.label}/${theme} clipped buttons: ${clipped.join(', ')}`);
          assert(overlaps.length === 0, `${vp.label}/${theme} overlapping controls: ${overlaps.slice(0, 5).join(', ')}`);
          report.push({ viewport: vp.label, theme, tabCount, totalButtonsAudited, ribbonCommandsVerified: SUITE07_RIBBON_HOME_TOOLS.length + 1 });
        }

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `${vp.label} console/page errors`);
        await context.close();
      }
      return { matrixChecks: report };
    });

    // 7.2 Modals & Side Panels UX: Open, Viewport Fit at 1280x720, F1 Help Search & Clean Escape Dismissal
    await runner.test('7.2 All primary modals & side panels open cleanly, fit 1280x720 viewport, search F1 Help & close via Escape', async () => {
      const { context, page, guards } = await openUiPage(browser, srv.baseUrl, { width: 1280, height: 720 });

      // Test F1 Help Center + live search UX
      await page.keyboard.press('F1');
      await page.waitForSelector('.modal-card', { timeout: 4000 });
      const helpSearch = page.locator('.modal-card input[type="search"], .modal-card input[type="text"]').first();
      await helpSearch.fill('FILLET');
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const helpText = await page.locator('.modal-card').innerText();
      assert(/FILLET/i.test(helpText) && /radius|corner|arc/i.test(helpText), 'F1 Help search for FILLET did not return relevant documentation');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

      // Open and verify viewport fit, single modal card (zero ghost modal!), ARIA role/aria-modal, focus containment,
      // accessible close button aria-label, and Escape close across all real CAD dialogs (derived from SUITE07_MODAL_CLI_COMMANDS!)
      const testedModals = [];
      for (const cmd of SUITE07_MODAL_CLI_COMMANDS) {
        await submitCliAllowPreview(page, cmd);
        if (cmd === 'MTEXT') {
          // mtext-placering-01: MTEXT asks for placement point first; Esc cancels with no modal, then a point opens the modal.
          const earlyModal = await page.locator('.modal-card').count();
          assert(earlyModal === 0, 'MTEXT must ask for a placement point before opening .modal-card');
          await page.keyboard.press('Escape');
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          assert((await page.locator('.modal-card').count()) === 0, 'Escape at MTEXT point prompt must cancel cleanly');
          await submitCliAllowPreview(page, 'MTEXT');
          await submitCli(page, '10,10');
        }
        await page.waitForSelector('.modal-card', { timeout: 4000 });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const box = await page.evaluate(() => {
          const cards = Array.from(document.querySelectorAll('.modal-card'));
          const m = cards[0];
          if (!m) return null;
          const r = m.getBoundingClientRect();
          const headerButtons = Array.from(m.querySelectorAll('.modal-header button'));
          const closeBtn =
            headerButtons.find((b) => /[✕×]/.test((b.textContent || '').trim())) ||
            headerButtons[headerButtons.length - 1] ||
            null;
          return {
            cardCount: cards.length,
            backdropCount: document.querySelectorAll('.modal-backdrop').length,
            role: m.getAttribute('role'),
            ariaModal: m.getAttribute('aria-modal'),
            // Docked parametric panels are intentionally non-modal (the drawing re-solves visibly beside them).
            docked: m.classList.contains('modal-docked'),
            focusInsideModal: m.contains(document.activeElement),
            closeAriaLabel: closeBtn ? (closeBtn.getAttribute('aria-label') || '').trim() : null,
            w: Math.round(r.width),
            h: Math.round(r.height),
            top: Math.round(r.top),
            bottom: Math.round(r.bottom),
            left: Math.round(r.left),
            right: Math.round(r.right),
            vw: window.innerWidth,
            vh: window.innerHeight,
          };
        });
        assert(box && box.cardCount === 1 && box.backdropCount === 1, `Modal for ${cmd} mounted ghost/duplicate modal: cards=${box?.cardCount}, backdrops=${box?.backdropCount}`);
        assert(box.role === 'dialog' && (box.ariaModal === 'true' || (box.docked && box.ariaModal === 'false')), `Modal for ${cmd} missing ARIA dialog attributes: role=${box.role}, aria-modal=${box.ariaModal}`);
        assert(box.focusInsideModal, `Modal for ${cmd} did not trap/move initial focus inside .modal-card`);
        assert(Boolean(box.closeAriaLabel), `Modal for ${cmd} header close button lacks aria-label`);
        assert(box.w >= 200 && box.h >= 120, `Modal for ${cmd} collapsed: ${JSON.stringify(box)}`);
        assert(
          box.top >= -2 && box.left >= -2 && box.right <= box.vw + 2 && box.bottom <= box.vh + 2,
          `Modal for ${cmd} overflows 1280x720 viewport: ${JSON.stringify(box)}`,
        );
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        testedModals.push(cmd);
      }

      // Wave 1A compact-viewport space budget: at 1280x720 Properties starts collapsed to the left edge rail,
      // giving >= 900 px free canvas width (up from ~725 px).
      const initialCanvasW = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="cad-viewport"]');
        return el ? Math.round(el.getBoundingClientRect().width) : 0;
      });
      assert(initialCanvasW >= 900, `Expected >= 900 px free canvas width at 1280x720, got ${initialCanvasW}px`);

      // Wave 1A modeless ToolDock panels: non-blocking complementary landmarks, fit 1280x720, keep canvas active, Esc closes
      for (const cmd of SUITE07_TOOL_PANEL_CLI_COMMANDS) {
        await submitCli(page, cmd);
        await page.waitForSelector('[data-tool-panel]', { timeout: 4000 });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const tp = await page.evaluate(() => {
          const el = document.querySelector('[data-tool-panel]');
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const closeBtn = el.querySelector('.tool-dock-close');
          const canvasEl = document.querySelector('[data-testid="cad-viewport"]');
          const cr = canvasEl ? canvasEl.getBoundingClientRect() : null;
          return {
            modalCards: document.querySelectorAll('.modal-card').length,
            role: el.getAttribute('role'),
            ariaModal: el.getAttribute('aria-modal'),
            ariaLabel: el.getAttribute('aria-label'),
            closeAriaLabel: closeBtn ? closeBtn.getAttribute('aria-label') : null,
            focusInside: el.contains(document.activeElement),
            activeIsInput: ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName || ''),
            w: Math.round(r.width),
            h: Math.round(r.height),
            top: Math.round(r.top),
            left: Math.round(r.left),
            right: Math.round(r.right),
            bottom: Math.round(r.bottom),
            canvasW: cr ? Math.round(cr.width) : 0,
            vw: window.innerWidth,
            vh: window.innerHeight,
          };
        });
        assert(tp && tp.modalCards === 0, `ToolPanel for ${cmd} must not open a blocking .modal-card`);
        assert(tp.role === 'complementary' && tp.ariaModal === null && Boolean(tp.ariaLabel) && Boolean(tp.closeAriaLabel), `ToolPanel for ${cmd} ARIA invalid: ${JSON.stringify(tp)}`);
        assert(tp.focusInside, `ToolPanel for ${cmd} did not move initial focus inside [data-tool-panel]`);
        assert(tp.w >= 260 && tp.top >= -2 && tp.left >= -2 && tp.right <= tp.vw + 2 && tp.bottom <= tp.vh + 2, `ToolPanel for ${cmd} overflows 1280x720: ${JSON.stringify(tp)}`);
        assert(tp.canvasW >= 900, `ToolPanel for ${cmd} squeezed canvas below 900px at 1280x720: ${tp.canvasW}px`);
        await page.keyboard.press('Escape');
        // If a text input inside the ToolDock had focus, 1st Esc moves focus to the panel shell; 2nd Esc closes it.
        if (await page.locator('[data-tool-panel]').count()) {
          await page.keyboard.press('Escape');
        }
        await page.waitForFunction(() => !document.querySelector('[data-tool-panel]'), null, { timeout: 3000 });
        testedModals.push(`${cmd} (tool-panel)`);
      }

      // Symbol Library is a docked, non-modal palette: labelled landmark, focused search, inside the viewport, Esc closes
      await submitCli(page, 'TOOLPALETTES');
      await page.waitForSelector('[data-testid="symbol-palette"]', { timeout: 4000 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const pal = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="symbol-palette"]');
        const r = el.getBoundingClientRect();
        const close = el.querySelector('.dock-close');
        return {
          modalCards: document.querySelectorAll('.modal-card').length,
          ariaLabel: el.getAttribute('aria-label'),
          closeLabel: close ? close.getAttribute('aria-label') : null,
          searchFocused: document.activeElement?.getAttribute('data-testid') === 'symbol-search-input',
          tiles: el.querySelectorAll('[data-testid^="symbol-place-"]').length,
          w: Math.round(r.width),
          right: Math.round(r.right),
          bottom: Math.round(r.bottom),
          vw: window.innerWidth,
          vh: window.innerHeight,
        };
      });
      assert(pal.modalCards === 0, 'Symbol Library palette must not open a blocking modal');
      assert(pal.ariaLabel === 'Symbol Library' && Boolean(pal.closeLabel), `Symbol Library palette missing accessible labels: ${JSON.stringify(pal)}`);
      assert(pal.searchFocused, 'Symbol Library palette did not focus its search box');
      assert(pal.tiles >= 60 && pal.w >= 240 && pal.right <= pal.vw + 2 && pal.bottom <= pal.vh + 2, `Symbol Library palette layout broken: ${JSON.stringify(pal)}`);
      await page.keyboard.press('Escape'); // 1st Esc leaves the search box
      await page.keyboard.press('Escape'); // 2nd Esc closes the palette
      await page.waitForFunction(() => !document.querySelector('[data-testid="symbol-palette"]'), null, { timeout: 3000 });
      testedModals.push('TOOLPALETTES (palette)');

      // Verify LayerManager & Properties side panels toggle cleanly
      await submitCli(page, 'LAYER');
      await page.waitForSelector('[data-testid="layer-manager"]', { timeout: 4000 });
      await submitCli(page, 'PROPERTIES');
      await page.waitForSelector('.cad-dock-panel', { timeout: 4000 });
      // JSRUN opens the docked Script Console (never a modal that covers the result): fits, labelled, Esc closes it.
      await submitCliAllowPreview(page, 'JSRUN');
      await page.waitForSelector('[data-testid="script-console"]', { timeout: 4000 });
      const dock = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="script-console"]');
        const r = el.getBoundingClientRect();
        return { modal: document.querySelectorAll('.modal-card').length, label: el.getAttribute('aria-label'), top: r.top, bottom: r.bottom, left: r.left, right: r.right };
      });
      assert(dock.modal === 0 && dock.label && dock.top >= 0 && dock.left >= 0 && dock.bottom <= 720 && dock.right <= 1280, `Script Console must dock inside the viewport: ${JSON.stringify(dock)}`);
      await page.locator('[data-testid="script-editor"]').press('Escape');
      await page.waitForFunction(() => !document.querySelector('[data-testid="script-console"]'), null, { timeout: 3000 });
      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected console/page errors during modal/panel UX sweep');

      await context.close();
      return { testedModalsCount: testedModals.length, testedModals };
    });

    // 7.3 Command-Line Autocomplete, Option Chips, Invalid-Command Feedback & Statusbar Interactivity
    await runner.test('7.3 Command-line autocomplete, clickable option chips, clear unknown-command feedback & statusbar toggles', async () => {
      const { context, page, guards } = await openUiPage(browser, srv.baseUrl);
      const cli = page.locator('[data-testid="cli-input"]');

      // 1. Autocomplete popup + Tab completion
      await cli.click();
      await cli.fill('FILL');
      await page.waitForSelector('.cli-autocomplete', { timeout: 3000 });
      const acText = await page.locator('.cli-autocomplete').innerText();
      assert(acText.includes('FILLET'), `Autocomplete for "FILL" missing FILLET: ${acText}`);
      await page.keyboard.press('Tab');
      assert((await cli.inputValue()).toUpperCase() === 'FILLET', `Tab completion expected FILLET, got "${await cli.inputValue()}"`);
      await page.keyboard.press('Escape');
      assert((await cli.inputValue()) === '', 'Escape failed to clear CLI input');

      // 2. Unknown command emits clear user-facing error (never silent!)
      await submitCli(page, 'TOTALLY_INVALID_CMD_XYZ');
      const logs = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs || []);
      assert(
        logs.some((l) => /unknown command/i.test(l)),
        `Unknown command did not give clear error feedback: ${JSON.stringify(logs.slice(-3))}`,
      );

      // 3. Multi-step command clickable option chips (PLINE -> Arc chip)
      await submitCli(page, 'PLINE');
      await submitCli(page, '0,0');
      await page.waitForSelector('.cli-opt-chip', { timeout: 3000 });
      const chipLabels = await page.locator('.cli-opt-chip').allInnerTexts();
      assert(chipLabels.some((t) => /arc/i.test(t)), `PLINE option chips missing Arc: ${JSON.stringify(chipLabels)}`);
      await page.locator('.cli-opt-chip', { hasText: /arc/i }).first().click();
      await page.waitForFunction(() => /arc/i.test(document.querySelector('[data-testid="cli-prompt"]')?.textContent || ''), null, { timeout: 3000 });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 3000 });

      // 4. Statusbar interactive toggles (ORTHO & GRID) flip visual `.on` state and actual settings
      const orthoBtn = page.locator('[data-testid="statusbar"] .st-btn', { hasText: /^ORTHO$/ });
      const wasOn = await orthoBtn.evaluate((el) => el.classList.contains('on'));
      await orthoBtn.click();
      const nowOn = await orthoBtn.evaluate((el) => el.classList.contains('on'));
      assert(nowOn !== wasOn, 'Statusbar ORTHO button click did not toggle .on visual state');
      await orthoBtn.click(); // restore

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected browser errors in CLI/Statusbar UX test');
      await context.close();
      return { autocompleteOk: true, optionChipsOk: true, statusbarToggleOk: true };
    });

    // 7.4 Keyboard × Input-Focus Ergonomics (DEFECT-09 + Non-Text Checkbox Undo + Side-Dock Escape Gate!)
    await runner.test('7.4 Keyboard x Input-Focus safety (DEFECT-09 gate): Ctrl+F/1/8, checkbox Ctrl+Z undo & side-dock Escape', async () => {
      const { context, page, guards } = await openUiPage(browser, srv.baseUrl);

      // Select all entities first so we can verify side-dock Escape does NOT wipe canvas selection! A new user starts on
      // a blank sheet (nybegynder-emne-02), so draw two lines to select.
      for (const t of ['LINE', '0,0', '100,0', '100,50', '']) await submitCli(page, t);
      await submitCli(page, 'SELECTALL');
      const selectedBefore = await page.evaluate(() => (window.__DESK2D_TEST__.getStateSummary().selectionIds || []).length);
      assert(selectedBefore > 0, 'Expected selected entities before side-dock input Escape test');

      // Open LayerManager and focus the add-layer text input
      await submitCli(page, 'LAYER');
      await page.waitForSelector('[data-testid="layer-add-input"]', { timeout: 4000 });
      const propsOpenBefore = await page.evaluate(() => Boolean(document.querySelector('.cad-dock-panel.left-dock')));
      const layerInput = page.locator('[data-testid="layer-add-input"]');
      await layerInput.click();
      await page.keyboard.type('ELECTRICAL_01');

      // Press ALL THREE guarded shortcuts (Ctrl+F, Ctrl+1, Ctrl+8) while typing in layer input ->
      // MUST NOT open Find / QuickCalc modal AND MUST NOT toggle Properties panel!
      await page.keyboard.press('Control+f');
      await page.keyboard.press('Control+1');
      await page.keyboard.press('Control+8');
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const modalOpened = await page.evaluate(() => Boolean(document.querySelector('.modal-card, [data-tool-panel]')));
      const propsOpenAfter = await page.evaluate(() => Boolean(document.querySelector('.cad-dock-panel.left-dock')));
      assert(!modalOpened, 'DEFECT-09 regressed: Ctrl+F or Ctrl+8 hijacked focused layer input and opened a dialog/panel!');
      assert(propsOpenAfter === propsOpenBefore, `DEFECT-09 regressed: Ctrl+1 toggled Properties panel while typing in layer input (before=${propsOpenBefore}, after=${propsOpenAfter})`);
      assert((await layerInput.inputValue()) === 'ELECTRICAL_01', `Layer input value corrupted: "${await layerInput.inputValue()}"`);

      // Pressing Escape inside side-dock text input MUST blur locally WITHOUT wiping canvas selection!
      await page.keyboard.press('Escape');
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const inputStillFocused = await layerInput.evaluate((el) => document.activeElement === el);
      const selectedAfterEsc = await page.evaluate(() => (window.__DESK2D_TEST__.getStateSummary().selectionIds || []).length);
      assert(!inputStillFocused, 'Escape inside layer-add-input did not blur the text input');
      assert(selectedAfterEsc === selectedBefore, `Escape in side-dock text input wiped canvas selection (${selectedBefore} -> ${selectedAfterEsc})`);

      // Non-text control focus (checkbox in LayerManager) MUST NOT block Ctrl+Z Undo!
      // Clear the selection from the command line (Esc in the Layers panel now closes it, like its ✕ says).
      await page.locator('[data-testid="cli-input"]').focus();
      await page.keyboard.press('Escape'); // clear selection cleanly
      const entsBeforeLine = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '50,50');
      await submitCli(page, '');
      const entsAfterLine = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
      assert(entsAfterLine === entsBeforeLine + 1, 'Expected +1 line before checkbox Ctrl+Z test');
      const plotCheckbox = page.locator('[data-testid="layer-manager"] input[type="checkbox"]').first();
      await plotCheckbox.focus();
      await page.keyboard.press('Control+z');
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const entsAfterCheckboxUndo = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
      assert(
        entsAfterCheckboxUndo === entsBeforeLine,
        `Ctrl+Z Undo was blocked while a LayerManager checkbox was focused (before=${entsAfterLine}, after=${entsAfterCheckboxUndo})`,
      );

      // Verify ALL THREE shortcuts (Ctrl+F, Ctrl+8, Ctrl+1) work normally when canvas (non-input) is focused!
      const canvasBox = await page.locator('[data-testid="cad-viewport"]').boundingBox();
      await page.mouse.click(canvasBox.x + 30, canvasBox.y + 30);
      await page.keyboard.press('Control+f');
      await page.waitForSelector('[data-tool-panel="find"]', { timeout: 3000 });
      assert(/Find/i.test(await page.locator('[data-tool-panel="find"]').innerText()), 'Ctrl+F on canvas did not open Find & Replace panel');
      await page.keyboard.press('Escape'); // One Esc in the search field closes Find (it keeps what was typed)
      await page.waitForFunction(() => !document.querySelector('[data-tool-panel="find"]'), null, { timeout: 3000 });

      await page.mouse.click(canvasBox.x + 30, canvasBox.y + 30);
      await page.keyboard.press('Control+8');
      await page.waitForSelector('[data-tool-panel="calc"]', { timeout: 3000 });
      assert(/Calc/i.test(await page.locator('[data-tool-panel="calc"]').innerText()), 'Ctrl+8 on canvas did not open QuickCalc panel');
      await page.keyboard.press('Escape'); // One Esc in the expression field closes QuickCalc (it keeps its entries)
      await page.waitForFunction(() => !document.querySelector('[data-tool-panel="calc"]'), null, { timeout: 3000 });

      await page.mouse.click(canvasBox.x + 30, canvasBox.y + 30);
      const propsBeforeCanvasCtrl1 = await page.evaluate(() => Boolean(document.querySelector('.cad-dock-panel.left-dock')));
      await page.keyboard.press('Control+1');
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const propsAfterCanvasCtrl1 = await page.evaluate(() => Boolean(document.querySelector('.cad-dock-panel.left-dock')));
      assert(propsAfterCanvasCtrl1 !== propsBeforeCanvasCtrl1, 'Ctrl+1 on canvas did not toggle Properties panel');

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected browser errors in Keyboard focus UX test');
      await context.close();
      return { inputProtectionOk: true, sideDockEscapeSafe: true, checkboxCtrlZUndoOk: true, canvasCtrlF18Ok: true };
    });

    // 7.5 Strict Dark & Light Theme Contrast Audit (WCAG AA 4.5:1 unrounded on chrome + modals + v4Studio) & Canvas Pixel Delta
    await runner.test('7.5 Dark & Light Theme contrast audit (strict WCAG AA 4.5:1 incl. modals & v4Studio) & canvas visual delta', async () => {
      const { context, page, guards } = await openUiPage(browser, srv.baseUrl);

      // Ensure at least one .cli-log-line is present and at least one .st-btn:not(.on) exists
      await submitCli(page, 'AUDIT');
      // CAM below needs a closed part for its status message; a new user starts on a blank sheet (nybegynder-emne-02).
      for (const t of ['RECTANG', '0,0', '200,100']) await submitCli(page, t);

      const sampleCanvasPixel = () =>
        page.evaluate(() => {
          const c = document.querySelector('[data-testid="cad-scene-canvas"]');
          const ctx = c.getContext('2d');
          const d = ctx.getImageData(Math.floor(c.width * 0.1), Math.floor(c.height * 0.1), 1, 1).data;
          return [d[0], d[1], d[2], d[3]];
        });

      const auditOneTheme = async (label) => {
        const chrome = await auditThemeContrast(page, label);
        // Also audit standard modal header/body (OPTIONS) + Update Dialog (CHECKUPDATE) + V4StudioDialog status text!
        await submitCli(page, 'OPTIONS');
        await page.waitForSelector('.modal-card', { timeout: 4000 });
        await page.waitForSelector('[data-testid="settings-update-mode"]', { timeout: 3000 });
        const optModal = await auditModalContrast(page, label, [
          { name: 'modal_body_text', sel: '.modal-card .modal-body label', min: 4.5 },
        ]);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

        await submitCli(page, 'FEEDBACK');
        await page.getByTestId('feedback-description').waitFor({ timeout: 4000 });
        const feedbackModal = await auditModalContrast(page, label, [
          { name: 'feedback_attachment_filename', sel: '.feedback-check-row code', min: 4.5 },
        ]);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

        // FINGERBOX: labels, summary, preview text, the red error and the amber warning must all reach 4.5:1.
        await submitCliAllowPreview(page, 'FINGERBOX');
        await page.waitForSelector('.modal-card .fbox-preview svg', { timeout: 4000 });
        await page.getByLabel(/^Finger width/).fill('2');
        await page.waitForSelector('.modal-card .fbox-warning', { timeout: 3000 });
        const fboxOk = await auditModalContrast(page, label, [
          { name: 'fbox_labels', sel: '.modal-card .fbox-grid label', min: 4.5 },
          { name: 'fbox_summary', sel: '.modal-card .fbox-summary dd, .modal-card .fbox-summary dt', min: 4.5 },
          { name: 'fbox_warning', sel: '.modal-card .fbox-warning', min: 4.5 },
          { name: 'fbox_plate_label', sel: '.modal-card .fbox-plate-label', min: 4.5 },
        ]);
        await page.getByLabel(/^Height \(Z\)/).fill('0');
        await page.waitForSelector('.modal-card .fbox-error', { timeout: 3000 });
        const fboxErr = await auditModalContrast(page, label, [
          { name: 'fbox_error', sel: '.modal-card .fbox-error button', min: 4.5 },
          { name: 'fbox_preview_empty', sel: '.modal-card .fbox-preview-empty', min: 4.5 },
        ]);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        const fboxModal = { results: [...fboxOk.results, ...fboxErr.results], failures: [...fboxOk.failures, ...fboxErr.failures], elementsChecked: fboxOk.elementsChecked + fboxErr.elementsChecked };

        await submitCli(page, 'CHECKUPDATE');
        await page.waitForSelector('[data-testid="update-dialog"]', { timeout: 4000 });
        const updateDialogA11y = await page.evaluate(() => {
          const card = document.querySelector('.modal-card');
          const title = document.getElementById('desk2d-modal-title');
          return Boolean(card && card.getAttribute('aria-labelledby') === 'desk2d-modal-title' && title);
        });
        assert(updateDialogA11y, `${label}: CHECKUPDATE modal missing aria-labelledby="desk2d-modal-title"`);
        const updateModal = await auditModalContrast(page, label, [
          { name: 'update_version_pill', sel: '.update-ver-pill', min: 4.5 },
          { name: 'update_status_card', sel: '.update-status-card', min: 4.5 },
          { name: 'update_mode_name', sel: '.update-mode-tile.is-selected .update-mode-name', min: 4.5 },
          { name: 'update_mode_desc', sel: '.update-mode-tile .update-mode-desc', min: 4.5 },
          { name: 'update_action_title', sel: '.update-action-title', min: 4.5 },
          { name: 'update_stats_optin', sel: '.update-stats-row span', min: 4.5 },
          { name: 'update_download_link', sel: '.update-download-section-link', min: 4.5 },
        ]);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

        await submitCliAllowPreview(page, 'CAM');
        await page.waitForSelector('.modal-card', { timeout: 4000 });
        // Trigger camMsg by clicking Kerf/Export button or check V4StudioDialog header + accent button/status
        await page.locator('.modal-card button', { hasText: /Apply Kerf/i }).first().click();
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const v4Modal = await auditModalContrast(page, label, [
          { name: 'v4studio_status_msg', sel: '.modal-card [style*="var(--accent)"]', min: 4.5 },
        ]);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

        // Audit Nesting Studio modal contrast & layout on BOTH empty AND populated 10-file grid (incl. Qty=0 disabled row, rotation override, inch unit badge, and 1280×720 Options popover!)
        await submitCli(page, 'NEST');
        await page.waitForSelector('[data-testid="nest-add-files-btn"]', { timeout: 4000 });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

        const makeContrastDxf = (w, h, insunits = 4) =>
          [
            '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', String(insunits), '0', 'ENDSEC',
            '0', 'SECTION', '2', 'ENTITIES',
            '0', 'LWPOLYLINE', '8', '0', '90', '4', '70', '1',
            '10', '0', '20', '0', '10', String(w), '20', '0',
            '10', String(w), '20', String(h), '10', '0', '20', String(h),
            '0', 'ENDSEC', '0', 'EOF', '',
          ].join('\n');

        const files10 = Array.from({ length: 10 }, (_, idx) => ({
          name: `ui_part_${String(idx + 1).padStart(2, '0')}.dxf`,
          mimeType: 'application/dxf',
          buffer: Buffer.from(makeContrastDxf(idx === 9 ? 4 : 120 + idx * 12, idx === 9 ? 2 : 75, idx === 9 ? 1 : 4), 'utf8'),
        }));
        await page.locator('[data-testid="nest-file-input"]').setInputFiles(files10);
        await page.waitForSelector('[data-testid="nest-scope-files-only"]', { timeout: 10000 });
        await page.locator('[data-testid="nest-scope-files-only"]').click();
        await page.waitForFunction(
          () => document.querySelectorAll('[data-testid="nest-part-row"]').length === 10,
          null,
          { timeout: 10000 },
        );
        // Set Row 0 to rotation override (0° Lock) and Row 1 to Qty=0 (disabled row contrast probe!)
        await page.locator('[data-testid="nest-part-rot"][data-row="0"]').selectOption('0');
        await page.locator('[data-testid="nest-part-qty"][data-row="1"]').fill('0');
        await page.waitForFunction(
          () => {
            const btn = document.querySelector('[data-testid="nest-apply-btn"]');
            return btn && !btn.disabled && /Apply 9 Part/i.test(btn.textContent || '');
          },
          null,
          { timeout: 12000 },
        );

        const nestModal = await auditModalContrast(page, label, [
          { name: 'nest_header_meta', sel: '.nest-studio-modal .nest-header-meta', min: 4.5 },
          { name: 'nest_add_files_btn', sel: '.nest-studio-modal [data-testid="nest-add-files-btn"]', min: 4.5 },
          { name: 'nest_grid_header', sel: '.nest-studio-modal .nest-grid-table thead th', min: 4.5 },
          { name: 'nest_part_name', sel: '.nest-studio-modal .nest-part-name', min: 4.5 },
          { name: 'nest_disabled_row_name', sel: '.nest-studio-modal .nest-grid-row.disabled .nest-part-name', min: 4.5 },
          { name: 'nest_cell_input', sel: '.nest-studio-modal .nest-cell-input', min: 4.5 },
          { name: 'nest_disabled_qty_input', sel: '.nest-studio-modal .nest-grid-row.disabled .nest-cell-input', min: 4.5 },
          { name: 'nest_cell_select', sel: '.nest-studio-modal .nest-cell-select', min: 4.5 },
          { name: 'nest_cell_select_overridden', sel: '.nest-studio-modal .nest-cell-select.overridden', min: 4.5 },
          { name: 'nest_status_pill_ok', sel: '.nest-studio-modal .nest-status-pill.ok', min: 4.5 },
          { name: 'nest_status_pill_muted', sel: '.nest-studio-modal .nest-status-pill.muted', min: 4.5 },
          { name: 'nest_unit_tag', sel: '.nest-studio-modal .nest-tag.unit', min: 4.5 },
          { name: 'nest_kpi_val', sel: '.nest-studio-modal .nest-kpi-val', min: 4.5 },
          { name: 'nest_status_text', sel: '.nest-studio-modal .nest-status-text', min: 4.5 },
        ]);

        // Verify layout at 1280×720 with Options popover closed AND open (must never overflow or crush preview!)
        const prevVp = page.viewportSize();
        await page.setViewportSize({ width: 1280, height: 720 });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const checkNestLayout = () =>
          page.evaluate(() => {
            const modal = document.querySelector('.nest-studio-modal');
            const partsPane = document.querySelector('.nest-parts-pane');
            const previewPane = document.querySelector('.nest-preview-pane');
            if (!modal || !partsPane || !previewPane) return 'Missing Nesting Studio split panes';
            const mr = modal.getBoundingClientRect();
            const pr = partsPane.getBoundingClientRect();
            const vr = previewPane.getBoundingClientRect();
            if (mr.width > window.innerWidth + 1 || mr.height > window.innerHeight + 1) {
              return `Nesting modal overflows viewport: ${Math.round(mr.width)}x${Math.round(mr.height)}`;
            }
            if (pr.width < 340 || vr.width < 340 || vr.height < 360) {
              return `Nesting panes cramped at 1280x720: parts=${Math.round(pr.width)}x${Math.round(pr.height)}, preview=${Math.round(vr.width)}x${Math.round(vr.height)}`;
            }
            return null;
          });
        const errClosed = await checkNestLayout();
        if (errClosed) nestModal.failures.push(`${label}/nest_layout_1280_closed: ${errClosed}`);
        await page.locator('[data-testid="nest-options-btn"]').click();
        await page.waitForSelector('#nest-advanced-drawer', { timeout: 3000 });
        const errOpen = await checkNestLayout();
        if (errOpen) nestModal.failures.push(`${label}/nest_layout_1280_options: ${errOpen}`);
        await page.keyboard.press('Escape'); // closes Options popover
        await page.keyboard.press('Escape'); // triggers discard confirm bar (files loaded)
        await page.keyboard.press('Escape'); // confirms close
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        if (prevVp) await page.setViewportSize(prevVp);

        return {
          results: [...chrome.results, ...optModal.results, ...feedbackModal.results, ...updateModal.results, ...fboxModal.results, ...v4Modal.results, ...nestModal.results],
          failures: [...chrome.failures, ...optModal.failures, ...feedbackModal.failures, ...updateModal.failures, ...fboxModal.failures, ...v4Modal.failures, ...nestModal.failures],
          elementsChecked: chrome.elementsChecked + optModal.elementsChecked + feedbackModal.elementsChecked + updateModal.elementsChecked + fboxModal.elementsChecked + v4Modal.elementsChecked + nestModal.elementsChecked,
        };
      };

      const darkAudit = await auditOneTheme('dark');
      const darkPx = await sampleCanvasPixel();

      // Toggle Light theme via topbar theme button
      await page.locator('.cad-topbar-right .qat-btn', { hasText: /Light|Dark/ }).first().click();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

      const lightAudit = await auditOneTheme('light');
      const lightPx = await sampleCanvasPixel();

      const pxDelta = Math.abs(darkPx[0] - lightPx[0]) + Math.abs(darkPx[1] - lightPx[1]) + Math.abs(darkPx[2] - lightPx[2]);
      assert(pxDelta > 150, `Theme toggle Dark->Light did not repaint canvas background (dark=${JSON.stringify(darkPx)}, light=${JSON.stringify(lightPx)})`);

      const allFailures = [...darkAudit.failures, ...lightAudit.failures];
      assert(allFailures.length === 0, `WCAG AA (4.5:1) contrast failures detected:\n  - ${allFailures.join('\n  - ')}`);
      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected browser errors in Theme/Contrast audit');

      await context.close();
      return {
        darkProbesChecked: darkAudit.results.length,
        darkElementsChecked: darkAudit.elementsChecked,
        darkMinContrast: Math.min(...darkAudit.results.map((r) => r.ratio)),
        lightProbesChecked: lightAudit.results.length,
        lightElementsChecked: lightAudit.elementsChecked,
        lightMinContrast: Math.min(...lightAudit.results.map((r) => r.ratio)),
        canvasThemeDeltaRgb: pxDelta,
      };
    });

    await runner.test('7.6 Bidirectional Command-Ribbon Learning Hints — Contrast, Zero-Shift & Opt-Out', async () => {
      const { context, page, guards } = await openUiPage(browser, srv.baseUrl, { width: 1440, height: 900 });

      // Measure baseline CLI prompt position before Ribbon click (verify zero horizontal layout shift)
      const promptBefore = await page.locator('[data-testid="cli-prompt"]').boundingBox();
      assert(promptBefore, 'cli-prompt bounding box missing');

      // Click Line on Ribbon -> verify bold-prefix hint appears without shifting cli-prompt
      await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Line$/ }).first().click();
      await page.waitForSelector('[data-testid="cli-command-hint"]', { timeout: 3000 });
      const hintMeta = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="cli-command-hint"]');
        const aliasEl = el?.querySelector('.cli-cmd-hint-alias');
        return {
          cmd: el?.getAttribute('data-hint-cmd'),
          text: (el?.textContent || '').replace(/\s+/g, ' ').trim(),
          aliasText: (aliasEl?.textContent || '').trim(),
          title: el?.getAttribute('title') || '',
        };
      });
      assert(hintMeta.cmd === 'LINE', `Expected hint cmd LINE, got ${JSON.stringify(hintMeta)}`);
      assert(hintMeta.aliasText === 'L', `Expected bold alias 'L', got ${JSON.stringify(hintMeta)}`);
      assert(/Line/.test(hintMeta.text), `Expected 'Line' in hint text, got ${JSON.stringify(hintMeta)}`);

      const promptAfter = await page.locator('[data-testid="cli-prompt"]').boundingBox();
      assert(promptAfter && Math.abs(promptAfter.x - promptBefore.x) <= 1, `cli-prompt shifted horizontally when hint appeared (${promptBefore.x} -> ${promptAfter?.x})`);

      // Audit WCAG AA >= 4.5:1 contrast on .cli-cmd-hint-text and .cli-cmd-hint-alias in BOTH dark & light themes
      const checkHintContrast = async (themeLabel) => {
        return page.evaluate((label) => {
          const parseRgba = (str) => {
            const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i.exec(str || '');
            if (!m) return null;
            return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
          };
          const composite = (fg, bg) => ({
            r: fg.r * fg.a + bg.r * (1 - fg.a),
            g: fg.g * fg.a + bg.g * (1 - fg.a),
            b: fg.b * fg.a + bg.b * (1 - fg.a),
            a: 1,
          });
          const effectiveBg = (el) => {
            const stack = [];
            let cur = el;
            while (cur && cur.nodeType === 1) {
              const c = parseRgba(getComputedStyle(cur).backgroundColor);
              if (c && c.a > 0) stack.push(c);
              cur = cur.parentElement;
            }
            let out = { r: label === 'light' ? 248 : 13, g: label === 'light' ? 250 : 17, b: label === 'light' ? 252 : 23, a: 1 };
            for (let i = stack.length - 1; i >= 0; i--) out = composite(stack[i], out);
            return out;
          };
          const lum = (c) => {
            const ch = [c.r, c.g, c.b].map((v) => {
              const s = v / 255;
              return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
            });
            return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
          };
          const contrast = (c1, c2) => (Math.max(lum(c1), lum(c2)) + 0.05) / (Math.min(lum(c1), lum(c2)) + 0.05);
          const sels = ['.cli-cmd-hint-text', '.cli-cmd-hint-alias'];
          const ratios = {};
          for (const sel of sels) {
            const el = document.querySelector(sel);
            if (!el) throw new Error(`Missing ${sel} in ${label} theme`);
            const bg = effectiveBg(el);
            const fgRaw = parseRgba(getComputedStyle(el).color);
            const fg = fgRaw.a < 1 ? composite(fgRaw, bg) : fgRaw;
            ratios[sel] = contrast(fg, bg);
          }
          return ratios;
        }, themeLabel);
      };

      const darkRatios = await checkHintContrast('dark');
      assert(darkRatios['.cli-cmd-hint-text'] >= 4.5 && darkRatios['.cli-cmd-hint-alias'] >= 4.5, `Dark hint contrast below 4.5:1: ${JSON.stringify(darkRatios)}`);

      // Switch to Light theme and verify hint contrast
      await page.locator('.cad-topbar-right .qat-btn', { hasText: /Light|Dark/ }).first().click();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const lightRatios = await checkHintContrast('light');
      assert(lightRatios['.cli-cmd-hint-text'] >= 4.5 && lightRatios['.cli-cmd-hint-alias'] >= 4.5, `Light hint contrast below 4.5:1: ${JSON.stringify(lightRatios)}`);

      // Medium viewport (760px) MUST keep cli-input usable (>= 60px), F2 inside viewport, and zero horizontal overflow
      await page.setViewportSize({ width: 760, height: 800 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const medMetrics = await page.evaluate(() => {
        const row = document.querySelector('.cli-input-row');
        const input = document.querySelector('[data-testid="cli-input"]');
        const f2 = document.querySelector('[data-testid="cli-history-toggle"]');
        const hint = document.querySelector('[data-testid="cli-command-hint"]');
        const vw = window.innerWidth;
        return {
          rowOverflow: row ? row.scrollWidth - row.clientWidth : 999,
          inputWidth: input ? input.getBoundingClientRect().width : 0,
          f2Right: f2 ? f2.getBoundingClientRect().right : 9999,
          hintVisible: Boolean(hint && getComputedStyle(hint).display !== 'none'),
          vw,
        };
      });
      assert(
        medMetrics.hintVisible && medMetrics.inputWidth >= 60 && medMetrics.f2Right <= medMetrics.vw + 1 && medMetrics.rowOverflow <= 1,
        `Medium viewport (760px) CLI crowding detected: ${JSON.stringify(medMetrics)}`,
      );

      // Narrow viewport (<= 720px) MUST hide .cli-cmd-hint so CLI input stays usable
      await page.setViewportSize({ width: 680, height: 800 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const narrowHidden = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="cli-command-hint"]');
        return !el || getComputedStyle(el).display === 'none';
      });
      assert(narrowHidden, 'Expected .cli-cmd-hint to hide cleanly on narrow viewports (<= 720px)');
      await page.setViewportSize({ width: 1440, height: 900 });

      // prefers-reduced-motion: reduce MUST disable spotlight CSS animation
      await page.keyboard.press('Escape');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const cliInput = page.locator('[data-testid="cli-input"]');
      await cliInput.click();
      await cliInput.fill('line');
      await cliInput.press('Enter');
      await page.waitForFunction(
        () => document.querySelector('[data-ribbon-cmd="LINE"]')?.getAttribute('data-cli-highlight') === 'spotlight',
        null,
        { timeout: 2000 },
      );
      const reducedAnim = await page.evaluate(() => {
        const btn = document.querySelector('[data-ribbon-cmd="LINE"]');
        return btn ? getComputedStyle(btn).animationName : '';
      });
      assert(reducedAnim === 'none', `Expected animationName === "none" under prefers-reduced-motion: reduce, got "${reducedAnim}"`);
      await page.emulateMedia({ reducedMotion: 'no-preference' });

      // Settings toggle persists opt-out across reload and suppresses BOTH Direction A & Direction B
      await page.keyboard.press('Escape');
      await page.locator('[data-testid="ribbon-settings"]').click();
      await page.waitForSelector('[data-testid="settings-command-hints-toggle"]', { timeout: 3000 });
      await page.locator('[data-testid="settings-command-hints-toggle"]').uncheck();
      await page.locator('.modal-footer .btn-primary').click();
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

      await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Line$/ }).first().click();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      assert((await page.locator('[data-testid="cli-command-hint"]').count()) === 0, 'Hint still appeared after disabling in Settings!');

      // Direction A must also stay quiet when disabled
      await page.keyboard.press('Escape');
      await cliInput.click();
      await cliInput.fill('line');
      await page.waitForTimeout(300);
      assert(
        (await page.evaluate(() => document.querySelector('[data-ribbon-cmd="LINE"]')?.getAttribute('data-cli-highlight'))) === null,
        'CLI->Ribbon highlight still appeared after disabling in Settings!',
      );
      await page.keyboard.press('Escape');

      // Reload page to confirm opt-out persists in localStorage
      await page.reload({ waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: true });
      await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Line$/ }).first().click();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      assert((await page.locator('[data-testid="cli-command-hint"]').count()) === 0, 'Hint opt-out did not persist across reload!');

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected browser errors in Learning Hints UX audit');
      await context.close();
      return {
        darkMinRatio: Math.min(darkRatios['.cli-cmd-hint-text'], darkRatios['.cli-cmd-hint-alias']),
        lightMinRatio: Math.min(lightRatios['.cli-cmd-hint-text'], lightRatios['.cli-cmd-hint-alias']),
        narrowHidden,
      };
    });
    await runner.test('7.7 Selection prompts and themed native dialog controls', async () => {
      const { context, page, guards } = await openUiPage(browser, srv.baseUrl);
      try {
        await page.locator('[data-testid="ribbon-settings"]').click();
        await page.getByTestId('settings-preview-features-toggle').check();
        await page.locator('.modal-footer .btn-primary').click();

        const prompt = page.getByTestId('cli-prompt');
        const cli = page.getByTestId('cli-input');
        for (const [command, instruction] of [['MOVE', /select objects/i], ['SUBTRACT', /click the shape to cut FROM/i]]) {
          await submitCli(page, command);
          assert(instruction.test(await prompt.innerText()), `${command} should ask the user to select an object`);
          assert(!await cli.getAttribute('placeholder'), `${command} must not suggest entering a point while selecting objects`);
          await page.keyboard.press('Escape');
        }
        await submitCli(page, 'LINE');
        assert(/coordinate/i.test(await cli.getAttribute('placeholder') ?? ''), 'Point entry still needs its CLI hint');
        await page.keyboard.press('Escape');

        // The app theme should control native widget chrome even on a light OS.
        await page.emulateMedia({ colorScheme: 'light' });
        const themeToggle = page.getByTitle('Toggle Dark/Light Canvas Theme');
        for (const [width, height] of [[1280, 720], [1920, 1080]]) {
          await page.setViewportSize({ width, height });
          for (const theme of ['dark', 'light']) {
            await submitCli(page, 'GRADIENT');
            await page.locator('.cli-options button', { hasText: /Colours & angle/ }).click();
            const dialog = page.getByRole('dialog');
            const color = dialog.getByLabel('Colour 1');
            const native = await color.evaluate((el) => {
              const style = getComputedStyle(el);
              const [red, green, blue] = style.backgroundColor.match(/\d+/g).map(Number);
              return { scheme: style.colorScheme, brightness: (red + green + blue) / 3 };
            });
            assert(native.scheme === theme, `Native color input should follow the ${theme} app theme at ${width}px`);
            assert(theme === 'dark' ? native.brightness < 128 : native.brightness > 128,
              `Native color picker frame has the wrong background in ${theme} mode at ${width}px`);
            await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
            await page.keyboard.press('Escape');
            await themeToggle.click();
          }
        }
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          'Unexpected browser errors in Selection prompts and native theme audit');
        return { selectionPrompts: 2, nativeThemeChecks: 4 };
      } finally {
        await context.close();
      }
    });

    // 7.8 Feedback dialog: the current drawing (.f2d) and the original opened file are presented as
    // 2 versions of ONE drawing (user report D2D-20261211-4F76B5), EN + DA, no duplicate attach.
    await runner.test('7.8 Feedback attachments: one "Your drawing" group (current vs original), EN/DA, per-tab originals, failed-open file, byte-checked no double-attach', async () => {
      const fixture = path.join(REPO_ROOT, 'test-lab', 'corpus', 'public', 'dxf', 'r12-ac1009-sample.dxf');
      const otherFile = path.join(REPO_ROOT, 'test-lab', 'corpus', 'public', 'dxf', 'r09-ac1004-entities.dxf');
      // Use the small Wave 1 DWG for tab ownership. Rendering the rich R14 example
      // can block the Windows CI browser before it can show the feedback dialog.
      const dwgFixture = path.join(REPO_ROOT, 'test-lab', 'corpus', 'public', 'dwg', 'r11-ac1009-entities-2d.dwg');
      const waitForDrawing = async (target, name) => {
        try {
          await target.locator('.doc-tab.active', { hasText: name }).waitFor({ timeout: 15000 });
        } catch (err) {
          const log = await target.locator('.cli-history .cli-log-line').allTextContents();
          throw new Error(`Opening ${name}: ${log.slice(-3).join(' | ')} — ${err.message}`);
        }
      };
      const readGroup = (page) => page.evaluate(() => {
        const g = document.querySelector('[data-testid="feedback-drawing-group"]');
        const card = document.querySelector('.modal-card');
        const labelText = (id) => document.querySelector(`[data-testid="${id}"]`)?.closest('label')?.querySelector('strong')?.textContent?.trim() ?? null;
        const orig = document.querySelector('[data-testid="feedback-opt-original"]');
        return {
          mode: g?.getAttribute('data-mode') ?? null,
          isFieldset: g?.tagName === 'FIELDSET',
          legend: g?.querySelector('legend')?.textContent?.trim() ?? null,
          currentLabel: labelText('feedback-opt-drawing'),
          originalLabel: labelText('feedback-opt-original'),
          originalFile: orig?.closest('label')?.querySelector('code')?.textContent?.trim() ?? null,
          currentFile: document.querySelector('[data-testid="feedback-opt-drawing"]')?.closest('label')?.querySelector('code')?.textContent?.trim() ?? null,
          copyNote: document.querySelector('[data-testid="feedback-drawing-copy-note"]')?.textContent?.trim() ?? null,
          activeTab: document.querySelector('.doc-tab.active')?.textContent?.trim() ?? '',
          originalInGroup: Boolean(orig && g?.contains(orig)),
          originalDescribedBy: orig?.getAttribute('aria-describedby') ?? null,
          originalHint: document.querySelector('[data-testid="feedback-original-hint"]')?.textContent?.trim() ?? null,
          attachBtn: document.querySelector('[data-testid="feedback-attach-file"]')?.textContent?.trim() ?? null,
          hOverflow: card ? card.scrollWidth > card.clientWidth + 1 : true,
        };
      });
      const openFeedback = async (page) => {
        await submitCli(page, 'FEEDBACK');
        await page.getByTestId('feedback-description').waitFor({ timeout: 4000 });
      };
      // With an extra file attached, Esc first asks "Discard your feedback?" (discard guard, test 7.22): the caller
      // says when that question is expected, and it must appear exactly then.
      const closeFeedback = async (page, { expectDiscard = false } = {}) => {
        await page.keyboard.press('Escape');
        if (expectDiscard) {
          await page.getByTestId('feedback-discard-confirm').waitFor({ timeout: 3000 });
          await page.getByTestId('feedback-discard-yes').click();
        }
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
      };

      // EN — blank drawing (no original file) → exactly one clearly worded option
      const { context, page, guards } = await openUiPage(browser, srv.baseUrl, { width: 1280, height: 720 });
      let en;
      try {
        await openFeedback(page);
        const single = await readGroup(page);
        assert(single.mode === 'single' && single.isFieldset && single.legend === 'Your drawing',
          `Blank drawing should show a single "Your drawing" option: ${JSON.stringify(single)}`);
        assert(single.originalLabel === null, 'No "original file" option without an opened source file');
        assert(/as it looks in Desk2D now/i.test(single.currentLabel ?? ''), `Current drawing label unclear: ${single.currentLabel}`);
        // bank-f-039: name the file really attached (a fresh Desk2D .f2d copy) and say it is not the tab's own file.
        assert(/^drawing-.+\.f2d$/.test(single.currentFile ?? ''), `Current drawing must show the attached file name: ${single.currentFile}`);
        const singleTabName = /([^\s]+\.(?:dwg|dxf|f2d))/i.exec(single.activeTab)?.[1] ?? '';
        assert(singleTabName && (single.copyNote ?? '').includes(`“${singleTabName}”`) && /Desk2D file \(\.f2d\)/.test(single.copyNote ?? ''),
          `Single option must say it is a Desk2D .f2d copy of the tab's file: ${JSON.stringify(single)}`);
        assert(/another file/i.test(single.attachBtn ?? ''), `Extra-file button must read "another file": ${single.attachBtn}`);
        await closeFeedback(page);

        // EN — opened DXF → 2 versions of the same drawing, grouped, distinct labels
        await page.setInputFiles('[data-testid="file-open-input"]', fixture);
        await waitForDrawing(page, 'r12-ac1009-sample.dxf');
        await openFeedback(page);
        await page.getByTestId('feedback-opt-original').waitFor({ timeout: 8000 });
        en = await readGroup(page);
        assert(en.mode === 'two-versions' && /2 versions of the same drawing/i.test(en.legend ?? ''),
          `Opened file should group current + original as 2 versions: ${JSON.stringify(en)}`);
        assert(en.originalInGroup, 'Original-file option must live inside the "Your drawing" group');
        assert(en.currentLabel !== en.originalLabel, 'Current and original labels must differ');
        assert(/original file you opened \(unchanged DXF\)/i.test(en.originalLabel ?? ''), `Original label unclear: ${en.originalLabel}`);
        assert(/import or split/i.test(en.originalHint ?? '') && en.originalDescribedBy === 'feedback-original-hint',
          `Original option needs its linked recommendation hint: ${JSON.stringify(en)}`);
        assert(!en.hOverflow, 'Feedback dialog overflows horizontally at 1280x720');

        // Council R1: a DIFFERENT file with the same name and size is NOT the open drawing — it must attach as an extra file
        assert(!(await page.getByTestId('feedback-opt-original').isChecked()), 'Original file must stay opt-in (unchecked by default)');
        const lookAlike = Buffer.from(fs.readFileSync(fixture));
        lookAlike[Math.floor(lookAlike.length / 2)] ^= 0x01;
        await page.setInputFiles('.feedback-extra-row input[type="file"]', { name: 'r12-ac1009-sample.dxf', mimeType: 'application/dxf', buffer: lookAlike });
        await page.locator('[data-testid="feedback-file-tag"]').first().waitFor({ timeout: 4000 });
        assert(await page.locator('[data-testid="feedback-file-tag"]').count() === 1, 'Same name + size but different bytes must attach as an extra file');
        assert(!(await page.getByTestId('feedback-opt-original').isChecked()), 'A look-alike file must not tick "original file"');
        await page.locator('[data-testid="feedback-file-tag"] button').first().click();
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="feedback-file-tag"]').length === 0, null, { timeout: 3000 });

        // Re-attaching the open drawing via "+ Attach another file" ticks the original instead of duplicating it
        await page.setInputFiles('.feedback-extra-row input[type="file"]', fixture);
        await page.getByTestId('feedback-paste-notice').waitFor({ timeout: 4000 });
        assert(await page.getByTestId('feedback-opt-original').isChecked(), 'Same-file attach should tick "original file"');
        assert(await page.locator('[data-testid="feedback-file-tag"]').count() === 0, 'Open drawing must not be attached twice as an extra file');
        await page.setInputFiles('.feedback-extra-row input[type="file"]', otherFile);
        await page.locator('[data-testid="feedback-file-tag"]').first().waitFor({ timeout: 4000 });
        assert(await page.locator('[data-testid="feedback-file-tag"]').count() === 1, 'A different file should still attach as an extra file');
        await closeFeedback(page, { expectDiscard: true });

        // Multi-tab: each tab offers ONLY its own opened file (user-test R1 bug: a DXF tab was paired with a
        // DWG opened later in another tab; a blank tab offered another tab's DWG as "2 versions").
        await page.setInputFiles('[data-testid="file-open-input"]', dwgFixture);
        await waitForDrawing(page, path.basename(dwgFixture));
        await openFeedback(page);
        await page.getByTestId('feedback-opt-original').waitFor({ timeout: 8000 });
        const dwgTab = await readGroup(page);
        assert(dwgTab.originalFile === path.basename(dwgFixture) && /unchanged DWG/.test(dwgTab.originalLabel ?? ''),
          `DWG tab should offer its own DWG: ${JSON.stringify(dwgTab)}`);
        await closeFeedback(page);
        await page.locator('.doc-tab', { hasText: 'r12-ac1009-sample.dxf' }).click();
        await openFeedback(page);
        await page.getByTestId('feedback-opt-original').waitFor({ timeout: 8000 });
        const dxfTab = await readGroup(page);
        assert(dxfTab.originalFile === 'r12-ac1009-sample.dxf' && dxfTab.currentFile === 'drawing-r12-ac1009-sample.f2d',
          `Switching back to the DXF tab must pair it with its own DXF, not the DWG: ${JSON.stringify(dxfTab)}`);
        await closeFeedback(page);
        await page.locator('.cad-doc-tabs-actions .doc-tab-add:not(.doc-tab-menu-btn)').click();
        await openFeedback(page);
        const blankTab = await readGroup(page);
        assert(blankTab.mode === 'single' && blankTab.originalLabel === null,
          `A new blank tab must not offer another tab's opened file: ${JSON.stringify(blankTab)}`);
        await closeFeedback(page);

        // Council R1: a file whose import FAILS has no tab — it must still be offered (opt-in) as its own option
        const tabsBeforeFail = await page.locator('.doc-tab').count();
        await page.setInputFiles('[data-testid="file-open-input"]', {
          name: 'broken-sample.dwg',
          mimeType: 'application/octet-stream',
          buffer: Buffer.from('This is not a DWG file. '.repeat(40)),
        });
        // setInputFiles only dispatches the change event. Wait for the asynchronous reader to finish.
        await page.locator('.cli-history .cli-log-line', { hasText: 'Could not open "broken-sample.dwg"' }).first()
          .waitFor({ state: 'attached', timeout: 15000 });
        await openFeedback(page);
        await page.getByTestId('feedback-opt-failed-open').waitFor({ timeout: 8000 });
        const failedRow = await page.evaluate(() => {
          const input = document.querySelector('[data-testid="feedback-opt-failed-open"]');
          const g = document.querySelector('[data-testid="feedback-drawing-group"]');
          return {
            file: input?.closest('label')?.querySelector('code')?.textContent?.trim() ?? null,
            label: input?.closest('label')?.querySelector('strong')?.textContent?.trim() ?? null,
            checked: input?.checked ?? null,
            inDrawingGroup: Boolean(input && g?.contains(input)),
            hint: document.querySelector('[data-testid="feedback-failed-open-hint"]')?.textContent?.trim() ?? null,
          };
        });
        assert(failedRow.file === 'broken-sample.dwg' && failedRow.label === 'The file that failed to open',
          `Failed import should be offered as "The file that failed to open": ${JSON.stringify(failedRow)}`);
        assert(failedRow.checked === false && !failedRow.inDrawingGroup && /reproduce the import error/i.test(failedRow.hint ?? ''),
          `Failed-open option must be opt-in, outside "Your drawing", with a hint: ${JSON.stringify(failedRow)}`);
        assert(await page.locator('.doc-tab').count() === tabsBeforeFail, 'A failed import must not create a tab');
        await closeFeedback(page);

        // Council R2: picking BOTH offered files in one selection ticks BOTH options (nothing silently dropped)
        await page.locator('.doc-tab', { hasText: 'r12-ac1009-sample.dxf' }).click();
        await openFeedback(page);
        await page.getByTestId('feedback-opt-failed-open').waitFor({ timeout: 8000 });
        await page.setInputFiles('.feedback-extra-row input[type="file"]', [
          { name: 'r12-ac1009-sample.dxf', mimeType: 'application/dxf', buffer: fs.readFileSync(fixture) },
          { name: 'broken-sample.dwg', mimeType: 'application/octet-stream', buffer: Buffer.from('This is not a DWG file. '.repeat(40)) },
        ]);
        await page.getByTestId('feedback-paste-notice').waitFor({ timeout: 4000 });
        assert(await page.getByTestId('feedback-opt-original').isChecked() && await page.getByTestId('feedback-opt-failed-open').isChecked(),
          'Selecting the open file and the failed file together must tick both options');
        assert(await page.locator('[data-testid="feedback-file-tag"]').count() === 0, 'Neither offered file may be duplicated as an extra file');
        assert(/already offered above/.test(await page.getByTestId('feedback-paste-notice').textContent() ?? ''), 'Combined notice expected');
        await closeFeedback(page);
        // The next successful open clears it
        await page.setInputFiles('[data-testid="file-open-input"]', otherFile);
        await waitForDrawing(page, 'r09-ac1004-entities.dxf');
        await openFeedback(page);
        await page.getByTestId('feedback-opt-original').waitFor({ timeout: 8000 });
        assert(await page.getByTestId('feedback-opt-failed-open').count() === 0, 'A later successful open should clear the failed-file option');
        await closeFeedback(page);

        // Council R2: the dedicated Import PDF picker keeps the same bookkeeping (failed → offered; success → original + cleared)
        await page.setInputFiles('[data-testid="pdf-import-input"]', {
          name: 'broken-sample.pdf',
          mimeType: 'application/pdf',
          buffer: Buffer.from('%PDF-1.4 this is not a real PDF '.repeat(20)),
        });
        // setInputFiles only dispatches the change event. Wait for the asynchronous reader to finish.
        await page.locator('.cli-history .cli-log-line', { hasText: 'PDFIMPORT error:' }).first()
          .waitFor({ state: 'attached', timeout: 15000 });
        await openFeedback(page);
        await page.getByTestId('feedback-opt-failed-open').waitFor({ timeout: 8000 });
        assert((await page.locator('[data-testid="feedback-opt-failed-open"]').locator('xpath=ancestor::label//code').textContent())?.trim() === 'broken-sample.pdf',
          'A failed Import PDF should be offered as the file that failed to open');
        await closeFeedback(page);
        await page.setInputFiles('[data-testid="pdf-import-input"]', path.join(REPO_ROOT, 'test-lab', 'corpus', 'public', 'pdf', 'flange.pdf'));
        // Page and scale are asked first (pdf-import-side-01).
        await page.getByTestId('pdf-import-dialog').waitFor({ state: 'visible', timeout: 15000 });
        await page.getByTestId('pdf-import-ok').click();
        const fill = page.getByTestId('fill-import-dialog');
        await fill.waitFor({ state: 'visible', timeout: 15000 });
        assert(await fill.locator('input[value="fills"]').isChecked(), 'A drawing keeps the PDF fills by default');
        await fill.getByTestId('fill-import-ok').click();
        await page.locator('.doc-tab.active', { hasText: 'flange.pdf' }).waitFor({ timeout: 20000 });
        await openFeedback(page);
        await page.getByTestId('feedback-opt-original').waitFor({ timeout: 8000 });
        const pdfTab = await readGroup(page);
        assert(pdfTab.originalFile === 'flange.pdf' && /unchanged PDF/.test(pdfTab.originalLabel ?? ''),
          `Import PDF tab should offer its own PDF: ${JSON.stringify(pdfTab)}`);
        assert(await page.getByTestId('feedback-opt-failed-open').count() === 0, 'A successful Import PDF should clear the failed-file option');
        await closeFeedback(page);
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          'Unexpected browser errors in feedback attachment audit (EN)');
      } finally {
        await context.close();
      }

      // DA — same flow with Danish UI language
      const daContext = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      await daContext.addInitScript(() => { try { localStorage.setItem('desk2d_ui_language_v1', 'da'); } catch { /* ignore */ } });
      const daPage = await daContext.newPage();
      const daGuards = await attachDesk2dPageGuards(daPage);
      let da;
      try {
        await daPage.goto(srv.baseUrl + '/', { waitUntil: 'load' });
        await waitForDesk2dReady(daPage, { requireTestHooks: true });
        await daPage.setInputFiles('[data-testid="file-open-input"]', fixture);
        await waitForDrawing(daPage, 'r12-ac1009-sample.dxf');
        await openFeedback(daPage);
        await daPage.getByTestId('feedback-opt-original').waitFor({ timeout: 8000 });
        da = await readGroup(daPage);
        assert(da.mode === 'two-versions' && da.legend === 'Din tegning — 2 versioner af samme tegning',
          `Danish grouping heading missing: ${JSON.stringify(da)}`);
        assert(/den originale fil, du åbnede \(uændret DXF\)/i.test(da.originalLabel ?? ''), `Danish original label unclear: ${da.originalLabel}`);
        assert(/anden fil/i.test(da.attachBtn ?? ''), `Danish extra-file button must read "anden fil": ${da.attachBtn}`);
        assert(!da.hOverflow, 'Danish feedback dialog overflows horizontally at 1280x720');
        await closeFeedback(daPage);
        assert(daGuards.telemetry.pageErrors.length === 0 && daGuards.telemetry.consoleErrors.length === 0,
          'Unexpected browser errors in feedback attachment audit (DA)');
      } finally {
        await daContext.close();
      }
      return { en: { legend: en?.legend, current: en?.currentLabel, original: en?.originalLabel }, da: { legend: da?.legend } };
    });

    // 7.24 Integration of 7.8 + 7.21: the in-tool Feedback layer gets the same attachments as the global dialog —
    // the active tab's own original file ("2 versions"), the failed-open file (opt-in) and EN/DA labels.
    await runner.test('7.24 Contextual Feedback attachments: tab original as 2 versions, failed-open file, Danish labels inside Nesting', async () => {
      const fixture = path.join(REPO_ROOT, 'test-lab', 'corpus', 'public', 'dxf', 'r12-ac1009-sample.dxf');
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      await ctx.addInitScript(() => { try { localStorage.setItem('desk2d_ui_language_v1', 'da'); } catch { /* ignore */ } });
      const page = await ctx.newPage();
      const guards = await attachDesk2dPageGuards(page);
      try {
        await page.goto(srv.baseUrl + '/', { waitUntil: 'load' });
        await waitForDesk2dReady(page, { requireTestHooks: true });
        await page.setInputFiles('[data-testid="file-open-input"]', fixture);
        await page.locator('.doc-tab.active', { hasText: 'r12-ac1009-sample.dxf' }).waitFor({ timeout: 15000 });
        // A failed import keeps its file for a report; the DXF tab stays active.
        await page.setInputFiles('[data-testid="file-open-input"]', {
          name: 'broken-sample.dwg',
          mimeType: 'application/octet-stream',
          buffer: Buffer.from('This is not a DWG file. '.repeat(40)),
        });
        await page.locator('.doc-tab', { hasText: 'r12-ac1009-sample.dxf' }).click();
        await submitCli(page, 'NEST');
        await page.waitForSelector('[data-testid="nest-apply-btn"]', { timeout: 4000 });
        await page.locator('.modal-card [data-testid="ctx-feedback-btn"]').click();
        const overlay = page.getByTestId('ctx-feedback-overlay');
        await overlay.waitFor({ timeout: 3000 });
        await overlay.getByTestId('feedback-opt-original').waitFor({ timeout: 8000 });
        await overlay.getByTestId('feedback-opt-failed-open').waitFor({ timeout: 15000 });
        const view = await page.evaluate(() => {
          const ov = document.querySelector('[data-testid="ctx-feedback-overlay"]');
          const card = ov?.querySelector('.modal-card');
          const g = ov?.querySelector('[data-testid="feedback-drawing-group"]');
          const code = (id) => ov?.querySelector(`[data-testid="${id}"]`)?.closest('label')?.querySelector('code')?.textContent?.trim() ?? null;
          return {
            mode: g?.getAttribute('data-mode') ?? null,
            legend: g?.querySelector('legend')?.textContent?.trim() ?? null,
            original: code('feedback-opt-original'),
            failed: code('feedback-opt-failed-open'),
            failedChecked: ov?.querySelector('[data-testid="feedback-opt-failed-open"]')?.checked ?? null,
            context: ov?.querySelector('[data-testid="feedback-context"]')?.textContent ?? '',
            hOverflow: card ? card.scrollWidth > card.clientWidth + 1 : true,
          };
        });
        assert(view.mode === 'two-versions' && view.legend === 'Din tegning — 2 versioner af samme tegning',
          `In-tool Feedback should group the tab's drawing as 2 versions in Danish: ${JSON.stringify(view)}`);
        assert(view.original === 'r12-ac1009-sample.dxf', `In-tool Feedback must offer the active tab's own original: ${JSON.stringify(view)}`);
        assert(view.failed === 'broken-sample.dwg' && view.failedChecked === false,
          `In-tool Feedback must offer the failed-open file, unticked: ${JSON.stringify(view)}`);
        assert(/Nesting/.test(view.context) && !view.hOverflow, `Tool context note / fit at 1280x720: ${JSON.stringify(view)}`);
        // Nothing typed: Esc closes only the feedback layer, the tool stays open.
        await page.keyboard.press('Escape');
        await overlay.waitFor({ state: 'detached', timeout: 3000 });
        assert(await page.locator('[data-testid="nest-apply-btn"]').count() === 1, 'Nesting must stay open after closing its Feedback layer');
        await page.keyboard.press('Escape');
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          'Unexpected browser errors in contextual feedback attachment test');
        return view;
      } finally {
        await ctx.close();
      }
    });

    // 7.21 Contextual "⚑ Feedback" inside a tool dialog (D2D-20261211-C98E74): accessible button, stacked dialog with
    // ARIA + focus trap, fits 1280x720 & 1920x1080, AA contrast in both themes, discard guard and Esc order overlay -> tool.
    await runner.test('7.21 Contextual tool Feedback: accessible name, stacked aria-modal dialog, Tab trap, fit, contrast, discard guard & Esc order', async () => {
      const { context, page, guards } = await openUiPage(browser, srv.baseUrl, { width: 1280, height: 720 });
      try {
        const themeToggle = page.getByTitle('Toggle Dark/Light Canvas Theme');
        const contrastFailures = [];
        const checks = [];
        for (const [width, height] of [[1280, 720], [1920, 1080]]) {
          await page.setViewportSize({ width, height });
          for (const theme of ['dark', 'light']) {
            await submitCli(page, 'NEST');
            await page.waitForSelector('[data-testid="nest-apply-btn"]', { timeout: 4000 });
            const btn = page.locator('.modal-card [data-testid="ctx-feedback-btn"]');
            assert((await btn.count()) === 1, 'Nesting Studio header must show exactly one contextual Feedback button');
            const name = (await btn.getAttribute('aria-label')) || '';
            assert(/^Feedback on Nesting Studio$/.test(name) && /Feedback/.test(await btn.innerText()), `Feedback button accessible name: "${name}"`);
            assert((await btn.getAttribute('aria-haspopup')) === 'dialog', 'Feedback button must announce that it opens a dialog');
            const btnContrast = await auditModalContrast(page, theme, [{ name: 'ctx_feedback_btn', sel: '.modal-card [data-testid="ctx-feedback-btn"]', min: 4.5 }]);
            contrastFailures.push(...btnContrast.failures);

            await btn.focus();
            await page.keyboard.press('Enter');
            const overlay = page.getByTestId('ctx-feedback-overlay');
            await overlay.waitFor({ timeout: 3000 });
            const state = await page.evaluate(() => {
              const ov = document.querySelector('[data-testid="ctx-feedback-overlay"]');
              const card = ov?.querySelector('.modal-card');
              const r = card?.getBoundingClientRect();
              const titleId = card?.getAttribute('aria-labelledby');
              const nestCards = Array.from(document.querySelectorAll('.modal-card')).filter((c) => !ov?.contains(c));
              const top = r ? document.elementFromPoint(r.left + r.width / 2, r.top + 12) : null;
              return {
                role: card?.getAttribute('role'),
                ariaModal: card?.getAttribute('aria-modal'),
                title: titleId ? document.getElementById(titleId)?.textContent : null,
                focusInside: Boolean(card?.contains(document.activeElement)),
                activeTestId: document.activeElement?.getAttribute('data-testid'),
                onTop: Boolean(top && card?.contains(top)),
                fits: r ? r.top >= -1 && r.left >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 : false,
                toolStillMounted: nestCards.length === 1 && Boolean(document.querySelector('[data-testid="nest-apply-btn"]')),
                contextText: card?.querySelector('[data-testid="feedback-context"]')?.textContent || '',
              };
            });
            assert(state.role === 'dialog' && state.ariaModal === 'true', `Context feedback dialog ARIA: ${JSON.stringify(state)}`);
            assert(state.title === 'Feedback on Nesting Studio', `Dialog must be labelled by its "Feedback on <tool>" title, got "${state.title}"`);
            assert(state.focusInside && state.activeTestId === 'feedback-description', `Focus must start in the description box: ${JSON.stringify(state)}`);
            assert(state.onTop && state.fits, `Context feedback must sit on top and fit ${width}x${height}: ${JSON.stringify(state)}`);
            assert(state.toolStillMounted, 'Nesting Studio must stay mounted (no lost work) under the feedback dialog');
            assert(/Nesting Studio/.test(state.contextText), `Dialog must show the tool context, got "${state.contextText}"`);
            const ovContrast = await auditModalContrast(page, theme, [{ name: 'feedback_context_note', sel: '[data-testid="feedback-context"]', min: 4.5 }]);
            contrastFailures.push(...ovContrast.failures);

            // A tool moving focus later (e.g. Nesting focusing its Qty cell after an async import) must not pull focus
            // behind the overlay, and typing must never edit the covered tool.
            const sheetBefore = await page.locator('[data-testid="nest-sheet-w"]').inputValue();
            await page.evaluate(() => document.querySelector('[data-testid="nest-sheet-w"]')?.focus());
            const refocused = await page.evaluate(() => Boolean(document.querySelector('[data-testid="ctx-feedback-overlay"] .modal-card')?.contains(document.activeElement)));
            assert(refocused, 'Focus moved behind the contextual feedback dialog by the tool was not taken back');
            await page.keyboard.type('9');
            assert((await page.locator('[data-testid="nest-sheet-w"]').inputValue()) === sheetBefore, 'Typing in the feedback dialog changed the covered Nesting sheet width');
            // Same when the last focused control became disabled meanwhile (Send is disabled while sending): no submit,
            // the button is focused and disabled the way the dialog does it, then the tool steals focus.
            await page.evaluate(() => {
              const send = document.querySelector('[data-testid="ctx-feedback-overlay"] [data-testid="feedback-submit"]');
              send?.focus();
              send?.setAttribute('disabled', '');
              document.querySelector('[data-testid="nest-sheet-w"]')?.focus();
            });
            const refocusedFromDisabled = await page.evaluate(() => Boolean(document.querySelector('[data-testid="ctx-feedback-overlay"] .modal-card')?.contains(document.activeElement)));
            await page.keyboard.type('9');
            await page.evaluate(() => document.querySelector('[data-testid="ctx-feedback-overlay"] [data-testid="feedback-submit"]')?.removeAttribute('disabled'));
            assert(refocusedFromDisabled, 'Focus was lost to the covered tool when the remembered feedback control was disabled');
            assert((await page.locator('[data-testid="nest-sheet-w"]').inputValue()) === sheetBefore, 'Typing after a disabled-control focus steal changed the covered Nesting sheet width');

            // Tab / Shift+Tab never leave the feedback dialog (the tool's own focus trap must not steal focus).
            for (let i = 0; i < 40; i++) await page.keyboard.press('Tab');
            for (let i = 0; i < 7; i++) await page.keyboard.press('Shift+Tab');
            const trapped = await page.evaluate(() => Boolean(document.querySelector('[data-testid="ctx-feedback-overlay"] .modal-card')?.contains(document.activeElement)));
            assert(trapped, 'Tab focus escaped the contextual feedback dialog');

            // Typed text: Esc asks "Discard your feedback?" (alertdialog, Keep editing focused, Tab stays in it, AA
            // contrast); Esc on that question keeps editing with the text intact.
            await page.getByTestId('feedback-description').fill('Sheet size is not remembered.');
            await page.keyboard.press('Escape');
            const confirm = page.getByTestId('feedback-discard-confirm');
            await confirm.waitFor({ timeout: 2000 });
            const conf = await page.evaluate(() => {
              const c = document.querySelector('[data-testid="feedback-discard-confirm"]');
              return {
                role: c?.getAttribute('role'),
                label: c ? document.getElementById(c.getAttribute('aria-labelledby') || '')?.textContent : null,
                focus: document.activeElement?.getAttribute('data-testid'),
              };
            });
            assert(conf.role === 'alertdialog' && conf.label === 'Discard your feedback?' && conf.focus === 'feedback-discard-keep',
              `Discard confirmation ARIA/focus wrong: ${JSON.stringify(conf)}`);
            const confContrast = await auditModalContrast(page, theme, [
              { name: 'discard_title', sel: '.feedback-discard-card h4', min: 4.5 },
              { name: 'discard_text', sel: '.feedback-discard-card p', min: 4.5 },
            ]);
            contrastFailures.push(...confContrast.failures);
            for (let i = 0; i < 5; i++) await page.keyboard.press('Tab');
            const inConfirm = await page.evaluate(() => Boolean(document.querySelector('[data-testid="feedback-discard-confirm"]')?.contains(document.activeElement)));
            assert(inConfirm, 'Tab left the "Discard your feedback?" question');
            await page.keyboard.press('Escape');
            await confirm.waitFor({ state: 'detached', timeout: 2000 });
            assert((await overlay.count()) === 1 && (await page.getByTestId('feedback-description').inputValue()) === 'Sheet size is not remembered.',
              'Esc on the discard question must keep editing with the text intact');
            await page.getByTestId('feedback-description').fill('');

            // Esc #1 (nothing typed) closes only the feedback dialog; focus returns to the tool's Feedback button.
            await page.keyboard.press('Escape');
            await overlay.waitFor({ state: 'detached', timeout: 3000 });
            await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'ctx-feedback-btn', null, { timeout: 2000 });
            assert((await page.locator('[data-testid="nest-apply-btn"]').count()) === 1, 'Esc on the feedback dialog must not close Nesting Studio');
            // Esc #2 closes the tool as usual.
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
            checks.push(`${width}x${height}/${theme}`);
            await themeToggle.click();
          }
        }
        assert(contrastFailures.length === 0, `Contextual feedback contrast failures: ${contrastFailures.join('; ')}`);
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          'Unexpected browser errors in contextual feedback audit');
        return { checks };
      } finally {
        await context.close();
      }
    });

    // 7.22 Discard guard on the normal (global) FEEDBACK dialog: empty -> Esc / backdrop close at once; typed ->
    // Esc, backdrop and ✕ ask "Discard your feedback?" (Keep editing / Discard); Cancel discards deliberately.
    await runner.test('7.22 Feedback discard guard: Esc, backdrop & ✕ ask before losing typed text; Cancel and empty dialog close at once', async () => {
      const { context, page, guards } = await openUiPage(browser, srv.baseUrl, { width: 1280, height: 720 });
      try {
        const open = async () => {
          await page.getByTestId('ribbon-feedback').click();
          await page.getByTestId('feedback-description').waitFor({ timeout: 3000 });
        };
        const closed = () => page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        const confirm = page.getByTestId('feedback-discard-confirm');
        const backdropClick = () => page.mouse.click(8, 360);

        await open();
        await page.keyboard.press('Escape');
        await closed();
        await open();
        await backdropClick();
        await closed();

        await open();
        await page.getByTestId('feedback-description').fill('Hatch preview flickers.');
        await page.keyboard.press('Escape');
        await confirm.waitFor({ timeout: 2000 });
        assert((await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === 'feedback-discard-keep', 'Keep editing must be focused');
        await page.getByTestId('feedback-discard-keep').click();
        await confirm.waitFor({ state: 'detached', timeout: 2000 });
        await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'feedback-description', null, { timeout: 2000 });
        assert((await page.getByTestId('feedback-description').inputValue()) === 'Hatch preview flickers.', 'Keep editing lost the text');

        await backdropClick();
        await confirm.waitFor({ timeout: 2000 });
        // A mouse click must not drop focus to <body>: Keep editing stays focused and Tab/Shift+Tab stay in the question.
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        assert((await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === 'feedback-discard-keep',
          'Keep editing must keep focus after a backdrop click');
        for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
          await page.keyboard.press(key);
          const inside = await page.evaluate(() => Boolean(document.querySelector('[data-testid="feedback-discard-confirm"]')?.contains(document.activeElement)));
          assert(inside, `${key} left the "Discard your feedback?" question in the global dialog`);
        }
        // Clicking the question's own text must not move focus off its buttons (Shift+Tab escaped the modal before).
        await page.locator('#feedback-discard-desc').click();
        for (const key of ['Shift+Tab', 'Shift+Tab', 'Tab']) {
          await page.keyboard.press(key);
          const inside = await page.evaluate(() => Boolean(document.querySelector('[data-testid="feedback-discard-confirm"]')?.contains(document.activeElement)));
          assert(inside, `${key} after clicking the question text left the "Discard your feedback?" question`);
        }
        await page.keyboard.press('Escape');
        await confirm.waitFor({ state: 'detached', timeout: 2000 });
        assert((await page.locator('.modal-card').count()) === 1, 'Esc on the discard question closed the dialog');

        await page.locator('.modal-card .modal-header button[aria-label="Close"]').click();
        await confirm.waitFor({ timeout: 2000 });
        await page.getByTestId('feedback-discard-yes').click();
        await closed();

        await open();
        assert((await page.getByTestId('feedback-description').inputValue()) === '', 'Discarded text came back on reopen');
        await page.getByTestId('feedback-description').fill('Deliberately cancelled.');
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
        await closed();

        // Email only and attachment only also count as input; removing the last attachment makes the dialog empty again.
        await open();
        await page.getByPlaceholder(/name@example\.com/).fill('someone@example.invalid');
        await page.keyboard.press('Escape');
        await confirm.waitFor({ timeout: 2000 });
        await page.getByTestId('feedback-discard-yes').click();
        await closed();
        await open();
        await page.locator('.feedback-extra-row input[type="file"]').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic note') });
        await page.getByTestId('feedback-file-tag').waitFor({ timeout: 3000 });
        await page.keyboard.press('Escape');
        await confirm.waitFor({ timeout: 2000 });
        await page.keyboard.press('Escape');
        await confirm.waitFor({ state: 'detached', timeout: 2000 });
        await page.getByRole('button', { name: 'Remove note.txt' }).click();
        await page.getByTestId('feedback-file-tag').waitFor({ state: 'detached', timeout: 2000 });
        await page.keyboard.press('Escape');
        await closed();

        // Esc / backdrop / ✕ while "Sending…" neither ask nor close (nothing would be lost); when the (mocked,
        // local-only) send succeeds, focus moves to "Back to …". Nothing leaves the machine: this route answers it.
        await page.route('**/api/feedback**', async (route) => {
          await new Promise((r) => setTimeout(r, 700));
          await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"id":"TEST-0000","delivered":true}' });
        });
        await open();
        await page.getByTestId('feedback-description').fill('Mocked send while asking.');
        await page.getByRole('button', { name: /^Send (Bug Report|Feature Request)$/ }).click();
        // No email typed: "Add your email?" comes first (7.32); this case sends anonymously on purpose.
        await page.getByTestId('feedback-email-send-anyway').click();
        await page.keyboard.press('Escape');
        await backdropClick();
        await page.locator('.modal-card .modal-header button[aria-label="Close"]').click();
        assert((await confirm.count()) === 0 && (await page.locator('.modal-card').count()) === 1,
          'While sending, Esc/backdrop/✕ must neither ask nor close');
        await page.getByTestId('feedback-success').waitFor({ timeout: 5000 });
        await page.waitForFunction(() => {
          const card = document.querySelector('.modal-card');
          const a = document.activeElement;
          return Boolean(card && a?.getAttribute('data-testid') === 'feedback-success-back' && !card.querySelector('[inert]'));
        }, null, { timeout: 2000 }).catch(async (err) => {
          const st = await page.evaluate(() => ({ active: document.activeElement?.outerHTML.slice(0, 120), inert: Boolean(document.querySelector('.modal-card [inert]')) }));
          throw new Error(`After a send succeeds, focus must move to the success screen's Back button and nothing stay inert: ${JSON.stringify(st)} (${err.message})`);
        });
        await page.keyboard.press('Escape');
        await closed();

        // Same in the in-tool layer (its own key/focus host): Send → Esc while sending → success → "Back to Nesting
        // Studio" is focused; it returns to the tool, which is still open.
        await submitCli(page, 'NEST');
        await page.getByTestId('nest-apply-btn').waitFor({ timeout: 4000 });
        await page.getByTestId('ctx-feedback-btn').click();
        const layer = page.getByTestId('ctx-feedback-overlay');
        // Fast repeated Esc (ask → keep editing → ask) must leave focus on Keep editing, never on Discard.
        await layer.getByTestId('feedback-description').fill('Mocked send from Nesting.');
        await page.evaluate(() => {
          for (let i = 0; i < 3; i++) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        assert((await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === 'feedback-discard-keep',
          'Fast repeated Esc must leave focus on Keep editing');
        await page.keyboard.press('Escape');
        await confirm.waitFor({ state: 'detached', timeout: 2000 });
        await layer.getByRole('button', { name: /^Send (Bug Report|Feature Request)$/ }).click();
        await layer.getByTestId('feedback-email-send-anyway').click();
        await page.keyboard.press('Escape');
        assert((await confirm.count()) === 0 && (await layer.count()) === 1, 'While sending, Esc must neither ask nor close the in-tool layer');
        await layer.getByTestId('feedback-success').waitFor({ timeout: 5000 });
        await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'feedback-success-back'
          && !document.querySelector('[data-testid="ctx-feedback-overlay"] [inert]'), null, { timeout: 2000 });
        await page.keyboard.press('Enter');
        await layer.waitFor({ state: 'detached', timeout: 3000 });
        assert((await page.getByTestId('nest-apply-btn').count()) === 1, 'Nesting Studio must stay open after the in-tool feedback was sent');
        await page.keyboard.press('Escape');
        await closed();
        await page.unroute('**/api/feedback**');
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected browser errors in discard guard test');
        return 'empty Esc/backdrop close; typed Esc/backdrop/✕ ask; Keep editing & Esc keep text; Discard & Cancel close';
      } finally {
        await context.close();
      }
    });

    // 7.23 The global Feedback dialog returns focus to whatever opened it — mouse or keyboard — without breaking the
    // CAD keyboard flow (typed letters still go to the command line); other dialogs keep the CAD-first rule.
    await runner.test('7.23 Feedback returns focus to its trigger (mouse, keyboard, CLI), safe fallback, other dialogs unchanged', async () => {
      const { context, page, guards } = await openUiPage(browser, srv.baseUrl, { width: 1280, height: 720 });
      try {
        const fb = page.getByTestId('ribbon-feedback');
        const closed = () => page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        const raf2 = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const active = () => page.evaluate(() => ({
          id: document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.tagName,
          ring: Boolean(document.activeElement?.matches(':focus-visible')),
        }));
        const openByMouse = async () => {
          await fb.click();
          await page.getByTestId('feedback-description').waitFor({ timeout: 3000 });
        };

        // Mouse open → Cancel / ✕ / empty backdrop / Esc: focus back on ⚑ Feedback.
        for (const how of ['Cancel', 'Close', 'backdrop', 'Escape']) {
          await openByMouse();
          if (how === 'backdrop') await page.mouse.click(8, 360);
          else if (how === 'Escape') await page.keyboard.press('Escape');
          else await page.locator('.modal-card').getByRole('button', { name: how, exact: true }).click();
          await closed();
          await raf2();
          const a = await active();
          assert(a.id === 'ribbon-feedback', `After ${how}, focus should return to ⚑ Feedback, got ${JSON.stringify(a)}`);
          if (how !== 'Escape') assert(!a.ring, `After a mouse ${how}, ⚑ Feedback must not show a focus ring`);
        }
        // CAD flow intact after a mouse close: Enter is handled by the CAD Enter (repeat last command) path, not by
        // activating the focused ⚑ button, and a typed letter goes to the command line.
        await openByMouse();
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
        await closed();
        await raf2();
        await page.evaluate(() => {
          window.__d2dEnterSeen = null;
          window.addEventListener('keydown', (e) => { if (e.key === 'Enter') window.__d2dEnterSeen = { prevented: e.defaultPrevented }; }, { once: true });
        });
        await page.keyboard.press('Enter');
        await raf2();
        const enterSeen = await page.evaluate(() => window.__d2dEnterSeen);
        assert(enterSeen?.prevented === true, `Enter after a mouse close must go to the CAD Enter handler, not the ⚑ button: ${JSON.stringify(enterSeen)}`);
        assert((await page.locator('.modal-feedback').count()) === 0, 'Enter after a mouse close must not reopen Feedback');
        if (await page.locator('.modal-card').count()) {
          await page.keyboard.press('Escape');
          await closed();
        }
        await openByMouse();
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
        await closed();
        await raf2();
        await page.keyboard.press('z');
        const cli = await page.evaluate(() => ({ id: document.activeElement?.getAttribute('data-testid'), v: document.querySelector('[data-testid="cli-input"]')?.value }));
        assert(cli.id === 'cli-input' && cli.v === 'z', `Typed letter after closing Feedback must reach the command line: ${JSON.stringify(cli)}`);
        await page.getByTestId('cli-input').fill('');
        await page.keyboard.press('Escape');

        // Mouse open + Esc close (the usual CAD dismiss): Enter still goes to the CAD Enter path (Wave 0 contract).
        await openByMouse();
        await page.keyboard.press('Escape');
        await closed();
        await raf2();
        await page.evaluate(() => {
          window.__d2dEnterSeen = null;
          window.addEventListener('keydown', (e) => { if (e.key === 'Enter') window.__d2dEnterSeen = { prevented: e.defaultPrevented }; }, { once: true });
        });
        await page.keyboard.press('Enter');
        await raf2();
        assert((await page.evaluate(() => window.__d2dEnterSeen))?.prevented === true, 'Mouse-opened Feedback closed with Esc: Enter must not re-click ⚑');
        assert((await page.locator('.modal-feedback').count()) === 0, 'Mouse-opened Feedback closed with Esc: Enter must not reopen it');
        if (await page.locator('.modal-card').count()) {
          await page.keyboard.press('Escape');
          await closed();
        }
        // Enter repeated the last CAD command — cancel it so the next steps start idle.
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');

        // The mark survives a window blur (browser hands focus back) and goes when focus really leaves the button.
        await openByMouse();
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
        await closed();
        await raf2();
        const mark = () => page.evaluate(() => document.querySelector('[data-testid="ribbon-feedback"]').hasAttribute('data-d2d-pointer-focus'));
        assert(await mark(), 'Mouse close should mark ⚑ for the CAD keyboard contract');
        await page.evaluate(() => document.querySelector('[data-testid="ribbon-feedback"]').dispatchEvent(new FocusEvent('blur')));
        assert(await mark(), 'A blur while ⚑ keeps focus (window switch) must not drop the mark');
        await page.keyboard.press('Tab');
        await raf2();
        assert(!(await mark()), 'The mark must go when focus leaves ⚑');
        // WCAG 2.1.1: once the mark is gone, a keyboard user who returns to ⚑ activates it with Enter as usual.
        await page.keyboard.press('Shift+Tab');
        await raf2();
        assert((await active()).id === 'ribbon-feedback', 'Shift+Tab should return to ⚑ Feedback');
        await page.keyboard.press('Enter');
        await page.getByTestId('feedback-description').waitFor({ timeout: 3000 });
        await page.keyboard.press('Escape');
        await closed();
        // Space with the mark present goes to the CAD path too (no re-click).
        await openByMouse();
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
        await closed();
        await raf2();
        await page.keyboard.press(' ');
        await raf2();
        assert((await page.locator('.modal-feedback').count()) === 0, 'Space after a mouse close must not reopen Feedback');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');

        // Keyboard open from ⚑ Feedback → Esc: focus back with a visible ring.
        await fb.focus();
        await page.keyboard.press('Enter');
        await page.getByTestId('feedback-description').waitFor({ timeout: 3000 });
        await page.keyboard.press('Escape');
        await closed();
        await raf2();
        const kb = await active();
        assert(kb.id === 'ribbon-feedback' && kb.ring, `Keyboard close should return a visible focus to ⚑ Feedback: ${JSON.stringify(kb)}`);
        assert(!(await mark()), 'A keyboard-opened Feedback must not mark ⚑ (Enter activates it as usual)');

        // Opened from the command line → focus back in the command line.
        await submitCli(page, 'FEEDBACK');
        await page.getByTestId('feedback-description').waitFor({ timeout: 3000 }).catch(async (err) => {
          const st = await page.evaluate(() => ({
            modal: document.querySelector('.modal-card')?.textContent?.slice(0, 120),
            cli: document.querySelector('[data-testid="cli-input"]')?.value,
            active: document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.tagName,
            log: Array.from(document.querySelectorAll('.cli-history-line, .cli-log-line, .cli-history div')).slice(-4).map((n) => n.textContent),
          }));
          throw new Error(`FEEDBACK from the command line did not open: ${JSON.stringify(st)} (${err.message.split('\n')[0]})`);
        });
        await page.keyboard.press('Escape');
        await closed();
        await raf2();
        assert((await active()).id === 'cli-input', 'FEEDBACK typed in the command line should return focus there');

        // Trigger no longer rendered → safe fallback to the command line, never to the hidden button.
        await openByMouse();
        await page.evaluate(() => { document.querySelector('[data-testid="ribbon-feedback"]').style.display = 'none'; });
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
        await closed();
        await raf2();
        assert((await active()).id === 'cli-input', `A hidden trigger must fall back to the command line, got ${JSON.stringify(await active())}`);
        await page.evaluate(() => { document.querySelector('[data-testid="ribbon-feedback"]').style.display = ''; });
        await page.keyboard.press('Escape');
        // Same for a trigger that is visibility:hidden or disabled (focus() would silently fail on both).
        for (const how of ['visibility', 'disabled']) {
          await openByMouse();
          await page.evaluate((h) => {
            const b = document.querySelector('[data-testid="ribbon-feedback"]');
            if (h === 'visibility') b.style.visibility = 'hidden';
            else b.disabled = true;
          }, how);
          await page.getByRole('button', { name: 'Cancel', exact: true }).click();
          await closed();
          await raf2();
          const got = await active();
          await page.evaluate(() => {
            const b = document.querySelector('[data-testid="ribbon-feedback"]');
            b.style.visibility = '';
            b.disabled = false;
          });
          assert(got.id === 'cli-input', `A ${how} trigger must fall back to the command line, got ${JSON.stringify(got)}`);
          await page.keyboard.press('Escape');
        }

        // Opened from inside Help ("⚑ Report Bug / Feature"): the real trigger is gone with Help, and the recent
        // ribbon click opened Help, not Feedback — so focus falls back to the command line, not to a stale control.
        await page.getByTestId('ribbon-help').click();
        await page.locator('.modal-card').getByRole('button', { name: /Report Bug \/ Feature/ }).click();
        await page.getByTestId('feedback-description').waitFor({ timeout: 3000 });
        await page.keyboard.press('Escape');
        await closed();
        await raf2();
        assert((await active()).id === 'cli-input', `Feedback opened from Help must fall back to the command line, got ${JSON.stringify(await active())}`);
        await page.keyboard.press('Escape');

        // Stale evidence: keyboard-open ⚑ → close, then at once open Feedback from a notice button that removes itself
        // (like the error banner's "Review & send…"). The gone button was the trigger → command line, not the old ⚑.
        await page.evaluate(() => {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = 'Review & send…';
          b.setAttribute('data-testid', 'd2d-test-notice-btn');
          b.style.cssText = 'position:fixed;left:420px;top:320px;z-index:99999';
          b.addEventListener('click', () => {
            b.remove();
            const cli = document.querySelector('input.cli-input');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(cli, 'FEEDBACK');
            cli.dispatchEvent(new Event('input', { bubbles: true }));
            cli.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
          });
          document.body.appendChild(b);
        });
        await fb.focus();
        await page.keyboard.press('Enter');
        await page.getByTestId('feedback-description').waitFor({ timeout: 3000 });
        await page.keyboard.press('Escape');
        await closed();
        await page.getByTestId('d2d-test-notice-btn').click();
        await page.getByTestId('feedback-description').waitFor({ timeout: 3000 });
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
        await closed();
        await raf2();
        const afterNotice = await active();
        assert(afterNotice.id === 'cli-input', `Feedback opened from a vanished notice button must fall back to the command line, got ${JSON.stringify(afterNotice)}`);
        await page.getByTestId('cli-input').fill('');
        await page.keyboard.press('Escape');

        // ⚑ clicked while the non-modal docked Parameters panel is open: the click is this Feedback's trigger.
        await submitCli(page, 'PARAMETERS');
        await page.locator('.modal-docked').waitFor({ timeout: 3000 });
        await openByMouse();
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
        await closed();
        await raf2();
        const dockedBack = await active();
        assert(dockedBack.id === 'ribbon-feedback', `Feedback opened beside the docked Parameters panel should return to ⚑: ${JSON.stringify(dockedBack)}`);
        await page.keyboard.press('Escape');

        // Other dialogs keep the CAD-first rule: a mouse-opened Help does not put focus back on the Ribbon button.
        await page.getByTestId('ribbon-help').click();
        await page.locator('.modal-card').waitFor({ timeout: 3000 });
        await page.keyboard.press('Escape');
        await closed();
        await raf2();
        assert((await active()).id !== 'ribbon-help', 'Mouse-opened Help must keep the CAD-first focus rule');
        // …and a keyboard-opened Help still gets focus back on its button, with a visible ring (unchanged).
        await page.getByTestId('ribbon-help').focus();
        await page.keyboard.press('Enter');
        await page.locator('.modal-card').waitFor({ timeout: 3000 });
        await page.keyboard.press('Escape');
        await closed();
        await raf2();
        const helpKb = await active();
        assert(helpKb.id === 'ribbon-help' && helpKb.ring, `Keyboard-opened Help should return focus to its button: ${JSON.stringify(helpKb)}`);

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected browser errors in focus-return test');
        return 'mouse (Cancel/✕/backdrop/Esc), keyboard and CLI openers get focus back; CLI typing intact; hidden trigger skipped; Help unchanged';
      } finally {
        await context.close();
      }
    });

    // 7.25 Status bar at 1280x800 in every UI language. Spanish wrapped Layout tabs, POLAR and the language picker
    // onto two lines here, and German and Turkish did so once a drawing with long coordinates was open.
    await runner.test('7.25 Status bar at 1280x800 in all 13 languages (empty + opened drawing): no wrapped, clipped or scrolled controls; layout tab, POLAR & language menu by mouse, keyboard and Escape', async () => {
      const { context, page, guards } = await openUiPage(browser, srv.baseUrl, { width: 1280, height: 800 });
      const LANGS = ['en', 'da', 'de', 'es', 'fr', 'it', 'nl', 'pl', 'pt', 'sv', 'no', 'tr', 'zh'];
      const audit = () => page.evaluate(() => {
        const bar = document.querySelector('[data-testid="statusbar"]');
        const barRect = bar.getBoundingClientRect();
        const label = (el) => el.textContent.trim().replace(/\s+/g, ' ');
        const leaves = Array.from(bar.querySelectorAll('button, span, div')).filter(
          (el) => el.textContent.trim() && el.offsetParent !== null && el.children.length === 0,
        );
        const wrapped = leaves.filter((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return new Set(Array.from(range.getClientRects()).filter((r) => r.width > 0).map((r) => Math.round(r.top))).size > 1;
        }).map(label);
        const clipped = Array.from(bar.querySelectorAll('button')).filter((el) => el.offsetParent !== null).filter((el) => {
          const r = el.getBoundingClientRect();
          return el.scrollWidth > el.clientWidth + 1 || r.right > barRect.right + 0.5 || r.left < barRect.left - 0.5 || r.height > 21.5;
        }).map(label);
        const tabs = bar.querySelector('.space-tabs');
        return {
          wrapped,
          clipped,
          tabsScroll: tabs.scrollWidth > tabs.clientWidth + 1,
          barOverflow: bar.scrollWidth > bar.clientWidth + 1,
          barHeight: Math.round(barRect.height),
          text: bar.innerText.replace(/\s+/g, ' ').slice(0, 200),
        };
      });
      const setLang = async (code) => {
        await submitCli(page, `LANGUAGE ${code}`);
        await page.waitForFunction(
          (c) => (document.querySelector('[data-testid="lang-toggle-btn"]')?.textContent || '').trim().startsWith(c),
          code.toUpperCase(),
          { timeout: 5000 },
        );
      };
      const failures = [];
      const check = async (state) => {
        for (const code of LANGS) {
          await setLang(code);
          const a = await audit();
          if (a.wrapped.length || a.clipped.length || a.tabsScroll || a.barOverflow || a.barHeight > 29) {
            failures.push(`${state}/${code}: ${JSON.stringify(a)}`);
          }
        }
      };
      try {
        await check('empty');
        // An opened drawing: 1500 objects far from the origin give the longest coordinate and selection read-out.
        const base = { type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
        const entities = Array.from({ length: 1500 }, (_, i) => {
          const x = -98000 + (i % 50) * 400;
          const y = -88000 + Math.floor(i / 50) * 400;
          return { ...base, id: `l${i}`, p1: { x, y }, p2: { x: x + 300, y: y + 300 } };
        });
        const doc = { format: 'Free2dCad', schemaVersion: 4, document: { name: 'statusbar-1280', entities, constraints: [], settings: { units: 'mm' } } };
        await page.setInputFiles('[data-testid="file-open-input"]', {
          name: 'statusbar-1280.f2d',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify(doc)),
        });
        await page.waitForFunction(() => /1500/.test(document.querySelector('[data-testid="status-sel-badge"]')?.textContent || ''), null, { timeout: 8000 });
        const vp = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        await page.mouse.move(vp.x + 5, vp.y + vp.height - 5);
        await page.keyboard.press('Control+a');
        await page.waitForFunction(() => /1500/.test(document.querySelector('[data-testid="status-sel-badge"]')?.textContent || ''), null, { timeout: 3000 });
        await page.mouse.move(vp.x + 6, vp.y + vp.height - 6);
        await check('open');
        assert(failures.length === 0, `Status bar wraps or clips at 1280x800:\n${failures.join('\n')}`);

        // Spanish (the widest language): the controls still work by mouse and keyboard, and Escape closes the menu.
        await setLang('es');
        await page.keyboard.press('Escape');
        const layoutTab = page.locator('[data-testid="statusbar"] .space-tab').nth(1);
        await layoutTab.click();
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="statusbar"] .space-tab.active')[0]
          === document.querySelectorAll('[data-testid="statusbar"] .space-tab')[1], null, { timeout: 5000 });
        await page.getByTestId('space-tab-model').focus();
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('[data-testid="space-tab-model"]')?.classList.contains('active'), null, { timeout: 5000 });
        const polar = page.locator('[data-testid="statusbar"] .st-btn', { hasText: /^POLAR/ });
        const polarWas = await polar.evaluate((el) => el.classList.contains('on'));
        await polar.click();
        assert((await polar.evaluate((el) => el.classList.contains('on'))) !== polarWas, 'POLAR click did not toggle');
        // Keyboard user: reach POLAR with the keys (after a mouse click, Enter belongs to the command line,
        // lagpanel-fokus-01), then Enter toggles it.
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Tab');
        assert(await polar.evaluate((el) => el === document.activeElement), 'Shift+Tab, Tab must come back to POLAR');
        await page.keyboard.press('Enter');
        assert((await polar.evaluate((el) => el.classList.contains('on'))) === polarWas, 'POLAR Enter did not toggle back');
        const langBtn = page.getByTestId('lang-toggle-btn');
        await langBtn.focus();
        await page.keyboard.press('Enter');
        await page.getByTestId('lang-picker-popover').waitFor({ timeout: 3000 });
        const menuFits = await page.getByTestId('lang-picker-popover').evaluate((el) => {
          const r = el.getBoundingClientRect();
          return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
        });
        assert(menuFits, 'Language menu must fit the 1280x800 viewport');
        await page.keyboard.press('Escape');
        await page.getByTestId('lang-picker-popover').waitFor({ state: 'detached', timeout: 3000 });
        await langBtn.click();
        await page.getByTestId('lang-opt-da').click();
        await page.waitForFunction(() => (document.querySelector('[data-testid="lang-toggle-btn"]')?.textContent || '').trim().startsWith('DA'), null, { timeout: 5000 });
        const da = await audit();
        assert(!da.wrapped.length && !da.clipped.length && !da.tabsScroll, `Danish after the menu switch: ${JSON.stringify(da)}`);

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected browser errors in the status bar test');
        return `${LANGS.length} languages x (empty, open) at 1280x800 on one line; layout tab, POLAR and language menu by mouse, keyboard and Escape`;
      } finally {
        await context.close();
      }
    });

    // 7.26 A horizontal wheel or touchpad swipe that nothing inside the app uses must never reach the browser's
    // back gesture. On beta.33 a few leftward wheel steps over the status bar (layout tabs, toggles, coordinates)
    // navigated the page back, so a drawing without unsaved changes simply vanished. Each case gets a fresh page whose
    // history is the blank tab followed by the app, as for a user who opened /app/ from another page.
    await runner.test('7.26 Horizontal wheel/swipe never navigates back (status bar, ribbon, dialog); canvas wheel zoom & inner horizontal scrolling unchanged', async () => {
      const TESTER = [[400, 0], [400, 0], [-1200, 0], [0, 300]];
      const LEFT5 = Array.from({ length: 5 }, () => [-300, 0]);
      const failures = [];
      const notes = [];
      const wheelOver = async (page, selector, steps) => {
        const box = await page.locator(selector).first().boundingBox();
        assert(box && box.width > 0 && box.height > 0, `No visible target for ${selector}`);
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        for (const [dx, dy] of steps) {
          await page.mouse.move(x, y);
          await page.mouse.wheel(dx, dy);
          await page.waitForTimeout(400);
        }
        await page.waitForTimeout(1600); // beta.33 left the app about 0.9-1.9 s after the first leftward step
      };
      const stayed = async (page, url) => ({
        url: page.url(),
        app: await page.evaluate(() => Boolean(document.querySelector('.cad-app'))).catch(() => false),
        ok: page.url() === url,
      });
      const runCase = async (label, viewport, prepare, selector, steps, after) => {
        const { context, page, guards } = await openUiPage(browser, srv.baseUrl, viewport);
        try {
          const url = page.url();
          const hist = await page.evaluate(() => history.length);
          assert(hist >= 2, `${label}: the page needs a previous history entry to test the back gesture (history.length ${hist})`);
          await page.keyboard.press('Escape');
          const ctx = prepare ? await prepare(page) : null;
          await wheelOver(page, selector, steps);
          const s = await stayed(page, url);
          if (!s.ok || !s.app) {
            failures.push(`${label}: navigated to ${s.url} (app present ${s.app})`);
            return;
          }
          if (after) {
            const msg = await after(page, ctx);
            if (msg) notes.push(`${label}: ${msg}`);
          }
          assert(guards.telemetry.pageErrors.length === 0, `${label}: page errors ${JSON.stringify(guards.telemetry.pageErrors)}`);
        } catch (e) {
          failures.push(`${label}: ${e.message}`);
        } finally {
          await context.close();
        }
      };
      const at1280 = { width: 1280, height: 800 };

      // The tester's sequence and plain leftward steps over every part of the status bar.
      await runCase('status tabs, tester sequence', at1280, null, '[data-testid="statusbar"] .space-tabs', TESTER);
      await runCase('status tabs, 5 x left', at1280, null, '[data-testid="statusbar"] .space-tabs', LEFT5);
      await runCase('status toggles, 5 x left', at1280, null, '[data-testid="statusbar"] .status-toggles', LEFT5);
      await runCase('status coordinates, 5 x left', at1280, null, '[data-testid="statusbar"] .status-coords', LEFT5);

      // Over an open dialog: no back navigation, and the dialog stays open.
      await runCase('Help dialog, 5 x left', at1280, async (page) => {
        await page.keyboard.press('F1');
        await page.locator('.modal-card').waitFor({ timeout: 4000 });
      }, '.modal-card', LEFT5, async (page) => {
        assert(await page.locator('.modal-card').isVisible(), 'Help dialog closed by a horizontal wheel');
        return 'dialog still open';
      });

      // The canvas keeps its own wheel handling: it swallows a mostly horizontal wheel without moving the view
      // (computeWheelZoomFactor), and a vertical wheel still zooms.
      // A world point away from the cursor: a wheel zoom keeps the point under the cursor in place, and on a blank start
      // sheet (nybegynder-emne-02) that point is the origin.
      const origin = (page) => page.evaluate(() => window.__DESK2D_TEST__.worldToScreen(100, 100, 0));
      const moved = (p, q) => Math.abs(p.x - q.x) + Math.abs(p.y - q.y) > 0.5;
      await runCase('canvas, 5 x left', at1280, origin, '[data-testid="cad-viewport"]', LEFT5, async (page, before) => {
        const afterLeft = await origin(page);
        assert(!moved(before, afterLeft), `A horizontal wheel over the canvas moved the view: ${JSON.stringify({ before, afterLeft })}`);
        await wheelOver(page, '[data-testid="cad-viewport"]', [[0, -300]]);
        const zoomed = await origin(page);
        assert(moved(afterLeft, zoomed), `A vertical wheel over the canvas no longer zooms: ${JSON.stringify({ afterLeft, zoomed })}`);
        return 'horizontal wheel ignored, vertical wheel zooms';
      });

      // An inner horizontal scroller (the ribbon at a narrow window) still scrolls sideways with the wheel, and
      // wheeling back past its start does not leave the app.
      await runCase('narrow ribbon, right then 5 x left', { width: 900, height: 700 }, async (page) => {
        const sizes = await page.evaluate(() => {
          const el = document.querySelector('.cad-ribbon-strip');
          return { scroll: el.scrollWidth, client: el.clientWidth };
        });
        assert(sizes.scroll > sizes.client + 40, `The ribbon does not overflow at 900 px, so the inner-scroll check has nothing to scroll: ${JSON.stringify(sizes)}`);
        await wheelOver(page, '.cad-ribbon-strip', [[300, 0]]);
        const right = await page.evaluate(() => document.querySelector('.cad-ribbon-strip').scrollLeft);
        assert(right > 0, `A horizontal wheel no longer scrolls the overflowing ribbon (scrollLeft ${right})`);
        return right;
      }, '.cad-ribbon-strip', LEFT5, async (page, right) => {
        const left = await page.evaluate(() => document.querySelector('.cad-ribbon-strip').scrollLeft);
        assert(left === 0, `The ribbon did not scroll back to its start (scrollLeft ${right} -> ${left})`);
        return `scrollLeft ${right} -> ${left}`;
      });

      assert(failures.length === 0, `Horizontal wheel check failed in ${failures.length} of 7 cases: ${failures.join(' | ')}`);
      return `no back navigation in 7 cases; ${notes.join('; ')}`;
    });

    // 7.27 One-line client ID in the Feedback dialog (body in feedback-client-id.mjs so parallel branches do not collide here).
    await runner.test('7.27 Feedback client ID: one copyable line (EN/DA), fits 1280x720 & 900x700, keyboard Copy announced, AA contrast, same line in diagnostics', async () =>
      checkFeedbackClientIdDialog({ browser, baseUrl: srv.baseUrl, assert }));
    // 7.28 AI script help (AISCRIPT): absent from the browser edition; in the AI build labelled, inside the dock at
    // 1280x720, keyboard-first, and Esc stops a running request before it ever closes the console.
    await runner.test('7.28 AI script help: absent in the browser edition; labelled, fits 1280x720, keyboard focus & Esc order in the AI build', async () => {
      const notes = [];
      {
        const { context, page, guards } = await openUiPage(browser, srv.baseUrl, { width: 1280, height: 720 });
        try {
          await page.locator('[data-testid="ribbon-settings"]').click();
          await page.locator('[data-testid="settings-preview-features-toggle"]').check();
          await page.locator('.modal-footer .btn-primary').click();
          await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
          await submitCliAllowPreview(page, 'JSRUN');
          await page.waitForSelector('[data-testid="script-console"]', { timeout: 4000 });
          await page.waitForTimeout(300);
          assert(await page.locator('[data-testid="script-ai"]').count() === 0, 'Browser edition shows AI script help');
          assert(await page.locator('[data-ribbon-cmd="AISCRIPT"]').count() === 0, 'Browser edition has an AI Script button');
          await page.locator('[data-testid="script-editor"]').press('Escape');
          await submitCli(page, 'AISCRIPT');
          await page.waitForTimeout(300);
          assert(await page.locator('[data-testid="script-console"]').count() === 0, 'AISCRIPT opened something in the browser edition');
          assert(guards.telemetry.pageErrors.length === 0, 'Page error in the browser edition');
          notes.push('browser edition: no AI section, button or command');
        } finally {
          await context.close();
        }
      }
      verifyBuildManifestArtifacts(['v2-test']);
      const aiSrv = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v2-test') });
      try {
        const { context, page, guards } = await openUiPage(browser, aiSrv.baseUrl, { width: 1280, height: 720 });
        try {
          let hold = true;
          await page.route(new URL('/v1/chat/completions', aiSrv.baseUrl).href, (route) => {
            if (hold) return;
            return route.fulfill({ json: { choices: [{ message: { content: '```scr\nCIRCLE 0,0 5\n```' } }] } });
          });
          await page.locator('[data-testid="ribbon-settings"]').click();
          await page.locator('[data-testid="settings-preview-features-toggle"]').check();
          await page.locator('.modal-footer .btn-primary').click();
          await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
          await submitCli(page, 'AISCRIPT');
          await page.waitForSelector('[data-testid="script-ai-setup"]', { timeout: 5000 });
          await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'script-ai-request', null, { timeout: 3000 });
          const audit = async () => page.evaluate(() => {
            const dock = document.querySelector('[data-testid="script-console"]');
            const ai = document.querySelector('[data-testid="script-ai"]');
            const d = dock.getBoundingClientRect();
            const unlabeled = [...ai.querySelectorAll('button, input, select, textarea')].filter((el) => {
              const name = (el.getAttribute('aria-label') || el.innerText || '').trim() || (el.labels && el.labels.length ? el.labels[0].innerText.trim() : '');
              return !name;
            }).map((el) => el.outerHTML.slice(0, 80));
            const outside = [...ai.querySelectorAll('button, input, select, textarea, p, strong')].filter((el) => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && (r.left < d.left - 1 || r.right > d.right + 1 || r.right > window.innerWidth + 1);
            }).map((el) => el.outerHTML.slice(0, 80));
            const wrappedButtons = [...ai.querySelectorAll('.mini-btn')].filter((b) => b.getClientRects().length && b.scrollWidth > b.clientWidth + 1).map((b) => b.innerText);
            return { label: ai.getAttribute('aria-label'), unlabeled, outside, wrappedButtons, overflow: dock.scrollWidth > dock.clientWidth + 1, modal: document.querySelectorAll('.modal-card').length };
          });
          let a = await audit();
          assert(a.label && a.unlabeled.length === 0 && a.outside.length === 0 && a.wrappedButtons.length === 0 && !a.overflow && a.modal === 0,
            `Setup layout/labels: ${JSON.stringify(a)}`);
          await page.locator('[data-testid="script-ai-preset"]').selectOption('custom');
          await page.locator('[data-testid="script-ai-url"]').fill(aiSrv.baseUrl + '/v1');
          await page.locator('[data-testid="script-ai-model"]').fill('m');
          await page.locator('[data-testid="script-ai-model"]').press('Tab');
          await page.keyboard.press('Tab'); // Test connection -> Save
          assert(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')) === 'script-ai-save', 'Tab order does not reach Save');
          await page.keyboard.press('Enter');
          await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'script-ai-request', null, { timeout: 3000 });
          a = await audit();
          assert(a.unlabeled.length === 0 && a.outside.length === 0 && a.wrappedButtons.length === 0 && !a.overflow, `Request layout/labels: ${JSON.stringify(a)}`);
          // Keyboard: type and press Enter; Esc while the AI writes stops it and keeps the console.
          await page.keyboard.type('Draw a hole');
          await page.keyboard.press('Enter');
          await page.waitForSelector('[data-testid="script-ai-status"]', { timeout: 3000 });
          await page.keyboard.press('Escape');
          await page.waitForSelector('[data-testid="script-ai-note"]', { timeout: 3000 });
          assert(await page.locator('[data-testid="script-console"]').isVisible(), 'First Esc closed the console instead of stopping the AI');
          // Without a running request Esc closes the console (code and description kept).
          await page.locator('[data-testid="script-ai-request"]').press('Escape');
          await page.waitForFunction(() => !document.querySelector('[data-testid="script-console"]'), null, { timeout: 3000 });
          await submitCli(page, 'AISCRIPT');
          await page.waitForSelector('[data-testid="script-ai-request"]', { timeout: 4000 });
          assert(await page.locator('[data-testid="script-ai-request"]').inputValue() === 'Draw a hole', 'Description lost when the console closed');
          hold = false;
          await page.locator('[data-testid="script-ai-generate"]').click();
          await page.waitForSelector('[data-testid="script-ai-proposal"]', { timeout: 4000 });
          a = await audit();
          assert(a.unlabeled.length === 0 && a.outside.length === 0 && a.wrappedButtons.length === 0 && !a.overflow, `Suggestion layout/labels: ${JSON.stringify(a)}`);
          const run = await page.locator('[data-testid="script-ai-run"]').boundingBox();
          assert(run && run.y + run.height <= 720, `Run is below the window at 1280x720: ${JSON.stringify(run)}`);
          assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth)) === 0, 'Suggestion changed the drawing');
          assert(guards.telemetry.pageErrors.length === 0, 'Page error in the AI build');
          notes.push('AI build: labelled, fits 1280x720, focus to preset/description, Tab to Save, Enter writes, Esc stops then closes');
        } finally {
          await context.close();
        }
      } finally {
        await aiSrv.close();
      }
      return notes.join('; ');
    });

    // 7.29 Academy Mode (Preview): the command-video panel is labelled, keyboard-operable, AA contrast in Dark & Light,
    // docked beside the canvas at 1280x720 without covering the drawing, ribbon or command line, keeps focus in the
    // drawing and closes with Esc.
    await runner.test('7.29 Academy Mode panel: WCAG AA contrast (Dark/Light), names, aria-expanded, 24px targets, focus ring, Esc & fit at 1280x720', async () => {
      const failures = [];
      for (const theme of ['dark', 'light']) {
        const { context, page, guards, network } = await openUiPage(browser, srv.baseUrl, { width: 1280, height: 720 }, { academy: true });
        try {
          await page.evaluate(() => {
            localStorage.setItem('desk2d_show_preview_features_v1', '1');
            localStorage.setItem('desk2d_academy_mode_v1', '1');
            localStorage.removeItem('desk2d_academy_panel_collapsed_v1');
          });
          await page.reload({ waitUntil: 'load' });
          await waitForDesk2dReady(page, { requireTestHooks: true });
          const panel = page.locator('[data-testid="academy-panel"]');
          // Wait until the app has finished starting before the Esc below. With no key or click in its first 350 ms
          // the app opens Quick setup over the panel, and an Esc then closes Quick setup (the top dialog), not the
          // panel. A fast PC sent the Esc inside those 350 ms; a busy one did not, and ACADEMY (a toggle) then turned
          // the mode OFF. On this new profile Quick setup always opens: it is the sign that start-up is over. Close it
          // with Skip, not Esc: in the first frame after it appears its own Esc listener is not attached yet, and an
          // Esc would also reach the panel. If Quick setup does not open, carry on.
          const quickSetup = page.locator('#quick-setup');
          if (await quickSetup.waitFor({ state: 'visible', timeout: 15000 }).then(() => true, () => false)) {
            await quickSetup.getByRole('button', { name: 'Skip', exact: true }).click();
            await quickSetup.waitFor({ state: 'detached', timeout: 5000 });
          }
          await panel.waitFor({ state: 'visible', timeout: 15000 });
          // "Pop out by itself" (the standard view) starts folded after a reload and opens by itself only when Academy
          // is turned on or a command has a film (F-061). Open it from its strip, as a user would; the strip click does
          // not take the keyboard focus, so the Esc below still comes from outside the panel.
          if (await page.getByTestId('academy-expand').count()) await page.getByTestId('academy-expand').click();
          if (!(await page.getByTestId('academy-collapse').waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false))) {
            failures.push(`${theme}: the panel did not open from its strip, so the Esc below cannot be judged`);
            continue;
          }
          await page.keyboard.press('Escape');
          // The Esc, with nothing to cancel, must take the open panel out of the way. Either it closes the panel and
          // turns Academy Mode off (User Test R2-S2: ✕, Esc and View → Academy share one state), or it folds the panel
          // to its strip and keeps the mode on (F-061 User Test R1-2). An Esc that leaves the open panel as it was fails.
          const strayEsc = await page
            .waitForFunction(() => {
              const mode = localStorage.getItem('desk2d_academy_mode_v1');
              if (!document.querySelector('[data-testid="academy-panel"]')) return mode === '0' && 'closed';
              return mode === '1' && Boolean(document.querySelector('[data-testid="academy-expand"]')) && 'folded';
            }, null, { timeout: 5000 })
            .then((handle) => handle.jsonValue(), () => null);
          if (!strayEsc) {
            const seen = await page.evaluate(() => ({
              panel: document.querySelectorAll('[data-testid="academy-panel"]').length,
              folded: Boolean(document.querySelector('[data-testid="academy-expand"]')),
              mode: localStorage.getItem('desk2d_academy_mode_v1'),
            }));
            failures.push(`${theme}: Esc with nothing to cancel neither closed the panel (mode off) nor folded it (mode on): ${JSON.stringify(seen)}`);
            // Reopening below would only time out; the failure above is the finding.
            continue;
          }
          if (theme === 'light') {
            await page.locator('.cad-topbar-right .qat-btn', { hasText: /Light|Dark/ }).first().click();
          }
          const runAudit = (label, probes) => page.evaluate(({ label, probes }) => {
            const parse = (str) => {
              const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i.exec(str || '');
              return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] } : null;
            };
            const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
            const bgOf = (el) => {
              const stack = [];
              for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
                const c = parse(getComputedStyle(cur).backgroundColor);
                if (c && c.a > 0) stack.push(c);
              }
              let out = label === 'light' ? { r: 248, g: 250, b: 252, a: 1 } : { r: 13, g: 17, b: 23, a: 1 };
              for (let i = stack.length - 1; i >= 0; i--) out = over(stack[i], out);
              return out;
            };
            const lum = (c) => {
              const ch = [c.r, c.g, c.b].map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
              return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
            };
            const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
            const out = [];
            for (const sel of probes) {
              const el = document.querySelector(`[data-testid="academy-panel"] ${sel}`);
              if (!el) { out.push(`${label}: missing ${sel}`); continue; }
              const bg = bgOf(el);
              const fgRaw = parse(getComputedStyle(el).color);
              const fg = fgRaw.a < 1 ? over(fgRaw, bg) : fgRaw;
              const r = ratio(fg, bg);
              if (r < 4.5) out.push(`${label}: ${sel} contrast ${r.toFixed(2)}:1 < 4.5:1`);
            }
            const panelEl = document.querySelector('[data-testid="academy-panel"]');
            if (!(panelEl.getAttribute('aria-label') || '').trim()) out.push(`${label}: panel has no accessible name`);
            for (const b of panelEl.querySelectorAll('button')) {
              const name = (b.getAttribute('aria-label') || b.textContent || '').trim();
              const r = b.getBoundingClientRect();
              if (!name) out.push(`${label}: unlabelled button ${b.className}`);
              if (r.width < 24 || r.height < 24) out.push(`${label}: ${b.className} target ${Math.round(r.width)}x${Math.round(r.height)} < 24px`);
            }
            const collapse = panelEl.querySelector('[data-testid="academy-collapse"]');
            if (collapse?.getAttribute('aria-expanded') !== 'true') out.push(`${label}: fold button lacks aria-expanded=true`);
            const p = panelEl.getBoundingClientRect();
            const ribbon = document.querySelector('.cad-ribbon-strip')?.getBoundingClientRect();
            const cli = document.querySelector('[data-testid="cli-input"]')?.getBoundingClientRect();
            const canvas = document.querySelector('canvas.cad-canvas-overlay')?.getBoundingClientRect();
            if (p.right > innerWidth || p.bottom > innerHeight || p.left < 0 || p.top < 0) out.push(`${label}: panel outside the window`);
            if (ribbon && p.top < ribbon.bottom) out.push(`${label}: panel overlaps the ribbon`);
            if (cli && p.bottom > cli.top) out.push(`${label}: panel overlaps the command line`);
            // Docked beside the drawing (User Test r1 B1/B2): never on top of the canvas.
            if (canvas && p.left < canvas.right - 1) out.push(`${label}: panel overlaps the canvas (${Math.round(p.left)} < ${Math.round(canvas.right)})`);
            return out;
          }, { label, probes });

          // F-061 User Test R1-2: the Esc above, with nothing to cancel, must fold the panel to its strip and keep
          // Academy Mode on; only ✕, or Esc inside the panel, closes it (R2-S2). Click the strip to open it again.
          if (strayEsc !== 'folded') failures.push(`${theme}: Esc with nothing to cancel ${strayEsc} the panel instead of folding it`);
          if (strayEsc === 'closed') await submitCli(page, 'ACADEMY');
          else await page.getByTestId('academy-expand').click();
          await page.getByTestId('academy-view-manual').waitFor({ state: 'visible', timeout: 5000 });
          // A command without a guide of its own: in the view "Manually" the open panel stays open with its neutral
          // note and its fold button (the standard view folds it to the strip, F-061).
          await page.getByTestId('academy-view-manual').click();
          await submitCli(page, 'ID');
          await panel.waitFor({ state: 'visible', timeout: 5000 });
          await page.getByTestId('academy-empty').waitFor({ state: 'visible', timeout: 5000 });
          failures.push(...(await runAudit(`${theme} empty`, ['.academy-empty', '.academy-kicker', '.academy-cmd-chip', '.academy-view-label', '.academy-view-btn.is-on', '.academy-view-btn:not(.is-on)', '.academy-width-btn'])));
          await page.keyboard.press('Escape');
          await page.getByTestId('academy-view-dynamic').click();
          // F-061: the width grip is a labelled separator with its value and a visible focus ring.
          // Keyboard users reach it with Shift+Tab from the fold button.
          await page.getByTestId('academy-collapse').focus();
          await page.keyboard.press('Shift+Tab');
          const grip = await page.getByTestId('academy-resize').evaluate((el) => {
            const st = getComputedStyle(el);
            return {
              role: el.getAttribute('role'), name: el.getAttribute('aria-label') || '', now: Number(el.getAttribute('aria-valuenow')),
              min: Number(el.getAttribute('aria-valuemin')), max: Number(el.getAttribute('aria-valuemax')),
              ring: st.outlineStyle !== 'none' && parseFloat(st.outlineWidth) >= 1, focused: document.activeElement === el,
            };
          });
          if (grip.role !== 'separator' || !grip.name.trim()) failures.push(`${theme}: width grip is not a labelled separator`);
          if (!(grip.min === 200 && grip.max >= grip.min && grip.now >= grip.min && grip.now <= grip.max)) failures.push(`${theme}: width grip values ${JSON.stringify(grip)}`);
          if (!grip.focused || !grip.ring) failures.push(`${theme}: width grip has no visible keyboard focus ring`);
          await page.locator('[data-testid="cli-input"]').focus();

          await network.start();
          await submitCli(page, 'LINE');
          await page.getByTestId('academy-play').waitFor({ state: 'visible', timeout: 5000 });
          const focusInPanel = await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="academy-panel"]')));
          if (focusInPanel) failures.push(`${theme}: the panel took focus from the command`);
          failures.push(...(await runAudit(theme, ['.academy-kicker', '.academy-cmd-chip', '.academy-film-title', '.academy-note', '.academy-duration', '.academy-icon-btn'])));

          await network.checkLine();

          // Keyboard: focus ring on Tab, Esc closes the panel only and returns focus to the command line.
          await page.getByTestId('academy-collapse').focus();
          await page.keyboard.press('Tab');
          const ring = await page.evaluate(() => {
            const el = document.activeElement;
            const st = getComputedStyle(el);
            return { id: el.getAttribute('data-testid'), outline: st.outlineStyle !== 'none' && parseFloat(st.outlineWidth) >= 1, shadow: st.boxShadow !== 'none' };
          });
          if (ring.id !== 'academy-close') failures.push(`${theme}: Tab from fold did not reach close (${ring.id})`);
          if (!ring.outline && !ring.shadow) failures.push(`${theme}: no visible keyboard focus ring on the close button`);
          await page.keyboard.press('Escape');
          // Wait for the close instead of a fixed 100 ms, which a busy PC can overrun; it still fails if Esc does not close.
          const escInPanelClosed = await panel.waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false);
          if (!escInPanelClosed) failures.push(`${theme}: Esc in the panel did not close it`);
          const after = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
          if (after !== 'cli-input') failures.push(`${theme}: focus after Esc is ${after}, expected the command line`);
          const s = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
          if (s.activeCommand?.name !== 'LINE') failures.push(`${theme}: Esc in the panel cancelled LINE`);

          // Folded tab: one labelled button with aria-expanded=false. Esc closed the panel and turned the mode off.
          await page.keyboard.press('Escape');
          const modeOffAgain = await page
            .waitForFunction(() => localStorage.getItem('desk2d_academy_mode_v1') === '0', null, { timeout: 5000 })
            .then(() => true, () => false);
          if (!modeOffAgain) {
            failures.push(`${theme}: Esc in the panel did not turn Academy Mode off`);
            continue;
          }
          await submitCli(page, 'ACADEMY');
          await panel.waitFor({ state: 'visible', timeout: 5000 });
          await page.getByTestId('academy-collapse').click();
          const tab = page.getByTestId('academy-expand');
          if ((await tab.getAttribute('aria-expanded')) !== 'false') failures.push(`${theme}: folded tab lacks aria-expanded=false`);
          const tb = await tab.boundingBox();
          if (!tb || tb.height < 24 || tb.width < 24) failures.push(`${theme}: folded tab target too small`);
          if (guards.telemetry.pageErrors.length || guards.telemetry.consoleErrors.length) {
            failures.push(`${theme}: console/page errors ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
          }
        } finally {
          await context.close();
          network.verify();
        }
      }
      assert(failures.length === 0, `Academy panel accessibility: ${failures.join(' | ')}`);
      return 'Dark + Light: AA contrast, labelled 24px targets, aria-expanded, focus ring, Esc closes and keeps LINE, fits 1280x720';
    });

    // 7.30 CAM Studio step 3 "Cutter" select. A closed native <select> cuts its text without an ellipsis: in Chinese
    // the router option read "铣床：第 4 步刀具 Ø3 mr" at 1280 px, and German and Polish lost even more. Every option
    // must fit the closed select at 1280 and 1024 px.
    await runner.test('7.30 CAM Studio step 3 Cutter select shows every option in full at 1280 & 1024 px (zh, de, pl, en, da)', async () => {
      const LANGS = ['zh', 'de', 'pl', 'en', 'da'];
      const failures = [];
      const notes = [];
      for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
        const { context, page, guards } = await openUiPage(browser, srv.baseUrl, viewport);
        try {
          await submitCli(page, 'RECTANG');
          await submitCli(page, '20,20');
          await submitCli(page, '620,420');
          for (const code of LANGS) {
            await submitCli(page, `LANGUAGE ${code}`);
            await page.waitForFunction(
              (c) => (document.querySelector('[data-testid="lang-toggle-btn"]')?.textContent || '').trim().startsWith(c),
              code.toUpperCase(),
              { timeout: 5000 },
            );
            await submitCliAllowPreview(page, 'GCODEOUT');
            const select = page.locator('section[aria-labelledby="cam-step-3"] select').first();
            await select.waitFor({ timeout: 8000 });
            await select.scrollIntoViewIfNeeded();
            const m = await select.evaluate((sel) => {
              const cs = getComputedStyle(sel);
              const probe = document.createElement('span');
              probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${cs.font};letter-spacing:${cs.letterSpacing}`;
              document.body.appendChild(probe);
              // The menulist arrow is drawn inside the padding box (about 16 px at this font size).
              const avail = sel.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 16;
              const options = [...sel.options].map((o) => {
                probe.textContent = o.text;
                return { text: o.text, w: Math.round(probe.getBoundingClientRect().width) };
              });
              probe.remove();
              const r = sel.getBoundingClientRect();
              const card = sel.closest('section').getBoundingClientRect();
              return { avail: Math.round(avail), options, inside: r.left >= card.left - 0.5 && r.right <= card.right + 0.5 && r.right <= innerWidth };
            });
            const cut = m.options.filter((o) => o.w > m.avail);
            if (cut.length || !m.inside) failures.push(`${viewport.width}/${code}: ${JSON.stringify({ avail: m.avail, cut, inside: m.inside })}`);
            notes.push(`${viewport.width}/${code} ${Math.max(...m.options.map((o) => o.w))}/${m.avail}`);
            await page.keyboard.press('Escape');
            await select.waitFor({ state: 'detached', timeout: 5000 });
          }
          assert(guards.telemetry.pageErrors.length === 0, `Unexpected page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
        } finally {
          await context.close();
        }
      }
      assert(failures.length === 0, `CAM Studio step 3 Cutter select clips its text:\n${failures.join('\n')}`);
      return `widest option / room (px): ${notes.join(', ')}`;
    });

    // 7.31 CAM Studio step 4 "Bit" and "Machine" selects. In a 150 px grid column the closed select cut the bit name
    // ("T8: 1/4" (6.35mm) 2F Flat En…") in every language and the translated GRBL option in zh, de and pl, at both
    // 1280 and 1024 px. Every option of both selects must fit the closed select. The two selects under "Advanced"
    // (Radius compensation, Drill cycle) are measured too, with the GRBL machine's longest "not on GRBL/Marlin" options.
    await runner.test('7.31 CAM Studio step 4 Bit, Machine and Advanced selects show every option in full at 1280 & 1024 px (zh, de, pl, en, da)', async () => {
      const LANGS = ['zh', 'de', 'pl', 'en', 'da'];
      const failures = [];
      const notes = [];
      for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
        const { context, page, guards } = await openUiPage(browser, srv.baseUrl, viewport);
        try {
          await submitCli(page, 'RECTANG');
          await submitCli(page, '20,20');
          await submitCli(page, '620,420');
          for (const code of LANGS) {
            await submitCli(page, `LANGUAGE ${code}`);
            await page.waitForFunction(
              (c) => (document.querySelector('[data-testid="lang-toggle-btn"]')?.textContent || '').trim().startsWith(c),
              code.toUpperCase(),
              { timeout: 5000 },
            );
            await submitCliAllowPreview(page, 'GCODEOUT');
            const card = page.locator('section[aria-labelledby="cam-step-4"]');
            await card.locator('select').first().waitFor({ timeout: 8000 });
            await card.locator('details > summary').click();
            await card.locator('details select').first().waitFor({ timeout: 5000 });
            await card.scrollIntoViewIfNeeded();
            const selects = await card.evaluate((section) => {
              const cr = section.getBoundingClientRect();
              // The first two selects of the step 4 card are Bit and Machine, then the two Advanced ones in <details>.
              return [...section.querySelectorAll('select')].slice(0, 4).map((sel) => {
                const cs = getComputedStyle(sel);
                const probe = document.createElement('span');
                probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${cs.font};letter-spacing:${cs.letterSpacing}`;
                document.body.appendChild(probe);
                // The menulist arrow is drawn inside the padding box (about 16 px at this font size).
                const avail = sel.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 16;
                const options = [...sel.options].map((o) => {
                  probe.textContent = o.text;
                  return { text: o.text, w: Math.round(probe.getBoundingClientRect().width) };
                });
                probe.remove();
                const r = sel.getBoundingClientRect();
                return { avail: Math.round(avail), options, inside: r.left >= cr.left - 0.5 && r.right <= cr.right + 0.5 && r.right <= innerWidth };
              });
            });
            assert(selects.length === 4, `${viewport.width}/${code}: expected the Bit, Machine and two Advanced selects in step 4, found ${selects.length}`);
            selects.forEach((m, i) => {
              const name = ['Bit', 'Machine', 'Radius compensation', 'Drill cycle'][i];
              const cut = m.options.filter((o) => o.w > m.avail);
              if (cut.length || !m.inside) failures.push(`${viewport.width}/${code} ${name}: ${JSON.stringify({ avail: m.avail, cut, inside: m.inside })}`);
              notes.push(`${viewport.width}/${code} ${name} ${Math.max(...m.options.map((o) => o.w))}/${m.avail}`);
            });
            await page.keyboard.press('Escape');
            await card.waitFor({ state: 'detached', timeout: 5000 });
          }
          assert(guards.telemetry.pageErrors.length === 0, `Unexpected page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
        } finally {
          await context.close();
        }
      }
      assert(failures.length === 0, `CAM Studio step 4 select clips its text:\n${failures.join('\n')}`);
      return `widest option / room (px): ${notes.join(', ')}`;
    });

    // 7.32 F1 Help shows each function's button and where it sits the moment it opens (no search needed).
    await runner.test('7.32 F1 Help opens on the functions with button & place (da, dark+light, 1280 & 1920): keyboard never starts a tool, live answer, contrast, Escape', async () => {
      const notes = [];
      for (const viewport of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
        const { context, page, guards } = await openUiPage(browser, srv.baseUrl, viewport);
        try {
          await submitCli(page, 'LANGUAGE da');
          await page.waitForFunction(() => (document.querySelector('[data-testid="lang-toggle-btn"]')?.textContent || '').trim().startsWith('DA'), null, { timeout: 5000 });
          for (const theme of ['dark', 'light']) {
            const isLight = await page.evaluate(() => document.querySelector('.cad-app')?.getAttribute('data-theme') === 'light');
            if ((theme === 'light') !== isLight) {
              await page.locator('.cad-topbar-right .qat-btn', { hasText: /Lys|Mørk|Light|Dark/ }).first().click();
              await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
            }
            const tag = `${viewport.width}/${theme}`;
            const t0 = Date.now();
            await page.keyboard.press('F1');
            await page.waitForSelector('.modal-help .help-fn-row', { timeout: 5000 });
            const openMs = Date.now() - t0;
            const first = await page.evaluate(() => {
              const card = document.querySelector('.modal-card');
              const r = card.getBoundingClientRect();
              const tab = document.querySelector('.help-tabs [role="tab"][aria-selected="true"]');
              const row = document.querySelector('.help-fn-row');
              // What a sighted user sees: without the hidden commas meant for screen readers.
              const seen = (el) => {
                if (!el) return '';
                const c = el.cloneNode(true);
                c.querySelectorAll('.help-sr-only').forEach((n) => n.remove());
                return c.textContent;
              };
              return {
                tab: tab?.textContent ?? '',
                section: document.querySelector('.help-fn-section-title')?.textContent ?? '',
                rowPath: seen(row?.querySelector('.help-fn-path')),
                rowFace: Boolean(row?.querySelector('.help-face')),
                rowName: row?.getAttribute('aria-label') ?? '',
                cardWhere: seen(document.querySelector('[data-testid="help-card"] .help-card-where')),
                map: Boolean(document.querySelector('[data-testid="help-card"] [data-testid="help-map"] .help-map-btn.on')),
                fits: r.top >= -1 && r.left >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1,
                hOverflow: document.documentElement.scrollWidth > innerWidth,
              };
            });
            assert(/^Knapper & funktioner/.test(first.tab), `${tag}: F1 must open on »Knapper & funktioner«, got ${first.tab}`);
            assert(first.section === 'Start › Tegn', `${tag}: first section should be »Start › Tegn«, got ${first.section}`);
            assert(first.rowFace && /Start › Tegn › Linje/.test(first.rowPath), `${tag}: the first row must show the button and its place: ${JSON.stringify(first)}`);
            assert(/^Linje\. .+\. Hvor: Start, Tegn, Linje$/.test(first.rowName), `${tag}: a row's accessible name must read »name. text. Hvor: Start, Tegn, Linje«: ${first.rowName}`);
            assert(/Hvor:\s*Start › Tegn › Linje/.test(first.cardWhere) && first.map, `${tag}: the card must show where the button sits and mark it on the map: ${JSON.stringify(first)}`);
            assert(first.fits && !first.hOverflow, `${tag}: Help must fit the window: ${JSON.stringify(first)}`);

            const contrast = await auditModalContrast(page, `help-${tag}`, [
              { name: 'help_fn_name', sel: '.modal-help .help-fn-name', min: 4.5 },
              { name: 'help_fn_desc', sel: '.modal-help .help-fn-desc', min: 4.5 },
              { name: 'help_fn_path', sel: '.modal-help .help-fn-path', min: 4.5 },
              { name: 'help_card_where', sel: '.modal-help .help-card-where', min: 4.5 },
              { name: 'help_card_show', sel: '.modal-help .help-card-show', min: 4.5 },
              { name: 'help_section_title', sel: '.modal-help .help-fn-section-title', min: 4.5 },
            ]);
            assert(contrast.failures.length === 0, `${tag}: Help contrast: ${contrast.failures.join('; ')}`);

            // Keyboard: type, ↓ to the best answer, Enter only shows where it is — nothing starts.
            const search = page.locator('.modal-help .help-search');
            await search.focus();
            await search.fill('runde hjørner');
            await page.waitForFunction(() => /Bedste svar: Afrunding\. Start › Redigér › Afrunding/.test(document.querySelector('[data-testid="help-live"]')?.textContent || ''), null, { timeout: 3000 });
            await page.keyboard.press('Enter');
            // Focus moves on the next frame; wait for it instead of reading it at once.
            await page.waitForFunction(() => document.activeElement?.classList.contains('help-fn-row'), null, { timeout: 2000 }).catch(() => {});
            const afterEnter = await page.evaluate(() => ({
              focus: document.activeElement?.getAttribute('data-cmd') || document.activeElement?.className || '',
              cmd: window.__DESK2D_TEST__.getStateSummary().activeCommand?.name ?? null,
              modal: window.__DESK2D_TEST__.getStateSummary().openModal,
            }));
            assert(afterEnter.cmd === null && afterEnter.modal === 'help', `${tag}: Enter in the search must not start a tool: ${JSON.stringify(afterEnter)}`);
            assert(afterEnter.focus === 'FILLET', `${tag}: Enter in the search should move to the best answer: ${JSON.stringify(afterEnter)}`);
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'help-show-on-ribbon', null, { timeout: 2000 }).catch(() => {});
            const onShow = await page.evaluate(() => ({
              testid: document.activeElement?.getAttribute('data-testid') ?? '',
              cmd: window.__DESK2D_TEST__.getStateSummary().activeCommand?.name ?? null,
            }));
            assert(onShow.testid === 'help-show-on-ribbon' && onShow.cmd === null, `${tag}: Enter on the answer must focus »Vis på båndet« without starting it: ${JSON.stringify(onShow)}`);
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => !document.querySelector('.modal-help'), null, { timeout: 3000 });
            const afterEsc = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name ?? null);
            assert(afterEsc === null, `${tag}: closing Help must not leave a tool running (${afterEsc})`);
            notes.push(`${tag}: F1 ${openMs} ms, ${contrast.elementsChecked} contrast checks`);
          }
          assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
            `Unexpected browser errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
        } finally {
          await context.close();
        }
      }
      return notes.join('; ');
    });

    await runner.test('7.35 Message to selected versions: WCAG AA contrast Dark/Light, 24 px targets, floats over the drawing at 1280x720 & 1920x1080 without moving it, accessible name, never takes focus, Alt+M and Esc return focus', async () => {
      const fixture = JSON.parse(fs.readFileSync(new URL('../fixtures/app-messages/test-message.json', import.meta.url), 'utf8'));
      const notes = [];
      for (const viewport of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
        const context = await browser.newContext({ viewport });
        const page = await context.newPage();
        const guards = await attachDesk2dPageGuards(page);
        let version = '0.0.1';
        try {
          // The portable launcher is answered locally and serves the synthetic test message. Nothing leaves the machine.
          await page.route('**/__file-associations', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ supported: false, updateCheckSupported: true, items: [] }) }));
          await page.route('**/__check-update', (route) => route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ schemaVersion: 1, version, date: '2026-12-22', status: 'released', headlineEn: 'T', headlineDa: 'T', summaryEn: '', summaryDa: '', changelogUrl: 'https://desk2d.com/changelog/', changelogUrlDa: 'https://desk2d.com/da/changelog/', highlights: [], downloads: {}, messages: fixture.messages }),
          }));
          await page.goto(srv.baseUrl + '/', { waitUntil: 'load' });
          await waitForDesk2dReady(page, { requireTestHooks: true });
          version = /Desk2D v(\S+)$/.exec(await page.title())?.[1] ?? version;
          const start = page.locator('.quick-setup').getByRole('button', { name: 'Start drawing' });
          await start.click();
          await page.reload({ waitUntil: 'load' });
          await waitForDesk2dReady(page, { requireTestHooks: true });
          await start.click();
          const msg = page.getByTestId('app-message');
          await msg.waitFor({ timeout: 10000 });
          const label = `${viewport.width}x${viewport.height}`;

          const layout = await page.evaluate(() => {
            const el = document.querySelector('[data-testid="app-message"]');
            const r = el.getBoundingClientRect();
            const rect = (sel) => document.querySelector(sel)?.getBoundingClientRect() ?? null;
            const overlaps = (a, b) => a && b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
            const buttons = Array.from(el.querySelectorAll('button')).map((b) => {
              const br = b.getBoundingClientRect();
              return { name: (b.textContent || '').trim(), w: br.width, h: br.height, clipped: b.scrollWidth > b.clientWidth + 1 || br.right > r.right + 0.5 };
            });
            const title = document.getElementById(el.getAttribute('aria-labelledby') || '');
            // The card floats: hiding it must not change the drawing area at all.
            const canvasWith = rect('[data-testid="cad-viewport"]');
            el.style.display = 'none';
            const canvasWithout = rect('[data-testid="cad-viewport"]');
            el.style.display = '';
            const v = rect('[data-testid="cad-viewport"]');
            return {
              canvasMoved: !canvasWith || !canvasWithout || canvasWith.top !== canvasWithout.top || canvasWith.height !== canvasWithout.height || canvasWith.width !== canvasWithout.width,
              overCanvasOnly: !!v && r.left >= v.left && r.right <= v.right && r.top >= v.top && r.bottom <= v.bottom,
              shortcut: el.getAttribute('aria-keyshortcuts'),
              hint: el.querySelector('.app-message-notice__keys')?.textContent ?? null,
              rect: { x: r.x, y: r.y, w: r.width, h: r.height },
              inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
              overflowX: el.scrollWidth > el.clientWidth + 1,
              overRibbon: !!overlaps(r, rect('.cad-ribbon-strip')),
              overInput: !!overlaps(r, rect('[data-testid="cli-input"]')),
              overStatus: !!overlaps(r, rect('.cad-statusbar') || rect('.status-coords')),
              canvasH: rect('[data-testid="cad-viewport"]')?.height ?? 0,
              buttons,
              accessibleName: title?.textContent ?? null,
              live: !!el.querySelector('[role="status"][aria-live="polite"]'),
              focusInside: el.contains(document.activeElement),
              docHScroll: document.documentElement.scrollWidth > innerWidth + 1,
            };
          });
          const problems = [];
          if (!layout.inside) problems.push(`not fully inside the window ${JSON.stringify(layout.rect)}`);
          if (layout.overflowX || layout.docHScroll) problems.push('horizontal overflow');
          if (layout.overRibbon || layout.overInput || layout.overStatus) problems.push(`covers ribbon/input/status (${layout.overRibbon}/${layout.overInput}/${layout.overStatus})`);
          if (layout.canvasH < viewport.height * 0.4) problems.push(`drawing area only ${Math.round(layout.canvasH)} px high`);
          if (layout.canvasMoved) problems.push('the drawing area moves or shrinks when the message appears');
          if (!layout.overCanvasOnly) problems.push(`not inside the drawing area ${JSON.stringify(layout.rect)}`);
          if (layout.shortcut !== 'Alt+M' || layout.hint !== 'Alt+M') problems.push(`shortcut ${layout.shortcut} / hint ${layout.hint}`);
          for (const b of layout.buttons) if (b.w < 24 || b.h < 24 || b.clipped || !b.name) problems.push(`button "${b.name}" ${b.w}x${b.h}${b.clipped ? ' clipped' : ''}`);
          if (layout.buttons.length !== 3) problems.push(`expected 3 buttons, got ${layout.buttons.length}`);
          if (layout.accessibleName !== fixture.messages[0].titleEn) problems.push(`accessible name "${layout.accessibleName}"`);
          if (!layout.live) problems.push('no polite live region');
          if (layout.focusInside) problems.push('took focus');

          const probes = [
            { name: 'app_message_from', sel: '.app-message-notice__from', min: 4.5 },
            { name: 'app_message_title', sel: '.app-message-notice__title', min: 4.5 },
            { name: 'app_message_body', sel: '[data-testid="app-message"] .sw-update-banner__text > div', min: 4.5 },
            { name: 'app_message_buttons', sel: '[data-testid="app-message"] button', min: 4.5 },
          ];
          const dark = await auditModalContrast(page, 'dark', probes, { modalHeader: false });
          await page.locator('.cad-topbar-right .qat-btn', { hasText: /Light|Dark/ }).first().click();
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          const light = await auditModalContrast(page, 'light', probes, { modalHeader: false });
          problems.push(...dark.failures, ...light.failures);
          const worst = [...dark.results, ...light.results].reduce((m, r) => Math.min(m, r.ratio), Infinity);

          const link = page.getByTestId('app-message-link');
          await link.hover();
          const hovered = await auditModalContrast(page, 'light', [
            { name: 'app_message_link_hover', sel: '[data-testid="app-message-link"]:hover', min: 4.5 },
          ], { modalHeader: false });
          problems.push(...hovered.failures);

          await page.getByTestId('cli-input').click();
          await page.keyboard.press('F2');
          await page.locator('.cli-history-drawer').waitFor({ timeout: 3000 });
          if (await msg.isVisible()) problems.push('message must wait while command history is open');
          await page.keyboard.press('F2');
          await msg.waitFor({ timeout: 3000 });

          // 1280x800 at 200% zoom leaves 640x400 CSS pixels. The two edge tabs now float
          // over the viewport, so a canvas-only bounds check cannot detect obscured text.
          if (viewport.width === 1280) {
            await page.getByTestId('dock-tab-props').click();
            const panel = page.locator('[data-side-panel="props"]');
            await panel.waitFor({ timeout: 3000 });
            await page.waitForFunction(() => {
              const props = document.querySelector('[data-side-panel="props"]')?.getBoundingClientRect();
              const card = document.querySelector('[data-testid="app-message"]')?.getBoundingClientRect();
              return props && card && card.width > 0 && card.left >= props.right;
            }, null, { timeout: 3000 });
            await page.getByTestId('app-message-link').click({ trial: true, timeout: 3000 });
            await panel.getByRole('button', { name: /Close Properties/i }).click();
            await panel.waitFor({ state: 'hidden', timeout: 3000 });
            await page.setViewportSize({ width: 640, height: 400 });
            await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const compact = await msg.evaluate((el) => {
              const card = el.getBoundingClientRect();
              const canvas = document.querySelector('[data-testid="cad-viewport"]').getBoundingClientRect();
              const rails = [...document.querySelectorAll('.dock-edge-rail')].map((e) => e.getBoundingClientRect());
              return {
                visible: card.width > 0 && card.height > 0 && card.top >= canvas.top && card.bottom <= canvas.bottom,
                overlaps: rails.some((r) => card.left < r.right && card.right > r.left && card.top < r.bottom && card.bottom > r.top),
                horizontal: el.scrollWidth > el.clientWidth + 1,
              };
            });
            if (!compact.visible || compact.overlaps || compact.horizontal) problems.push('narrow viewport: ' + JSON.stringify(compact));
            // A trial click scrolls its target into view. Test visibility before any such click.
            const actionsInView = () => msg.evaluate((el) => {
              const card = el.getBoundingClientRect();
              const buttons = [...el.querySelectorAll('button')];
              return buttons.length === 3 && buttons.every((button) => {
                const r = button.getBoundingClientRect();
                return r.top >= card.top && r.bottom <= card.bottom &&
                  button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
              });
            });
            if (!await actionsInView()) problems.push('clipped message actions at 200% zoom');
            await page.getByTestId('dock-tab-props').click();
            await panel.waitFor({ timeout: 3000 });
            await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            if (!await actionsInView()) problems.push('clipped message actions with Properties at 200% zoom');
            await page.getByTestId('app-message-dismiss').click({ trial: true, timeout: 3000 });
            await panel.getByRole('button', { name: /Close Properties/i }).click();
            await page.setViewportSize(viewport);
          }

          // Keyboard: Alt+M from the command line moves into the message, Esc closes it and focus is back in the command line.
          await page.getByTestId('cli-input').click();
          await page.keyboard.press('Alt+M');
          if (!(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="app-message"]')))) problems.push('Alt+M did not move focus into the message');
          if (await link.evaluate((el) => getComputedStyle(el).outlineStyle === 'none')) problems.push('Alt+M has no visible focus ring');
          await page.keyboard.press('Escape');
          await msg.waitFor({ state: 'hidden', timeout: 2000 }).catch(() => problems.push('Esc did not close it'));
          await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'cli-input', null, { timeout: 2000 })
            .catch(() => problems.push('focus did not return to the command line'));
          if (guards.telemetry.pageErrors.length || guards.telemetry.consoleErrors.length) {
            problems.push(`errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
          }
          assert(problems.length === 0, `${label}: ${problems.join('; ')}`);
          notes.push(`${label}: ${Math.round(layout.rect.w)}x${Math.round(layout.rect.h)} px card, canvas ${Math.round(layout.canvasH)} px, min contrast ${worst.toFixed(2)}:1`);
        } finally {
          await context.close();
        }
      }
      return notes.join('; ');
    });

    // 7.33 Insert -> Find Blocks (FINDBLOCKS, standard with Preview off): the Ribbon button has an accessible name, the name step's
    // prompt and option chips fit and pass AA contrast in both themes at 1280 and 1920 px, the 0-found message is
    // readable, and Escape leaves every step without touching the drawing.
    await runner.test('7.33 Find Blocks: Ribbon name, prompt + chips fit and AA contrast (dark/light, 1280/1920), 0-found message, Escape without change', async () => {
      const { context, page, guards } = await openUiPage(browser, srv.baseUrl, { width: 1280, height: 720 });
      try {
        // A blank drawing: the start drawing is a 9 m floor plan drawn in millimetres, where the 70 × 40 window
        // below is smaller than the pick aperture at the opening view, so ZOOM W refuses it and the pick hits a wall.
        await page.locator('[data-testid="ribbon-new"]').click();
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? -1) === 0, null, { timeout: 8000 });
        const raf = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        const entities = async () => JSON.stringify(JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document.entities);
        const press = async (k) => { await page.keyboard.press(k); await raf(); };
        const clickWorld = async (x, y) => {
          const p = await worldToPagePoint(page, x, y);
          await page.mouse.move(p.x, p.y);
          await raf();
          await page.mouse.click(p.x, p.y);
          await raf();
        };
        // Two equal slanted lines (one copy found) and a lone short line (0 found).
        for (const cmd of [['LINE', '0,0', '10,4', ''], ['LINE', '40,0', '50,4', ''], ['LINE', '0,20', '3,20', '']]) {
          for (const input of cmd) await submitCli(page, input);
          await press('Escape');
        }
        for (const input of ['ZOOM', 'W', '-10,-10', '60,30']) await submitCli(page, input);
        await press('Escape');
        const before = await entities();
        const depth = (await summary()).undoDepth;
        const untouched = async (why) => {
          assert((await summary()).undoDepth === depth && (await entities()) === before, `${why}: the drawing changed`);
          assert(!(await summary()).activeCommand, `${why}: Escape must end Find Blocks`);
        };
        const fits = async (sel, width, height) => page.evaluate(({ s, w, h }) => Array.from(document.querySelectorAll(s))
          .filter((el) => el.getBoundingClientRect().width > 0)
          .map((el) => { const r = el.getBoundingClientRect(); return { t: el.textContent.trim(), ok: r.left >= 0 && r.top >= 0 && r.right <= w + 0.5 && r.bottom <= h + 0.5 }; }),
        { s: sel, w: width, h: height });
        const themeToggle = page.getByTitle('Toggle Dark/Light Canvas Theme');
        const failures = [];
        const checks = [];
        for (const [width, height] of [[1280, 720], [1920, 1080]]) {
          await page.setViewportSize({ width, height });
          for (const theme of ['dark', 'light']) {
            const where = `${theme}@${width}`;
            await page.locator('.ribbon-tab-btn', { hasText: /^Insert$/ }).first().click();
            const btn = page.getByRole('button', { name: /^Find Blocks/ }).first();
            await btn.scrollIntoViewIfNeeded();
            assert(await btn.isVisible(), `${where}: Insert > Find Blocks has no visible button with an accessible name`);
            await btn.click();
            await raf();
            let s = await summary();
            assert(s.activeCommand?.name === 'FINDBLOCKS' && s.activeCommand.mode === 'SELECT' && !s.openModal, `${where}: verb-first must ask for objects without a modal`);
            assert(/one copy of the repeated geometry/i.test(await page.getByTestId('cli-prompt').innerText()), `${where}: missing pick prompt`);
            await press('Escape');
            await untouched(`${where} pick step`);

            await btn.click();
            await raf();
            await clickWorld(5, 2);
            await press('Enter');
            s = await summary();
            assert(s.activeCommand?.mode === 'FINDBLOCKS_NAME', `${where}: expected the name step, got ${s.activeCommand?.mode}`);
            const chips = page.locator('.cli-opt-chip');
            const labels = (await chips.allInnerTexts()).map((t) => t.trim());
            assert(labels.includes('Create Block') && labels.includes('Tolerance'), `${where}: option chips ${JSON.stringify(labels)}`);
            for (const f of [...await fits('.cli-opt-chip', width, height), ...await fits('[data-testid="cli-prompt"]', width, height)]) {
              if (!f.ok) failures.push(`${where}: "${f.t.slice(0, 40)}" is cut off by the window`);
            }
            const ratios = await auditModalContrast(page, theme, [
              { name: 'fb_prompt', sel: '[data-testid="cli-prompt"]', min: 4.5 },
              { name: 'fb_chip', sel: '.cli-opt-chip', min: 4.5 },
            ]);
            failures.push(...ratios.failures.filter((f) => f.includes('/fb_')).map((f) => `${width}: ${f}`));
            checks.push(...ratios.results.filter((r) => r.name.startsWith('fb_')).map((r) => `${where} ${r.name} ${r.ratio}:1`));
            await press('Escape');
            await untouched(`${where} name step`);

            await btn.click();
            await raf();
            await clickWorld(1.5, 20);
            await press('Enter');
            const bar = page.getByTestId('command-outcome-bar');
            await bar.waitFor({ state: 'visible', timeout: 4000 });
            assert(/No other exact copies found/i.test(await bar.innerText()), `${where}: 0 found needs a readable message`);
            const barRatios = await auditModalContrast(page, theme, [{ name: 'fb_outcome', sel: '[data-testid="command-outcome-bar"]', min: 4.5 }]);
            failures.push(...barRatios.failures.filter((f) => f.includes('/fb_')).map((f) => `${width}: ${f}`));
            checks.push(...barRatios.results.filter((r) => r.name.startsWith('fb_')).map((r) => `${where} ${r.name} ${r.ratio}:1`));
            for (const f of await fits('[data-testid="command-outcome-bar"]', width, height)) {
              if (!f.ok) failures.push(`${where}: the 0-found message is cut off by the window`);
            }
            assert((await summary()).activeCommand?.mode === 'FINDBLOCKS_TOL', `${where}: 0 found must offer a larger tolerance`);
            await press('Escape');
            await untouched(`${where} 0-found tolerance step`);
            await press('Escape');
            await themeToggle.click();
            await raf();
          }
        }
        assert(failures.length === 0, `Find Blocks layout/contrast failures:\n  - ${failures.join('\n  - ')}`);
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected browser errors in Find Blocks');
        return { checks: checks.length, worst: checks.join('; ') };
      } finally {
        await context.close();
      }
    });

    // 7.34 Send without an email first asks "Add your email?" (FeedbackDialog only): alertdialog over the inert form like
    // "Discard your feedback?", "Add email" focused, Tab stays inside, Esc/backdrop go back with nothing lost, "Add email"
    // puts the cursor in the field, "Send without email" sends anonymously, an invalid email is sent and rejected as
    // before. Fits 1280x720 & 900x700, AA contrast Dark/Light, EN/DA, and the in-tool layer. Nothing leaves the machine.
    await runner.test('7.34 Feedback without email asks "Add your email?": alertdialog, focus, Tab trap, Esc & backdrop keep the text, Add email focuses the field, Send without email, invalid email as before, fit 1280x720 & 900x700, AA contrast, EN/DA, in-tool', async () => {
      const notes = [];
      const TEXT = {
        en: { title: 'Add your email?', add: 'Add email', send: 'Send without email', text: /^Include your email so we can contact you/, invalid: 'Check the email address, or leave the field empty.', sent: /^Your bug report \(\d+ items packaged\) has been sent\.$/ },
        da: { title: 'Vil du tilføje din e-mail?', add: 'Tilføj e-mail', send: 'Send uden e-mail', text: /^Husk din e-mail, så vi kan kontakte dig/, invalid: 'Tjek e-mailadressen, eller lad feltet stå tomt.', sent: /^Din fejlrapport \(\d+ elementer pakket\) er sendt\.$/ },
      };
      for (const lang of ['en', 'da']) {
        const { context, page, guards } = await openUiPage(browser, srv.baseUrl, { width: 1280, height: 720 });
        const sent = [];
        try {
          if (lang === 'da') {
            await page.evaluate(() => localStorage.setItem('desk2d_ui_language_v1', 'da'));
            await page.reload({ waitUntil: 'load' });
            await waitForDesk2dReady(page, { requireTestHooks: true });
          }
          // Local receiver only: the real server's answers (200, or 400 for an invalid contact email).
          await page.route('**/api/feedback**', async (route) => {
            const body = route.request().postDataBuffer()?.toString('utf8') ?? '';
            sent.push(body);
            const email = /name="contactEmail"\r\n\r\n([^\r]*)/.exec(body)?.[1];
            if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
              return route.fulfill({ status: 400, contentType: 'application/json', body: '{"ok":false,"error":"Contact email does not look valid."}' });
            }
            await new Promise((r) => setTimeout(r, 300));
            return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"id":"TEST-0032","delivered":["test"]}' });
          });
          const t = TEXT[lang];
          const question = page.getByTestId('feedback-email-question');
          const sendBtn = page.getByTestId('feedback-submit');
          const desc = page.getByTestId('feedback-description');
          const emailField = page.locator('.modal-card input[inputmode="email"]');
          const closed = () => page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
          const active = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid') || document.activeElement?.tagName);
          const insideQuestion = () => page.evaluate(() => Boolean(document.querySelector('[data-testid="feedback-email-question"]')?.contains(document.activeElement)));
          // Focus moves one animation frame after a question closes: wait for it instead of reading it at once.
          const waitFocus = (fn, arg, msg) => page.waitForFunction(fn, arg, { timeout: 2000 })
            .catch(async () => { throw new Error(`${msg}, got ${await active()}`); });
          const testIdFocused = (id) => document.activeElement?.getAttribute('data-testid') === id;
          const bannerInView = () => page.evaluate(() => {
            const b = document.querySelector('[data-testid="feedback-error"]');
            const r = b?.getBoundingClientRect();
            const top = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
            return Boolean(r && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && top && b.contains(top));
          });
          const open = async (text) => {
            await page.getByTestId('ribbon-feedback').click();
            await desc.waitFor({ timeout: 3000 });
            await desc.fill(text);
          };
          const ask = async () => {
            await sendBtn.click();
            await question.waitFor({ timeout: 2000 });
          };
          const discard = async () => {
            await page.keyboard.press('Escape');
            await page.getByTestId('feedback-discard-confirm').waitFor({ timeout: 2000 });
            await page.getByTestId('feedback-discard-yes').click();
            await closed();
          };

          const sizes = lang === 'en' ? [[1280, 720], [900, 700]] : [[1280, 720]];
          const themes = lang === 'en' ? ['dark', 'light'] : ['dark'];
          for (const [width, height] of sizes) {
            await page.setViewportSize({ width, height });
            for (const theme of themes) {
              const label = `${lang} ${width}x${height} ${theme}`;
              const typed = `Synthetic report ${label}: hatch preview flickers.`;
              await open(typed);
              await ask();
              const st = await page.evaluate(() => {
                const c = document.querySelector('[data-testid="feedback-email-question"]');
                const card = document.querySelector('.modal-card');
                const r = c.getBoundingClientRect();
                const btns = [...c.querySelectorAll('button')].map((b) => {
                  const br = b.getBoundingClientRect();
                  return { text: b.textContent, inside: br.left >= r.left - 1 && br.right <= r.right + 1 && br.top >= r.top - 1 && br.bottom <= r.bottom + 1, h: br.height, clipped: b.scrollWidth > b.clientWidth + 1 };
                });
                const top = document.elementFromPoint(r.left + r.width / 2, r.top + 8);
                return {
                  role: c.getAttribute('role'),
                  modal: c.getAttribute('aria-modal'),
                  title: document.getElementById(c.getAttribute('aria-labelledby') || '')?.textContent,
                  text: document.getElementById(c.getAttribute('aria-describedby') || '')?.textContent,
                  focus: document.activeElement?.getAttribute('data-testid'),
                  formInert: Boolean(card.querySelector('form')?.inert) && Boolean(card.querySelector('.modal-header')?.inert),
                  fits: r.top >= -1 && r.left >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && r.width > 200,
                  onTop: Boolean(top && c.contains(top)),
                  btns,
                };
              });
              assert(st.role === 'alertdialog' && st.modal === 'true', `${label}: question ARIA ${JSON.stringify(st)}`);
              assert(st.title === t.title && t.text.test(st.text || ''), `${label}: question text "${st.title}" / "${st.text}"`);
              assert(st.focus === 'feedback-email-add', `${label}: "${t.add}" must be focused, got ${st.focus}`);
              assert(st.formInert, `${label}: the form and header behind the question must be inert`);
              assert(st.fits && st.onTop, `${label}: question must sit on top and fit the window ${JSON.stringify(st)}`);
              assert(st.btns.length === 2 && st.btns.every((b) => b.inside && !b.clipped && b.h >= 24), `${label}: buttons clipped ${JSON.stringify(st.btns)}`);
              assert(st.btns.map((b) => b.text).join('|') === `${t.send}|${t.add}`, `${label}: button labels ${JSON.stringify(st.btns.map((b) => b.text))}`);
              const contrast = await auditModalContrast(page, theme, [
                { name: 'email_q_title', sel: '[data-testid="feedback-email-question"] h4', min: 4.5 },
                { name: 'email_q_text', sel: '[data-testid="feedback-email-question"] p', min: 4.5 },
                { name: 'email_q_add', sel: '[data-testid="feedback-email-add"]', min: 4.5 },
                { name: 'email_q_send', sel: '[data-testid="feedback-email-send-anyway"]', min: 4.5 },
              ]);
              assert(contrast.failures.length === 0, `${label}: contrast ${contrast.failures.join('; ')}`);
              // Tab / Shift+Tab never leave the question; a click on its text keeps focus on its buttons.
              for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
                await page.keyboard.press(key);
                assert(await insideQuestion(), `${label}: ${key} left the "${t.title}" question`);
              }
              await page.locator('#feedback-email-question-desc').click();
              for (const key of ['Shift+Tab', 'Shift+Tab', 'Tab']) {
                await page.keyboard.press(key);
                assert(await insideQuestion(), `${label}: ${key} after clicking the question text left the question`);
              }
              // Esc goes back to the form: still open, text intact, focus back on Send, nothing sent.
              await page.keyboard.press('Escape');
              await question.waitFor({ state: 'detached', timeout: 2000 });
              await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'feedback-submit', null, { timeout: 2000 })
                .catch(async () => { throw new Error(`${label}: Esc must return focus to Send, got ${await active()}`); });
              assert((await page.locator('.modal-card').count()) === 1 && (await desc.inputValue()) === typed, `${label}: Esc lost the dialog or the text`);
              assert(sent.length === 0, `${label}: Esc on the question must send nothing`);
              await discard();
              if (lang === 'en') await page.getByTitle('Toggle Dark/Light Canvas Theme').click();
              notes.push(label);
            }
          }
          await page.setViewportSize({ width: 1280, height: 720 });

          // Backdrop click on the question = back to the form (like Esc); the dialog stays open.
          await open('Backdrop keeps my text.');
          await ask();
          await page.mouse.click(8, 360);
          await question.waitFor({ state: 'detached', timeout: 2000 });
          assert((await page.locator('.modal-card').count()) === 1 && (await desc.inputValue()) === 'Backdrop keeps my text.', 'Backdrop click on the question closed the dialog or lost the text');
          await waitFocus(testIdFocused, 'feedback-submit', 'Backdrop click on the question must return focus to Send (never behind the dialog)');

          // Closing a question moves focus to its target at once, never via <body> or the card (User Test R3 and R4):
          // click "Add email", press Esc, and read focus right after React has rendered, before the next animation frame.
          for (const how of ['add', 'esc']) {
            await ask();
            const at = await page.evaluate(async (h) => {
              if (h === 'add') document.querySelector('[data-testid="feedback-email-add"]').click();
              else document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
              await new Promise((r) => setTimeout(r, 0));
              const a = document.activeElement;
              return a?.matches?.('input[inputmode="email"]') ? 'email' : a?.getAttribute?.('data-testid') || a?.tagName || 'none';
            }, how);
            const want = how === 'add' ? 'email' : 'feedback-submit';
            assert(at === want, `${how}: right after the question closed focus was on ${at}, not ${want}`);
            await question.waitFor({ state: 'detached', timeout: 2000 });
            await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          }
          await emailField.fill('');
          // "Add email" closes the question and puts the cursor in the email field; then Send goes straight through.
          await ask();
          await page.getByTestId('feedback-email-add').click();
          await question.waitFor({ state: 'detached', timeout: 2000 });
          await page.waitForFunction(() => document.activeElement?.matches?.('input[inputmode="email"]'), null, { timeout: 2000 })
            .catch(async () => { throw new Error(`"${t.add}" must focus the email field, got ${await active()}`); });
          assert((await desc.inputValue()) === 'Backdrop keeps my text.', `"${t.add}" lost the text`);
          await page.keyboard.type('reply@example.com');
          await sendBtn.click();
          await page.getByTestId('feedback-success').waitFor({ timeout: 5000 });
          assert(sent.length === 1 && /name="contactEmail"\r\n\r\nreply@example\.com/.test(sent[0]), 'Report with the added email must carry it');
          await page.keyboard.press('Escape');
          await closed();

          // An invalid email is not "empty": no question, it is sent and the server's answer is shown as before, now in
          // view above the buttons with the cursor in the email field (User Test R1 #1, #2); Tab stays in the dialog.
          for (const [w, h] of [[1280, 720], [900, 700]]) {
            await page.setViewportSize({ width: w, height: h });
            const before = sent.length;
            await open(`Invalid email is handled as before ${w}.`);
            await emailField.fill('not-an-email');
            await sendBtn.click();
            await page.getByTestId('feedback-error').waitFor({ timeout: 4000 });
            assert((await question.count()) === 0, 'An invalid email must not trigger the "no email" question');
            const shown = await page.getByTestId('feedback-error').innerText();
            assert(shown === t.invalid, `Rejected email message must be in the app language: "${shown}"`);
            assert(sent.length === before + 1, `Invalid email: expected one more request, got ${sent.length - before}`);
            assert(await bannerInView(), `${w}x${h}: the rejected email message must be visible without scrolling`);
            await waitFocus(() => document.activeElement?.matches?.('input[inputmode="email"]'), null, `${w}x${h}: after the rejected email the cursor must be in the email field`);
            assert((await emailField.getAttribute('aria-invalid')) === 'true', 'The rejected email field must be marked invalid');
            for (let i = 0; i < 6; i++) {
              await page.keyboard.press('Tab');
              assert(await page.evaluate(() => Boolean(document.querySelector('.modal-card')?.contains(document.activeElement))), `${w}x${h}: Tab after a failed send left the dialog`);
            }
            await discard();
            // Empty description: the hint is visible and the cursor goes to the description box; nothing is sent.
            await page.getByTestId('ribbon-feedback').click();
            await desc.waitFor({ timeout: 3000 });
            await page.keyboard.press('Tab');
            await sendBtn.click();
            await page.getByTestId('feedback-error').waitFor({ timeout: 2000 });
            assert(await bannerInView(), `${w}x${h}: the empty-description hint must be visible without scrolling`);
            await waitFocus(testIdFocused, 'feedback-description', `${w}x${h}: empty description must put the cursor in the description box`);
            assert((await question.count()) === 0 && sent.length === before + 1, 'Empty description must neither ask nor send');
            await page.keyboard.press('Escape');
            await closed();
          }
          await page.setViewportSize({ width: 1280, height: 720 });

          // "Send without email" sends anonymously as before; focus ends on the success screen's Back button.
          await open('Anonymous report on purpose.');
          await ask();
          await page.getByTestId('feedback-email-send-anyway').click();
          await page.getByTestId('feedback-success').waitFor({ timeout: 5000 });
          await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'feedback-success-back', null, { timeout: 2000 })
            .catch(async () => { throw new Error(`After "${t.send}" focus must end on Back, got ${await active()}`); });
          const summary = await page.getByTestId('feedback-success-summary').innerText();
          assert(t.sent.test(summary), `${lang}: thank-you line "${summary}" (User Test R1 #4)`);
          assert(sent.length === 4 && !/name="contactEmail"/.test(sent[3]) && /Anonymous report on purpose\./.test(sent[3]), `"${t.send}" must send once, without contactEmail`);
          await page.keyboard.press('Escape');
          await closed();

          // In-tool layer (Nesting Studio): Esc on the question goes back to the form, not to the tool.
          if (lang === 'en') {
            await submitCli(page, 'NEST');
            await page.getByTestId('nest-apply-btn').waitFor({ timeout: 4000 });
            await page.getByTestId('ctx-feedback-btn').click();
            const layer = page.getByTestId('ctx-feedback-overlay');
            await layer.getByTestId('feedback-description').fill('In-tool report without email.');
            await layer.getByTestId('feedback-submit').click();
            await layer.getByTestId('feedback-email-question').waitFor({ timeout: 2000 });
            await waitFocus(testIdFocused, 'feedback-email-add', 'In-tool: "Add email" must be focused');
            for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
              await page.keyboard.press(key);
              assert(await insideQuestion(), `In-tool: ${key} left the question`);
            }
            await page.keyboard.press('Escape');
            await layer.getByTestId('feedback-email-question').waitFor({ state: 'detached', timeout: 2000 });
            assert((await layer.count()) === 1 && (await layer.getByTestId('feedback-description').inputValue()) === 'In-tool report without email.', 'In-tool: Esc on the question must keep the layer and text');
            await waitFocus(testIdFocused, 'feedback-submit', 'In-tool: Esc must return focus to Send');
            // "Add email" puts the cursor in the field at once: keys typed straight after the click land there (User Test R4).
            await layer.getByTestId('feedback-submit').click();
            await layer.getByTestId('feedback-email-add').click();
            await page.keyboard.type('fast@example.com');
            const inToolEmail = layer.locator('input[inputmode="email"]');
            assert((await inToolEmail.inputValue()) === 'fast@example.com', `In-tool: "Add email" must focus the email field at once; it got "${await inToolEmail.inputValue()}"`);
            await inToolEmail.fill('');
            await layer.getByTestId('feedback-submit').click();
            await layer.getByTestId('feedback-email-send-anyway').click();
            await layer.getByTestId('feedback-success').waitFor({ timeout: 5000 });
            assert(await page.evaluate(testIdFocused, 'feedback-success-back'), `In-tool: the thank-you must focus "Back to …" at once, got ${await active()}`);
            assert(sent.length === 5 && !/name="contactEmail"/.test(sent[4]), 'In-tool: Send without email must send once without contactEmail');
            await page.keyboard.press('Enter');
            await layer.waitFor({ state: 'detached', timeout: 3000 });
            assert((await page.getByTestId('nest-apply-btn').count()) === 1, 'Nesting Studio must stay open');
            await page.keyboard.press('Escape');
            await closed();
            notes.push('in-tool');
          }
          await page.unroute('**/api/feedback**');
          assert(guards.telemetry.pageErrors.length === 0, `${lang}: page errors ${guards.telemetry.pageErrors.join(' | ')}`);
        } finally {
          await context.close();
        }
      }
      return notes.join(', ');
    });
  } finally {
    await browser.close();
    await srv.close();
  }

  const out = runner.writeReport('suite07-ui-ux-experience');
  const overallOk = out.summary.counts.FAIL === 0 && out.summary.counts.XPASS === 0;
  appendHistoryEntry(
    {
      executedAt: out.summary.executedAt,
      kind: 'suite07_ui_ux',
      appVersion: verInfo.appVersion,
      gitBranch: verInfo.gitBranch,
      commitSha: verifiedBuild.liveProvenance.commitSha,
      gitDirty: verifiedBuild.liveProvenance.gitDirty,
      worktreeFingerprint: verifiedBuild.liveProvenance.worktreeFingerprint,
      worktreeMatchesBuild: verifiedBuild.worktreeMatchesBuild,
      buildManifestSha256: verifiedBuild.buildManifestSha256,
      releaseCandidate,
      ok: overallOk,
      durationMs: out.summary.totalMs,
      counts: out.summary.counts,
      summaryNote: 'UI/UX ergonomics, 23 modals (incl. v4Studio CAM/NEST/JSRUN), 1440x900 & 1280x720, strict WCAG AA 4.5:1 Dark/Light contrast',
      reportFile: out.outPath,
      features: out.summary.results.map((r) => ({
        id: `07:${r.name.split(' ')[0]}`,
        name: r.name,
        status: r.status,
        ms: r.ms,
        error: r.error || null,
      })),
    },
    { recordVerified: recordHistory },
  );
  console.log(`[Suite 07] ${overallOk ? 'PASS' : 'FAIL'} ${JSON.stringify(out.summary.counts)} -> ${out.outPath}`);
  return { ok: overallOk, ...out };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const recordHistory = process.argv.includes('--record-history');
  const releaseCandidate = process.argv.includes('--release-candidate');
  const res = await runUiUxExperienceSuite({ recordHistory, releaseCandidate });
  process.exit(res.ok ? 0 : 1);
}
