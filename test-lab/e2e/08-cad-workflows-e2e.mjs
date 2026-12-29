import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  withAcademyPage,
  attachDesk2dPageGuards,
  launchEdgeBrowser,
  submitCli,
  waitForDesk2dReady,
  waitForMeasuredCanvas,
  worldToPagePoint,
} from '../harness/browser.mjs';
import { startStaticAppServer } from '../harness/staticServer.mjs';
import { LabSuiteRunner, assert } from '../harness/runner.mjs';
import { verifyBuildManifestArtifacts } from '../scripts/build-profiles.mjs';
import { appendHistoryEntry, readAppVersionInfo } from '../harness/historyLedger.mjs';
import { pointDistance } from '../oracle/geomInvariants.mjs';
import { checkSuite08Sections, parseSuite08Args, Suite08ArgError } from './suite08Args.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const BUILDS = path.join(REPO_ROOT, 'test-lab', '.builds');
const RUNS_DIR = path.join(REPO_ROOT, 'test-lab', 'runs');

/**
 * Single source of truth for L3 maturity in `command-matrix.json`:
 * ONLY commands genuinely exercised end-to-end as real mouse/UI workflows in Suite 08!
 */
export const SUITE08_VERIFIED_COMMANDS = [
  'LINE',
  'RECTANG',
  'CIRCLE',
  'ZOOM',
  'TOOLPALETTES',
  'INSERT',
  'BLOCK',
  'BEDIT',
  'ATTDEF',
  'DYNBLOCKEDITOR',
  'XATTACH',
  'XCLIP',
  'ARRAY',
  'GEOMCONSTRAINT',
  'DIMCONSTRAINT',
  'PARAMETERS',
  'NEST',
  'UNFOLD',
  'MTEXT',
  'LAYER',
  'PROPERTIES',
  'LAYOUT',
  'AIIMPORT',
  'AILASER',
  'FINDBLOCKS',
  'LASERHEAL',
];

async function ensurePreviewFeaturesEnabled(page) {
  const previewAlreadyOn = await page.evaluate(() => window.localStorage.getItem('desk2d_show_preview_features_v1') === '1');
  if (previewAlreadyOn) return;
  await page.locator('[data-testid="ribbon-settings"]').click();
  await page.waitForSelector('[data-testid="settings-preview-features-toggle"]', { timeout: 4000 });
  await page.locator('[data-testid="settings-preview-features-toggle"]').check();
  await page.locator('.modal-footer .btn-primary').click();
  await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function openWorkflowPage(browser, baseUrl, viewport = { width: 1440, height: 900 }, { enablePreview = true } = {}) {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await context.newPage();
  const guards = await attachDesk2dPageGuards(page);
  await page.goto(baseUrl + '/', { waitUntil: 'load' });
  await waitForDesk2dReady(page, { requireTestHooks: true });
  if (enablePreview) {
    await ensurePreviewFeaturesEnabled(page);
  }
  return { context, page, guards };
}

/**
 * 8.G failure evidence (#226). Groups close their own contexts in `finally`, before the runner sees the error.
 * So each watched context saves a screenshot of every open page, plus its Playwright trace, just before it
 * closes. A failing group moves that evidence to `test-lab/runs/<stamp>_suite08-failures/<group>/`, which CI
 * uploads. A passing group deletes it. Screenshots are always taken.
 * Trace: on CI (`CI`) or with SUITE08_TRACE=1 it records every Playwright action with its timing,
 * coordinates and call stack. That costs no measurable time (~0.2 MB per failed group). SUITE08_TRACE=full adds DOM
 * snapshots and screencast (~40 % slower, ~100 MB/group, for local repros). SUITE08_TRACE=0 turns it off.
 */
function createGroupFailureEvidence() {
  const traceMode = process.env.SUITE08_TRACE ?? (process.env.CI ? '1' : '0');
  const traceOn = traceMode === '1' || traceMode === 'full';
  const traceFull = traceMode === 'full';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const scratchRoot = path.join(RUNS_DIR, `.suite08-evidence-${stamp}-${process.pid}`);
  let group = null;
  let scratch = null;
  let open = [];
  let seq = 0;

  const capture = async (context) => {
    const dir = scratch;
    if (!dir) return;
    fs.mkdirSync(dir, { recursive: true });
    const n = ++seq;
    const pages = context.pages();
    for (let i = 0; i < pages.length; i++) {
      await pages[i].screenshot({ path: path.join(dir, `context-${n}-page-${i + 1}.png`), timeout: 5000 }).catch(() => {});
    }
    if (traceOn) await context.tracing.stop({ path: path.join(dir, `context-${n}-trace.zip`) }).catch(() => {});
  };

  const startTrace = async (context) => {
    if (traceOn) await context.tracing.start({ screenshots: traceFull, snapshots: traceFull, title: `8.G[${group}]` }).catch(() => {});
  };

  return {
    startTrace,
    capture,
    async watch(result) {
      const { context } = result;
      if (!group) return result;
      await startTrace(context);
      const close = context.close.bind(context);
      let closing = null;
      context.close = (...args) => {
        closing ??= (async () => {
          open = open.filter((c) => c !== context);
          await capture(context);
          await close(...args);
        })();
        return closing;
      };
      open.push(context);
      return result;
    },
    begin(id) {
      group = id;
      seq = 0;
      open = [];
      scratch = path.join(scratchRoot, id.replace(/[^a-z0-9_-]/gi, '_'));
    },
    async end(failed) {
      // A context the group left open is captured and closed here.
      for (const context of [...open]) await context.close().catch(() => {});
      const dir = scratch;
      group = null;
      scratch = null;
      if (!dir || !fs.existsSync(dir)) return null;
      if (!failed) {
        fs.rmSync(dir, { recursive: true, force: true });
        if (fs.existsSync(scratchRoot) && fs.readdirSync(scratchRoot).length === 0) fs.rmSync(scratchRoot, { recursive: true, force: true });
        return null;
      }
      const target = path.join(RUNS_DIR, `${stamp}_suite08-failures`, path.basename(dir));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.renameSync(dir, target);
      if (fs.readdirSync(scratchRoot).length === 0) fs.rmSync(scratchRoot, { recursive: true, force: true });
      return path.relative(REPO_ROOT, target);
    },
  };
}

async function startBlankViaRibbon(page) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.click('[data-testid="ribbon-new"]');
  await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? -1) === 0, null, { timeout: 8000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

/**
 * nybegynder-emne-02: a new user starts on a blank sheet. A check that needs the sample floor plan chooses it the way a
 * user does: the Architectural Floor Plan chip in the first-run Quick setup (one click, it starts at once).
 */
async function startSampleViaQuickSetup(page) {
  const setup = page.locator('.quick-setup');
  await setup.waitFor({ timeout: 8000 });
  await setup.getByTestId('welcome-template-floorplan').click();
  await setup.waitFor({ state: 'detached', timeout: 8000 });
  await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) > 0, null, { timeout: 8000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function getActiveDoc(page) {
  const raw = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
  return JSON.parse(raw).document;
}

async function clickRibbonTab(page, tabName) {
  const tabBtn = page.locator('.ribbon-tab-btn', { hasText: new RegExp(`^${tabName}$`, 'i') }).first();
  await tabBtn.click();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function clickRibbonTool(page, labelRegex) {
  const btn = page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: labelRegex }).first();
  await btn.waitFor({ state: 'visible', timeout: 4000 });
  await btn.click();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function waitRaf(page) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

/**
 * Strict Dead-End Modal Detector (Council-hardened):
 * Inspects `.modal-footer button.btn-primary` directly so active tab toggles (`.mini-btn.accent`)
 * inside `.modal-body` can NEVER mask a disabled primary CTA!
 * A modal with a disabled footer `.btn-primary` is flagged as a dead-end UNLESS there is:
 *   - another enabled non-Cancel/Close footer action, OR
 *   - an empty editable text/search/textarea input inside the modal (e.g. Find & Replace query)
 *     AND the modal is NOT blocked on missing canvas selection / empty drawing blocks.
 */
export async function inspectOpenModalForDeadEnd(page) {
  return page.evaluate(() => {
    const card = document.querySelector('.modal-card');
    if (!card) return { open: false };
    const title = (card.querySelector('.modal-header h3')?.textContent || '').trim();
    const footer = card.querySelector('.modal-footer');
    const footerButtons = footer ? Array.from(footer.querySelectorAll('button')) : [];
    const footerPrimaries = footerButtons.filter((b) => b.classList.contains('btn-primary'));
    const enabledFooterPrimaries = footerPrimaries.filter((b) => !b.disabled);
    const disabledFooterPrimaries = footerPrimaries.filter((b) => b.disabled);
    const otherEnabledFooterActions = footerButtons.filter((b) => {
      if (b.disabled || b.classList.contains('btn-primary')) return false;
      const txt = (b.textContent || '').trim();
      return Boolean(txt) && !/^(Cancel|Close)$/i.test(txt);
    });
    const emptyEditableInputs = Array.from(card.querySelectorAll('input[type="text"], input[type="search"], textarea')).filter(
      (inp) => !inp.disabled && !inp.readOnly && (inp.value || '').trim() === '',
    );
    const bodyText = (card.textContent || '').trim();
    const blockedOnCanvasOrBlocks =
      /select\s+\d|selected:\s*0|compatible selected:\s*0|no blocks defined|0 objs|0 selected/i.test(bodyText);

    const hasDisabledFooterPrimary = disabledFooterPrimaries.length > 0 && enabledFooterPrimaries.length === 0;
    const isDeadEnd =
      hasDisabledFooterPrimary &&
      otherEnabledFooterActions.length === 0 &&
      (blockedOnCanvasOrBlocks || emptyEditableInputs.length === 0);

    return {
      open: true,
      title,
      footerPrimaryCount: footerPrimaries.length,
      enabledFooterPrimaryLabels: enabledFooterPrimaries.map((b) => (b.textContent || '').trim()),
      disabledFooterPrimaryLabels: disabledFooterPrimaries.map((b) => (b.textContent || '').trim()),
      otherEnabledFooterActionCount: otherEnabledFooterActions.length,
      emptyEditableInputsCount: emptyEditableInputs.length,
      blockedOnCanvasOrBlocks,
      isDeadEnd,
    };
  });
}

/**
 * Shared Tier 1 Workflow Oracle Checks (imported by `run-mutants.mjs` to empirically verify
 * that Suite 08 kills UX regressions like M16_CONSTRAINT_DEADEND_DISABLED and M17_NEST_SILENT_ZERO!).
 */
export const tier1WorkflowChecks = {
  async checkConstraintsNotDeadEnd(page) {
    await ensurePreviewFeaturesEnabled(page);
    await page.keyboard.press('Escape');
    await waitRaf(page);
    await clickRibbonTab(page, 'Parametric');
    await clickRibbonTool(page, /^(Builder\.\.\.|Geom Constraint)$/i);
    await page.waitForSelector('.modal-card', { timeout: 4000 });
    const modalInfo = await inspectOpenModalForDeadEnd(page);
    assert(
      modalInfo.open && !modalInfo.isDeadEnd,
      `Verb-first dead-end modal detected in Constraints: ${JSON.stringify(modalInfo)}`,
    );
    const primaryBtn = page.locator('[data-testid="constraint-primary-btn"]');
    assert(!(await primaryBtn.isDisabled()), 'Constraints primary CTA is disabled on 0 selection (verb-first dead-end!)');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
  },

  async checkNestSilentZeroRejected(page) {
    await ensurePreviewFeaturesEnabled(page);
    await startBlankViaRibbon(page);
    for (const [a, b] of [
      ['0,0', '100,0'],
      ['100,0', '100,60'],
    ]) {
      await submitCli(page, 'LINE');
      await submitCli(page, a);
      await submitCli(page, b);
      await submitCli(page, '');
    }
    await clickRibbonTab(page, 'Output');
    await clickRibbonTool(page, /^2D Nesting$/i);
    await page.waitForSelector('[data-testid="nest-apply-btn"]', { timeout: 4000 });
    await page.waitForTimeout(300);
    const stillOpen = await page.locator('.modal-card').isVisible();
    assert(stillOpen, 'Nesting silently closed on 0 closed profiles instead of showing actionable error!');
    const text = await page.locator('.modal-card').innerText();
    assert(
      /No (closed 2D|nestable closed) parts|Cannot nest|Auto-Join/i.test(text),
      `Nesting missing actionable 0-profile error: "${text.slice(0, 140)}"`,
    );
    assert(await page.locator('[data-testid="nest-apply-btn"]').isDisabled(), 'Apply button should stay disabled on 0 parts');
    await page.keyboard.press('Escape');
  },
};

function writeFrictionAuditArtifacts(scorecard, runnerSummary) {
  fs.mkdirSync(RUNS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const jsonPath = path.join(RUNS_DIR, `${stamp}_suite08-ux-friction-audit.json`);
  const mdPath = path.join(RUNS_DIR, `${stamp}_suite08-ux-friction-audit.md`);
  fs.writeFileSync(
    jsonPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        verifiedCommands: SUITE08_VERIFIED_COMMANDS,
        summary: runnerSummary,
        scorecard,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  const lines = [
    '# Desk2D Suite 08 — Interactive CAD Workflows & UX Friction Audit',
    '',
    `- Generated: ${new Date().toISOString()}`,
    `- Tests: PASS=${runnerSummary.counts.PASS}, FAIL=${runnerSummary.counts.FAIL}`,
    `- L3 Verified Commands (${SUITE08_VERIFIED_COMMANDS.length}): ${SUITE08_VERIFIED_COMMANDS.join(', ')}`,
    '',
    '| Feature / Workflow | Entry Point | Mode | Dead-End | Outcome | Notes |',
    '| --- | --- | --- | --- | --- | --- |',
    ...scorecard.map(
      (s) =>
        `| ${s.feature} | ${s.entry} | ${s.mode} | ${s.deadEnd ? 'YES (FAIL)' : 'No'} | ${s.ok ? 'PASS' : 'FAIL'} | ${s.note} |`,
    ),
    '',
  ];
  fs.writeFileSync(mdPath, lines.join('\n'), 'utf8');
  return { jsonPath, mdPath };
}

/**
 * Loads every `./08-groups/*.mjs` section. Each module default-exports
 * `{ id, title, commands: string[], run(ctx) }` — one file per feature group so parallel
 * branches never edit the same lines of this suite.
 */
export async function loadGroupSections() {
  const dir = path.join(__dirname, '08-groups');
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort();
  const sections = [];
  for (const f of files) {
    const mod = (await import(new URL(`./08-groups/${f}`, import.meta.url).href)).default;
    assert(mod && typeof mod.id === 'string' && typeof mod.run === 'function', `08-groups/${f} must default-export { id, title, commands, run }`);
    sections.push(mod);
  }
  return sections;
}

export async function runCadWorkflowsSuite({
  recordHistory = false,
  releaseCandidate = false,
  only = process.env.SUITE08_ONLY || null,
} = {}) {
  const groups = await loadGroupSections();
  const wantedSections = only ? checkSuite08Sections(only, groups.map((group) => group.id)) : [];
  const verifiedBuild = verifyBuildManifestArtifacts(['v1-test'], {
    requireLiveWorktreeMatch: releaseCandidate,
  });
  const verInfo = readAppVersionInfo();
  const runner = new LabSuiteRunner('08-cad-workflows-e2e', {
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

  // `--only <groupId>` / SUITE08_ONLY=<groupId>: run just that 8.G group section (fast per-branch loop).
  // `--only 8.1a` runs just the default Ribbon check without the full Preview sweep.
  // `--only core` runs only the built-in 8.1–8.x tests; `--only groups` runs every 8.G group section (cross-group
  // regression check before a branch reports done). Several values may be comma-separated. Default: everything.
  const discoverabilityOnly = wantedSections.includes('8.1a') && !wantedSections.includes('core');
  if (only) {
    const runTest = runner.test.bind(runner);
    runner.test = (name, fn, opts) => {
      const isGroup = name.startsWith('8.G[');
      const wanted = (discoverabilityOnly && name.startsWith('8.1a ')) || wantedSections.some((section) =>
        section === 'core' ? !isGroup : isGroup && (section === 'groups' || name.startsWith(`8.G[${section}]`)),
      );
      return wanted ? runTest(name, fn, opts) : Promise.resolve();
    };
  }

  console.log('\n=== Suite 08: Interactive CAD Workflows, Verb-First Ergonomics & UX Friction Gate ===');
  const srv = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v1-test') });
  const browser = await launchEdgeBrowser({ headless: true });
  const scorecard = [];

  async function recordStep(feature, entry, mode, fn) {
    try {
      const note = await fn();
      scorecard.push({ feature, entry, mode, deadEnd: false, ok: true, note: String(note || 'Verified') });
    } catch (err) {
      scorecard.push({
        feature,
        entry,
        mode,
        deadEnd: /dead-end/i.test(String(err?.message || '')),
        ok: false,
        note: String(err?.message || err).split('\n')[0].slice(0, 180),
      });
      throw err;
    }
  }

  try {
    // 8.1 FULL RIBBON VERB-FIRST DEAD-END SWEEP ON BOTH POPULATED AND BLANK DRAWINGS (DEFAULT CORE + ALL 7 TABS!)
    await runner.test(discoverabilityOnly ? '8.1a Default Core top-menu discoverability' : '8.1 Ribbon Verb-First Dead-End Sweep across default Core & all 7 tabs (populated & blank, 0 selection): zero dead-end modals & exact routing', async () => {
      const { context, page, guards } = await openWorkflowPage(browser, srv.baseUrl, { width: 1440, height: 900 }, { enablePreview: false });

      // 8.1a Default Core-mode (Preview = OFF) Top-Menu Discoverability Gate:
      // Every graduated feature must be discoverable & clickable directly from the default top Ribbon without enabling Preview!
      await recordStep('Default Core Top-Menu Discoverability', 'Preview=OFF Ribbon Tabs', 'Graduated Features', async () => {
        const coreTabs = (await page.locator('.ribbon-tab-btn').allInnerTexts()).map((t) => t.trim());
        for (const requiredTab of ['Home', 'Insert', 'Annotate', 'Parametric', 'View', 'Tools', 'Power Edit', 'Output']) {
          assert(coreTabs.includes(requiredTab), `Graduated features must expose ${requiredTab} tab in default Core mode; got [${coreTabs.join(', ')}]`);
        }
        await clickRibbonTab(page, 'Tools');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('[data-testid="nest-apply-btn"]', { timeout: 4000 });
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="DWGCOMPARE"]').count() >= 1, 'Graduated DWG Compare missing on Tools in Core mode');
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="NESTREMNANT"]').count() >= 1, 'Graduated Nest on Remnant missing on Tools in Core mode');
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="SPLITPARTS"]').count() === 0, 'Preview-gated Split Parts must stay hidden in Core mode');
        for (const cmd of ['SCRIPT', 'APPLOAD', 'JSRUN', 'ALIASEDIT']) {
          assert(await page.locator(`.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="${cmd}"]`).count() >= 1, `Graduated Scripts & Macros button ${cmd} missing on Tools in Core mode`);
        }

        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('[data-testid="nest-apply-btn"]', { timeout: 4000 });
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="ENGRAVETEXT"]').count() >= 1, 'Graduated Engrave Name missing on Output in Core mode');
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="MVIEW"]').count() >= 1, 'Graduated MVIEW missing on Output in Core mode');
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="LASERCLEAN"]').count() >= 1, 'Graduated Laser Clean missing on Output in Core mode');
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="NESTREMNANT"]').count() >= 1, 'Graduated Nest on Remnant missing on Output in Core mode');
        await clickRibbonTab(page, 'View');
        await clickRibbonTool(page, /^Academy$/i);
        await page.getByTestId('academy-close').click();
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Box Maker$/i);
        await page.locator('.fbox-preview svg').waitFor();
        await page.keyboard.press('Escape');
        await page.locator('.fbox-body').waitFor({ state: 'hidden' });
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="GCODEOUT"]').count() === 0, 'Preview-gated CNC/CAM must stay hidden in Core mode');
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="SPLITPARTS"]').count() === 0, 'Preview-gated Split Parts must stay hidden on Output in Core mode');
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="LASERHEAL"]').count() === 0, 'Preview-gated Laser-Heal must stay hidden on Output in Core mode');

        await clickRibbonTab(page, 'Insert');
        for (const lbl of [/^Spur Gear$/i, /^SVG Import$/i, /^Img Clip$/i]) {
          const count = await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: lbl }).count();
          assert(count >= 1, `Core Insert button ${lbl} missing in default Core mode`);
        }
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="TOOLPALETTES"]').count() >= 1, 'Graduated Symbol Library missing on Insert in Core mode');
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="BEDIT"]').count() >= 1, 'Graduated Block Editor missing on Insert in Core mode');
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="FINDBLOCKS"]').count() >= 1, 'Graduated Find Blocks missing on Insert in Core mode');
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="REGION"]').count() >= 1, 'Graduated Region missing on Insert in Core mode');
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="SUPERHATCH"]').count() >= 1, 'Graduated SuperHatch missing on Insert in Core mode');
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="GRADIENT"]').count() >= 1, 'Graduated Gradient missing on Insert in Core mode');
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="UNION"]').count() >= 1, 'Graduated Union missing on Insert in Core mode');
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="SUBTRACT"]').count() >= 1, 'Graduated Subtract missing on Insert in Core mode');
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="INTERSECT"]').count() >= 1, 'Graduated Intersect missing on Insert in Core mode');
        assert(
          (await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AIIMPORT"]').count()) >= 1,
          'Graduated Illustrator Import missing on Insert in Core mode',
        );
        await clickRibbonTab(page, 'Tools');
        assert(
          (await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]').count()) >= 1,
          'Graduated Illustrator → Laser missing on Tools in Core mode',
        );
        await clickRibbonTab(page, 'Home');
        assert(await page.locator('[data-testid="ribbon-draw-more"]').count() >= 1, 'Graduated Draw · More curves slide-out missing on Home in Core mode');
        return `Verified default Core top-menu tabs [${coreTabs.join(', ')}]: graduated groups active (incl. Illustrator Import / Laser Studio, Laser Clean, Nest on Remnant, Box Maker, Academy, Find Blocks, Scripts & Macros) & Preview-only groups (CAM, Split Parts, GD&T) gated off`;
      });

      if (discoverabilityOnly) {
        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors in default Core');
        await context.close();
        return { discoverability: true };
      }
      await ensurePreviewFeaturesEnabled(page);
      const SKIP_LABELS = /^(PDF Import|SVG Import|Illustrator Import|Image|WBlock|Attach Xref|eTransmit ZIP|Export DWG|Export DXF|Save \.f2d|Export SVG|Export PNG|Save \.dwt|Delete Constr)$/i;
      let buttonsTested = 0;
      const deadEnds = [];
      const routingChecks = {
        foundNestInRibbon: false,
        dimConstraintOpenedDimTab: false,
        geomConstraintOpenedGeomTab: false,
        symbolLibraryUnifiedCount: 0,
      };

      const sweepAllTabs = async (drawingLabel) => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const tabs = page.locator('.ribbon-tab-btn');
        const tabCount = await tabs.count();
        // 7 core/preview tabs + the preview-only Power Edit tab (test name kept stable for the run ledger).
        assert(tabCount === 8, `Expected 8 ribbon tabs, got ${tabCount}`);
        for (let t = 0; t < tabCount; t++) {
          await tabs.nth(t).click();
          await waitRaf(page);
          const tabName = (await tabs.nth(t).innerText()).trim();
          const btns = page.locator('.cad-ribbon-strip .cad-tool-btn');
          const btnCount = await btns.count();
          for (let b = 0; b < btnCount; b++) {
            const btn = btns.nth(b);
            const label = (await btn.innerText()).trim().replace(/\s+/g, ' ');
            if (!label || SKIP_LABELS.test(label)) continue;
            await page.keyboard.press('Escape');
            await page.keyboard.press('Escape');
            await waitRaf(page);
            await btn.click();
            await waitRaf(page);
            buttonsTested++;
            const modalInfo = await inspectOpenModalForDeadEnd(page);
            if (modalInfo.open) {
              if (modalInfo.isDeadEnd) {
                deadEnds.push(`[${drawingLabel}] ${tabName} -> "${label}" opened dead-end modal "${modalInfo.title}" (disabled: ${modalInfo.disabledFooterPrimaryLabels.join(', ')})`);
              }
              if (drawingLabel === 'populated') {
                if (/^2D Nesting$/i.test(label)) {
                  routingChecks.foundNestInRibbon = true;
                  assert((await page.locator('[data-testid="nest-apply-btn"]').count()) === 1, 'Ribbon "2D Nesting" did not open Nesting Studio');
                }
                if (/^Dim Constraint$/i.test(label)) {
                  routingChecks.dimConstraintOpenedDimTab = (await page.locator('[data-testid="constraint-tab-dim"].accent').count()) === 1;
                  assert(routingChecks.dimConstraintOpenedDimTab, 'Ribbon "Dim Constraint" opened Geometric tab instead of Dimensional tab!');
                }
                if (/^(Builder\.\.\.|Geom Constraint)$/i.test(label)) {
                  routingChecks.geomConstraintOpenedGeomTab = (await page.locator('[data-testid="constraint-tab-geom"].accent').count()) === 1;
                  assert(routingChecks.geomConstraintOpenedGeomTab, `Ribbon "${label}" did not open Geometric tab!`);
                }
                if (/^Symbol Library$/i.test(label)) {
                  const symCount = await page.locator('[data-testid="symbol-grid"] button').count();
                  routingChecks.symbolLibraryUnifiedCount = symCount;
                  assert(symCount >= 60, `Ribbon "Symbol Library" expected unified 60+ symbols, got ${symCount}`);
                  assert((await page.locator('.modal-card label', { hasText: /^Insert [XY]$/i }).count()) === 0, 'Symbol Library still forces raw Insert X/Y inputs!');
                }
              }
              await page.keyboard.press('Escape');
              await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
            } else {
              if (drawingLabel === 'populated' && /^Symbol Library$/i.test(label)) {
                // The Symbol Library is a docked, non-modal palette (stays open while stamping many symbols).
                await page.waitForSelector('[data-testid="symbol-palette"] [data-testid="symbol-search-input"]', { timeout: 3000 });
                const symCount = await page.locator('[data-testid="symbol-grid"] [data-testid^="symbol-place-"]').count();
                routingChecks.symbolLibraryUnifiedCount = symCount;
                assert(symCount >= 60, `Ribbon "Symbol Library" expected unified 60+ symbols, got ${symCount}`);
                assert((await page.locator('[data-testid="symbol-palette"] label', { hasText: /^Insert [XY]$/i }).count()) === 0, 'Symbol Library still forces raw Insert X/Y inputs!');
                await page.locator('[data-testid="symbol-palette"] .dock-close').click();
                await waitRaf(page);
              }
              if (drawingLabel === 'populated' && /^d Dist$/i.test(label)) {
                const activeCmd = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name || '');
                routingChecks.dimConstraintOpenedDimTab = /DCDISTANCE|CONSTRAIN_PICK/i.test(activeCmd);
                assert(routingChecks.dimConstraintOpenedDimTab, `Ribbon "${label}" did not start dimensional constraint pick (got "${activeCmd}")!`);
              }
              await page.keyboard.press('Escape');
              await waitRaf(page);
            }
          }
        }
      };

      await recordStep('All 7 Ribbon Tabs Verb-First Sweep (Populated + Blank)', 'Ribbon (All 7 Tabs)', 'Verb-First (0 selection)', async () => {
        await sweepAllTabs('populated');
        await startBlankViaRibbon(page);
        await sweepAllTabs('blank');

        assert(deadEnds.length === 0, `Verb-first dead-end modals detected:\n  - ${deadEnds.join('\n  - ')}`);
        assert(routingChecks.foundNestInRibbon, 'Nest & CAM is NOT discoverable from the Ribbon!');
        assert(routingChecks.dimConstraintOpenedDimTab, 'Dim Constraint ribbon routing failed');
        assert(routingChecks.geomConstraintOpenedGeomTab, 'Geom Constraint ribbon routing failed');
        assert(routingChecks.symbolLibraryUnifiedCount >= 60, 'Unified Symbol Library check failed');

        // Verify blank INSERT & BEDIT escape hatches transition cleanly to Symbol Library
        await clickRibbonTab(page, 'Insert');
        await clickRibbonTool(page, /^Insert Block$/i);
        await page.locator('[data-testid="insert-browse-symbols-btn"]').click();
        await page.waitForSelector('[data-testid="symbol-search-input"]', { timeout: 3000 });
        await page.keyboard.press('Escape');

        await clickRibbonTool(page, /^Block Editor$/i);
        await page.locator('[data-testid="bedit-browse-symbols-btn"]').click();
        await page.waitForSelector('[data-testid="symbol-search-input"]', { timeout: 3000 });
        await page.keyboard.press('Escape');

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors during Ribbon sweep');
        return `${buttonsTested} clicks across populated + blank drawings; 0 dead-ends; Nest/Dim/Geom/BEDIT/INSERT/ATTDEF verified`;
      });

      await context.close();
      return { buttonsTested, ...routingChecks };
    });

    // 8.2 UNIFIED SYMBOL INSERTION WORKFLOW (GHOST PIXELS, OSNAP, ATTRIBUTES, DEFERRED REGISTRY, ESC/UNDO ATOMICITY)
    await runner.test('8.2 Unified Symbol Insertion workflow: Ribbon -> Esc zero-orphan -> Ghost preview pixels -> OSNAP + Rotate + Attributes + Undo', async () => {
      const { context, page, guards } = await openWorkflowPage(browser, srv.baseUrl);
      await startBlankViaRibbon(page);

      let resultDetails = {};
      await recordStep('Unified Symbol Insertion', 'Ribbon Insert -> Symbol Library & CLI SYMBOLS', 'Canvas-First Ghost + OSNAP', async () => {
        // Draw reference line (0,0)->(100,0) and frame viewport
        await submitCli(page, 'LINE');
        await submitCli(page, '0,0');
        await submitCli(page, '100,0');
        await submitCli(page, '');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-30,-30');
        await submitCli(page, '150,90');
        await waitRaf(page);

        // 1. Open Symbol Library, click Place on Canvas, then press Esc BEFORE clicking -> ZERO orphan block leaked!
        await clickRibbonTab(page, 'Insert');
        await clickRibbonTool(page, /^Symbol Library$/i);
        await page.waitForSelector('[data-testid="symbol-search-input"]', { timeout: 4000 });
        const totalSymbols = await page.locator('[data-testid="symbol-grid"] button').count();
        assert(totalSymbols >= 60, `Expected unified 60+ symbol library, got ${totalSymbols}`);
        await page.locator('[data-testid="symbol-search-input"]').fill('bolt');
        await waitRaf(page);
        await page.locator('[data-testid="symbol-grid"] button').first().click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'PLACEBLOCK', null, { timeout: 3000 });
        await page.keyboard.press('Escape');
        await waitRaf(page);
        let doc = await getActiveDoc(page);
        assert(Object.keys(doc.blocks).length === 0, `Esc before first stamp leaked orphan block(s): ${Object.keys(doc.blocks).join(',')}`);

        // 2. Re-open Symbol Library, search M12 Bolt, Place on Canvas, hover canvas & verify LIVE GHOST pixels on overlay canvas!
        await clickRibbonTool(page, /^Symbol Library$/i);
        await page.waitForSelector('[data-testid="symbol-search-input"]', { timeout: 4000 });
        await page.locator('[data-testid="symbol-search-input"]').fill('bolt');
        await waitRaf(page);
        await page.locator('[data-testid="symbol-grid"] button').first().click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

        const pt1 = await worldToPagePoint(page, 100.4, 0.3);
        await page.mouse.move(pt1.x, pt1.y);
        await waitRaf(page);
        const ghostPixelCount = await page.evaluate(() => {
          const ov = document.querySelector('[data-testid="cad-overlay-canvas"]');
          if (!ov) return 0;
          const ctx = ov.getContext('2d');
          const d = ctx.getImageData(0, 0, ov.width, ov.height).data;
          let nonEmpty = 0;
          for (let i = 3; i < d.length; i += 16) if (d[i] > 20) nonEmpty++;
          return nonEmpty;
        });
        assert(ghostPixelCount > 25, `Expected visible live ghost preview on overlay canvas before click, got ${ghostPixelCount} pixels`);

        // 3. Click near endpoint (100, 0) -> OSNAP snaps symbol #1 onto (100, 0) & seeds default attributes!
        await page.mouse.click(pt1.x, pt1.y);
        await waitRaf(page);
        doc = await getActiveDoc(page);
        let inserts = doc.entities.filter((e) => e.type === 'insert');
        assert(inserts.length === 1, `Expected 1 placed symbol, got ${inserts.length}`);
        assert(pointDistance(inserts[0].position, { x: 100, y: 0 }) < 1e-2, `Symbol #1 did not snap to (100,0): ${JSON.stringify(inserts[0].position)}`);
        assert(Boolean(inserts[0].attributes && Object.keys(inserts[0].attributes).length > 0), `Bolt symbol insert missing default BOM attributes: ${JSON.stringify(inserts[0].attributes)}`);

        // 4. Rotate +90° chip -> stamp #2 at (25, 45) -> Escape -> 2x Ctrl+Z removes BOTH inserts AND block definition atomically!
        await page.locator('.cli-opt-chip', { hasText: /Rotate \+90/i }).first().click();
        await waitRaf(page);
        const pt2 = await worldToPagePoint(page, 25, 45);
        await page.mouse.move(pt2.x, pt2.y);
        await waitRaf(page);
        await page.mouse.click(pt2.x, pt2.y);
        await waitRaf(page);
        doc = await getActiveDoc(page);
        inserts = doc.entities.filter((e) => e.type === 'insert');
        assert(inserts.length === 2 && Math.abs(inserts[1].rotation - Math.PI / 2) < 1e-2, 'Symbol #2 rotation +90° mismatch');

        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.entities.filter((e) => e.type === 'insert').length === 1, '1st Ctrl+Z did not remove 2nd stamp');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.entities.filter((e) => e.type === 'insert').length === 0, '2nd Ctrl+Z did not remove 1st stamp');
        assert(Object.keys(doc.blocks).length === 0, `2nd Ctrl+Z left orphan block definition behind: ${Object.keys(doc.blocks).join(',')}`);

        // 5. Verify `SYMBOLS` CLI alias opens the exact same unified Symbol Library
        await submitCli(page, 'SYMBOLS');
        await page.waitForSelector('[data-testid="symbol-search-input"]', { timeout: 3000 });
        await page.keyboard.press('Escape');

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Errors in Symbol Insertion workflow');
        resultDetails = { totalSymbols, ghostPixelCount, attrsSeeded: true, atomicUndoOk: true };
        return `${totalSymbols} symbols; Esc zero-orphan; ghost pixels=${ghostPixelCount}; OSNAP +90° + BOM attrs + atomic Ctrl+Z`;
      });

      await context.close();
      return resultDetails;
    });

    // 8.2b MANY SYMBOLS FAST (docked palette stays open, switch symbol while stamping, unit-aware scale, auto designators)
    //      + door-click WALLOPENING + pin-to-pin WIRECONNECT + WIREREPORT table — all mouse-driven, clicks counted.
    await runner.test('8.2b Many symbols fast: 5 doors + 3 windows + 4 electrical in one palette session, wall openings, wires & wire list', async () => {
      const { context, page, guards } = await openWorkflowPage(browser, srv.baseUrl);
      await startBlankViaRibbon(page);
      let resultDetails = {};
      await recordStep('Symbol Palette multi-stamp + Floor Plan & Wiring', 'Ribbon Insert -> Symbol Library; Home -> Floor Plan; Annotate -> Wiring', 'Canvas-First continuous', async () => {
        let clicks = 0;
        const clickWorld = async (wx, wy) => {
          const p = await worldToPagePoint(page, wx, wy);
          await page.mouse.move(p.x, p.y);
          await waitRaf(page);
          await page.mouse.click(p.x, p.y);
          await waitRaf(page);
          clicks++;
        };
        const clickEl = async (selector) => {
          await page.locator(selector).first().click();
          await waitRaf(page);
          clicks++;
        };
        const inserts = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'insert');

        // Two LINE wall faces (150 mm wall) — most users draw walls with LINE/PLINE
        await submitCli(page, 'LINE');
        await submitCli(page, '0,0');
        await submitCli(page, '12000,0');
        await submitCli(page, '');
        await submitCli(page, 'LINE');
        await submitCli(page, '0,150');
        await submitCli(page, '12000,150');
        await submitCli(page, '');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-500,-1500');
        await submitCli(page, '12500,1500');
        await clickRibbonTab(page, 'Insert');

        // --- Stamping: 1 palette open + (tile + N clicks) per symbol type, never reopening the library ---
        clicks = 0;
        await clickRibbonTool(page, /^Symbol Library$/i);
        clicks++;
        await page.waitForSelector('[data-testid="symbol-palette"]', { timeout: 3000 });
        await clickEl('[data-testid="symbol-place-DOOR-SINGLE-90"]');
        // The click sets the symbol's base point along the wall. Each door spans x - 40 to x + 940 mm.
        const doorXs = [1000, 2300, 3600, 4900, 6200];
        for (const x of doorXs) await clickWorld(x, 75);
        assert(await page.locator('[data-testid="symbol-palette"]').isVisible(), 'Palette closed while stamping doors');
        await clickEl('[data-testid="symbol-place-WINDOW-120"]');
        // Each window starts at the click. Keep 300 mm between openings and 200 mm to the wall end.
        for (const x of [7600, 9100, 10600]) await clickWorld(x, 75);
        await clickEl('[data-testid="symbol-place-ELEC-LAMP-PILOT"]');
        await clickWorld(1000, -1000);
        await clickWorld(2000, -1000);
        await clickEl('[data-testid="symbol-place-ELEC-FUSE"]');
        await clickWorld(0, -1000);
        await clickEl('[data-testid="symbol-place-ELEC-PUSHBUTTON"]');
        await clickWorld(3000, -1000);
        const stampClicks = clicks;
        await page.mouse.move(5, 5);
        await page.keyboard.press('Escape'); // finish placing (palette stays open)
        await waitRaf(page);
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand)) === null, 'Esc did not finish PLACEBLOCK');

        const ins = await inserts();
        const byBlock = (prefix) => ins.filter((e) => e.blockName.startsWith(prefix));
        assert(ins.length === 12, `Expected 12 placed symbols, got ${ins.length}`);
        assert(byBlock('DOOR-SINGLE-90').length === 5 && byBlock('WINDOW-120').length === 3, 'Door/window counts wrong');
        assert(byBlock('DOOR').every((e) => Math.abs(e.scaleX - 10) < 1e-9), `90 cm doors must be scaled x10 in a mm drawing: ${byBlock('DOOR').map((e) => e.scaleX)}`);
        assert(byBlock('WINDOW').every((e) => Math.abs(e.scaleX - 10) < 1e-9), 'Windows must be scaled x10 in a mm drawing');
        assert(byBlock('ELEC').every((e) => Math.abs(e.scaleX - 1) < 1e-9), 'Electrical (mm) symbols must stay at scale 1');
        const tags = byBlock('ELEC').map((e) => e.attributes?.TAG).sort();
        assert(JSON.stringify(tags) === JSON.stringify(['F1', 'H1', 'H2', 'S1']), `Auto designators wrong: ${tags}`);
        assert(stampClicks === 18, `Expected 18 clicks for 12 symbols of 5 types, got ${stampClicks}`);

        // --- Wall openings: already cut on placement. Home -> Floor Plan -> Wall Opening on each door must not cut again ---
        clicks = 0;
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Wall Opening$/i);
        clicks++;
        for (const x of doorXs) await clickWorld(x, 95); // on the door leaf near the hinge
        const openingClicks = clicks;
        await page.mouse.move(5, 5);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        let doc = await getActiveDoc(page);
        const lines = doc.entities.filter((e) => e.type === 'line');
        const jambs = lines.filter((l) => Math.abs(l.p1.x - l.p2.x) < 1e-6 && Math.abs(Math.abs(l.p1.y - l.p2.y) - 150) < 1e-6);
        assert(jambs.length === 16, `Expected 16 square jamb lines for 5 door and 3 window openings, got ${jambs.length} (${lines.length} lines)`);
        for (const d of byBlock('DOOR')) {
          const now = doc.entities.find((e) => e.id === d.id);
          assert(Math.abs(now.position.y - 75) < 1e-6, `Door not centred in the wall: x=${now.position.x} y=${now.position.y}`);
          const gapL = jambs.some((j) => Math.abs(j.p1.x - (now.position.x - 40)) < 1e-6);
          const gapR = jambs.some((j) => Math.abs(j.p1.x - (now.position.x + 940)) < 1e-6);
          assert(gapL && gapR, `Opening is not jamb-to-jamb around the door at x=${now.position.x}`);
        }

        // --- Wires: zoom to the schematic, Connect Wire, click pin ends (pins highlight under the cursor) ---
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-200,-1150');
        await submitCli(page, '2200,-850');
        doc = await getActiveDoc(page);
        const pinWorld = (insId, pinId) => {
          const e = doc.entities.find((x) => x.id === insId);
          const def = doc.blocks[e.blockName];
          const pin = def.connectionPins.find((p) => p.id === pinId);
          return { x: e.position.x + pin.position.x * e.scaleX, y: e.position.y + pin.position.y * e.scaleY };
        };
        const fuse = doc.entities.find((e) => e.type === 'insert' && e.attributes?.TAG === 'F1');
        const h1 = doc.entities.find((e) => e.type === 'insert' && e.attributes?.TAG === 'H1');
        const h2 = doc.entities.find((e) => e.type === 'insert' && e.attributes?.TAG === 'H2');
        clicks = 0;
        // Wire tools stay in Annotate › Wiring (Wall Opening above is in Home › Floor Plan)
        await clickRibbonTab(page, 'Annotate');
        await clickRibbonTool(page, /^Connect Wire$/i);
        clicks++;
        const fusePins = doc.blocks[fuse.blockName].connectionPins.map((p) => p.id);
        const lampPins = doc.blocks[h1.blockName].connectionPins.map((p) => p.id);
        const f2 = pinWorld(fuse.id, fusePins[fusePins.length - 1]);
        await clickWorld(f2.x + 1, f2.y + 1);
        const pinHoverMarker = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.step ?? -1);
        assert(pinHoverMarker === 1, 'WIRECONNECT did not accept the first pin click');
        const l1 = pinWorld(h1.id, lampPins[0]);
        await clickWorld(l1.x - 1, l1.y + 1);
        const l1b = pinWorld(h1.id, lampPins[lampPins.length - 1]);
        await clickWorld(l1b.x + 1, l1b.y - 1);
        const l2 = pinWorld(h2.id, lampPins[0]);
        await clickWorld(l2.x - 1, l2.y - 1);
        const wireClicks = clicks;
        await page.mouse.move(5, 5);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        const nets = doc.wireNets || [];
        assert(nets.length === 2, `Expected 2 wires, got ${nets.length}`);
        assert(JSON.stringify(nets.map((n) => n.wireNumber)) === JSON.stringify(['W001', 'W002']), `Wire numbers: ${nets.map((n) => n.wireNumber)}`);
        assert(nets[0].from.insertId === fuse.id && nets[0].to.insertId === h1.id, 'Wire 1 not F1 -> H1');
        const labels = nets.map((n) => doc.entities.find((e) => e.id === n.labelEntityId));
        assert(labels.every((l) => l && l.type === 'text' && l.layer === 'E-WIRE'), 'Wire numbers are not shown on the drawing (E-WIRE)');

        // --- Wire list: one click opens a real table with designators ---
        await clickRibbonTool(page, /^Wire List$/i);
        await page.waitForSelector('[data-testid="wire-report-table"]', { timeout: 3000 });
        const tableText = await page.locator('[data-testid="wire-report-table"]').innerText();
        assert(/W001/.test(tableText) && /F1/.test(tableText) && /H1/.test(tableText) && /H2/.test(tableText), `Wire table missing designators: ${tableText}`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Errors in multi-symbol workflow');
        resultDetails = { stampClicks, openingClicks, wireClicks, symbols: ins.length, wires: nets.length };
        return `12 symbols in ${stampClicks} clicks (1 palette session), 8 openings cut on placement; Wall Opening on 5 doors (${openingClicks} clicks) cut nothing twice; 2 wires in ${wireClicks} clicks; designators F1/H1/H2/S1`;
      });
      await context.close();
      return resultDetails;
    });

    // 8.3 INTERACTIVE CONSTRAINTS WORKFLOW (VERB-FIRST, INVALID PICK REJECTION, 1-LINE DISTANCE, PARAMETER DRIVE, PARALLEL->PERP, NOUN-FIRST)
    await runner.test('8.3 Constraints workflow: invalid-pick safety, 1-line Distance, parameter-driven Radius, Parallel->Perp & Noun-First', async () => {
      const { context, page, guards } = await openWorkflowPage(browser, srv.baseUrl);
      await startBlankViaRibbon(page);

      await recordStep('2D Parametric Constraints (GCON / DCON)', 'Ribbon Parametric -> Geom/Dim Constraint', 'Verb-First + Noun-First + Safe Rollback', async () => {
        await submitCli(page, 'LINE');
        await submitCli(page, '0,0');
        await submitCli(page, '60,15');
        await submitCli(page, '');
        await submitCli(page, 'LINE');
        await submitCli(page, '0,50');
        await submitCli(page, '60,75');
        await submitCli(page, '');
        await submitCli(page, 'CIRCLE');
        await submitCli(page, '130,30');
        await submitCli(page, '10');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-30,-30');
        await submitCli(page, '180,100');
        await page.keyboard.press('Escape');
        await waitRaf(page);

        const openDimBuilder = async () => {
          await clickRibbonTool(page, /^(Builder\.\.\.|Geom Constraint|Dim Constraint)$/i);
          await page.waitForSelector('.modal-card', { timeout: 4000 });
          const dimTab = page.locator('[data-testid="constraint-tab-dim"]');
          if ((await dimTab.count()) > 0 && (await page.locator('[data-testid="constraint-tab-dim"].accent').count()) === 0) {
            await dimTab.click();
          }
          await page.waitForSelector('[data-testid="constraint-tab-dim"].accent', { timeout: 4000 });
          await waitRaf(page);
        };
        const openGeomBuilder = async () => {
          await clickRibbonTool(page, /^(Builder\.\.\.|Geom Constraint)$/i);
          await page.waitForSelector('[data-testid="constraint-primary-btn"]', { timeout: 4000 });
          const geomTab = page.locator('[data-testid="constraint-tab-geom"]');
          if ((await geomTab.count()) > 0 && (await page.locator('[data-testid="constraint-tab-geom"].accent').count()) === 0) {
            await geomTab.click();
          }
          await waitRaf(page);
        };

        // 1. NEGATIVE SAFETY TEST: Pick a LINE while RADIUS is active -> must reject pick WITHOUT poisoning doc.constraints!
        await clickRibbonTab(page, 'Parametric');
        await openDimBuilder();
        await page.locator('[data-testid=\"constraint-kind-radius\"]').click();
        await page.locator('[data-testid="constraint-value-input"]').fill('25');
        await page.locator('[data-testid="constraint-param-name-input"]').fill('R_HOLE');
        await page.locator('[data-testid="constraint-primary-btn"]').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'CONSTRAIN_PICK', null, { timeout: 3000 });

        const wrongLinePt = await worldToPagePoint(page, 30, 7.5);
        await page.mouse.click(wrongLinePt.x, wrongLinePt.y);
        await waitRaf(page);
        const stillPicking = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name);
        assert(stillPicking === 'CONSTRAIN_PICK', 'Invalid line click during RADIUS should keep CONSTRAIN_PICK active!');
        assert(((await getActiveDoc(page)).constraints ?? []).length === 0, 'Invalid line click poisoned doc.constraints!');

        // Now click the valid circle rim (140, 30) -> applies RADIUS=R_HOLE (25)!
        const cirRimPt = await worldToPagePoint(page, 140, 30);
        await page.mouse.click(cirRimPt.x, cirRimPt.y);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 4000 });
        let doc = await getActiveDoc(page);
        let cir = doc.entities.find((e) => e.type === 'circle');
        assert(cir && Math.abs(cir.radius - 25) < 1e-2, `Verb-first RADIUS=25 failed: r=${cir?.radius}`);

        // Verify named parameter R_HOLE actually drives the circle when edited in PARAMETERS!
        await clickRibbonTool(page, /^Parameters( & Solver)?$/i);
        await page.waitForSelector('.modal-card', { timeout: 4000 });
        await page.locator('[data-testid="param-new-name"]').fill('R_HOLE');
        await page.locator('[data-testid="param-new-expr"]').fill('32');
        await page.locator('[data-testid="param-set-btn"]').click();
        await page.waitForFunction(() => {
          const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
          const c = d.entities.find((e) => e.type === 'circle');
          return c && Math.abs(c.radius - 32) < 1e-2;
        }, null, { timeout: 4000 });
        await page.keyboard.press('Escape');

        // Linking a 2nd circle to existing R_HOLE WITHOUT checking overwrite MUST preserve R_HOLE=32 (no silent overwrite!)
        await submitCli(page, 'CIRCLE');
        await submitCli(page, '130,85');
        await submitCli(page, '8');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await openDimBuilder();
        await page.locator('[data-testid=\"constraint-kind-radius\"]').click();
        await page.locator('[data-testid="constraint-value-input"]').fill('99');
        await page.locator('[data-testid="constraint-param-name-input"]').fill('R_HOLE');
        await page.waitForSelector('[data-testid="constraint-overwrite-param-checkbox"]', { timeout: 3000 });
        await page.locator('[data-testid="constraint-primary-btn"]').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'CONSTRAIN_PICK', null, { timeout: 3000 });
        const cir2RimPt = await worldToPagePoint(page, 138, 85);
        await page.mouse.click(cir2RimPt.x, cir2RimPt.y);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 4000 });
        doc = await getActiveDoc(page);
        const allCircles = doc.entities.filter((e) => e.type === 'circle');
        assert(
          allCircles.length === 2 && allCircles.every((c) => Math.abs(c.radius - 32) < 1e-2),
          `Linking existing R_HOLE silently overwrote radius: ${allCircles.map((c) => c.radius).join(',')}`,
        );
        // Undo the 2nd circle constraint & 2nd circle so subsequent checks see the clean 1-circle state
        await page.keyboard.press('Control+z');
        await page.keyboard.press('Control+z');
        await waitRaf(page);

        // 2. Verb-first 1-object HORIZONTAL on line #1
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === 0, null, { timeout: 3000 });
        await waitRaf(page);
        await openGeomBuilder();
        await page.locator('[data-testid=\"constraint-kind-horizontal\"]').click();
        await page.locator('[data-testid="constraint-primary-btn"]').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'CONSTRAIN_PICK', null, { timeout: 3000 });
        await waitRaf(page);
        await page.mouse.click(wrongLinePt.x, wrongLinePt.y);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 4000 });
        doc = await getActiveDoc(page);
        const line1 = doc.entities.find((e) => e.type === 'line' && e.p1.y < 30);
        assert(line1 && Math.abs(line1.p1.y - line1.p2.y) < 1e-2, 'Verb-first HORIZONTAL failed');

        // 3. Verb-first SINGLE-LINE DISTANCE = 85 (1 click + Apply Now chip / Enter!)
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === 0, null, { timeout: 3000 });
        await waitRaf(page);
        await openDimBuilder();
        await page.locator('[data-testid=\"constraint-kind-distance\"]').click();
        await page.locator('[data-testid="constraint-value-input"]').fill('85');
        await page.locator('[data-testid="constraint-primary-btn"]').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'CONSTRAIN_PICK', null, { timeout: 3000 });
        await waitRaf(page);
        const l1Mid = await worldToPagePoint(page, (line1.p1.x + line1.p2.x) / 2, (line1.p1.y + line1.p2.y) / 2);
        await page.mouse.click(l1Mid.x, l1Mid.y);
        await page.locator('.cli-opt-chip', { hasText: /Apply Now/i }).first().click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 4000 });
        doc = await getActiveDoc(page);
        const stretchedLine1 = doc.entities.find((e) => e.id === line1.id);
        assert(stretchedLine1 && Math.abs(pointDistance(stretchedLine1.p1, stretchedLine1.p2) - 85) < 0.2, `Single-line DISTANCE=85 failed`);

        // 4. Verb-first 2-object PARALLEL -> then replace with PERPENDICULAR (must upsert cleanly without conflict!)
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === 0, null, { timeout: 3000 });
        await waitRaf(page);
        await openGeomBuilder();
        await page.locator('[data-testid=\"constraint-kind-parallel\"]').click();
        await page.locator('[data-testid="constraint-primary-btn"]').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'CONSTRAIN_PICK', null, { timeout: 3000 });
        await waitRaf(page);
        const l1MidNow = await worldToPagePoint(page, (stretchedLine1.p1.x + stretchedLine1.p2.x) / 2, (stretchedLine1.p1.y + stretchedLine1.p2.y) / 2);
        const l2Mid = await worldToPagePoint(page, 30, 62.5);
        await page.mouse.click(l1MidNow.x, l1MidNow.y);
        await waitRaf(page);
        await page.mouse.click(l2Mid.x, l2Mid.y);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 4000 });

        // Now Noun-first (both lines already selected!) switch PARALLEL -> PERPENDICULAR
        await openGeomBuilder();
        await page.locator('[data-testid=\"constraint-kind-perpendicular\"]').click();
        await page.locator('[data-testid="constraint-primary-btn"]').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 4000 });
        doc = await getActiveDoc(page);
        const twoLines = doc.entities.filter((e) => e.type === 'line');
        const dotNorm =
          Math.abs((twoLines[0].p2.x - twoLines[0].p1.x) * (twoLines[1].p2.x - twoLines[1].p1.x) + (twoLines[0].p2.y - twoLines[0].p1.y) * (twoLines[1].p2.y - twoLines[1].p1.y)) /
          Math.max(1e-6, pointDistance(twoLines[0].p1, twoLines[0].p2) * pointDistance(twoLines[1].p1, twoLines[1].p2));
        assert(dotNorm < 0.05, `PARALLEL->PERPENDICULAR upsert failed: cos(theta)=${dotNorm}`);

        // 5. Noun-first circle radius 32 -> 18 + Undo back to 32
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const cirRim32 = await worldToPagePoint(page, 162, 30);
        await page.mouse.click(cirRim32.x, cirRim32.y);
        await waitRaf(page);
        await openDimBuilder();
        await page.locator('[data-testid=\"constraint-kind-radius\"]').click();
        // Let the measured radius settle before fill selects and replaces the current text.
        const radiusInput = page.getByTestId('constraint-value-input');
        await page.waitForFunction(() => document.querySelector('[data-testid="constraint-value-input"]')?.value === '32',
          null, { timeout: 4000 });
        await radiusInput.fill('18');
        assert(await radiusInput.inputValue() === '18', 'Radius input should contain exactly 18 before Apply');
        await page.locator('[data-testid="constraint-primary-btn"]').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 4000 });
        cir = (await getActiveDoc(page)).entities.find((e) => e.type === 'circle');
        assert(cir && Math.abs(cir.radius - 18) < 1e-2, `Noun-first RADIUS=18 failed: r=${cir?.radius}`);
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        cir = (await getActiveDoc(page)).entities.find((e) => e.type === 'circle');
        assert(cir && Math.abs(cir.radius - 32) < 1e-2, `Ctrl+Z after constraint expected r=32, got r=${cir?.radius}`);

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Errors in Constraints workflow');
        return 'Invalid-pick safety, parameter-driven R_HOLE (25->32), 1-line Distance (85), Parallel->Perp upsert, Noun-first + Ctrl+Z';
      });

      // Owner review 2026-12: one constraint is removed by marking it + Delete (badge on canvas OR row in the
      // Parameters panel); DELCONSTRAINT with nothing selected must never wipe every constraint.
      await recordStep('2D Constraints: mark + Delete, safe DELCONSTRAINT', 'Canvas badge / Parameters list / Ribbon Delete Constr', 'Mouse-first + Confirm', async () => {
        await startBlankViaRibbon(page);
        await submitCli(page, 'LINE');
        await submitCli(page, '0,0');
        await submitCli(page, '100,4');
        await submitCli(page, '');
        await submitCli(page, 'LINE');
        await submitCli(page, '0,40');
        await submitCli(page, '100,46');
        await submitCli(page, '');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-20,-30');
        await submitCli(page, '120,80');
        await page.keyboard.press('Escape');
        await submitCli(page, 'SELECTALL');
        await submitCli(page, 'GCHORIZONTAL');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        let doc = await getActiveDoc(page);
        assert((doc.constraints ?? []).length === 2, `Expected 2 Horizontal constraints, got ${(doc.constraints ?? []).length}`);

        // a) Click the "H" badge of the lower line (drawn just right of / above the line midpoint), then Delete.
        const lower = doc.entities.find((e) => e.type === 'line' && Math.max(e.p1.y, e.p2.y) < 20);
        const mid = await worldToPagePoint(page, (lower.p1.x + lower.p2.x) / 2, (lower.p1.y + lower.p2.y) / 2);
        await page.mouse.click(mid.x + 15, mid.y - 13);
        await waitRaf(page);
        await page.keyboard.press('Delete');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.entities.filter((e) => e.type === 'line').length === 2, 'Badge + Delete removed a line instead of the constraint!');
        assert((doc.constraints ?? []).length === 1, `Badge + Delete should remove exactly 1 constraint, left ${(doc.constraints ?? []).length}`);

        // b) Mark the remaining constraint from the Parameters list (row click selects it on the canvas), then Delete.
        await clickRibbonTool(page, /^Parameters$/i);
        await page.waitForSelector('[data-testid="param-constraint-row"]', { timeout: 4000 });
        await page.locator('[data-testid="param-constraint-row"]').first().click();
        await waitRaf(page);
        await page.keyboard.press('Delete');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.entities.filter((e) => e.type === 'line').length === 2, 'List mark + Delete removed a line!');
        assert((doc.constraints ?? []).length === 0, 'List mark + Delete did not remove the constraint');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // c) DELCONSTRAINT from the Ribbon with nothing selected asks; Enter/Escape keep everything.
        await submitCli(page, 'SELECTALL');
        await submitCli(page, 'GCHORIZONTAL');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === 0, null, { timeout: 3000 });
        await clickRibbonTool(page, /^Delete Constr$/i);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'DELCONSTRAINT', null, { timeout: 3000 });
        await submitCli(page, '');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert((doc.constraints ?? []).length === 2, `DELCONSTRAINT without selection deleted constraints (left ${(doc.constraints ?? []).length})!`);

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Errors in constraint delete workflow');
        return 'Badge + Delete removes 1 constraint, list row + Delete removes 1, DELCONSTRAINT w/o selection keeps all';
      });

      await recordStep('2D Constraints: variable-driven dimension edited live in the docked Parameters panel', 'Ribbon Dim Constraint… -> Parameters table', 'Mouse-first + Undo while open', async () => {
        await startBlankViaRibbon(page);
        await submitCli(page, 'LINE');
        await submitCli(page, '0,0');
        await submitCli(page, '100,0');
        await submitCli(page, '');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-20,-60');
        await submitCli(page, '220,60');
        await page.keyboard.press('Escape');
        // Variable first (Parameters panel), then a Length dimension that uses it (Ribbon "Dim Constraint…").
        await clickRibbonTool(page, /^Parameters$/i);
        await page.waitForSelector('[data-testid="param-new-name"]', { timeout: 4000 });
        await page.locator('[data-testid="param-new-name"]').fill('w');
        await page.locator('[data-testid="param-new-expr"]').fill('100');
        await page.locator('[data-testid="param-set-btn"]').click();
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await submitCli(page, 'SELECTALL');
        await clickRibbonTool(page, /^Dim Constraint$/i);
        await page.waitForSelector('[data-testid="constraint-kind-distance"]', { timeout: 4000 });
        await page.locator('[data-testid="constraint-kind-distance"]').click();
        await page.locator('[data-testid="constraint-value-input"]').fill('w');
        await page.locator('[data-testid="constraint-primary-btn"]').click();
        await waitRaf(page);
        let doc = await getActiveDoc(page);
        const lenOf = (d) => {
          const l = d.entities.find((e) => e.type === 'line');
          return Math.hypot(l.p2.x - l.p1.x, l.p2.y - l.p1.y);
        };
        assert((doc.constraints ?? []).some((c) => c.kind === 'distance' && (c.expression ?? c.parameterName) === 'w'), 'Length dimension = w was not created from the Builder');
        assert(Math.abs(lenOf(doc) - 100) < 1e-3, `Line should be 100 long, got ${lenOf(doc)}`);
        if (await page.locator('.modal-card').count()) await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // Edit the variable inline in the table; the drawing updates while the panel stays open.
        await clickRibbonTool(page, /^Parameters$/i);
        const cell = page.locator('[data-testid="param-var-expr-w"]');
        await cell.waitFor({ timeout: 4000 });
        await cell.fill('150');
        await cell.press('Enter');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(Math.abs(lenOf(doc) - 150) < 1e-3, `Editing w = 150 should give a 150 line, got ${lenOf(doc)}`);
        const line = doc.entities.find((e) => e.type === 'line');
        assert(Math.abs(Math.min(line.p1.x, line.p2.x)) < 1e-3, 'The dimension moved the start of the line (it must stay at 0,0)');
        assert(await page.locator('[data-testid="param-dof-summary"]').count() === 1, 'Parameters panel closed after editing a variable');

        // Ctrl+Z works while the docked panel is open (focus outside a text field).
        await page.locator('.modal-docked .modal-header h3').first().click();
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(Math.abs(lenOf(doc) - 100) < 1e-3, `Ctrl+Z with the Parameters panel open should restore 100, got ${lenOf(doc)}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Errors in variable workflow');
        return 'Dim Constraint… = w, inline w = 150 updates live (start kept), Ctrl+Z restores 100 with the panel open';
      });

      await context.close();
      return { ok: true };
    });

    // 8.4 CAM / NESTING WORKFLOW (LOCKED LAYER SAFETY, OPEN-LINE ERROR, AUTO-CHAINING, COPIES, CAMERA FRAME, RE-NEST)
    await runner.test('8.4 CAM & Nesting workflow: locked-layer protection, open-line error, auto-chaining, 3 copies, viewport framing & DEFPOINTS skip', async () => {
      const { context, page, guards } = await openWorkflowPage(browser, srv.baseUrl);
      await startBlankViaRibbon(page);

      let details = {};
      await recordStep('CAM & 2D True-Shape Nesting', 'Ribbon Output -> 2D Nesting', 'Live Preview + Auto-Chain + Viewport Frame', async () => {
        // Add a locked layer with an open line to ensure Nesting NEVER touches locked geometry!
        await submitCli(page, '-LAYER');
        await submitCli(page, 'M');
        await submitCli(page, 'LOCKED_REF');
        await submitCli(page, '');
        await submitCli(page, 'LINE');
        await submitCli(page, '-50,0');
        await submitCli(page, '-50,40');
        await submitCli(page, '');
        await submitCli(page, 'LAYLCK');
        await submitCli(page, '-50,20');
        await page.locator('.layer-dropdown').selectOption('0');
        await waitRaf(page);

        // Draw 2 open LINEs first -> 2D Nesting must stay open with actionable 0-part message & disabled Apply!
        for (const [a, b] of [
          ['0,0', '100,0'],
          ['100,0', '100,60'],
        ]) {
          await submitCli(page, 'LINE');
          await submitCli(page, a);
          await submitCli(page, b);
          await submitCli(page, '');
        }

        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('[data-testid="nest-apply-btn"]', { timeout: 4000 });
        await page.waitForTimeout(300);
        assert(await page.locator('.modal-card').isVisible(), 'Nesting modal closed silently on 0 closed profiles');
        const emptyText = await page.locator('.modal-card').innerText();
        assert(/No (closed 2D|nestable closed) parts|0 part\(s\) detected/i.test(emptyText), `Missing actionable 0-profile error: "${emptyText.slice(0, 140)}"`);
        assert(await page.locator('[data-testid="nest-apply-btn"]').isDisabled(), 'Apply button must stay disabled on 0 closed profiles');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

        // Complete the 100x60 rectangle with 2 more open LINEs -> Nesting Studio auto-chains into 1 nestable part while preserving LOCKED_REF untouched!
        for (const [a, b] of [
          ['100,60', '0,60'],
          ['0,60', '0,0'],
        ]) {
          await submitCli(page, 'LINE');
          await submitCli(page, a);
          await submitCli(page, b);
          await submitCli(page, '');
        }

        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('[data-testid="nest-part-qty"]', { timeout: 5000 });
        const headerMeta = await page.locator('.nest-header-meta').innerText();
        assert(/1 part\(s\) detected/i.test(headerMeta), `Expected 1 auto-chained part detected, got: "${headerMeta}"`);

        // Set quantity = 3 copies -> wait for fresh preview -> Apply 3 Part(s) to Drawing -> modal auto-closes AND viewport frames the sheet!
        await page.locator('[data-testid="nest-part-qty"]').first().fill('3');
        await page.waitForFunction(
          () => {
            const btn = document.querySelector('[data-testid="nest-apply-btn"]');
            return btn && !btn.disabled && /Apply 3 Part/i.test(btn.textContent || '');
          },
          null,
          { timeout: 12000 },
        );
        await page.locator('[data-testid="nest-apply-btn"]').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 12000 });
        await waitRaf(page);

        const docAfterNest = await getActiveDoc(page);
        assert(docAfterNest.entities.some((e) => e.layer === 'LOCKED_REF' && e.type === 'line'), 'Nesting mutated/deleted a locked-layer line!');
        const closedPolys = docAfterNest.entities.filter((e) => e.type === 'polyline' && e.closed);
        const sheetFrames = closedPolys.filter((e) => e.layer === 'DEFPOINTS');
        const nestedParts = closedPolys.filter((e) => e.nestedOutput);
        assert(sheetFrames.length === 1 && nestedParts.length === 3, `Expected 1 sheet frame + 3 nested parts, got frames=${sheetFrames.length}, nestedParts=${nestedParts.length}`);
        const frameMinX = Math.min(...sheetFrames[0].vertices.map((v) => v.x));
        const frameMaxX = Math.max(...sheetFrames[0].vertices.map((v) => v.x));
        const frameMinY = Math.min(...sheetFrames[0].vertices.map((v) => v.y));
        const frameMaxY = Math.max(...sheetFrames[0].vertices.map((v) => v.y));
        assert(frameMinX > 105, `Nested sheet collided with source part: frameMinX=${frameMinX}`);

        // Verify viewport camera actually framed the nested sheet cleanly inside the canvas!
        await waitForMeasuredCanvas(page);
        const vpBox = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        const sheetCenterScreen = await page.evaluate(
          ([x, y]) => window.__DESK2D_TEST__.worldToScreen(x, y, 0),
          [(frameMinX + frameMaxX) / 2, (frameMinY + frameMaxY) / 2],
        );
        assert(
          sheetCenterScreen &&
            sheetCenterScreen.x > 0 &&
            sheetCenterScreen.x < vpBox.width &&
            sheetCenterScreen.y > 0 &&
            sheetCenterScreen.y < vpBox.height,
          `Viewport camera did not frame nested sheet: screen=${JSON.stringify(sheetCenterScreen)}, vp=${JSON.stringify(vpBox)}`,
        );

        // Re-opening Nesting with nothing selected must NOT count DEFPOINTS OR previously nested output copies!
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('.nest-header-meta', { timeout: 4000 });
        const reopenMeta = await page.locator('.nest-header-meta').innerText();
        assert(/1 part\(s\) detected/i.test(reopenMeta), `Expected 1 original source part (excluding DEFPOINTS & nestedOutput), got: "${reopenMeta}"`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

        // Ctrl+Z cleanly removes nested sheet + 3 parts
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await getActiveDoc(page)).entities.filter((e) => e.type === 'polyline' && e.nestedOutput).length === 0, 'Ctrl+Z did not undo nesting cleanly');

        // Partial-nest retry safety WITH EXPLICIT SELECTION: add an oversized 350x350 part, select all (Ctrl+A),
        // shrink sheet to 250x250 -> live preview reports 1/2 placed without mutating drawing -> widen to 800x600 -> Apply places BOTH!
        await submitCli(page, 'RECTANG');
        await submitCli(page, '0,100');
        await submitCli(page, '350,450');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await page.keyboard.press('Control+a');
        await waitRaf(page);
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('[data-testid="nest-sheet-w"]', { timeout: 4000 });
        const selMeta = await page.locator('.nest-header-meta').innerText();
        assert(/2 part\(s\) detected/i.test(selMeta), `Expected 2 selected parts, got: "${selMeta}"`);
        // Unchanged 100x60 part remembers Qty=3 from earlier in this drawing; reset all to 1 for the 1/2 oversized check.
        const bulk1 = page.locator('.nest-bulk-qty-btn', { hasText: /^×1$/ }).first();
        if (await bulk1.isVisible().catch(() => false)) {
          await bulk1.click();
        } else {
          const qtys = page.locator('[data-testid="nest-part-qty"]');
          for (let i = 0; i < (await qtys.count()); i++) await qtys.nth(i).fill('1');
        }
        await page.locator('[data-testid="nest-sheet-w"]').fill('250');
        await page.locator('[data-testid="nest-sheet-h"]').fill('250');
        await page.waitForFunction(
          () => /Apply 1 Part/i.test(document.querySelector('[data-testid="nest-apply-btn"]')?.textContent || ''),
          null,
          { timeout: 10000 },
        );
        const afterOversizeDoc = await getActiveDoc(page);
        assert(
          afterOversizeDoc.entities.filter((e) => e.type === 'polyline' && e.nestedOutput).length === 0,
          'Oversized preview mutated the drawing before Apply!',
        );
        await page.locator('[data-testid="nest-sheet-w"]').fill('800');
        await page.locator('[data-testid="nest-sheet-h"]').fill('600');
        await page.waitForFunction(
          () => {
            const btn = document.querySelector('[data-testid="nest-apply-btn"]');
            return btn && !btn.disabled && /Apply 2 Part/i.test(btn.textContent || '');
          },
          null,
          { timeout: 12000 },
        );
        await page.locator('[data-testid="nest-apply-btn"]').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 12000 });
        await waitRaf(page);
        const docAfterRetry = await getActiveDoc(page);
        const nestedAfterRetry = docAfterRetry.entities.filter((e) => e.type === 'polyline' && e.nestedOutput);
        assert(nestedAfterRetry.length === 2, `Expected exactly 2 nested parts on retry (zero duplicate sheet!), got ${nestedAfterRetry.length}`);
        const hasBigPart = nestedAfterRetry.some((p) => {
          const xs = p.vertices.map((v) => v.x);
          const ys = p.vertices.map((v) => v.y);
          return Math.max(...xs) - Math.min(...xs) >= 349 && Math.max(...ys) - Math.min(...ys) >= 349;
        });
        assert(hasBigPart, 'Retry after widening sheet did not place the 350x350 oversized part!');

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Errors in Nesting workflow');
        details = { lockedProtected: true, copiesPlaced: 3, sheetOffsetMinX: frameMinX, framedInViewport: true };
        return `Locked layer protected, open-line 0-part error, auto-chain, 3 copies at x>${frameMinX}, framed in viewport, DEFPOINTS & nestedOutput skipped`;
      });

      await context.close();
      return details;
    });

    // 8.4b MULTI-FILE BATCH NESTING + SPREADSHEET UI WORKFLOW (10-FILE DROP, KEYBOARD NAV, EXCEL PASTE, FILL DOWN, FILTER, UNDO, ESC GUARD, EXPORT & APPLY)
    await runner.test('8.4b Multi-file Nesting Studio: 10-file drop, spreadsheet Qty/Rotation nav & Excel paste, Fill Down, Filter, Undo, Esc guard, Inch DXF & Apply', async () => {
      const { context, page, guards } = await openWorkflowPage(browser, srv.baseUrl);
      await startBlankViaRibbon(page);

      const makeRectDxf = (w, h, insunits = 4, layer = 'CUT') =>
        [
          '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', String(insunits), '0', 'ENDSEC',
          '0', 'SECTION', '2', 'ENTITIES',
          '0', 'LWPOLYLINE', '8', layer, '90', '4', '70', '1',
          '10', '0', '20', '0',
          '10', String(w), '20', '0',
          '10', String(w), '20', String(h),
          '10', '0', '20', String(h),
          '0', 'ENDSEC', '0', 'EOF', '',
        ].join('\n');

      let details = {};
      await recordStep('Multi-File Nesting Studio UI', 'Blank -> Output -> 2D Nesting', '10-File Drop + Spreadsheet Qty/Rot + Fill/Filter/Undo/Export', async () => {
        const tabsBefore = await page.locator('.doc-tab').count();

        // Open 2D Nesting on a completely blank drawing -> prominent file intake must be enabled (zero dead-end!)
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('[data-testid="nest-add-files-btn"]', { timeout: 5000 });
        assert(await page.locator('[data-testid="nest-add-files-btn"]').isEnabled(), 'Add Part Files button must be enabled on blank drawing');
        assert(await page.locator('[data-testid="nest-apply-btn"]').isDisabled(), 'Apply must stay disabled with 0 parts');
        assert(await page.locator('[data-testid="nest-export-dxf-btn"]').isDisabled(), 'Export DXF must stay disabled with 0 parts');

        // Drop ALL 10 DXF part files in a SINGLE DragEvent onto Nesting Studio (9 mm + 1 inch DXF, all at 0,0!)
        // Must add all 10 to Nesting Sheet WITHOUT opening any Desk2D tabs!
        const batch10Payloads = Array.from({ length: 10 }, (_, idx) => ({
          name: idx === 9 ? 'inch_plate_10.dxf' : `part_${String(idx + 1).padStart(2, '0')}.dxf`,
          text: makeRectDxf(idx === 9 ? 5 : 120 + idx * 16, idx === 9 ? 3 : 70 + (idx % 4) * 18, idx === 9 ? 1 : 4),
        }));
        await page.evaluate((items) => {
          const modal = document.querySelector('.nest-studio-modal');
          const dt = new DataTransfer();
          for (const it of items) {
            dt.items.add(new File([it.text], it.name, { type: 'application/dxf' }));
          }
          modal.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
          modal.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
          modal.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
        }, batch10Payloads);

        await page.waitForFunction(
          () => document.querySelectorAll('[data-testid="nest-part-row"]').length === 10,
          null,
          { timeout: 10000 },
        );
        const tabsAfterDrop = await page.locator('.doc-tab').count();
        assert(tabsAfterDrop === tabsBefore, `Dropping 10 files into Nesting opened Desk2D tab(s) (${tabsBefore} -> ${tabsAfterDrop})!`);

        // Verify inch DXF shows unit-conversion badge (`in→mm`) and filenames are preserved in sorted order
        const gridText = await page.locator('.nest-grid-table').innerText();
        assert(/inch_plate_10\.dxf/i.test(gridText) && /in→mm/i.test(gridText), 'Expected inch_plate_10.dxf with in→mm badge');

        // Verify live preview auto-computed for all 10 files (10 parts placed)
        await page.waitForFunction(
          () => {
            const btn = document.querySelector('[data-testid="nest-apply-btn"]');
            return btn && !btn.disabled && /Apply 10 Part/i.test(btn.textContent || '');
          },
          null,
          { timeout: 15000 },
        );

        // Keyboard spreadsheet navigation + Esc-cancels-cell-edit (reverts 99 -> 1 without closing modal!)
        const qty0 = page.locator('[data-testid="nest-part-qty"][data-row="0"]');
        await qty0.click();
        await page.keyboard.type('99');
        await page.keyboard.press('Escape'); // reverts cell draft 99 -> 1, MUST keep modal open!
        assert(await page.locator('.nest-studio-modal').isVisible(), 'Escape while editing a Qty cell closed the whole Nesting Studio!');
        assert((await qty0.inputValue()) === '1', `Escape did not revert Qty cell edit back to 1 (got "${await qty0.inputValue()}")`);
        await qty0.click();
        await page.keyboard.type('3');
        await page.keyboard.press('Enter');
        const activeAfterEnter = await page.evaluate(() => ({
          testId: document.activeElement?.getAttribute('data-testid'),
          row: document.activeElement?.getAttribute('data-row'),
        }));
        assert(
          activeAfterEnter.testId === 'nest-part-qty' && activeAfterEnter.row === '1',
          `Enter in Qty row 0 should move to Qty row 1, got ${JSON.stringify(activeAfterEnter)}`,
        );

        // Set Row 1 Qty=0 (disabled row) -> ArrowRight & ArrowDown in Rotation column MUST navigate cleanly across Qty=0 without mutating values!
        await page.keyboard.type('0');
        await page.keyboard.press('ArrowRight');
        const activeAfterRight = await page.evaluate(() => ({
          testId: document.activeElement?.getAttribute('data-testid'),
          row: document.activeElement?.getAttribute('data-row'),
        }));
        assert(
          activeAfterRight.testId === 'nest-part-rot' && activeAfterRight.row === '1',
          `ArrowRight from Qty=0 row 1 must move to Rotation row 1, got ${JSON.stringify(activeAfterRight)}`,
        );
        await page.keyboard.press('0'); // hotkey sets 0° Lock on row 1
        assert((await page.locator('[data-testid="nest-part-rot"][data-row="1"]').inputValue()) === '0', 'Hotkey "0" did not set 0° Lock');
        await page.keyboard.press('ArrowDown'); // MUST move to row 2 Rotation WITHOUT changing row 1's '0' value!
        assert((await page.locator('[data-testid="nest-part-rot"][data-row="1"]').inputValue()) === '0', 'ArrowDown mutated row 1 Rotation instead of moving row!');
        const activeAfterRotDown = await page.evaluate(() => ({
          testId: document.activeElement?.getAttribute('data-testid'),
          row: document.activeElement?.getAttribute('data-row'),
        }));
        assert(
          activeAfterRotDown.testId === 'nest-part-rot' && activeAfterRotDown.row === '2',
          `ArrowDown in Rotation col must move to row 2, got ${JSON.stringify(activeAfterRotDown)}`,
        );

        // Test aligned Excel paste with leading tab (`\t90`), blank line, and invalid line (`2\t30°`) -> ZERO row shift!
        await qty0.focus();
        await page.evaluate(() => {
          const el = document.querySelector('[data-testid="nest-part-qty"][data-row="0"]');
          const dt = new DataTransfer();
          dt.setData('text/plain', 'Qty\tRotation\n4\t0°\n\t90\n\n2\t45°\n0\tfree');
          el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        });
        await waitRaf(page);
        assert((await page.locator('[data-testid="nest-part-qty"][data-row="0"]').inputValue()) === '4', 'Paste did not set row 0 qty=4');
        assert((await page.locator('[data-testid="nest-part-rot"][data-row="0"]').inputValue()) === '0', 'Paste did not set row 0 rot=0');
        assert((await page.locator('[data-testid="nest-part-qty"][data-row="1"]').inputValue()) === '0', 'Leading-tab paste corrupted row 1 Qty!');
        assert((await page.locator('[data-testid="nest-part-rot"][data-row="1"]').inputValue()) === '90', 'Leading-tab paste missed row 1 Rot=90');
        assert((await page.locator('[data-testid="nest-part-qty"][data-row="2"]').inputValue()) === '1', 'Blank line shifted row 2 Qty!');
        assert((await page.locator('[data-testid="nest-part-qty"][data-row="3"]').inputValue()) === '2', 'Paste shifted row 3 Qty!');
        assert((await page.locator('[data-testid="nest-part-rot"][data-row="3"]').inputValue()) === '45', 'Paste shifted row 3 Rot=45');
        assert((await page.locator('[data-testid="nest-part-qty"][data-row="4"]').inputValue()) === '0', 'Paste did not disable row 4 (qty=0)');

        // Re-enable row 4 by typing 2 + test Fill Down button (`↓ Fill Qty`) from row 4 -> rows 5..9 all become 2!
        const qty4 = page.locator('[data-testid="nest-part-qty"][data-row="4"]');
        await qty4.click();
        await page.keyboard.type('2');
        await page.locator('[data-testid="nest-fill-down-btn"]').click();
        await waitRaf(page);
        for (let r = 4; r <= 9; r++) {
          assert(
            (await page.locator(`[data-testid="nest-part-qty"][data-row="${r}"]`).inputValue()) === '2',
            `Fill Down did not set row ${r} Qty=2`,
          );
        }

        // Test Filter (`part_0`) + filtered bulk rotation (only visible rows change!) + clear filter
        await page.locator('[data-testid="nest-part-filter"]').fill('part_01');
        await waitRaf(page);
        assert((await page.locator('[data-testid="nest-part-row"]').count()) === 1, 'Filter "part_01" did not narrow table to 1 row');
        await page.locator('[data-testid="nest-bulk-rot"]').selectOption('15');
        await page.locator('[data-testid="nest-part-filter"]').fill('');
        await waitRaf(page);
        assert((await page.locator('[data-testid="nest-part-row"]').count()) === 10, 'Clearing filter did not restore 10 rows');

        // Test keyboard-accessible file removal (ArrowRight from Rotation -> Enter on ×) + 1-click Undo restores it cleanly!
        await page.locator('[data-testid="nest-part-rot"][data-row="0"]').focus();
        await page.keyboard.press('ArrowRight');
        const focusedRm = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
        assert(focusedRm === 'nest-row-rm-btn', `ArrowRight from Rotation did not focus row remove button (got ${focusedRm})`);
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="nest-part-row"]').length === 9, null, { timeout: 5000 });
        await page.locator('[data-testid="nest-undo-remove-btn"]').click();
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="nest-part-row"]').length === 10, null, { timeout: 5000 });

        // Verify Nesting Studio does NOT expose blind G-Code export without post-processor settings
        assert((await page.locator('[data-testid="nest-export-gcode-btn"]').count()) === 0, 'Blind G-code button should be omitted from Nesting Studio');

        // Test Esc session-discard protection when files are loaded -> shows confirm bar instead of nuking 10 files!
        await page.locator('.nest-header-title').click(); // blur cell
        await page.keyboard.press('Escape');
        await page.waitForSelector('[data-testid="nest-confirm-close-bar"]', { timeout: 3000 });
        assert(await page.locator('.nest-studio-modal').isVisible(), 'Single Esc silently discarded 10 imported files!');
        await page.locator('[data-testid="nest-confirm-close-bar"] button', { hasText: /Keep Editing/i }).click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="nest-confirm-close-bar"]'), null, { timeout: 3000 });

        // Total copies now: row0=4, row1=0, row2=1, row3=2, rows4..9=6*2=12 => wait (row0 was removed & restored at end or kept? Let's wait for fresh Apply!)
        await page.waitForFunction(
          () => {
            const btn = document.querySelector('[data-testid="nest-apply-btn"]');
            return btn && !btn.disabled && /Apply \d+ Part/i.test(btn.textContent || '');
          },
          null,
          { timeout: 15000 },
        );
        const expectedApplyText = await page.locator('[data-testid="nest-apply-btn"]').innerText();
        const expectedCount = Number(/Apply (\d+) Part/i.exec(expectedApplyText)?.[1] ?? 0);
        assert(expectedCount >= 15, `Expected >= 15 nested parts ready, got "${expectedApplyText}"`);

        // Verify Export Sheet DXF is enabled and runs cleanly with zero errors
        await page.locator('[data-testid="nest-export-dxf-btn"]').click();
        await waitRaf(page);
        // The confirmation counts sheets, files and parts per file (nesting-alle-plader-01).
        assert(/Exported .*DXF files? .*Parts (per file|in the file)/i.test(await page.locator('[data-testid="nest-status"]').innerText()), 'Sheet DXF export did not confirm');

        // Apply to drawing -> verify exact part count & ZERO leaked internal `__nfl:` layers!
        await page.locator('[data-testid="nest-apply-btn"]').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 12000 });
        await waitRaf(page);

        const docAfterBatch = await getActiveDoc(page);
        const nestedPlaced = docAfterBatch.entities.filter((e) => e.type === 'polyline' && e.nestedOutput);
        assert(nestedPlaced.length === expectedCount, `Expected ${expectedCount} nested parts committed, got ${nestedPlaced.length}`);
        assert(
          !docAfterBatch.layers.some((l) => l.name.includes('__nfl:') || l.name.includes(':')) &&
            !docAfterBatch.entities.some((e) => e.layer.includes('__nfl:') || e.layer.includes(':')),
          'Internal __nfl: layer leaked into applied drawing!',
        );
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Errors in multi-file Nesting workflow');

        details = {
          filesDropped: 10,
          committedParts: nestedPlaced.length,
          tabsUnchanged: true,
          excelPasteAligned: true,
          fillDownOk: true,
          filterAndUndoOk: true,
          escGuardOk: true,
          zeroLeakedLayers: true,
        };
        return `10-file single drop (incl. inch DXF), keyboard nav across Qty=0, aligned Excel paste, Fill Down, Filter, Remove+Undo, Esc guard, DXF export & ${nestedPlaced.length} parts applied cleanly`;
      });

      await context.close();
      return details;
    });

    // 8.5 MOUSE-DRIVEN BLOCK/INSERT/ARRAY + PAPER SPACE & TRACE BOUNDARY GATES + ANNOTATE/PANELS/LAYOUTS
    await runner.test('8.5 Mouse-driven Block/Insert/Array + Paper Space/TRACE guards + Annotate/Panels/Layouts audit', async () => {
      const { context, page, guards } = await openWorkflowPage(browser, srv.baseUrl);
      await startBlankViaRibbon(page);

      // A. Draw Rect + Circle via Ribbon Home & frame via Ribbon View Zoom Extents
      await recordStep('Draw & View Navigation', 'Ribbon Home + View', 'Mouse/Ribbon', async () => {
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Rect$/i);
        await submitCli(page, '0,0');
        await submitCli(page, '80,50');
        await clickRibbonTool(page, /^Circle$/i);
        await submitCli(page, '40,25');
        await submitCli(page, '12');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-30,-30');
        await submitCli(page, '220,120');
        await waitRaf(page);
        return 'Rect (80x50) + Circle (R=12) drawn via Ribbon Home & framed';
      });

      // One ungrouped object is a real rejection. A missing selection starts picking instead.
      const single = await worldToPagePoint(page, 40, 0);
      await page.mouse.click(single.x, single.y);
      await waitRaf(page);
      await clickRibbonTool(page, /^Ungrp$/);
      await waitRaf(page);
      assert(await page.getByTestId('cli-command-hint').count() === 0, 'Rejected UNGROUP must not show a hint');
      await page.keyboard.press('Escape');
      await page.mouse.click(single.x, single.y);
      await waitRaf(page);
      await clickRibbonTab(page, 'Insert');
      await clickRibbonTool(page, /^Create Block$/i);
      await page.locator('.modal-card button.btn-primary', { hasText: /^Create Block \(1 object\)$/ }).waitFor({ timeout: 3000 });
      await page.keyboard.press('Escape');
      await waitRaf(page);

      // B. Verb-First Create Block via REAL MOUSE CLICK + Draft Persistence + Interactive Mouse INSERT!
      await recordStep('Verb-First Block & Mouse Insert', 'Ribbon Insert -> Create Block / Insert Block', 'Mouse-Driven Verb-First', async () => {
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Insert');
        await clickRibbonTool(page, /^Create Block$/i);
        await page.waitForSelector('[data-testid="block-pick-objects-btn"]', { timeout: 3000 });
        // Type a custom block name BEFORE clicking "Select Objects on Canvas" -> must survive round-trip!
        await page.locator('.modal-card input[type="text"]').first().fill('BRACKET_UX');
        await page.locator('[data-testid="block-pick-objects-btn"]').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'BLOCK_PICK', null, { timeout: 3000 });

        // Click directly on the rectangle edge (40, 0) and circle rim (52, 25) with the mouse!
        const rectEdgePt = await worldToPagePoint(page, 40, 0);
        const cirRimPt = await worldToPagePoint(page, 52, 25);
        await page.mouse.click(rectEdgePt.x, rectEdgePt.y);
        await waitRaf(page);
        await page.mouse.click(cirRimPt.x, cirRimPt.y);
        await waitRaf(page);
        await page.locator('.cli-opt-chip', { hasText: /^Done$/i }).first().click();

        await page.waitForSelector('.modal-card', { timeout: 4000 });
        const preservedName = await page.locator('.modal-card input[type="text"]').first().inputValue();
        assert(preservedName === 'BRACKET_UX', `BlockCreateModal lost typed name across canvas pick: got "${preservedName}"`);
        const createBtn = page.locator('.modal-card button.btn-primary', { hasText: /Create Block \(2 objects\)/i });
        assert(await createBtn.isEnabled(), 'Verb-first BLOCK did not enable Create Block (2 objects)');
        const nameInput = page.locator('.modal-card input[type="text"]').first();
        await nameInput.fill('   ');
        await nameInput.press('Enter');
        assert(await createBtn.isDisabled() && await page.locator('#block-name-error').isVisible(), 'Missing block name guidance');
        await nameInput.fill('BRACKET_UX');
        await nameInput.press('Enter');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        let doc = await getActiveDoc(page);
        const block = doc.blocks.BRACKET_UX;
        assert(block?.basePoint.x === 0 && block.basePoint.y === 0, 'Expected lower-left base after canvas selection');
        assert(doc.entities.length === 1 && doc.entities[0].position.x === 0 && doc.entities[0].position.y === 0, 'Convert moved the selection');
        assert(Boolean(doc.blocks['BRACKET_UX']), 'Verb-first BLOCK failed to create BRACKET_UX');

        // Insert Block -> Place on Canvas -> REAL MOUSE CLICK at (150, 25)!
        await clickRibbonTool(page, /^Insert Block$/i);
        await page.locator('.modal-card button.btn-primary', { hasText: /Place on Canvas/i }).click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'PLACEBLOCK', null, { timeout: 3000 });
        const insTarget = await worldToPagePoint(page, 150, 25);
        await page.mouse.click(insTarget.x, insTarget.y);
        await waitRaf(page);
        await page.keyboard.press('Escape');
        doc = await getActiveDoc(page);
        assert(doc.entities.filter((e) => e.type === 'insert').length >= 2, 'Mouse-clicked INSERT Place on Canvas failed');

        // BEDIT: edit BRACKET_UX description & save
        await clickRibbonTool(page, /^Block Editor$/i);
        await page.waitForSelector('.modal-card button.btn-primary', { timeout: 4000 });
        await page.locator('.modal-card label', { hasText: /^Description/ }).locator('input').fill('Machined Mounting Bracket');
        assert(
          (await page.locator('.modal-footer button.btn-primary', { hasText: /Edit Geometry in Canvas/i }).count()) === 1,
          'BEDIT primary action must be "Edit Geometry in Canvas"',
        );
        await page.locator('.modal-card button', { hasText: /Save Block Changes/i }).click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        doc = await getActiveDoc(page);
        assert(doc.blocks['BRACKET_UX']?.description === 'Machined Mounting Bracket', 'BEDIT did not persist updated description');

        // ATTDEF: add BOM field PART_CODE = BRK-01, placed with the mouse ON the block; every copy gets it
        await clickRibbonTool(page, /^Add Field$/i);
        await page.waitForSelector('[data-testid="attdef-place-btn"]', { timeout: 4000 });
        await page.locator('[data-testid="attdef-tag"]').fill('PART_CODE');
        await page.locator('[data-testid="attdef-default"]').fill('BRK-01');
        await page.locator('[data-testid="attdef-place-btn"]').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        // Esc after stamping clears selection. Place inside the actual copy, independent of the block base point.
        const placed = doc.entities.filter((e) => e.type === 'insert' && e.blockName === 'BRACKET_UX').at(-1);
        const base = doc.blocks.BRACKET_UX.basePoint;
        const fieldPt = await worldToPagePoint(page, placed.position.x + 25 - base.x, placed.position.y + 10 - base.y);
        await page.mouse.move(fieldPt.x, fieldPt.y, { steps: 2 });
        await page.mouse.click(fieldPt.x, fieldPt.y);
        await waitRaf(page);
        // ATTDEF now offers the next field name right away (chained fields); Enter finishes.
        await submitCli(page, '');
        await page.waitForFunction(() => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null, { timeout: 3000 });
        doc = await getActiveDoc(page);
        assert(
          doc.blocks['BRACKET_UX']?.attDefs?.some((a) => a.tag === 'PART_CODE' && a.defaultValue === 'BRK-01'),
          `ATTDEF did not add PART_CODE attribute definition to BRACKET_UX (log: ${(await page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').slice(-8).join(' | ')))})`,
        );
        assert(
          doc.entities.filter((e) => e.type === 'insert' && e.blockName === 'BRACKET_UX').every((e) => e.attributes?.PART_CODE === 'BRK-01'),
          'ATTDEF ATTSYNC did not populate PART_CODE on existing BRACKET_UX inserts',
        );

        return 'Typed name BRACKET_UX persisted across mouse-click BLOCK_PICK; mouse-clicked INSERT + BEDIT save + ATTDEF placed on canvas + synced verified';
      });

      // C. Verb-First ARRAY via Mouse Click
      await recordStep('Verb-First Modify (ARRAY)', 'Ribbon Home -> Array', 'Mouse-Driven Verb-First', async () => {
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Array$/i);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'ARRAY', null, { timeout: 3000 });
        const pickPt = await worldToPagePoint(page, 40, 0);
        await page.mouse.click(pickPt.x, pickPt.y);
        await waitRaf(page);
        await page.locator('.cli-opt-chip', { hasText: /^Done$/i }).first().click();
        await page.waitForSelector('[data-tool-panel="array"] button.btn-primary', { timeout: 4000 });
        await page.locator('[data-tool-panel="array"] button.btn-primary', { hasText: /Generate Array/i }).click();
        await page.waitForFunction(() => !document.querySelector('[data-tool-panel="array"]'), null, { timeout: 3000 });
        const doc = await getActiveDoc(page);
        assert(doc.entities.length > 2, 'Mouse verb-first ARRAY did not generate copies');
        return `Mouse-picked insert in verb-first ARRAY -> ${doc.entities.length} total entities`;
      });

      // D. Annotate (MText) + Layers & Properties Panels
      await recordStep('Annotate, Layers & Properties Panels', 'Ribbon Annotate + View', 'Non-Blocking Dock + Modal', async () => {
        await clickRibbonTab(page, 'Annotate');
        await clickRibbonTool(page, /^MText$/i);
        await waitRaf(page);
        assert((await page.locator('.modal-card').count()) === 0, 'Ribbon MText must ask for a placement point before opening the modal');
        const mtextPt = await worldToPagePoint(page, 40, 30);
        await page.mouse.click(mtextPt.x, mtextPt.y);
        await page.waitForSelector('.modal-card textarea', { timeout: 3000 });
        assert((await page.locator('.modal-card textarea').inputValue()) === '', 'MText dialog must open with an empty text box');
        await page.locator('.modal-card textarea').fill('UX AUDIT NOTE');
        await page.locator('.modal-card button.btn-primary').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

        await clickRibbonTab(page, 'View');
        const layersWasOpen = await page.locator('[data-testid="layer-manager"]').isVisible();
        await clickRibbonTool(page, /^Layers$/i);
        if (layersWasOpen) {
          await page.waitForFunction(() => !document.querySelector('[data-testid="layer-manager"]'), null, { timeout: 3000 });
          await clickRibbonTool(page, /^Layers$/i);
        }
        await page.waitForSelector('[data-testid="layer-manager"]', { timeout: 3000 });

        const propsWasOpen = await page.locator('.cad-dock-panel.left-dock').isVisible();
        await clickRibbonTool(page, /^Properties$/i);
        if (propsWasOpen) {
          await page.waitForFunction(() => !document.querySelector('.cad-dock-panel.left-dock'), null, { timeout: 3000 });
          await clickRibbonTool(page, /^Properties$/i);
        }
        await page.waitForSelector('.cad-dock-panel.left-dock', { timeout: 3000 });
        return 'MText created; LayerManager and Properties panels toggled cleanly';
      });

      // E. Full LAYOUT Workflow + Paper Space Protection & TRACE Mode Protection Boundary Gates!
      await recordStep('Layouts, Paper Space & TRACE Boundary Protection', 'Ribbon Output -> Layouts + TRACE', 'L3 Workflow + Safety Gate', async () => {
        const docBeforeLayout = await getActiveDoc(page);
        const layoutsBefore = docBeforeLayout.layouts.length;
        const blocksBeforePaper = Object.keys(docBeforeLayout.blocks).length;
        const entsBeforePaper = docBeforeLayout.entities.length;

        // Exercise real LAYOUT workflow: open Sheets from Ribbon Output › Sheets & Publish, create a new sheet & rename it!
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Sheets$/i);
        await page.waitForSelector('[data-testid="sheets-section-sheets"]', { timeout: 4000 });
        await page.locator('.modal-card input[aria-label="New sheet name"]').fill('Shop Sheet A3');
        await page.locator('.modal-card button', { hasText: /\+ Add sheet/i }).click();
        await waitRaf(page);
        const renameInput = page.locator('.modal-card input[aria-label="Sheet name"]');
        await renameInput.fill('Shop Sheet A3 Rev B');
        await renameInput.press('Enter');
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

        const docAfterLayout = await getActiveDoc(page);
        assert(
          docAfterLayout.layouts.length === layoutsBefore + 1 &&
            docAfterLayout.layouts.some((l) => l.name === 'Shop Sheet A3 Rev B'),
          `LAYOUT create/rename workflow failed: ${docAfterLayout.layouts.map((l) => l.name).join(', ')}`,
        );
        assert(docAfterLayout.activeSpace !== 'model', 'LAYOUT creation did not activate the newly created Paper Space sheet');

        // On a sheet only the two north arrows and the scale bar are available. Opening
        // the palette must not start placement or register any blocks in the drawing.
        await clickRibbonTab(page, 'Insert');
        await clickRibbonTool(page, /^Symbol Library$/i);
        await waitRaf(page);
        assert(!(await page.locator('.modal-card').isVisible()), 'Paper Space allowed Symbol Library modal to open!');
        const sheetPalette = page.getByTestId('symbol-palette');
        await sheetPalette.waitFor({ state: 'visible', timeout: 3000 });
        const sheetTiles = await sheetPalette.locator('[data-testid^="symbol-place-"]').evaluateAll(
          (nodes) => nodes.map((node) => node.dataset.testid.slice('symbol-place-'.length)).sort(),
        );
        assert(sheetTiles.join(',') === 'NORTH-ARROW,SITE-BAR,SITE-NORTH', `Unexpected paper symbols: ${sheetTiles.join(', ')}`);
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand)) === null, 'Paper Space activated PLACEBLOCK!');
        const docWithPalette = await getActiveDoc(page);
        assert(docWithPalette.entities.length === entsBeforePaper, 'Paper Space mutated Model Space entities!');
        assert(Object.keys(docWithPalette.blocks).length === blocksBeforePaper, 'Paper Space mutated doc.blocks!');
        assert(JSON.stringify(docWithPalette.layouts) === JSON.stringify(docAfterLayout.layouts), 'Opening symbols changed the sheet!');
        await sheetPalette.getByRole('button', { name: 'Close Symbol Library', exact: true }).click();
        await sheetPalette.waitFor({ state: 'hidden', timeout: 3000 });

        // Return to Model Space cleanly
        await page.click('[data-testid="space-tab-model"]');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace === 'model', null, { timeout: 4000 });

        // Activate TRACE mode -> trying to apply a FIX constraint MUST be blocked (zero constraint leak!)
        await clickRibbonTab(page, 'View');
        await clickRibbonTool(page, /^Review Trace$/i);
        await page.waitForSelector('[data-tool-panel="trace"]', { timeout: 4000 });
        await page.locator('[data-tool-panel="trace"] button', { hasText: /New & Start|New & Activate|New Trace|Start Trace/i }).first().click();
        await waitRaf(page);
        await page.keyboard.press('Escape');
        const activeTrace = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.activeTraceId);
        assert(Boolean(activeTrace), 'Failed to activate TRACE review mode for boundary test');

        await clickRibbonTab(page, 'Parametric');
        await clickRibbonTool(page, /^(Builder\.\.\.|Geom Constraint)$/i);
        await page.waitForSelector('[data-testid="constraint-primary-btn"]', { timeout: 4000 });
        await page.locator('[data-testid=\"constraint-kind-fix\"]').click();
        await page.locator('[data-testid="constraint-primary-btn"]').click();
        await waitRaf(page);
        const traceAlert = await page.locator('.modal-card [role="alert"]').innerText();
        assert(/TRACE/i.test(traceAlert), `TRACE mode did not block constraint creation with clear alert: "${traceAlert}"`);
        assert(((await getActiveDoc(page)).constraints ?? []).length === 0, 'TRACE mode leaked a base-drawing constraint!');
        await page.keyboard.press('Escape');

        return 'LAYOUT create/rename verified; only sheet annotations offered, no automatic placement; TRACE mode blocked FIX constraint with clear alert';
      });

      await recordStep('Bidirectional Command-Ribbon Learning Hints', 'CLI <-> Ribbon Learning', 'L3 UX Workflow', async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Home');
        await waitRaf(page);

        // Direction A: Typing 'line' highlights Home Line icon (without mutating button text)
        const cliInput = page.locator('[data-testid="cli-input"]');
        await cliInput.click();
        await cliInput.fill('line');
        await page.waitForFunction(
          () => document.querySelector('[data-ribbon-cmd="LINE"]')?.getAttribute('data-cli-highlight') === 'preview',
          null,
          { timeout: 2000 },
        );
        const lineBtnText = (await page.locator('[data-ribbon-cmd="LINE"]').first().textContent() || '').trim();
        assert(lineBtnText === 'Line', `Ribbon button text was mutated by highlight: "${lineBtnText}"`);

        // Cross-tab anti-noise: typing 'dimaligned' on Home does NOT auto-switch tab; marks Annotate tab subtly
        await cliInput.fill('dimaligned');
        await page.waitForFunction(
          () => document.querySelector('[data-ribbon-tab="annotate"]')?.getAttribute('data-cli-tab-highlight') === 'true',
          null,
          { timeout: 2000 },
        );
        const activeTabAfterType = await page.locator('.ribbon-tab-btn.active').first().getAttribute('data-ribbon-tab');
        assert(activeTabAfterType === 'home', `CLI typing auto-switched Ribbon tab to "${activeTabAfterType}"!`);
        const annotateTabText = (await page.locator('[data-ribbon-tab="annotate"]').textContent() || '').trim();
        assert(annotateTabText === 'Annotate', `Ribbon tab text was mutated: "${annotateTabText}"`);

        // Ambiguous prefix ('dim') shows no live highlight until user arrow-picks a suggestion
        await cliInput.fill('dim');
        await page.waitForTimeout(260);
        assert(
          (await page.evaluate(() => document.querySelectorAll('[data-cli-highlight]').length)) === 0,
          'Ambiguous prefix "dim" should not flash a Ribbon button before arrow selection',
        );
        await cliInput.press('ArrowDown');
        await page.waitForFunction(
          () => document.querySelectorAll('[data-cli-highlight="preview"], [data-cli-tab-highlight="true"]').length > 0,
          null,
          { timeout: 1000 },
        );

        // CLI Submit triggers calm spotlight on Ribbon icon AND does NOT show redundant Direction B hint
        await cliInput.fill('line');
        await cliInput.press('Enter');
        await page.waitForFunction(
          () => document.querySelector('[data-ribbon-cmd="LINE"]')?.getAttribute('data-cli-highlight') === 'spotlight',
          null,
          { timeout: 2000 },
        );
        assert((await page.locator('[data-testid="cli-command-hint"]').count()) === 0, 'CLI-invoked command should not show Ribbon-click hint!');

        // Escape clears spotlight & active command cleanly
        await page.keyboard.press('Escape');
        await page.waitForFunction(
          () => !document.querySelector('[data-ribbon-cmd="LINE"]')?.getAttribute('data-cli-highlight'),
          null,
          { timeout: 2000 },
        );

        // Direction B: Clicking Ribbon Line shows bold-prefix hint (**L**ine)
        await clickRibbonTool(page, /^Line$/);
        await page.waitForSelector('[data-testid="cli-command-hint"]', { timeout: 2000 });
        const lineHint = await page.evaluate(() => ({
          cmd: document.querySelector('[data-testid="cli-command-hint"]')?.getAttribute('data-hint-cmd'),
          alias: document.querySelector('.cli-cmd-hint-alias')?.textContent,
          full: document.querySelector('.cli-cmd-hint-text')?.textContent,
        }));
        assert(lineHint.cmd === 'LINE' && lineHint.alias === 'L' && lineHint.full === 'Line', `Unexpected LINE hint: ${JSON.stringify(lineHint)}`);

        // Clicking Ribbon Explode shows non-prefix hint (Explode · X)
        await page.keyboard.press('Escape');
        await clickRibbonTool(page, /^Explode$/);
        await page.waitForSelector('[data-testid="cli-command-hint"]', { timeout: 2000 });
        const explodeHint = await page.evaluate(() => ({
          cmd: document.querySelector('[data-testid="cli-command-hint"]')?.getAttribute('data-hint-cmd'),
          alias: document.querySelector('.cli-cmd-hint-alias')?.textContent,
          full: document.querySelector('.cli-cmd-hint-text')?.textContent,
        }));
        assert(explodeHint.cmd === 'EXPLODE' && explodeHint.alias === 'X' && /Explode/.test(explodeHint.full || ''), `Unexpected EXPLODE hint: ${JSON.stringify(explodeHint)}`);

        // Adopt-first active command: View -> Zoom Window (ZW) starts engine command ZOOM without dropping ZW hint
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'View');
        await clickRibbonTool(page, /^Zoom Window$/);
        await page.waitForSelector('[data-testid="cli-command-hint"][data-hint-cmd="ZW"]', { timeout: 2000 });
        await page.keyboard.press('Escape');

        // Engine-routed tool panel auto-hold: Home -> QSelect opens modeless ToolDock and keeps hint after close
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^QSelect$/);
        await page.waitForSelector('[data-tool-panel="qselect"]', { timeout: 3000 });
        await page.locator('[data-tool-panel="qselect"] .tool-dock-close').click();
        await page.waitForFunction(() => !document.querySelector('[data-tool-panel="qselect"]'), null, { timeout: 3000 });
        await page.waitForSelector('[data-testid="cli-command-hint"][data-hint-cmd="QSELECT"]', { timeout: 2000 });

        // Clicking modal launcher (Plot PDF) preserves hint after closing modal
        await page.keyboard.press('Escape');
        await page.locator('[data-testid="ribbon-pdf"]').click();
        await page.waitForSelector('.modal-card', { timeout: 3000 });
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        await page.waitForSelector('[data-testid="cli-command-hint"][data-hint-cmd="PLOT"]', { timeout: 2000 });

        // Starting to type in CLI immediately clears the Ribbon-click hint
        await cliInput.click();
        await cliInput.fill('c');
        await page.waitForFunction(() => !document.querySelector('[data-testid="cli-command-hint"]'), null, { timeout: 2000 });
        await page.keyboard.press('Escape');

        // LINE runs on the sheet created above. Each entry point should teach the other one.
        await page.getByTestId('space-tab-Shop Sheet A3 Rev B').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace !== 'model', null, { timeout: 4000 });
        const waitForSheetLine = () => page.waitForFunction(() => {
          const state = window.__DESK2D_TEST__.getStateSummary();
          return state.activeSpace !== 'model' && state.activeCommand?.name === 'LINE';
        }, null, { timeout: 2000 });
        await clickRibbonTool(page, /^Line$/);
        await waitForSheetLine();
        await page.waitForSelector('[data-testid="cli-command-hint"][data-hint-cmd="LINE"]', { timeout: 2000 });
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null, { timeout: 2000 });

        await cliInput.fill('line');
        await cliInput.press('Enter');
        await waitForSheetLine();
        await page.waitForSelector('[data-ribbon-cmd="LINE"][data-cli-highlight="spotlight"]', { timeout: 2000 });
        assert(await page.getByTestId('cli-command-hint').count() === 0, 'CLI LINE on a sheet should not repeat the Ribbon hint');
        await page.keyboard.press('Escape');

        // EXPLODE is still model-only. Neither entry point should advertise a rejected command.
        await clickRibbonTool(page, /^Explode$/);
        await waitRaf(page);
        assert(await page.getByTestId('cli-command-hint').count() === 0, 'Blocked Explode should not show a CLI hint');
        await cliInput.fill('explode');
        await cliInput.press('Enter');
        await waitRaf(page);
        const paperState = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        assert(paperState.activeSpace !== 'model' && !paperState.activeCommand, 'EXPLODE must stay blocked on a sheet');
        assert(await page.locator('[data-ribbon-cmd="EXPLODE"][data-cli-highlight]').count() === 0, 'Blocked EXPLODE should not highlight the Ribbon');
        await page.getByTestId('space-tab-model').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace === 'model', null, { timeout: 4000 });

        // Both grouping commands accept tool-first selection.
        await page.keyboard.press('Escape');
        await clickRibbonTool(page, /^Group$/);
        await waitRaf(page);
        assert(await page.locator('[data-testid="cli-command-hint"][data-hint-cmd="GROUP"]').count() === 1,
          'Group should teach its command when started before selection');
        assert((await page.getByTestId('cli-prompt').innerText()).includes('Select at least two objects'),
          'Group should wait for selection');
        await page.keyboard.press('Escape');
        await clickRibbonTool(page, /^Ungrp$/);
        await waitRaf(page);
        assert(await page.locator('[data-testid="cli-command-hint"][data-hint-cmd="UNGROUP"]').count() === 1,
          'Ungroup should teach its command when started before selection');
        assert((await page.getByTestId('cli-prompt').innerText()).includes('Select grouped objects'),
          'Ungroup should wait for selection');
        await page.keyboard.press('Escape');

        // Truthfulness check: Save .f2d on Output tab does NOT teach misleading SAVE command
        await clickRibbonTab(page, 'Output');
        const saveF2dAttr = await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Save \.f2d$/ }).first().getAttribute('data-ribbon-cmd');
        assert(saveF2dAttr === null, `Save .f2d should not carry data-ribbon-cmd="SAVE", got "${saveF2dAttr}"`);
        await clickRibbonTab(page, 'Home');

        return 'CLI->Ribbon live preview + arrow-pick + cross-tab dot + submit spotlight + Ribbon->CLI bold-prefix (**L**ine), Explode · X, ZW->ZOOM adopt, QSelect/Plot modal hold, Paper Space LINE hints & EXPLODE guard verified';
      });

      // 8.21 TOP-MENU RIBBON TAB CUSTOMIZATION (SHOW/HIDE, ACTIVE-TAB FALLBACK, PERSISTENCE & SETTINGS SYNC)
      await recordStep('Top-Menu Ribbon Tab Customization', 'Customize Top Menu Tabs (Toggle On/Off)', 'Top Bar & Settings', async () => {
        await clickRibbonTab(page, 'Insert');
        await page.locator('[data-testid="ribbon-tabs-customize-btn"]').click();
        await page.waitForSelector('[data-testid="ribbon-tabs-customize-menu"]', { timeout: 3000 });

        for (const tid of ['insert', 'annotate', 'view', 'output']) {
          await page.locator(`[data-testid="ribbon-customize-toggle-${tid}"]`).uncheck();
        }
        await waitRaf(page);

        const remainingTabs = (await page.locator('.ribbon-tab-btn').allInnerTexts()).map((t) => t.trim());
        assert(
          !remainingTabs.includes('Insert') &&
            !remainingTabs.includes('Annotate') &&
            !remainingTabs.includes('View') &&
            !remainingTabs.includes('Output'),
          `Hidden tabs should disappear from top menu; got [${remainingTabs.join(', ')}]`,
        );
        const activeAfterHide = (await page.locator('.ribbon-tab-btn.active').innerText()).trim();
        assert(activeAfterHide === 'Home', `Hiding active Insert tab should switch back to Home; got "${activeAfterHide}"`);
        const hiddenBadge = (await page.locator('[data-testid="ribbon-tabs-hidden-count"]').innerText()).trim();
        assert(hiddenBadge === '+4', `Expected +4 hidden badge, got "${hiddenBadge}"`);

        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('[data-testid="ribbon-tabs-customize-menu"]'), null, { timeout: 2000 });

        // Verify persistence in a fresh page sharing the same browser context + live cross-tab sync
        const page2 = await context.newPage();
        try {
          await page2.goto(srv.baseUrl + '/', { waitUntil: 'load' });
          await waitForDesk2dReady(page2, { requireTestHooks: true });
          const persistedTabs = (await page2.locator('.ribbon-tab-btn').allInnerTexts()).map((t) => t.trim());
          assert(
            !persistedTabs.includes('Insert') && !persistedTabs.includes('Output'),
            `Hidden tabs must persist in new session; got [${persistedTabs.join(', ')}]`,
          );
        } finally {
          await page2.close();
        }

        // Open via right-click context menu on tab bar, verify last-tab guard, then restore all
        await page.locator('.cad-ribbon-tabs').click({ button: 'right' });
        await page.waitForSelector('[data-testid="ribbon-tabs-customize-menu"]', { timeout: 3000 });
        for (const tid of ['parametric', 'tools', 'poweredit']) {
          const cb = page.locator(`[data-testid="ribbon-customize-toggle-${tid}"]`);
          if (await cb.count()) await cb.uncheck();
        }
        await waitRaf(page);
        const homeCheckboxDisabled = await page.locator('[data-testid="ribbon-customize-toggle-home"]').isDisabled();
        assert(homeCheckboxDisabled, 'Last remaining visible tab (Home) must be locked so Ribbon cannot become empty');

        await page.locator('[data-testid="ribbon-customize-show-all"]').click();
        await waitRaf(page);
        await page.keyboard.press('Escape');

        const restoredCount = await page.locator('.ribbon-tab-btn').count();
        assert(restoredCount === 8, `Show all should restore all 8 tabs; got ${restoredCount}`);

        // Verify Settings (OPTIONS) also controls top-menu tabs cleanly
        await page.locator('[data-testid="ribbon-settings"]').click();
        await page.waitForSelector('[data-testid="settings-ribbon-tabs-grid"]', { timeout: 3000 });
        await page.locator('[data-testid="settings-ribbon-tab-output"]').uncheck();
        await page.locator('.modal-footer .btn-primary').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        const afterSettingsTabs = (await page.locator('.ribbon-tab-btn').allInnerTexts()).map((t) => t.trim());
        assert(!afterSettingsTabs.includes('Output'), `Settings should hide Output tab; got [${afterSettingsTabs.join(', ')}]`);

        // Restore clean default state
        await page.locator('[data-testid="ribbon-tabs-customize-btn"]').click();
        await page.waitForSelector('[data-testid="ribbon-customize-show-all"]', { timeout: 3000 });
        await page.locator('[data-testid="ribbon-customize-show-all"]').click();
        await page.keyboard.press('Escape');

        return 'Top-menu customize popover, right-click menu, active-tab fallback, reload persistence, last-tab guard, Show all, and Settings sync verified';
      });

      // 8.22 SIDE PANELS: CLOSE -> EDGE TAB REOPENS, AUTO-HIDE (UNPIN) FLYOUT, PIN BACK, MOVE SIDE, PERSISTENCE
      await recordStep('Side Panels: Edge Tabs, Auto-Hide & Placement', 'Dock header x / pin / move side + edge tab', 'Discoverable Reopen', async () => {
        const box = async (sel) => page.evaluate((s) => {
          const el = document.querySelector(s);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) };
        }, sel);
        const viewportWidth = async () => (await box('.cad-viewport'))?.width ?? 0;
        const props = '[data-side-panel="props"]';
        const layers = '[data-side-panel="layers"]';
        // Start from the default layout
        if (!(await page.locator(props).count())) await page.locator('[data-testid="dock-tab-props"]').click();
        if (!(await page.locator(layers).count())) await page.locator('[data-testid="dock-tab-layers"]').click();
        await page.waitForSelector(`${props}.left-dock:not(.dock-flyout)`, { timeout: 3000 });
        assert((await page.locator('[data-testid="dock-rail-left"]').count()) === 0, 'No edge rail expected while Properties is docked');

        // A. Close both panels with x: each leaves a labelled tab on its own edge, canvas grows
        const wDocked = await viewportWidth();
        await page.locator(`${props} .dock-close[aria-label="Close Properties"]`).click();
        await page.locator(`${layers} button[aria-label="Close Layers"]`).click();
        await page.waitForFunction(() => !document.querySelector('[data-side-panel]'), null, { timeout: 3000 });
        const tabProps = page.locator('[data-dock-tab="props"]');
        const tabLayers = page.locator('[data-dock-tab="layers"]');
        assert(await tabProps.isVisible() && await tabLayers.isVisible(), 'Closed panels must leave visible edge tabs');
        const tabLabel = async (id) => (await page.locator(`[data-dock-tab="${id}"] .dock-edge-rail-label`).innerText()).trim();
        assert((await tabLabel('props')) === 'Properties' && (await tabLabel('layers')) === 'Layers', 'Edge tabs must be labelled');
        const tpBox = await box('[data-dock-tab="props"]');
        const tlBox = await box('[data-dock-tab="layers"]');
        const vpBox = await box('.cad-viewport');
        assert(tpBox.right <= vpBox.left + 1 && tlBox.left >= vpBox.right - 1, `Tabs must sit on their own edges: ${JSON.stringify({ tpBox, tlBox, vpBox })}`);
        const wClosed = await viewportWidth();
        assert(wClosed > wDocked + 400, `Canvas should grow when both docks close (${wDocked} -> ${wClosed})`);

        // B. Persistence: a fresh window keeps the panels closed, with the tabs to bring them back
        const page2 = await context.newPage();
        try {
          await page2.goto(srv.baseUrl + '/', { waitUntil: 'load' });
          await waitForDesk2dReady(page2, { requireTestHooks: true });
          assert((await page2.locator('[data-side-panel]').count()) === 0, 'Closed panels must stay closed after reload');
          assert(await page2.locator('[data-dock-tab="props"]').isVisible(), 'Edge tab must be there after reload');
        } finally {
          await page2.close();
        }

        // C. One click on each tab docks the panel again
        await tabProps.click();
        await tabLayers.click();
        await page.waitForSelector(`${props}.left-dock:not(.dock-flyout)`, { timeout: 3000 });
        await page.waitForSelector(`${layers}.right-dock:not(.dock-flyout)`, { timeout: 3000 });
        assert((await page.locator('[data-dock-tab]').count()) === 0, 'Docked panels need no edge tabs');

        // D. Unpin Properties = auto-hide: slides away when the mouse leaves, slides out over the canvas on hover
        await page.locator('[data-testid="dock-pin-props"]').click();
        const vp = await box('.cad-viewport');
        await page.mouse.move(vp.left + vp.width / 2, 450);
        await page.waitForFunction(() => !document.querySelector('[data-side-panel="props"]'), null, { timeout: 3000 });
        assert(await tabProps.isVisible(), 'Auto-hide panel must keep its edge tab');
        const wAuto = await viewportWidth();
        await tabProps.hover();
        await page.waitForSelector(`${props}.dock-flyout`, { timeout: 3000 });
        assert((await viewportWidth()) === wAuto, 'Auto-hide flyout must overlay the canvas, not resize it');
        await page.mouse.move(vp.left + vp.width / 2, 450);
        await page.waitForFunction(() => !document.querySelector('[data-side-panel="props"]'), null, { timeout: 3000 });
        // Click opens it too (touch / keyboard); Esc slides it away again
        await tabProps.click();
        await page.waitForSelector(`${props}.dock-flyout`, { timeout: 3000 });
        await page.locator(`${props} [data-testid="dock-swap-props"]`).focus();
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('[data-side-panel="props"]'), null, { timeout: 3000 });
        // Ctrl+1 still toggles it in auto-hide mode
        await page.locator('.cad-viewport').hover();
        await page.keyboard.press('Control+1');
        await page.waitForSelector(`${props}.dock-flyout`, { timeout: 3000 });

        // E. Pin it back from the flyout: docked again, canvas shrinks
        await page.locator(`${props} [data-testid="dock-pin-props"]`).click();
        await page.waitForSelector(`${props}.left-dock:not(.dock-flyout)`, { timeout: 3000 });
        assert((await viewportWidth()) < wAuto - 150, 'Pinned panel must take its own column again');

        // F. Move Properties to the right side and back
        await page.locator('[data-testid="dock-swap-props"]').click();
        await page.waitForSelector(`${props}.right-dock`, { timeout: 3000 });
        const pr = await box(props);
        const vp2 = await box('.cad-viewport');
        assert(pr.left >= vp2.right - 1, `Properties should sit right of the canvas: ${JSON.stringify({ pr, vp2 })}`);
        await page.locator('[data-testid="dock-swap-props"]').click();
        await page.waitForSelector(`${props}.left-dock`, { timeout: 3000 });
        const pl = await box(props);
        assert(pl.right <= (await box('.cad-viewport')).left + 1, 'Properties should be back left of the canvas');

        // G. Auto-hide must never drop an edit: type Start X, then click the canvas (no Enter) -> value committed, one undo
        await startBlankViaRibbon(page);
        await submitCli(page, 'LINE');
        await submitCli(page, '0,0');
        await submitCli(page, '100,0');
        await submitCli(page, '');
        await submitCli(page, 'SELECTALL');
        const lineId = (await getActiveDoc(page)).entities.find(e => e.type === 'line').id;
        const assertLineSelected = async () => {
          const ids = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
          assert(ids?.length === 1 && ids[0] === lineId, `Expected only ${lineId} selected, got ${JSON.stringify(ids)}`);
        };
        // A pinned dock still sends the keyboard straight to the selected line's layer.
        await page.keyboard.press('Control+1');
        await page.locator(props).waitFor({ state: 'detached', timeout: 3000 });
        await page.keyboard.press('Control+1');
        await page.locator(`${props}:not(.dock-flyout) [data-testid="props-layer"]:focus`).waitFor({ timeout: 3000 });
        await assertLineSelected();
        await page.locator('[data-testid="dock-pin-props"]').click();
        const vp3 = await box('.cad-viewport');
        await page.mouse.move(vp3.left + vp3.width / 2, 450);
        await page.waitForFunction(() => !document.querySelector('[data-side-panel="props"]'), null, { timeout: 3000 });
        await tabProps.click();
        const startX = page.locator(`${props} input[aria-label="Start X"]`);
        await startX.waitFor({ timeout: 3000 });
        await startX.fill('25');
        await page.mouse.click(vp3.left + vp3.width - 60, 220);
        await page.waitForFunction(() => !document.querySelector('[data-side-panel="props"]'), null, { timeout: 3000 });
        await page.keyboard.press('Escape'); // drop the selection window the canvas click may have started
        await page.keyboard.press('Escape');
        const lineAfter = (await getActiveDoc(page)).entities.find((e) => e.type === 'line');
        assert(lineAfter && Math.abs(lineAfter.p1.x - 25) < 1e-9, `Edit typed in auto-hide Properties must be committed on outside click; got ${JSON.stringify(lineAfter?.p1)}`);
        await page.keyboard.press('Control+z');
        await page.waitForFunction(() => {
          const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
          const l = d.entities.find((e) => e.type === 'line');
          return l && Math.abs(l.p1.x) < 1e-9;
        }, null, { timeout: 3000 });

        // H. Ribbon View > Properties toggles the auto-hide flyout open AND closed
        await clickRibbonTab(page, 'View');
        await clickRibbonTool(page, /^Properties$/i);
        await page.waitForSelector(`${props}.dock-flyout`, { timeout: 3000 });
        await clickRibbonTool(page, /^Properties$/i);
        await page.waitForFunction(() => !document.querySelector('[data-side-panel="props"]'), null, { timeout: 3000 });

        // I. Esc in a field only leaves the field (selection kept); the next Esc closes the flyout
        await submitCli(page, 'SELECTALL');
        await tabProps.click();
        await startX.waitFor({ timeout: 3000 });
        await startX.fill('17');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert((await page.locator(`${props}.dock-flyout`).count()) === 1, 'First Esc in a field must keep the flyout open');
        assert(Number(await startX.inputValue()) === 0, 'First Esc must discard the uncommitted Start X edit');
        await assertLineSelected();
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('[data-side-panel="props"]'), null, { timeout: 3000 });
        await assertLineSelected();
        // Ctrl+1 opens the flyout without editing a field. One Esc must close it.
        await page.locator('.cad-viewport').hover();
        await page.evaluate(() => document.activeElement?.blur()); // focus on the page, not on the tab or panel
        await page.keyboard.press('Control+1');
        const focusedFlyout = page.locator(`${props}.dock-flyout:focus`);
        await focusedFlyout.waitFor({ timeout: 3000 });
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('[data-side-panel="props"]'), null, { timeout: 3000 });
        await assertLineSelected();
        await page.keyboard.press('Control+1');
        await focusedFlyout.waitFor({ timeout: 3000 });
        await page.keyboard.press('Tab');
        await page.locator(`${props} [data-testid="dock-pin-props"]:focus`).waitFor({ timeout: 3000 });
        await page.keyboard.press('Control+1');
        await page.locator(props).waitFor({ state: 'detached', timeout: 3000 });
        await assertLineSelected();
        // Keep Properties unpinned for the phone check below (saved layout says auto-hide)

        // J. Phone width: floating tabs, both panels on the same side can be switched directly from their tabs
        const phone = await context.newPage();
        try {
          await phone.setViewportSize({ width: 390, height: 800 });
          await phone.goto(srv.baseUrl + '/', { waitUntil: 'load' });
          await waitForDesk2dReady(phone, { requireTestHooks: true });
          // A panel saved as auto-hide must not open on mouse hover at phone width (no auto-close there)
          await phone.locator('[data-dock-tab="props"]').hover();
          await phone.waitForTimeout(600);
          assert((await phone.locator('[data-side-panel="props"]').count()) === 0, 'Hovering an edge tab must not open a phone drawer');
          const vpW = await phone.evaluate(() => Math.round(document.querySelector('.cad-viewport').getBoundingClientRect().width));
          assert(vpW >= 385, `Phone edge tabs must float, not take canvas width (canvas ${vpW}px)`);
          await phone.locator('[data-dock-tab="layers"]').click();
          await phone.locator('[data-testid="dock-swap-layers"]').click(); // Layers -> left, same side as Properties
          await phone.waitForSelector('[data-side-panel="layers"].left-dock', { timeout: 3000 });
          await phone.locator('[data-dock-tab="props"]').click();
          await phone.waitForSelector('[data-side-panel="props"]', { timeout: 3000 });
          const hit = await phone.evaluate(() => {
            const t = document.querySelector('[data-dock-tab="layers"]');
            const r = t.getBoundingClientRect();
            const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return Boolean(el && t.contains(el));
          });
          assert(hit, 'Layers edge tab must stay clickable while the Properties drawer is open on the same side');
          // Tapping the Layers tab switches straight to Layers (one drawer at a time on a phone)
          await phone.locator('[data-dock-tab="layers"]').click();
          await phone.waitForFunction(() => document.querySelector('[data-side-panel="layers"]') && !document.querySelector('[data-side-panel="props"]'), null, { timeout: 3000 });
          await phone.locator('[data-testid="dock-swap-layers"]').click(); // restore default side
          await phone.waitForSelector('[data-side-panel="layers"].right-dock', { timeout: 3000 });
        } finally {
          await phone.close();
        }
        // Back to the default pinned Properties dock
        await page.locator('[data-dock-tab="props"]').click();
        await page.locator(`${props} [data-testid="dock-pin-props"]`).click();
        await page.waitForSelector(`${props}.left-dock:not(.dock-flyout)`, { timeout: 3000 });

        // K. Fresh laptop (1280, default layout): Properties starts as its tab; opening it gives a Wave 1A overlay
        // drawer that stays open while you click the canvas (no auto-hide until the user unpins); crossing 1400px docks it.
        const laptop = await openWorkflowPage(browser, srv.baseUrl, { width: 1280, height: 800 });
        try {
          const lp = laptop.page;
          await lp.waitForSelector('[data-dock-tab="props"]', { timeout: 5000 });
          assert((await lp.locator(props).count()) === 0, 'Laptop default: Properties starts collapsed to its edge tab');
          const tabTitle = await lp.locator('[data-dock-tab="props"]').getAttribute('title');
          assert(tabTitle && tabTitle.includes('Ctrl+1'), `Properties tab title should mention Ctrl+1 (${tabTitle})`);
          await lp.locator('[data-dock-tab="props"]').hover();
          await lp.waitForTimeout(500);
          assert((await lp.locator(props).count()) === 0, 'Laptop default drawer must not hover-open (only explicit auto-hide does)');
          const vpBefore = await lp.evaluate(() => Math.round(document.querySelector('.cad-viewport').getBoundingClientRect().width));
          await lp.locator('[data-dock-tab="props"]').click();
          await lp.waitForSelector(`${props}.dock-flyout`, { timeout: 3000 });
          const vpOpen = await lp.evaluate(() => Math.round(document.querySelector('.cad-viewport').getBoundingClientRect().width));
          assert(Math.abs(vpOpen - vpBefore) <= 1, `Overlay drawer must not resize the canvas (${vpBefore} -> ${vpOpen})`);
          const vp = await lp.locator('.cad-viewport').boundingBox();
          await lp.mouse.move(vp.x + vp.width * 0.6, vp.y + vp.height * 0.5);
          await lp.mouse.click(vp.x + vp.width * 0.6, vp.y + vp.height * 0.5);
          await lp.waitForTimeout(700);
          assert((await lp.locator(props).count()) === 1, 'Laptop drawer must stay open on canvas click / mouse-leave');
          await lp.setViewportSize({ width: 1600, height: 900 });
          await lp.waitForSelector(`${props}.left-dock:not(.dock-flyout)`, { timeout: 3000 });
          await lp.setViewportSize({ width: 1280, height: 800 });
          // A panel the user opened stays open when the window narrows again, as a closed one stays closed
          // (User Test bank-f-056-01 R1 F4): back below 1400px Properties is the overlay drawer again.
          await lp.waitForSelector(`${props}.dock-flyout`, { timeout: 3000 });
          await lp.waitForTimeout(700);
          assert((await lp.locator(props).count()) === 1, 'Back below 1400px the Properties the user opened stay open');
        } finally {
          await laptop.context.close();
        }

        return 'x leaves labelled edge tabs (both sides), reload keeps layout, tab click re-docks, unpin = hover/click flyout over canvas with mouse-leave/Esc hide and Ctrl+1, pin back re-docks, move side right/left, outside-click commits typed value (1 undo), Ribbon toggles flyout closed, Esc field->panel, Ctrl+1 flyout Esc keeps selection, no phone hover-open, phone floating tabs + same-side switching, laptop default overlay drawer (no auto-hide, no canvas resize) and 1400px crossing verified';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Errors in All-Feature workflow audit');
      await context.close();
      return { workflowsAudited: scorecard.length };
    });

    // 8.6 ADOBE ILLUSTRATOR (.ai) LASER WORKFLOW: Import -> Layers & Canvas -> Interactive TRIM -> DXFOUT -> Non-PDF Error Guard
    await runner.test('8.6 Adobe Illustrator (.ai) workflow: Preview Ribbon discoverability, OCG layers, 4-bezier circle, interactive TRIM & DXFOUT', async () => {
      const { context, page, guards } = await openWorkflowPage(browser, srv.baseUrl, { width: 1440, height: 900 }, { enablePreview: true });

      const MM_TO_PT = 72 / 25.4;
      const KAPPA = (4 * (Math.SQRT2 - 1)) / 3;
      const pt = (mm) => (mm * MM_TO_PT).toFixed(4);
      const buildPdfAiBytes = (bodies) => {
        const parts = ['%PDF-1.6\n'];
        bodies.forEach((body, idx) => {
          if (typeof body === 'string') {
            parts.push(`${idx + 1} 0 obj\n${body}\nendobj\n`);
          } else {
            const len = Buffer.byteLength(body.stream, 'latin1');
            parts.push(`${idx + 1} 0 obj\n<< ${body.dict} /Length ${len} >>\nstream\n${body.stream}\nendstream\nendobj\n`);
          }
        });
        parts.push('trailer\n<< /Root 1 0 R >>\n%%EOF\n');
        return Buffer.from(parts.join(''), 'latin1');
      };

      const cx = 30 * MM_TO_PT;
      const cy = 30 * MM_TO_PT;
      const r = 8 * MM_TO_PT;
      const k = r * KAPPA;
      const aiStream = [
        // White background + clipping path (must be ignored)
        '1 1 1 rg 0 0 400 300 re f',
        '5 5 390 290 re W n',
        // Layer Cut: 100x60 mm bracket + R=8 mm 4-bezier hole + protruding line (50,30)->(130,30) to trim
        '/OC /MC0 BDC',
        '1 0 0 RG 0.25 w',
        `0 0 ${pt(100)} ${pt(60)} re S`,
        `${(cx + r).toFixed(4)} ${cy.toFixed(4)} m`,
        `${(cx + r).toFixed(4)} ${(cy + k).toFixed(4)} ${(cx + k).toFixed(4)} ${(cy + r).toFixed(4)} ${cx.toFixed(4)} ${(cy + r).toFixed(4)} c`,
        `${(cx - k).toFixed(4)} ${(cy + r).toFixed(4)} ${(cx - r).toFixed(4)} ${(cy + k).toFixed(4)} ${(cx - r).toFixed(4)} ${cy.toFixed(4)} c`,
        `${(cx - r).toFixed(4)} ${(cy - k).toFixed(4)} ${(cx - k).toFixed(4)} ${(cy - r).toFixed(4)} ${cx.toFixed(4)} ${(cy - r).toFixed(4)} c`,
        `${(cx + k).toFixed(4)} ${(cy - r).toFixed(4)} ${(cx + r).toFixed(4)} ${(cy - k).toFixed(4)} ${(cx + r).toFixed(4)} ${cy.toFixed(4)} c`,
        'h S',
        `${pt(50)} ${pt(30)} m ${pt(130)} ${pt(30)} l S`,
        'EMC',
        // Layer Engrave: label text
        '/OC /MC1 BDC',
        '0 0 1 rg BT /F1 10 Tf 1 0 0 1 180 120 Tm (BRACKET-01) Tj ET',
        'EMC',
      ].join('\n');

      const aiBuffer = buildPdfAiBytes([
        '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [6 0 R 7 0 R] >> >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 300] >>',
        '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> /Properties << /MC0 6 0 R /MC1 7 0 R >> >> /Contents 4 0 R >>',
        { dict: '', stream: aiStream },
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        '<< /Type /OCG /Name (Cut) >>',
        '<< /Type /OCG /Name (Engrave) >>',
      ]);

      await recordStep('Illustrator Import (Preview UI)', 'Insert -> Illustrator Import -> Layers & Circle', 'AIIMPORT', async () => {
        await clickRibbonTab(page, 'Insert');
        const aiBtn = page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AIIMPORT"]').first();
        assert((await aiBtn.count()) === 1, 'Insert tab missing AIIMPORT button when Preview features are enabled');

        await page.locator('[data-testid="ai-import-input"]').setInputFiles({
          name: 'LaserBracket.ai',
          mimeType: 'application/illustrator',
          buffer: aiBuffer,
        });
        await page.waitForFunction(
          () => (window.__DESK2D_TEST__.getStateSummary().lastLogs || []).some((l) => /AIIMPORT:\s*Imported\s+"LaserBracket\.ai"/i.test(l)),
          null,
          { timeout: 6000 },
        );
        await waitRaf(page);
        await waitRaf(page);

        const doc = await getActiveDoc(page);
        const layerNames = doc.layers.map((l) => l.name);
        assert(layerNames.includes('Cut') && layerNames.includes('Engrave'), `Expected Cut & Engrave layers, got [${layerNames.join(', ')}]`);
        const circles = doc.entities.filter((e) => e.type === 'circle' && e.layer === 'Cut');
        assert(circles.length === 1 && Math.abs(circles[0].radius - 8) < 0.05, `Expected 1 native circle R=8 mm on Cut layer, got ${JSON.stringify(circles)}`);
        const polylines = doc.entities.filter((e) => e.type === 'polyline' && e.closed && e.layer === 'Cut');
        assert(polylines.length === 1, `Expected 1 closed bracket contour on Cut layer (clipping/bg ignored), got ${polylines.length}`);

        // Confirm visible rendered pixels on canvas (auto Zoom Extents framed the imported .ai artwork)
        const nonBgPixels = await page.evaluate(() => {
          const c = document.querySelector('[data-testid="cad-viewport"] canvas');
          if (!c) return 0;
          const ctx = c.getContext('2d');
          if (!ctx) return 0;
          const data = ctx.getImageData(0, 0, c.width, c.height).data;
          const bgR = data[0];
          const bgG = data[1];
          const bgB = data[2];
          let diff = 0;
          for (let i = 0; i < data.length; i += 16) {
            if (Math.abs(data[i] - bgR) + Math.abs(data[i + 1] - bgG) + Math.abs(data[i + 2] - bgB) > 25) diff++;
          }
          return diff;
        });
        assert(nonBgPixels > 50, `Expected visible rendered .ai geometry on canvas, got ${nonBgPixels} non-bg sampled pixels`);
        return `Imported LaserBracket.ai with Cut/Engrave layers, 1 native circle (R=${circles[0].radius.toFixed(2)} mm), 0 clipping ghosts & ${nonBgPixels} visible canvas pixels`;
      });

      await recordStep('AI Trim + Laser DXF Export', 'Mouse TRIM protruding line -> DXFOUT', 'TRIM / DXFOUT', async () => {
        await submitCli(page, 'TRIM');
        await waitRaf(page);
        // TRIM starts immediately in quick-trim mode — click the protruding segment directly at (115, 30)
        const clickPt = await worldToPagePoint(page, 115, 30);
        await page.mouse.click(clickPt.x, clickPt.y);
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await waitRaf(page);

        const afterTrim = await getActiveDoc(page);
        const trimmedLine = afterTrim.entities.find((e) => e.type === 'line' && e.layer === 'Cut');
        assert(trimmedLine, 'Expected trimmed line to remain on Cut layer');
        const maxX = Math.max(trimmedLine.p1.x, trimmedLine.p2.x);
        assert(Math.abs(maxX - 100) < 0.5, `Expected protruding line trimmed to x=100 mm, got maxX=${maxX.toFixed(2)}`);

        // Export DXF and verify clean CIRCLE + LWPOLYLINE + Cut layer
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 6000 }),
          submitCli(page, 'DXFOUT'),
        ]);
        const dlPath = await download.path();
        assert(dlPath, 'DXFOUT did not produce a downloadable file');
        const dxfText = fs.readFileSync(dlPath, 'utf8');
        assert(dxfText.includes('CIRCLE') && dxfText.includes('LWPOLYLINE') && dxfText.includes('Cut'), 'Exported DXF missing CIRCLE, LWPOLYLINE, or Cut layer');
        return `Trimmed protruding line cleanly to x=${maxX.toFixed(2)} mm and exported valid DXF (${dxfText.length} chars) with CIRCLE + LWPOLYLINE`;
      });

      await recordStep('Non-PDF .ai Error Guard', 'File Open non-PDF-compatible .ai', 'AIIMPORT error', async () => {
        const placeholderBytes = buildPdfAiBytes([
          '<< /Type /Catalog /Pages 2 0 R >>',
          '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 612 792] >>',
          '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
          { dict: '', stream: 'BT /F1 12 Tf 1 0 0 1 72 700 Tm (This is an Adobe Illustrator File that was saved without PDF Content.) Tj ET' },
          '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        ]);
        await page.locator('[data-testid="file-open-input"]').setInputFiles({
          name: 'NoPdfCompat.ai',
          mimeType: 'application/illustrator',
          buffer: placeholderBytes,
        });
        await page.waitForFunction(
          () => (window.__DESK2D_TEST__.getStateSummary().lastLogs || []).some((l) => /AIIMPORT error:.*Create PDF Compatible File/i.test(l)),
          null,
          { timeout: 5000 },
        );
        return 'Non-PDF-compatible .ai rejected with clear actionable "Create PDF Compatible File" guidance';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Uncaught page/console errors in 8.6 AI import workflow');
      await context.close();
      return { ok: true };
    });

    // 8.G PER-FEATURE-GROUP L3 WORKFLOW SECTIONS (one file per group in ./08-groups/, see README.md there)
    const evidence = createGroupFailureEvidence();
    const groupCtx = {
      browser,
      baseUrl: srv.baseUrl,
      assert,
      submitCli,
      recordStep,
      openWorkflowPage: async (opts = {}) =>
        evidence.watch(await openWorkflowPage(browser, srv.baseUrl, opts.viewport, { enablePreview: opts.enablePreview ?? true })),
      withAcademyPage: ({ viewport, enablePreview }, run) =>
        withAcademyPage(browser, srv.baseUrl, { viewport, acceptDownloads: true }, async (result) => {
          if (enablePreview) await ensurePreviewFeaturesEnabled(result.page);
          await evidence.startTrace(result.context);
          return run(result);
        }, evidence.capture),
      ensurePreviewFeaturesEnabled,
      startBlankViaRibbon,
      startSampleViaQuickSetup,
      getActiveDoc,
      worldToPagePoint,
      waitForMeasuredCanvas,
      clickRibbonTab,
      clickRibbonTool,
      waitRaf,
      inspectOpenModalForDeadEnd,
    };
    for (const group of groups) {
      await runner.test(`8.G[${group.id}] ${group.title}`, async () => {
        evidence.begin(group.id);
        const errors = [];
        let details;
        try {
          details = await group.run(groupCtx);
        } catch (error) {
          errors.push(error);
        }
        try {
          const kept = await evidence.end(errors.length > 0);
          if (kept) console.log(`    8.G[${group.id}] failure evidence -> ${kept}`);
        } catch (error) {
          errors.push(error);
        }
        if (errors.length === 1) throw errors[0];
        if (errors.length) throw new AggregateError(errors, errors.map(String).join(' | '), { cause: errors[0] });
        return details;
      });
    }
  } finally {
    await browser.close();
    await srv.close();
  }

  const out = runner.writeReport('suite08-cad-workflows');
  const auditFiles = writeFrictionAuditArtifacts(scorecard, out.summary);
  const overallOk = out.summary.results.length > 0 && out.summary.counts.FAIL === 0 && out.summary.counts.XPASS === 0;
  if (!out.summary.results.length) console.error(`[Suite 08] No tests matched --only ${only}`);
  appendHistoryEntry(
    {
      executedAt: out.summary.executedAt,
      kind: 'suite08_workflows',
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
      summaryNote: 'Interactive CAD Workflows, Verb-First Dead-End Sweep (Populated+Blank), Symbols/Constraints/Nesting L3 UX Friction Gate',
      reportFile: out.outPath,
      features: out.summary.results.map((r) => ({
        id: `08:${r.name.split(' ')[0]}`,
        name: r.name,
        status: r.status,
        ms: r.ms,
        error: r.error || null,
      })),
    },
    { recordVerified: recordHistory },
  );
  console.log(`[Suite 08] ${overallOk ? 'PASS' : 'FAIL'} ${JSON.stringify(out.summary.counts)} -> ${out.outPath}`);
  console.log(`[Suite 08] UX Friction Audit -> ${auditFiles.mdPath}`);
  return { ok: overallOk, auditFiles, scorecard, ...out };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { recordHistory, releaseCandidate, only } = parseSuite08Args(process.argv.slice(2));
    const res = await runCadWorkflowsSuite({ recordHistory, releaseCandidate, ...(only ? { only } : {}) });
    process.exit(res.ok ? 0 : 1);
  } catch (err) {
    if (!(err instanceof Suite08ArgError)) throw err;
    console.error(`[Suite 08] ${err.message}`);
    process.exit(2);
  }
}
