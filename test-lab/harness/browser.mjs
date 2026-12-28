/**
 * Playwright-Core Microsoft Edge launcher & causal wait helpers for Desk2D Test Lab.
 *
 * Uses pre-installed Windows Microsoft Edge (`msedge.exe`) via `channel: 'msedge'`
 * (zero 200 MB Chromium download!), captures console errors, uncaught page errors,
 * CSP `securitypolicyviolation` events, native `window.confirm` dialogs, and performs
 * capture-time redaction of ephemeral MCP / Live Bridge tokens!
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

export const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

export function resolveEdgeExecutable() {
  for (const p of EDGE_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * Redact any registered ephemeral secret tokens (including `?token=...` SSE query strings)
 * AT CAPTURE TIME before strings reach logs, JSON reports, or error artifacts.
 */
export class SecretRedactor {
  constructor() {
    this.secrets = new Set();
  }
  register(secret) {
    if (typeof secret === 'string' && secret.trim().length >= 8) {
      this.secrets.add(secret.trim());
    }
  }
  redact(text) {
    if (typeof text !== 'string' || !text) return text;
    let out = text.replace(/([?&]token=)[^&\s"'<>]+/gi, '$1[REDACTED_TOKEN]');
    out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED_TOKEN]');
    out = out.replace(/(\btoken:\s*)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED_TOKEN]');
    for (const s of this.secrets) {
      if (out.includes(s)) out = out.split(s).join('[REDACTED_TOKEN]');
    }
    return out;
  }
  redactObject(obj) {
    return JSON.parse(this.redact(JSON.stringify(obj)));
  }
}

export async function launchEdgeBrowser({ headless = true, extraArgs = [] } = {}) {
  const executablePath = resolveEdgeExecutable();
  const launchOpts = {
    headless,
    args: [
      '--no-first-run',
      '--disable-sync',
      '--disable-features=msEdgeSignIn',
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      ...extraArgs,
    ],
  };
  if (executablePath) {
    launchOpts.executablePath = executablePath;
  } else {
    launchOpts.channel = 'msedge';
  }
  return chromium.launch(launchOpts);
}

export async function launchPersistentEdgeContext(userDataDir, { headless = true, viewport = { width: 1366, height: 860 }, deviceScaleFactor = 1, extraArgs = [] } = {}) {
  fs.mkdirSync(userDataDir, { recursive: true });
  const executablePath = resolveEdgeExecutable();
  const opts = {
    headless,
    viewport,
    deviceScaleFactor,
    acceptDownloads: true,
    serviceWorkers: 'allow',
    args: [
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      ...extraArgs,
    ],
  };
  if (executablePath) opts.executablePath = executablePath;
  else opts.channel = 'msedge';
  return chromium.launchPersistentContext(userDataDir, opts);
}

/**
 * Attach full Desk2D observability (CSP violations, console errors, pageerrors,
 * native dialog policy, and optional safety mocks for `/__file-associations` and `/__open-default-apps`).
 */
export async function attachDesk2dPageGuards(page, {
  redactor = new SecretRedactor(),
  nativeDialogPolicy = { default: 'dismiss' },
  mockHostFileAssocEndpoints = true,
} = {}) {
  const telemetry = {
    consoleErrors: [],
    pageErrors: [],
    cspViolations: [],
    nativeDialogs: [],
    pendingNativeDialog: null,
    thirdPartyRequests: [],
    allRequests: [],
  };

  if (mockHostFileAssocEndpoints) {
    await page.route('**/__file-associations', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ supported: false, mockedByTestLab: true, items: [] }),
      });
    });
    await page.route('**/__open-default-apps', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, mockedByTestLab: true }),
      });
    });
  }

  await page.addInitScript(() => {
    window.__DESK2D_CSP_VIOLATIONS__ = [];
    window.addEventListener('securitypolicyviolation', (ev) => {
      window.__DESK2D_CSP_VIOLATIONS__.push({
        violatedDirective: ev.violatedDirective,
        effectiveDirective: ev.effectiveDirective,
        blockedURI: ev.blockedURI,
        sourceFile: ev.sourceFile,
        lineNumber: ev.lineNumber,
        ts: Date.now(),
      });
    });
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      telemetry.consoleErrors.push(redactor.redact(msg.text()));
    }
  });

  page.on('pageerror', (err) => {
    telemetry.pageErrors.push(redactor.redact(err?.stack || String(err)));
  });

  page.on('request', (req) => {
    const rawUrl = req.url();
    const safeUrl = redactor.redact(rawUrl);
    telemetry.allRequests.push({ method: req.method(), url: safeUrl, resourceType: req.resourceType() });
    try {
      const u = new URL(rawUrl);
      if (
        (u.protocol === 'http:' || u.protocol === 'https:') &&
        u.hostname !== '127.0.0.1' &&
        u.hostname !== 'localhost' &&
        u.hostname !== '[::1]'
      ) {
        telemetry.thirdPartyRequests.push({ method: req.method(), url: safeUrl });
      }
    } catch {
      // ignore data:/blob:/about:
    }
  });

  let nextDialogDecision = null;
  page.on('dialog', async (dialog) => {
    const entry = {
      type: dialog.type(),
      message: redactor.redact(dialog.message()),
      ts: Date.now(),
      decision: 'dismiss',
    };
    telemetry.pendingNativeDialog = entry;
    const decision = nextDialogDecision ?? nativeDialogPolicy.default ?? 'dismiss';
    nextDialogDecision = null;
    entry.decision = decision;
    telemetry.nativeDialogs.push(entry);
    if (decision === 'accept') {
      await dialog.accept();
    } else {
      await dialog.dismiss();
    }
    telemetry.pendingNativeDialog = null;
  });

  return {
    telemetry,
    setNextNativeDialogDecision(decision) {
      nextDialogDecision = decision;
    },
    async collectCspViolations() {
      const list = await page.evaluate(() => window.__DESK2D_CSP_VIOLATIONS__ || []);
      telemetry.cspViolations = list.map((v) => redactor.redactObject(v));
      return telemetry.cspViolations;
    },
  };
}

/**
 * Causal post-commit predicate waits (never `waitForIdle` or `page.clock.install()`!).
 */
export async function waitForDesk2dReady(page, { requireTestHooks = false, timeoutMs = 20000 } = {}) {
  await page.waitForSelector('[data-testid="cli-input"], .cli-input', { timeout: timeoutMs });
  await page.waitForSelector('[data-testid="cad-scene-canvas"], canvas.cad-canvas', { timeout: timeoutMs });
  if (requireTestHooks) {
    await page.waitForFunction(() => Boolean(window.__DESK2D_TEST__ && window.__DESK2D_TEST__.getPaintRevision(0) > 0), {
      timeout: timeoutMs,
    });
  }
}

/**
 * The canvas hooks `worldToScreen`, `getPaneRects` and `getConstraintBadges` use the canvas size the app last
 * measured. Opening or closing a dock or panel, or resizing the window, resizes the live `cad-viewport` at once, but
 * the app measures it only in its next ResizeObserver callback. A point read in between uses the old size, so a
 * click lands off by the size change (half a dock width at the centre). These helpers wait for that measured state
 * itself: the measured panes must span the live viewport, with the app's own floor and 100 px minimum. No fixed delay.
 */
const MEASURED_CANVAS_TIMEOUT_MS = 5000;

function readCanvasMeasurement() {
  const viewport = document.querySelector('[data-testid="cad-viewport"]');
  const panes = window.__DESK2D_TEST__?.getPaneRects() ?? [];
  const live = viewport?.getBoundingClientRect();
  return {
    viewport: Boolean(viewport),
    measured: panes.length ? [Math.max(...panes.map((p) => p.x + p.w)), Math.max(...panes.map((p) => p.y + p.h))] : null,
    live: live ? [Math.max(100, Math.floor(live.width)), Math.max(100, Math.floor(live.height))] : null,
  };
}

async function canvasMeasurementTimeout(page, err, what) {
  const seen = await page.evaluate(readCanvasMeasurement).catch(() => null);
  return new Error(`${what}: the canvas did not measure its current size within ${MEASURED_CANVAS_TIMEOUT_MS} ms ` +
    `(${JSON.stringify(seen)}): ${err.message}`);
}

/** Wait until the app has measured the live canvas. Call before any direct read of a canvas hook. */
export async function waitForMeasuredCanvas(page) {
  try {
    await page.waitForFunction(() => {
      const viewport = document.querySelector('[data-testid="cad-viewport"]');
      const panes = window.__DESK2D_TEST__?.getPaneRects() ?? [];
      if (!viewport || !panes.length) return false;
      const live = viewport.getBoundingClientRect();
      return Math.max(...panes.map((p) => p.x + p.w)) === Math.max(100, Math.floor(live.width)) &&
        Math.max(...panes.map((p) => p.y + p.h)) === Math.max(100, Math.floor(live.height));
    }, null, { timeout: MEASURED_CANVAS_TIMEOUT_MS });
  } catch (err) {
    throw await canvasMeasurementTimeout(page, err, 'waitForMeasuredCanvas');
  }
}

/**
 * Page (mouse) coordinates of a world point in pane 0. The measured-size check, the viewport box and the mapping are
 * read in one step, so the point always matches the canvas the next click hits.
 */
export async function worldToPagePoint(page, wx, wy) {
  let handle;
  try {
    handle = await page.waitForFunction(([x, y]) => {
      const viewport = document.querySelector('[data-testid="cad-viewport"]');
      const hooks = window.__DESK2D_TEST__;
      const panes = hooks?.getPaneRects() ?? [];
      if (!viewport || !panes.length) return false;
      const live = viewport.getBoundingClientRect();
      if (Math.max(...panes.map((p) => p.x + p.w)) !== Math.max(100, Math.floor(live.width)) ||
          Math.max(...panes.map((p) => p.y + p.h)) !== Math.max(100, Math.floor(live.height))) return false;
      const pt = hooks.worldToScreen(x, y, 0);
      return { pt: pt ? { x: live.x + pt.x, y: live.y + pt.y } : null };
    }, [wx, wy], { timeout: MEASURED_CANVAS_TIMEOUT_MS });
  } catch (err) {
    throw await canvasMeasurementTimeout(page, err, `worldToPagePoint(${wx}, ${wy})`);
  }
  const { pt } = await handle.jsonValue();
  await handle.dispose();
  if (!pt) throw new Error(`Assertion failed: worldToScreen(${wx}, ${wy}) returned null`);
  return pt;
}

export async function submitCli(page, text) {
  const input = page.locator('[data-testid="cli-input"], .cli-input').first();
  const timeout = process.env.CI ? 120000 : 30000;
  await input.click({ timeout });
  await input.fill(text, { timeout });
  await input.press('Enter', { timeout });
}

/**
 * Types a command like submitCli. When Preview is off and the command is a Preview command, the Command Line
 * holds it and offers "Turn on Preview"; this clicks that button as a user would, so the command starts.
 * For checks of a Preview tool itself. Suite 08 `preview_gate` covers the hold.
 */
export async function submitCliAllowPreview(page, text) {
  await submitCli(page, text);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const enable = page.getByTestId('preview-gate-enable-btn');
  if (await enable.isVisible().catch(() => false)) await enable.click();
}

const NO_ANSWER = Symbol('no answer');
/**
 * Waits until `fn` returns a truthy value in the page and returns that value. `fn` may be async (OPFS, the
 * Service Worker). Playwright's page.waitForFunction cannot poll an async function: the Promise it returns counts
 * as true, so it resolves after the first call whatever the Promise holds. superhatch_dxf_group read a DWG file
 * before it was written that way, when the PC was busy. `label` names the state in the timeout message.
 */
export async function waitForPageCondition(page, fn, arg, { timeout = 10000, polling = 100, label = 'a page condition' } = {}) {
  const end = Date.now() + timeout;
  let last;
  for (;;) {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(NO_ANSWER), Math.max(1, end - Date.now())); });
    const answer = page.evaluate(fn, arg);
    // A call still running at the deadline may fail later (page closed); that must not become an unhandled rejection.
    answer.catch(() => {});
    try {
      last = await Promise.race([answer, late]);
    } finally {
      clearTimeout(timer);
    }
    if (last && last !== NO_ANSWER) return last;
    if (Date.now() >= end) {
      const seen = last === NO_ANSWER ? 'no answer from the page' : `last value ${JSON.stringify(last)}`;
      throw new Error(`waitForPageCondition: Timeout ${timeout}ms exceeded waiting for ${label} (${seen})`);
    }
    await page.waitForTimeout(polling);
  }
}

export async function waitForDocRevision(page, minRev, timeoutMs = 10000) {
  await page.waitForFunction(
    (target) => (window.__DESK2D_TEST__?.getStateSummary().docRevision ?? 0) >= target,
    minRev,
    { timeout: timeoutMs },
  );
}

export async function waitForCmdRevision(page, minRev, timeoutMs = 6000) {
  await page.waitForFunction(
    (target) => (window.__DESK2D_TEST__?.getStateSummary().cmdRevision ?? 0) >= target,
    minRev,
    { timeout: timeoutMs },
  );
}

export async function waitForOverlayPaintRevision(page, minRev, timeoutMs = 5000) {
  await page.waitForFunction(
    (target) => (window.__DESK2D_TEST__?.getStateSummary().overlayPaintRevision ?? 0) >= target,
    minRev,
    { timeout: timeoutMs },
  );
}

export async function waitForOverlayRevision(page, minRev, timeoutMs = 5000) {
  await page.waitForFunction(
    (target) => (window.__DESK2D_TEST__?.getStateSummary().overlayRevision ?? 0) >= target,
    minRev,
    { timeout: timeoutMs },
  );
}

export async function waitForPaintRevision(page, minRev, paneIdx = 0, timeoutMs = 10000) {
  await page.waitForFunction(
    ({ target, pane }) => (window.__DESK2D_TEST__?.getPaintRevision(pane) ?? 0) >= target,
    { target: minRev, pane: paneIdx },
    { timeout: timeoutMs },
  );
}

export async function waitForAutosaveRevision(page, minRev, expectedBackend = null, timeoutMs = 15000) {
  await page.waitForFunction(
    ({ target, backend }) => {
      const a = window.__DESK2D_TEST__?.getAutosaveRevision();
      if (!a || a.rev < target) return false;
      if (backend && a.backend !== backend) return false;
      return true;
    },
    { target: minRev, backend: expectedBackend },
    { timeout: timeoutMs },
  );
  return page.evaluate(() => window.__DESK2D_TEST__.getAutosaveRevision());
}

export async function waitForBridgeSseConnected(page, timeoutMs = 15000) {
  await page.waitForFunction(
    () => Boolean(window.__DESK2D_TEST__?.getBridgeState().sseConnected === true),
    null,
    { timeout: timeoutMs },
  );
}

/**
 * Desk2D boots on the 32-entity starter floorplan. Any test that expects a clean
 * 0-entity drawing MUST open a fresh blank drawing tab via the real `New` ribbon button.
 */
export async function startBlankDrawing(page, { requireTestHooks = true, timeoutMs = 8000 } = {}) {
  await page.click('[data-testid="ribbon-new"]');
  if (requireTestHooks) {
    await page.waitForFunction(
      () => (window.__DESK2D_TEST__?.getStateSummary().entityCount ?? -1) === 0,
      null,
      { timeout: timeoutMs },
    );
  } else {
    await page.waitForFunction(
      () => {
        const txt = document.querySelector('[data-testid="status-sel-badge"]')?.textContent || '';
        return /\b0 obj\b/.test(txt);
      },
      null,
      { timeout: timeoutMs },
    );
  }
}

/**
 * Windows-safe recursive directory removal with retry/backoff for Edge profile handles.
 */
export async function safeRmDir(dirPath, { maxAttempts = 12, delayMs = 250 } = {}) {
  if (!dirPath || !fs.existsSync(dirPath)) return;
  for (let i = 0; i < maxAttempts; i++) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch (err) {
      if (i === maxAttempts - 1) return;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

/**
 * Build a Windows-safe isolated process.env without duplicate case-colliding keys
 * (e.g., `LocalAppData` vs `LOCALAPPDATA`, `Temp` vs `TEMP`) which can otherwise
 * leak host user paths into child PowerShell/Node processes!
 */
export function buildIsolatedWindowsEnv(overrides = {}) {
  const overrideLower = new Set(Object.keys(overrides).map((k) => k.toLowerCase()));
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!overrideLower.has(k.toLowerCase())) {
      out[k] = v;
    }
  }
  for (const [k, v] of Object.entries(overrides)) {
    out[k] = v;
  }
  return out;
}

/**
 * Own the context before the first fallible setup step. Even a failed navigation,
 * evidence capture or close must leave a final count and the original failure.
 */
export async function withAcademyPage(browser, baseUrl, options, run, capture) {
  const { origin, hostname } = new URL(baseUrl);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) {
    throw new Error('Academy requires a loopback server');
  }
  const external = (url) => /^https?:$/.test(url.protocol) && url.origin !== origin;
  const errors = [];
  let requests = 0;
  let result;
  const context = await browser.newContext({ ...options, serviceWorkers: 'block' });
  try {
    context.on('request', (req) => {
      if (external(new URL(req.url()))) requests++;
    });
    await context.route(external, (route) => route.abort());
    await context.routeWebSocket('**/*', (socket) => {
      requests++;
      return socket.close();
    });
    const page = await context.newPage();
    const guards = await attachDesk2dPageGuards(page);
    const network = await academyNetwork(page, origin);
    await page.goto(baseUrl + '/', { waitUntil: 'load' });
    await waitForDesk2dReady(page, { requireTestHooks: true });
    result = await run({ context, page, guards, network });
  } catch (error) {
    errors.push(error);
  }
  try {
    await capture?.(context);
  } catch (error) {
    errors.push(error);
  }
  let closed = false;
  try {
    await context.close();
    closed = true;
  } catch (error) {
    errors.push(new Error(`Academy context closure unconfirmed: ${error}`, { cause: error }));
  }
  console.log(`Academy: external requests=${requests}, context closure=${closed ? 'confirmed' : 'unconfirmed'}`);
  if (requests) errors.push(new Error(`Academy must not contact external services (${requests} requests)`));
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, errors.map(String).join(' | '), { cause: errors[0] });
  return result;
}

// A working loopback server does not imply navigator.onLine. Change only this page's
// reported network state, and require Chromium itself to notify the app.
async function academyNetwork(page, origin) {
  const session = await page.context().newCDPSession(page);
  const expected = [];
  let events;
  async function change(online) {
    const type = online ? 'online' : 'offline';
    expected.push(type);
    const timeout = 5000;
    await events.evaluate((observer, ms) => observer.arm(ms), timeout);
    // Zero latency and unlimited throughput clear the override on an isolated host.
    await session.send('Network.overrideNetworkState', {
      offline: !online, connectionType: online ? 'wifi' : 'none',
      latency: 1, downloadThroughput: 10_000_000, uploadThroughput: 10_000_000,
    });
    // The host timer only bounds an unresponsive renderer. The page measures the event.
    let timer;
    const actual = await Promise.race([
      events.evaluate(async (observer) => ({
        timely: await observer.result, log: observer.log, online: navigator.onLine,
      })),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeout); }),
    ]).finally(() => clearTimeout(timer));
    if (!actual?.timely) throw new Error(`Timeout ${timeout}ms waiting for Academy browser event: ${type}`);
    if (actual.online !== online || actual.log.join() !== expected.join()) {
      throw new Error(`Academy expected ${expected}, observed ${JSON.stringify(actual)}`);
    }
    console.log(`Academy: browser ${type}, navigator.onLine=${actual.online}`);
  }

  async function checkPoster() {
    await page.waitForFunction(() => {
      const img = document.querySelector('[data-testid="academy-play"] img');
      return img && img.complete && img.naturalWidth > 0;
    }, null, { timeout: 6000 });
    const img = await page.locator('[data-testid="academy-play"] img').evaluate((el) => ({
      src: el.src, w: el.naturalWidth, h: el.naturalHeight,
    }));
    if (!img.src || new URL(img.src).origin !== origin || new URL(page.url()).origin !== origin) throw new Error('Poster must be self-hosted');
    if (img.w < 320 || img.h < 180) throw new Error('Poster must be a real image');
    if (await page.locator('iframe').count()) throw new Error('No embedded player before a click');
  }

  return {
    async start() {
      // Install after the last reload. Even a machine starting online must prove a real transition.
      events = await page.evaluateHandle(() => {
        const log = [];
        let notify;
        for (const type of ['offline', 'online']) {
          window.addEventListener(type, (event) => {
            if (!event.isTrusted || navigator.onLine !== (type === 'online')) return;
            log.push(type);
            notify?.();
          });
        }
        return {
          log,
          arm(ms) {
            // Arm before CDP so a synchronous transition counts. A delayed timeout
            // callback must never let a late event win the race.
            const deadline = performance.now() + ms;
            this.result = new Promise((resolve) => {
              const timer = setTimeout(() => {
                notify = null;
                resolve(false);
              }, ms);
              notify = () => {
                clearTimeout(timer);
                notify = null;
                resolve(performance.now() < deadline);
              };
            });
          },
        };
      });
      if (await page.evaluate(() => navigator.onLine)) await change(false);
      await change(true);
    },
    async checkLine() {
      await page.getByTestId('academy-play').waitFor({ state: 'visible', timeout: 5000 });
      if (await page.getByTestId('academy-offline').count()) throw new Error('Unexpected offline message online');
      await checkPoster();
      const title = await page.getByTestId('academy-film-title').innerText();
      if (!/LINE/.test(title)) throw new Error('Expected the LINE film');
      await change(false);
      await page.getByTestId('academy-offline').waitFor();
      if (!(await page.getByTestId('academy-exercise').isVisible()) ||
          !(await page.getByTestId('academy-film-title').isVisible()) ||
          (await page.getByTestId('academy-film-title').innerText()) !== title ||
          await page.getByTestId('academy-play').count() ||
          await page.locator('.academy-poster img').count()) {
        throw new Error('Offline LINE must keep its title and exercise without Play or a poster');
      }
      await change(true);
      await page.getByTestId('academy-offline').waitFor({ state: 'detached', timeout: 5000 });
      await page.getByTestId('academy-play').waitFor();
      await checkPoster();
    },
  };
}
