/**
 * Unified 3-Mode Luna (`gpt-6-luna`) Governance Engine (Shared across Modes 2A, 2B, and 2C).
 *
 * Enforces hard code-level budgets & safety guards (NEVER relies on prompt compliance):
 *   - 1 in-flight action (Mode 2A)
 *   - maxActions (default 40 — counts individual tool_calls in Mode 2C too!)
 *   - maxImages (default 8)
 *   - maxTokens (default 30,000) & maxUsdSpend (default $0.50)
 *   - maxWallSec (default 300s)
 *   - maxConsecutiveNoOps (3) & identical (action, rev) loop abort (3)
 *   - maxModalSteps (4 -> auto-Escape + anomaly)
 *   - Luna NEVER emits PASS/FAIL — only `report_anomaly` + `finish`!
 */

export const DEFAULT_LUNA_BUDGET = {
  maxActions: 40,
  maxImages: 8,
  maxTokens: 30000,
  maxUsdSpend: 0.5,
  maxWallSec: 300,
  maxConsecutiveNoOps: 3,
  maxModalSteps: 4,
  // Conservative default rate estimate ($/1M tokens) for cheap Luna-class model
  usdPer1MTokensIn: 0.25,
  usdPer1MTokensOut: 1.0,
};

export class LunaGovernance {
  constructor(budget = {}) {
    this.budget = { ...DEFAULT_LUNA_BUDGET, ...budget };
    this.startedAt = Date.now();
    this.actionsUsed = 0;
    this.imagesUsed = 0;
    this.promptTokens = 0;
    this.completionTokens = 0;
    this.consecutiveNoOps = 0;
    this.modalOpenSteps = 0;
    this.lastActionSignature = null;
    this.identicalLoopCount = 0;
    this.anomalies = [];
    this.abortReason = null;
  }

  get totalTokens() {
    return this.promptTokens + this.completionTokens;
  }

  get estimatedUsd() {
    return (
      (this.promptTokens / 1_000_000) * this.budget.usdPer1MTokensIn +
      (this.completionTokens / 1_000_000) * this.budget.usdPer1MTokensOut
    );
  }

  get elapsedSec() {
    return (Date.now() - this.startedAt) / 1000;
  }

  checkWallClock() {
    if (this.elapsedSec > this.budget.maxWallSec) {
      this.abortReason = `Wall-clock budget exceeded (${this.elapsedSec.toFixed(1)}s > ${this.budget.maxWallSec}s)`;
    }
    return this.abortReason;
  }

  consumeActions(count = 1) {
    this.checkWallClock();
    if (this.abortReason) return { ok: false, reason: this.abortReason };
    if (this.actionsUsed + count > this.budget.maxActions) {
      this.abortReason = `Action budget exceeded (${this.actionsUsed} + ${count} > ${this.budget.maxActions})`;
      return { ok: false, reason: this.abortReason };
    }
    this.actionsUsed += count;
    return { ok: true, remaining: this.budget.maxActions - this.actionsUsed };
  }

  consumeImage() {
    if (this.imagesUsed + 1 > this.budget.maxImages) {
      return { ok: false, reason: `Image budget exceeded (${this.imagesUsed}/${this.budget.maxImages})` };
    }
    this.imagesUsed += 1;
    return { ok: true, remaining: this.budget.maxImages - this.imagesUsed };
  }

  recordTokenUsage({ promptTokens = 0, completionTokens = 0 } = {}) {
    this.promptTokens += Math.max(0, Number(promptTokens) || 0);
    this.completionTokens += Math.max(0, Number(completionTokens) || 0);
    if (this.totalTokens > this.budget.maxTokens) {
      this.abortReason = `Token budget exceeded (${this.totalTokens} > ${this.budget.maxTokens})`;
    } else if (this.estimatedUsd > this.budget.maxUsdSpend) {
      this.abortReason = `USD spend cap exceeded ($${this.estimatedUsd.toFixed(4)} > $${this.budget.maxUsdSpend})`;
    }
    return { ok: !this.abortReason, reason: this.abortReason };
  }

  recordStepOutcome({ actionKey, prevRev, nextRev, openModal }) {
    if (prevRev === nextRev) {
      this.consecutiveNoOps += 1;
      if (this.consecutiveNoOps >= this.budget.maxConsecutiveNoOps) {
        this.abortReason = `Aborted after ${this.consecutiveNoOps} consecutive no-op actions`;
      }
    } else {
      this.consecutiveNoOps = 0;
    }

    const sig = `${actionKey}|${prevRev}`;
    if (sig === this.lastActionSignature) {
      this.identicalLoopCount += 1;
      if (this.identicalLoopCount >= 3) {
        this.abortReason = `Aborted on 3x identical (action, rev) loop: ${actionKey}`;
      }
    } else {
      this.lastActionSignature = sig;
      this.identicalLoopCount = 1;
    }

    let autoEscapeNeeded = false;
    if (openModal) {
      this.modalOpenSteps += 1;
      if (this.modalOpenSteps > this.budget.maxModalSteps) {
        autoEscapeNeeded = true;
        this.anomalies.push({
          source: 'harness_modal_guard',
          expected: `Modal "${openModal}" closed within ${this.budget.maxModalSteps} steps`,
          observed: `Modal remained open for ${this.modalOpenSteps} steps; triggered auto-Escape`,
          stepRef: this.actionsUsed,
        });
        this.modalOpenSteps = 0;
      }
    } else {
      this.modalOpenSteps = 0;
    }

    return { abortReason: this.abortReason, autoEscapeNeeded };
  }

  addAnomaly(anomaly) {
    this.anomalies.push({ ...anomaly, ts: Date.now() });
  }

  snapshot() {
    return {
      actionsUsed: this.actionsUsed,
      maxActions: this.budget.maxActions,
      imagesUsed: this.imagesUsed,
      maxImages: this.budget.maxImages,
      promptTokens: this.promptTokens,
      completionTokens: this.completionTokens,
      totalTokens: this.totalTokens,
      estimatedUsd: Number(this.estimatedUsd.toFixed(5)),
      elapsedSec: Number(this.elapsedSec.toFixed(2)),
      abortReason: this.abortReason,
      anomalyCount: this.anomalies.length,
    };
  }
}

/**
 * Strict failure classification after deterministic 0-LLM 3x replay:
 *   - 'product'  : Fails oracle AND reproduces consistently (>= 2/3) while product is NOT proven healthy
 *                  by Producer reference verification (or reference check itself also fails) -> escalate to Tier 1!
 *   - 'harness'  : Harness crash, timeout, or non-deterministic replay (1/3 flaky)
 *   - 'operator' : Operator budget/loop abort, malformed tool call, OR deterministic consumer plan error
 *                  where Producer reference verification confirms the product itself is healthy (`referenceOracleOk === true`)!
 */
export function classifyMissionOutcome({
  oracleOk,
  replayPasses,
  replayTotal,
  harnessError,
  abortReason,
  referenceOracleOk = null,
}) {
  const reproducibleFail = replayTotal > 0 && replayTotal - replayPasses >= Math.ceil((2 * replayTotal) / 3);
  if (harnessError) {
    // If the mission timed out reproducibly AND the mode's own product reference check ALSO failed,
    // attribute it to a reproducible product defect rather than hiding it as a harness timeout!
    if (reproducibleFail && referenceOracleOk === false) return 'product';
    return 'harness';
  }
  if (oracleOk) return 'pass';
  if (abortReason && /budget|no-op|loop|operator/i.test(abortReason)) return 'operator';
  if (replayTotal > 0) {
    const replayFails = replayTotal - replayPasses;
    if (replayFails >= Math.ceil((2 * replayTotal) / 3)) {
      // Distinguish deterministic consumer mistake (product passes reference check) from real product bug!
      if (referenceOracleOk === true) return 'operator';
      return 'product';
    }
    if (replayFails > 0) return 'harness';
  }
  return 'operator';
}

/**
 * Canary Batch Validator: ANY missed bug-canary or broken pass-canary aborts the batch!
 */
export function validateCanaryBatch(canaryResults) {
  const failures = [];
  for (const c of canaryResults) {
    if (c.kind === 'known_pass' && !c.oracleOk) {
      failures.push(`Canary "${c.taskId}" (known_pass) unexpectedly failed!`);
    }
    if (c.kind === 'known_bug' && c.oracleOk) {
      failures.push(`Canary "${c.taskId}" (known_bug) was MISSED by oracle/operator — batch invalidated!`);
    }
  }
  return { ok: failures.length === 0, failures };
}
