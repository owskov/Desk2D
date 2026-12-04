/**
 * Mode 2A — Hardened Idempotent `{seq, rev}` UI Protocol Bridge for Luna (`gpt-6-luna`).
 *
 * Security & Determinism Guarantees (enforced in code, never prompt):
 *   - Strict discriminated action union; unknown keys REJECTED.
 *   - Runner owns fixture paths (resolved by `fixtureId`), navigation, credentials, and final oracle verdict.
 *   - Composite observation `rev` covers `{docRevision, cmdRevision, overlayRevision, activeSpace, cameraHash, focusTarget, openModal, pendingNativeDialog, bridgeState}`.
 *   - Exact concurrency semantics:
 *       * duplicate `seq` while in flight -> `{ status: 'in_flight_duplicate' }`
 *       * completed `seq` with identical payload -> cached `{ seq, status, rev, observation }`
 *       * completed `seq` with DIFFERENT payload -> `{ status: 'seq_payload_conflict' }`
 *       * stale `rev` -> `{ status: 'stale_rev', observation }` (action NOT executed!)
 *       * ambiguous/lost-ACK error -> forces `observe()` before next `act()`!
 *   - Supports BOTH fiducial-calibrated `pick_world` AND capped `pick_screen` (paired with 1:1 `cursor_crop_256`)
 *     so Luna can expose real hit-test & snap-radius bugs!
 *   - Complete recorded `actionLog` replays 3x deterministically with ZERO LLM calls!
 */
import crypto from 'node:crypto';
import { submitCli } from '../harness/browser.mjs';
import { LunaGovernance } from './governance.mjs';

const ALLOWED_ACT_KINDS = new Set([
  'cli',
  'pick_world',
  'pick_screen',
  'hover_world',
  'grip',
  'drag_box',
  'click',
  'fill',
  'key',
  'dialog_answer',
  'upload',
]);

const ALLOWED_KEYS = new Set([
  'Enter', 'Escape', 'Tab', 'Backspace', 'Delete', 'Space',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'F1', 'F3', 'F5', 'F7', 'F8', 'F10',
  'Control+z', 'Control+y', 'Control+a', 'Control+s', 'Alt+n',
]);

const ALLOWED_CONTROLS = {
  'cli-input': '[data-testid="cli-input"]',
  'ribbon-new': '[data-testid="ribbon-new"]',
  'ribbon-save': '[data-testid="ribbon-save"]',
  'ribbon-dwg': '[data-testid="ribbon-dwg"]',
  'ribbon-pdf': '[data-testid="ribbon-pdf"]',
  'ribbon-undo': '[data-testid="ribbon-undo"]',
  'ribbon-settings': '[data-testid="ribbon-settings"]',
  'ribbon-help': '[data-testid="ribbon-help"]',
  'ribbon-ai': '[data-testid="ribbon-ai"]',
  'layer-add-input': '[data-testid="layer-add-input"]',
  'layer-add-btn': '[data-testid="layer-add-btn"]',
  'space-tab-model': '[data-testid="space-tab-model"]',
  'space-tab-Layout1': '[data-testid="space-tab-Layout1"]',
  'file-open-input': '[data-testid="file-open-input"]',
  'bridge-push-btn': '[data-testid="bridge-push-btn"]',
  'bridge-pull-btn': '[data-testid="bridge-pull-btn"]',
};

function validateKeys(obj, allowedKeys, label) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error(`${label} must be a JSON object`);
  }
  const unknown = Object.keys(obj).filter((k) => !allowedKeys.includes(k));
  if (unknown.length > 0) {
    throw new Error(`${label} rejected unknown keys: ${unknown.join(', ')}`);
  }
}

export class LunaUiBridge {
  constructor(page, guards, {
    governance = new LunaGovernance(),
    fixtureRegistry = {}, // fixtureId -> absolute path (owned by runner!)
    fiducialTransform = null, // optional calibrated affine `worldToCss(wx, wy)`
  } = {}) {
    this.page = page;
    this.guards = guards;
    this.governance = governance;
    this.fixtureRegistry = fixtureRegistry;
    this.fiducialTransform = fiducialTransform;

    this.inFlightSeq = null;
    this.completedBySeq = new Map(); // seq -> { payloadHash, result }
    this.mustObserveBeforeAct = false;
    this.finished = false;
    this.actionLog = [];
    this.lastCursorCss = { x: 200, y: 200 };
    this.screenPickCount = 0;
    this.maxScreenPicks = 10;
  }

  async observe(params = {}) {
    validateKeys(params, ['image'], 'observe');
    const imageMode = params.image ?? 'none';
    if (!['none', 'cursor_crop_256', 'canvas'].includes(imageMode)) {
      throw new Error(`Invalid observe.image="${imageMode}"`);
    }

    const raw = await this.page.evaluate(() => {
      const s = window.__DESK2D_TEST__?.getStateSummary();
      const panes = window.__DESK2D_TEST__?.getPaneRects?.() ?? [];
      const activeEl = document.activeElement;
      const focusTarget = activeEl
        ? activeEl.getAttribute('data-testid') || activeEl.tagName.toLowerCase()
        : 'none';
      const viewport = document.querySelector('[data-testid="cad-viewport"]')?.getBoundingClientRect();
      return {
        s,
        panes,
        focusTarget,
        viewportRect: viewport
          ? { x: Math.round(viewport.x), y: Math.round(viewport.y), w: Math.round(viewport.width), h: Math.round(viewport.height) }
          : null,
      };
    });

    const s = raw.s;
    const camHash = s?.camera ? `${s.camera.x.toFixed(1)},${s.camera.y.toFixed(1)},${s.camera.zoom.toFixed(4)}` : '0';
    const bridgeHash = s?.bridgeState
      ? `${s.bridgeState.status}:${s.bridgeState.serverVersion ?? 'n'}:${s.bridgeState.conflict ? 1 : 0}`
      : 'off';
    const pendingDlg = this.guards.telemetry.pendingNativeDialog;

    const revSource = [
      s?.docRevision ?? 0,
      s?.cmdRevision ?? 0,
      s?.overlayRevision ?? 0,
      s?.activeSpace ?? 'model',
      camHash,
      raw.focusTarget,
      s?.openModal ?? 'none',
      pendingDlg ? pendingDlg.message : 'none',
      bridgeHash,
    ].join('|');
    const rev = crypto.createHash('sha1').update(revSource).digest('hex').slice(0, 12);

    let imageBase64 = null;
    if (imageMode !== 'none') {
      const imgCap = this.governance.consumeImage();
      if (!imgCap.ok) {
        return { status: 'image_budget_exceeded', reason: imgCap.reason, rev };
      }
      const vp = raw.viewportRect;
      if (vp) {
        if (imageMode === 'cursor_crop_256') {
          const cx = Math.max(vp.x, Math.min(vp.x + vp.w - 256, Math.round(vp.x + this.lastCursorCss.x - 128)));
          const cy = Math.max(vp.y, Math.min(vp.y + vp.h - 256, Math.round(vp.y + this.lastCursorCss.y - 128)));
          const buf = await this.page.screenshot({ clip: { x: cx, y: cy, width: Math.min(256, vp.w), height: Math.min(256, vp.h) } });
          imageBase64 = buf.toString('base64');
        } else {
          const buf = await this.page.screenshot({ clip: { x: vp.x, y: vp.y, width: vp.w, height: vp.h } });
          imageBase64 = buf.toString('base64');
        }
      }
    }

    this.mustObserveBeforeAct = false;
    return {
      rev,
      activeSpace: s?.activeSpace ?? 'model',
      activeLayer: s?.activeLayer ?? '0',
      activeCommand: s?.activeCommand ?? null,
      last5Logs: (s?.lastLogs || []).slice(-5),
      selectionCount: s?.selectionIds?.length ?? 0,
      entityCount: s?.entityCount ?? 0,
      entityCountsByType: s?.entityCountsByType ?? {},
      entityCountsByLayer: s?.entityCountsByLayer ?? {},
      openModal: s?.openModal ?? null,
      pendingNativeDialog: pendingDlg,
      snapMarker: s?.overlayState?.snap ?? null,
      activeGrip: s?.overlayState?.activeGrip ?? null,
      focusTarget: raw.focusTarget,
      paneBounds: raw.panes,
      controls: Object.keys(ALLOWED_CONTROLS),
      consoleErrors: this.guards.telemetry.consoleErrors.slice(-3),
      pageErrors: this.guards.telemetry.pageErrors.slice(-3),
      budget: this.governance.snapshot(),
      ...(imageBase64 ? { imageBase64, imageMode } : {}),
    };
  }

  async _worldToPagePt(wx, wy, paneId = 0) {
    const vp = await this.page.locator('[data-testid="cad-viewport"]').boundingBox();
    if (!vp) throw new Error('cad-viewport not visible');
    let local;
    if (this.fiducialTransform && paneId === 0) {
      local = this.fiducialTransform.worldToCss(wx, wy);
    } else {
      local = await this.page.evaluate(({ x, y, p }) => window.__DESK2D_TEST__.worldToScreen(x, y, p), { x: wx, y: wy, p: paneId });
    }
    if (!local) throw new Error(`Could not map world (${wx},${wy}) in pane ${paneId}`);
    this.lastCursorCss = { x: local.x, y: local.y };
    return { x: vp.x + local.x, y: vp.y + local.y };
  }

  async act(params) {
    validateKeys(params, ['seq', 'rev', 'input'], 'act');
    const { seq, rev, input } = params;
    if (!Number.isInteger(seq) || seq < 1) throw new Error('act.seq must be a positive integer');
    if (typeof rev !== 'string' || !rev) throw new Error('act.rev must be a non-empty revision string');
    if (!input || typeof input !== 'object' || !ALLOWED_ACT_KINDS.has(input.kind)) {
      throw new Error(`Invalid act.input.kind="${input?.kind}"`);
    }

    const payloadHash = crypto.createHash('sha1').update(JSON.stringify(input)).digest('hex');

    // Concurrency rule 1: duplicate in-flight seq (checked & reserved SYNCHRONOUSLY before first await!)
    if (this.inFlightSeq === seq) {
      return { seq, status: 'in_flight_duplicate' };
    }
    if (this.inFlightSeq !== null) {
      return { seq, status: 'busy_another_action_in_flight', inFlightSeq: this.inFlightSeq };
    }
    // Concurrency rule 2 & 3: completed seq with identical vs conflicting payload
    if (this.completedBySeq.has(seq)) {
      const prev = this.completedBySeq.get(seq);
      if (prev.payloadHash === payloadHash) {
        return prev.result;
      }
      return { seq, status: 'seq_payload_conflict', error: `seq ${seq} already completed with a different payload` };
    }

    // Reserve inFlightSeq synchronously BEFORE any await so concurrent calls with same/other seq cannot race!
    this.inFlightSeq = seq;
    try {
      // Concurrency rule 4: ambiguous/lost-ACK recovery requires fresh observe() first
      if (this.mustObserveBeforeAct) {
        const obs = await this.observe({ image: 'none' });
        return { seq, status: 'observe_required_after_ambiguous_outcome', rev: obs.rev, observation: obs };
      }

      const currentObs = await this.observe({ image: 'none' });
      if (rev !== currentObs.rev) {
        return { seq, status: 'stale_rev', rev: currentObs.rev, observation: currentObs };
      }

      const bud = this.governance.consumeActions(1);
      if (!bud.ok) {
        return { seq, status: 'budget_aborted', reason: bud.reason, rev: currentObs.rev, observation: currentObs };
      }

      await this._executeInput(input);
      this.actionLog.push({ seq, input });
      const nextObs = await this.observe({ image: 'none' });
      const stepCheck = this.governance.recordStepOutcome({
        actionKey: `${input.kind}:${JSON.stringify(input)}`,
        prevRev: currentObs.rev,
        nextRev: nextObs.rev,
        openModal: nextObs.openModal,
      });
      if (stepCheck.autoEscapeNeeded) {
        await this.page.keyboard.press('Escape');
      }
      const result = {
        seq,
        status: stepCheck.abortReason ? 'aborted' : 'ok',
        ...(stepCheck.abortReason ? { reason: stepCheck.abortReason } : {}),
        rev: nextObs.rev,
        observation: nextObs,
      };
      this.completedBySeq.set(seq, { payloadHash, result });
      return result;
    } catch (err) {
      this.mustObserveBeforeAct = true;
      return { seq, status: 'error', error: err?.message || String(err) };
    } finally {
      this.inFlightSeq = null;
    }
  }

  async _executeInput(input) {
    switch (input.kind) {
      case 'cli':
        validateKeys(input, ['kind', 'text'], 'input.cli');
        await submitCli(this.page, String(input.text));
        break;
      case 'pick_world': {
        validateKeys(input, ['kind', 'paneId', 'x', 'y'], 'input.pick_world');
        const pt = await this._worldToPagePt(input.x, input.y, input.paneId ?? 0);
        await this.page.mouse.move(pt.x, pt.y, { steps: 4 });
        await this.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        await this.page.mouse.click(pt.x, pt.y);
        await this.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        break;
      }
      case 'pick_screen': {
        validateKeys(input, ['kind', 'paneId', 'xCss', 'yCss'], 'input.pick_screen');
        if (this.screenPickCount >= this.maxScreenPicks) {
          throw new Error(`pick_screen cap exceeded (${this.maxScreenPicks})`);
        }
        this.screenPickCount += 1;
        const vp = await this.page.locator('[data-testid="cad-viewport"]').boundingBox();
        if (!vp) throw new Error('cad-viewport not visible');
        const clampedX = Math.max(2, Math.min(vp.w - 2, Number(input.xCss)));
        const clampedY = Math.max(2, Math.min(vp.h - 2, Number(input.yCss)));
        this.lastCursorCss = { x: clampedX, y: clampedY };
        await this.page.mouse.move(vp.x + clampedX, vp.y + clampedY, { steps: 4 });
        await this.page.mouse.click(vp.x + clampedX, vp.y + clampedY);
        break;
      }
      case 'hover_world': {
        validateKeys(input, ['kind', 'paneId', 'x', 'y'], 'input.hover_world');
        const pt = await this._worldToPagePt(input.x, input.y, input.paneId ?? 0);
        await this.page.mouse.move(pt.x, pt.y, { steps: 4 });
        break;
      }
      case 'grip': {
        validateKeys(input, ['kind', 'fromWorld', 'toWorld', 'paneId'], 'input.grip');
        const p1 = await this._worldToPagePt(input.fromWorld.x, input.fromWorld.y, input.paneId ?? 0);
        const p2 = await this._worldToPagePt(input.toWorld.x, input.toWorld.y, input.paneId ?? 0);
        await this.page.mouse.click(p1.x, p1.y); // click #1 arms grip
        await this.page.mouse.move(p2.x, p2.y, { steps: 6 });
        await this.page.mouse.click(p2.x, p2.y); // click #2 commits grip
        break;
      }
      case 'drag_box': {
        validateKeys(input, ['kind', 'paneId', 'fromWorld', 'toWorld', 'speed'], 'input.drag_box');
        const p1 = await this._worldToPagePt(input.fromWorld.x, input.fromWorld.y, input.paneId ?? 0);
        const p2 = await this._worldToPagePt(input.toWorld.x, input.toWorld.y, input.paneId ?? 0);
        const steps = input.speed === 'fast' ? 1 : input.speed === 'slow' ? 20 : 8;
        await this.page.mouse.move(p1.x, p1.y);
        await this.page.mouse.down();
        await this.page.mouse.move(p2.x, p2.y, { steps });
        await this.page.mouse.up();
        break;
      }
      case 'click': {
        validateKeys(input, ['kind', 'controlId'], 'input.click');
        const sel = ALLOWED_CONTROLS[input.controlId];
        if (!sel) throw new Error(`Unknown controlId "${input.controlId}"`);
        await this.page.locator(sel).first().click();
        break;
      }
      case 'fill': {
        validateKeys(input, ['kind', 'controlId', 'text'], 'input.fill');
        const sel = ALLOWED_CONTROLS[input.controlId];
        if (!sel) throw new Error(`Unknown controlId "${input.controlId}"`);
        await this.page.locator(sel).first().fill(String(input.text));
        break;
      }
      case 'key': {
        validateKeys(input, ['kind', 'key'], 'input.key');
        if (!ALLOWED_KEYS.has(input.key)) throw new Error(`Key "${input.key}" not in allowlist`);
        await this.page.keyboard.press(input.key);
        break;
      }
      case 'dialog_answer': {
        validateKeys(input, ['kind', 'decision'], 'input.dialog_answer');
        if (!['accept', 'dismiss'].includes(input.decision)) throw new Error('decision must be accept|dismiss');
        this.guards.setNextNativeDialogDecision(input.decision);
        break;
      }
      case 'upload': {
        validateKeys(input, ['kind', 'controlId', 'fixtureId'], 'input.upload');
        const sel = ALLOWED_CONTROLS[input.controlId];
        const absPath = this.fixtureRegistry[input.fixtureId];
        if (!sel) throw new Error(`Unknown controlId "${input.controlId}"`);
        if (!absPath) throw new Error(`Unknown fixtureId "${input.fixtureId}"`);
        await this.page.setInputFiles(sel, absPath);
        break;
      }
    }
  }

  reportAnomaly(params) {
    validateKeys(params, ['expected', 'observed', 'stepRef'], 'report_anomaly');
    this.governance.addAnomaly(params);
    return { recorded: true, totalAnomalies: this.governance.anomalies.length };
  }

  async finish(params) {
    validateKeys(params, ['rev'], 'finish');
    this.finished = true;
    const obs = await this.observe({ image: 'none' });
    return { status: 'finished', rev: obs.rev, note: 'Final PASS/FAIL verdict is computed solely by the independent oracle.' };
  }
}

/**
 * Deterministic 0-LLM Replay for Mode 2A: replays recorded `actionLog` against a fresh page!
 */
export async function replayMode2AActionLog(page, guards, actionLog, opts = {}) {
  const bridge = new LunaUiBridge(page, guards, opts);
  for (const step of actionLog) {
    const obs = await bridge.observe({ image: 'none' });
    const res = await bridge.act({ seq: step.seq, rev: obs.rev, input: step.input });
    if (res.status !== 'ok') {
      return { ok: false, failedAtSeq: step.seq, res };
    }
  }
  return { ok: true, stepsReplayed: actionLog.length };
}
