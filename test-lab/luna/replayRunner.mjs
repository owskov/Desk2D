#!/usr/bin/env node
/**
 * Standalone 0-LLM 3x Deterministic Replay Runner.
 * Takes any saved `*_luna-3mode-pilot.json` report and replays Mode 2A (`actionLog`),
 * Mode 2B (MCP `toolCallsLog`), and Mode 2C (captured sanitized completions via `chatProxy`)
 * 3 times with ZERO live LLM calls, grading EXCLUSIVELY against frozen Producer manifests
 * and verifying exact canonical `.f2d` parity across all 3 replay runs!
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchEdgeBrowser, SecretRedactor } from '../harness/browser.mjs';
import { LAB_ROOT, assert } from '../harness/runner.mjs';
import { startStaticAppServer } from '../harness/staticServer.mjs';
import { runMode2AMission, runMode2BMission, runMode2CMission } from './pilotRunner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILDS = path.join(LAB_ROOT, '.builds');

async function main() {
  const idx = process.argv.indexOf('--report');
  if (idx < 0 || !process.argv[idx + 1]) {
    console.error('Usage: node test-lab/luna/replayRunner.mjs --report <pilot-report.json>');
    process.exit(1);
  }
  const reportPath = path.resolve(process.argv[idx + 1]);
  const saved = JSON.parse(fs.readFileSync(reportPath, 'utf8').replace(/^\uFEFF/, ''));
  assert(Boolean(saved?.missions?.mode2A && saved?.missions?.mode2B && saved?.missions?.mode2C), 'Invalid pilot report structure');

  const plan = {
    model: `${saved.model || 'gpt-6-luna'} (0-LLM replay)`,
    mode2A: { actions: (saved.missions.mode2A.actionLog || []).map((a) => a.input) },
    mode2B: {
      toolCalls: (saved.missions.mode2B.toolCallsLog || []).map((t) => ({ name: t.name, arguments: t.arguments })),
    },
    mode2C: {
      completions: saved.missions.mode2C.capturedCompletions || [],
    },
  };
  const redactor = new SecretRedactor();
  const srvV1Test = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v1-test') });
  const srvV2Test = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v2-test') });
  const browser = await launchEdgeBrowser({ headless: true });
  try {
    const r2a = await runMode2AMission({
      browser,
      srvUrl: srvV1Test.baseUrl,
      plan,
      redactor,
      executionSource: 'zero_llm_replay',
    });
    const r2b = await runMode2BMission({
      browser,
      srvUrl: srvV2Test.baseUrl,
      plan,
      redactor,
      executionSource: 'zero_llm_replay',
    });
    const r2c = await runMode2CMission({
      browser,
      srvUrl: srvV2Test.baseUrl,
      plan,
      redactor,
      executionSource: 'zero_llm_replay',
    });
    const ok =
      r2a.oracleOk &&
      r2a.replayPasses === 3 &&
      r2b.oracleOk &&
      r2b.replayPasses === 3 &&
      r2c.oracleOk &&
      r2c.replayPasses === 3;
    console.log(
      `[0-LLM Replay] ${ok ? 'PASS' : 'FAIL'} — 2A=${r2a.oracleOk ? 'PASS' : 'FAIL'}(${r2a.replayPasses}/3), 2B=${r2b.oracleOk ? 'PASS' : 'FAIL'}(${r2b.replayPasses}/3), 2C=${r2c.oracleOk ? 'PASS' : 'FAIL'}(${r2c.replayPasses}/3)`,
    );
    process.exit(ok ? 0 : 1);
  } finally {
    await browser.close();
    await srvV1Test.close();
    await srvV2Test.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
