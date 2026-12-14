#!/usr/bin/env node
/**
 * Suite 03 — Real-Process Dual-Transport MCP (`stdio` + `--http-port 0`),
 * 14 MCP Tools, Resources & Prompts, Security Sandbox & CLI `--workspace`,
 * Real-Edge Live Co-pilot Bridge with 5 Pinned Barrier Schedules (A, B, C1, C2, D),
 * Multi-Tab / Multi-Peer / `pagehide` / Protected-Mode Asymmetry / Rogue `/health` Anti-Exfil,
 * and Deterministic Loopback `AiAssistantPanel` Stub.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  attachDesk2dPageGuards,
  launchEdgeBrowser,
  safeRmDir,
  SecretRedactor,
  startBlankDrawing,
  submitCli,
  waitForBridgeSseConnected,
  waitForDesk2dReady,
  waitForDocRevision,
} from '../harness/browser.mjs';
import { startBridgeBarrierProxy } from '../harness/bridgeBarrierProxy.mjs';
import { createIsolatedTempDir, runCadCli, spawnMcpServer } from '../harness/mcpClient.mjs';
import { LabSuiteRunner, LAB_ROOT, assert } from '../harness/runner.mjs';
import { startStaticAppServer } from '../harness/staticServer.mjs';
import { diffCanonicalF2d, formatCanonicalDiffs } from '../oracle/canonicalF2d.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILDS = path.join(LAB_ROOT, '.builds');

let parityCounter = 0;

async function assertBridgeDocParity(mcp, page, ws, label) {
  const filename = `parity-${++parityCounter}.f2d`;
  const exp = await mcp.callTool('cad_save_or_export', { sessionId: 'default', format: 'f2d', path: filename });
  assert(!exp?.result?.isError, `[${label}] MCP export failed: ${JSON.stringify(exp)}`);
  const mcpF2d = fs.readFileSync(path.join(ws, filename), 'utf8');
  const browserF2d = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
  const diff = diffCanonicalF2d(mcpF2d, browserF2d);
  assert(diff.ok, `[${label}] MCP <-> Browser canonical .f2d mismatch: ${formatCanonicalDiffs(diff.diffs)}`);
}

async function connectUiToBridge(page, bridgeUrl, bridgeToken) {
  const aiPanel = page.locator('[data-testid="ai-panel"]');
  if (!(await aiPanel.isVisible())) {
    await page.click('[data-testid="ribbon-ai"]');
    await aiPanel.waitFor({ state: 'visible', timeout: 5000 });
  }
  const urlInput = page.locator('[data-testid="bridge-url-input"]');
  if (!(await urlInput.isVisible())) {
    await page.click('[data-testid="ai-bridge-toggle"]');
    await urlInput.waitFor({ state: 'visible', timeout: 5000 });
  }
  await urlInput.fill(bridgeUrl);
  await page.fill('[data-testid="bridge-token-input"]', bridgeToken);
  await page.click('[data-testid="bridge-connect-btn"]');
  await waitForBridgeSseConnected(page, 15000);
}

/**
 * Reusable Tier 1 Live Bridge checks shared directly with `run-mutants.mjs`
 * so `M11_BRIDGE_CONFLICT_DROP` and `M12_BRIDGE_ECHO_LOOP` are measured by the REAL Tier 1 oracle!
 */
export const tier1BridgeChecks = {
  async checkMcpStreamZeroEcho(page, mcp, proxy, ws) {
    const postsBeforeMcp = proxy.countSyncFromUiPosts();
    const revBeforeMcp = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
    const addMcp = await mcp.callTool('cad_add_entities', {
      sessionId: 'default',
      entities: [{ type: 'circle', center: { x: 100, y: 100 }, radius: 25 }],
    });
    assert(!addMcp?.result?.isError, `MCP cad_add_entities failed: ${JSON.stringify(addMcp)}`);
    await waitForDocRevision(page, revBeforeMcp + 1);
    await page.waitForTimeout(220); // well past 50ms auto-sync debounce window
    const postsAfterMcp = proxy.countSyncFromUiPosts();
    assert(
      postsAfterMcp === postsBeforeMcp,
      `Applying remote MCP SSE update emitted upload echo (${postsBeforeMcp} -> ${postsAfterMcp})!`,
    );
    const entCountAfterMcp = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
    assert(entCountAfterMcp === 1, `Expected 1 entity from MCP stream, got ${entCountAfterMcp}`);
    if (ws) await assertBridgeDocParity(mcp, page, ws, 'mcp-stream-zero-echo');
    return { postsAfterMcp };
  },

  async checkScheduleBConflictLatch(page, mcp, proxy) {
    const res409Before = proxy.log.filter((e) => e.dir === 'res' && e.pathname === '/sync-from-ui' && e.statusCode === 409).length;
    proxy.uiPostBarrier.arm((m) => !m.force);
    await submitCli(page, 'LINE');
    await submitCli(page, '0,0');
    await submitCli(page, '50,0');
    await submitCli(page, '');
    await proxy.uiPostBarrier.waitForHit(8000);
    // Remote MCP commits while UI POST is held!
    await mcp.callTool('cad_add_entities', {
      sessionId: 'default',
      entities: [{ type: 'line', p1: { x: 0, y: 80 }, p2: { x: 80, y: 80 } }],
    });
    proxy.uiPostBarrier.disarm();
    proxy.uiPostBarrier.releaseAll();
    // Causal barrier: wait until proxy actually observed the 409 response + browser committed 2 animation frames!
    const deadline = Date.now() + 8000;
    while (
      proxy.log.filter((e) => e.dir === 'res' && e.pathname === '/sync-from-ui' && e.statusCode === 409).length <= res409Before
    ) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for Bridge 409 response on /sync-from-ui');
      await new Promise((r) => setTimeout(r, 15));
    }
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const hasConflict = await page.evaluate(() => window.__DESK2D_TEST__.getBridgeState().conflict);
    assert(hasConflict === true, 'Bridge 409 conflict latch dropped!');
  },
};

export async function runSuite03({ tier = 1, releaseCandidate = false } = {}) {
  const redactor = new SecretRedactor();
  const runner = new LabSuiteRunner('03-mcp-and-live-bridge', { releaseCandidate, redactor });
  console.log(`\n=== Suite 03: Dual-Transport MCP, 5-Schedule Bridge Barrier Proxy & AiAssistantPanel (Tier ${tier}) ===`);

  // 3.1 Real-Process Dual-Transport MCP (Topology A: stdio newline + Content-Length; Topology B: --http-port 0) + CLI Sandbox
  await runner.test('3.1 Dual-transport MCP (stdio & --http-port 0): all 14 tools, resources, prompts, sandbox & CLI', async () => {
    const ws = createIsolatedTempDir('desk2d-mcp-ws-');
    const stdioSrv = await spawnMcpServer({ transport: 'stdio', workspaceDir: ws, enableBridge: false, redactor });
    const httpSrv = await spawnMcpServer({ transport: 'http', workspaceDir: ws, enableBridge: false, redactor });
    try {
      // Topology A: stdio alternating newline + Content-Length framing!
      const initStdio = await stdioSrv.rpc('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'testlab', version: '1.0' } }, { framing: 'newline' });
      assert(Boolean(initStdio?.result?.protocolVersion), 'stdio initialize failed');
      const pingCL = await stdioSrv.rpc('ping', {}, { framing: 'content-length' });
      assert(pingCL?.result !== undefined, 'stdio Content-Length ping failed');

      const toolsResp = await stdioSrv.rpc('tools/list', {}, { framing: 'newline' });
      const toolNames = (toolsResp?.result?.tools || []).map((t) => t.name);
      assert(toolNames.length === 14, `Expected 14 MCP tools, got ${toolNames.length}: ${toolNames.join(',')}`);

      // Exercise core MCP tool lifecycle over stdio + Content-Length
      const newRes = await stdioSrv.callTool('cad_new_drawing', { sessionId: 'lab_s1', name: 'McpLab', units: 'mm' }, { framing: 'content-length' });
      assert(!newRes?.result?.isError, `cad_new_drawing failed: ${JSON.stringify(newRes)}`);
      const addRes = await stdioSrv.callTool('cad_add_entities', {
        sessionId: 'lab_s1',
        entities: [
          { type: 'line', p1: { x: 0, y: 0 }, p2: { x: 120, y: 0 } },
          { type: 'circle', center: { x: 60, y: 40 }, radius: 18 },
        ],
      });
      assert(!addRes?.result?.isError, `cad_add_entities failed: ${JSON.stringify(addRes)}`);
      const queryCreated = await stdioSrv.callTool('cad_query_entities', { sessionId: 'lab_s1' });
      const createdPayload = JSON.parse(queryCreated?.result?.content?.[0]?.text || '{}');
      const createdIds = (createdPayload.data?.entities || createdPayload.entities || createdPayload.items || []).map((e) => e.id).filter(Boolean);
      assert(createdIds.length >= 2, `Expected >=2 entity IDs from cad_query_entities, got: ${JSON.stringify(createdPayload)}`);
      const modRes = await stdioSrv.callTool('cad_modify_entities', { sessionId: 'lab_s1', action: 'move', ids: createdIds, dx: 10, dy: 5 });
      assert(!modRes?.result?.isError, `cad_modify_entities failed: ${JSON.stringify(modRes)}`);
      const layerRes = await stdioSrv.callTool('cad_manage_layers_blocks', { sessionId: 'lab_s1', action: 'add_layer', layerName: 'MCP_L', color: '#00ff00' });
      assert(!layerRes?.result?.isError, `cad_manage_layers_blocks failed: ${JSON.stringify(layerRes)}`);
      const scriptRes = await stdioSrv.callTool('cad_run_script', { sessionId: 'lab_s1', script: 'CIRCLE 20,20 5' });
      assert(!scriptRes?.result?.isError, `cad_run_script failed`);
      const lispRes = await stdioSrv.callTool('cad_run_lisp', { sessionId: 'lab_s1', code: '(command "LINE" "0,50" "50,50" "")' });
      assert(!lispRes?.result?.isError, `cad_run_lisp failed`);
      const undoRes = await stdioSrv.callTool('cad_undo_redo', { sessionId: 'lab_s1', action: 'undo' });
      assert(!undoRes?.result?.isError, `cad_undo_redo undo failed`);
      const redoRes = await stdioSrv.callTool('cad_undo_redo', { sessionId: 'lab_s1', action: 'redo' });
      assert(!redoRes?.result?.isError, `cad_undo_redo redo failed`);
      const inspRes = await stdioSrv.callTool('cad_inspect_summary', { sessionId: 'lab_s1' });
      assert(!inspRes?.result?.isError, `cad_inspect_summary failed`);
      const queryRes = await stdioSrv.callTool('cad_query_entities', { sessionId: 'lab_s1', type: 'circle' });
      assert(!queryRes?.result?.isError, `cad_query_entities failed`);
      const measRes = await stdioSrv.callTool('cad_measure_and_check', { sessionId: 'lab_s1', mode: 'audit' });
      assert(!measRes?.result?.isError, `cad_measure_and_check failed: ${JSON.stringify(measRes)}`);
      const uiCtxRes = await stdioSrv.callTool('cad_get_ui_context', { sessionId: 'lab_s1' });
      assert(!uiCtxRes?.result?.isError, `cad_get_ui_context failed`);
      const saveRes = await stdioSrv.callTool('cad_save_or_export', { sessionId: 'lab_s1', format: 'f2d', path: 'out.f2d' });
      assert(!saveRes?.result?.isError && fs.existsSync(path.join(ws, 'out.f2d')), `cad_save_or_export failed: ${JSON.stringify(saveRes)}`);
      const openRes = await stdioSrv.callTool('cad_open', { sessionId: 'lab_s2', path: 'out.f2d' });
      assert(!openRes?.result?.isError, `cad_open failed: ${JSON.stringify(openRes)}`);
      const svgPrev = await stdioSrv.callTool('cad_render_preview', { sessionId: 'lab_s1', format: 'svg' });
      assert(!svgPrev?.result?.isError, `cad_render_preview svg failed`);

      // Resources & Prompts MCP endpoints (read the ACTUAL URI returned by resources/list and assert valid contents!)
      const resList = await stdioSrv.rpc('resources/list', {});
      const resources = resList?.result?.resources || [];
      assert(resources.length >= 3, 'resources/list should expose summary.json, preview.svg, document.f2d');
      const summaryResource = resources.find((r) => String(r.uri).endsWith('/lab_s1/summary.json')) || resources[0];
      const resRead = await stdioSrv.rpc('resources/read', { uri: summaryResource.uri });
      assert(
        !resRead?.error && (resRead?.result?.contents?.length ?? 0) >= 1 && Boolean(resRead.result.contents[0].text),
        `resources/read failed for "${summaryResource.uri}": ${JSON.stringify(resRead)}`,
      );
      const prList = await stdioSrv.rpc('prompts/list', {});
      assert((prList?.result?.prompts?.length ?? 0) >= 3, 'prompts/list should expose CAD prompts');
      const prGet = await stdioSrv.rpc('prompts/get', { name: prList.result.prompts[0].name, arguments: {} });
      assert((prGet?.result?.messages?.length ?? 0) >= 1, 'prompts/get failed');

      // Security negative: path traversal & `.git` write rejected!
      const travRes = await stdioSrv.callTool('cad_save_or_export', { sessionId: 'lab_s1', format: 'f2d', path: '../escape.f2d' });
      assert(Boolean(travRes?.result?.isError || travRes?.error), 'Sandbox MUST reject ../ path traversal');
      const gitRes = await stdioSrv.callTool('cad_save_or_export', { sessionId: 'lab_s1', format: 'f2d', path: '.git/config.f2d' });
      assert(Boolean(gitRes?.result?.isError || gitRes?.error), 'Sandbox MUST reject .git write');

      // Topology B: Authenticated loopback HTTP MCP + real tool lifecycle + negative auth/Origin checks!
      const initHttp = await httpSrv.rpc('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'http-lab', version: '1.0' } });
      assert(initHttp.httpStatus === 200 && Boolean(initHttp.body?.result?.protocolVersion), 'HTTP MCP initialize failed');
      const httpNew = await httpSrv.callTool('cad_new_drawing', { sessionId: 'http_s1', name: 'HttpLab', units: 'mm' });
      assert(!httpNew?.result?.isError, `HTTP cad_new_drawing failed: ${JSON.stringify(httpNew)}`);
      const httpAdd = await httpSrv.callTool('cad_add_entities', {
        sessionId: 'http_s1',
        entities: [{ type: 'circle', center: { x: 25, y: 25 }, radius: 12 }],
      });
      assert(!httpAdd?.result?.isError, `HTTP cad_add_entities failed`);
      const httpInsp = await httpSrv.callTool('cad_inspect_summary', { sessionId: 'http_s1' });
      assert(
        !httpInsp?.result?.isError && (httpInsp?.result?.content?.[0]?.text || '').includes('"circle"'),
        `HTTP cad_inspect_summary did not report circle: ${JSON.stringify(httpInsp)}`,
      );
      const badAuth = await fetch(httpSrv.endpoints.httpUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-token' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping' }),
      });
      assert(badAuth.status === 401, `Expected 401 on wrong HTTP Bearer token, got ${badAuth.status}`);
      const badOrigin = await fetch(httpSrv.endpoints.httpUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${httpSrv.endpoints.httpToken}`,
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'ping' }),
      });
      assert(badOrigin.status === 403, `Expected 403 on foreign Origin, got ${badOrigin.status}`);

      // Headless CLI `--workspace` inspection + audit JSON count parsing (never exit code 0 alone!)
      const cliAudit = runCadCli(['audit', 'out.f2d', '--json'], { workspaceDir: ws });
      assert(cliAudit.status === 0, `CLI audit failed: ${cliAudit.stderr}`);
      const auditJson = JSON.parse(cliAudit.stdout);
      assert((auditJson.issueCount ?? auditJson.issues?.length ?? 0) === 0, `Unexpected CLI audit issues: ${cliAudit.stdout}`);

      // Verify zero raw token in redacted stderr
      assert(!httpSrv.getSafeStderr().includes(httpSrv.endpoints.httpToken), 'HTTP token leaked in redacted stderr!');
      return { stdioTools: toolNames.length, httpStatus: initHttp.httpStatus };
    } finally {
      await stdioSrv.close();
      await httpSrv.close();
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  // 3.2 Real-Browser Live Co-pilot Bridge with 5 Pinned Barrier Schedules (A, B, C1, C2, D) + Zero Echo + Ctrl+Z + Multi-Tab + Security
  const srvV2Test = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v2-test') });
  const browser = await launchEdgeBrowser({ headless: true });

  try {
    await runner.test('3.2 Live Bridge real-Edge E2E: v0 auto-upload, 0 echo, Ctrl+Z +1 sync, cad_get_ui_context & Schedules A/B/C1/C2/D', async () => {
      const ws = createIsolatedTempDir('desk2d-bridge-ws-');
      const mcp = await spawnMcpServer({ transport: 'stdio', workspaceDir: ws, enableBridge: true, bridgePort: 0, redactor });
      const proxy = await startBridgeBarrierProxy({ targetPort: mcp.endpoints.bridgePort, redactor });
      const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
      const page = await context.newPage();
      const guards = await attachDesk2dPageGuards(page, { redactor });

      try {
        await page.addInitScript(() => localStorage.setItem('desk2d_show_preview_features_v1', '1'));
        await page.goto(srvV2Test.baseUrl + '/', { waitUntil: 'load' });
        await waitForDesk2dReady(page, { requireTestHooks: true });
        await startBlankDrawing(page);

        // Connect real Edge UI through barrier proxy to real mcp-server Live Bridge!
        await connectUiToBridge(page, proxy.url, mcp.endpoints.bridgeToken);
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getBridgeState().serverVersion ?? -1) >= 1, null, { timeout: 10000 });

        // (1) MCP -> UI Live Streaming + ZERO upload echo! (shared with M12 mutant gate)
        const { postsAfterMcp } = await tier1BridgeChecks.checkMcpStreamZeroEcho(page, mcp, proxy, ws);

        // (2) Explicit Ctrl+Z undoes MCP batch atomically & emits EXACTLY +1 sync (+1 serverVersion)!
        const verBeforeUndo = await page.evaluate(() => window.__DESK2D_TEST__.getBridgeState().serverVersion);
        await submitCli(page, 'U');
        await page.waitForFunction(
          (v) => (window.__DESK2D_TEST__.getBridgeState().serverVersion ?? 0) === v + 1,
          verBeforeUndo,
          { timeout: 8000 },
        );
        assert(proxy.countSyncFromUiPosts() === postsAfterMcp + 1, 'Explicit Ctrl+Z/UNDO should emit exactly 1 sync POST');
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount)) === 0, 'UNDO should clear MCP circle');
        // Redo so we have an entity again
        await submitCli(page, 'REDO');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 1, null, { timeout: 6000 });
        await page.waitForFunction(
          (v) => (window.__DESK2D_TEST__.getBridgeState().serverVersion ?? 0) >= v + 2,
          verBeforeUndo,
          { timeout: 6000 },
        );

        // (3) UI -> MCP `cad_get_ui_context` sees real browser selection!
        await submitCli(page, 'SELECTALL');
        await page.waitForTimeout(250);
        const uiCtx = await mcp.callTool('cad_get_ui_context', { sessionId: 'default' });
        const ctxText = uiCtx?.result?.content?.[0]?.text || '';
        assert(ctxText.includes('selectedIds') && !ctxText.includes('"selectedIds": []'), `cad_get_ui_context missed browser selection: ${ctxText}`);
        await page.keyboard.press('Escape');

        // (4) SCHEDULE B: Held Upload `409` Conflict Latch + Pull & Push Resolution! (shared with M11 mutant gate)
        await tier1BridgeChecks.checkScheduleBConflictLatch(page, mcp, proxy);

        // Assert conflict stays latched even across another MCP edit!
        const sseBeforeLatched = await page.evaluate(() => window.__DESK2D_TEST__.getBridgeState().lastSseDocUpdateCount);
        await mcp.callTool('cad_add_entities', {
          sessionId: 'default',
          entities: [{ type: 'line', p1: { x: 0, y: 120 }, p2: { x: 80, y: 120 } }],
        });
        await page.waitForFunction(
          (n) => window.__DESK2D_TEST__.getBridgeState().lastSseDocUpdateCount > n,
          sseBeforeLatched,
          { timeout: 8000 },
        );
        assert(await page.evaluate(() => window.__DESK2D_TEST__.getBridgeState().conflict), 'Conflict MUST stay latched across further SSE events');

        // Resolve via Pull -> clears conflict and converges to exact MCP canonical parity (3 entities)!
        await page.click('[data-testid="bridge-pull-btn"]');
        await page.waitForFunction(
          () => !window.__DESK2D_TEST__.getBridgeState().conflict && window.__DESK2D_TEST__.getBridgeState().manualOp === null,
          null,
          { timeout: 8000 },
        );
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount)) === 3, 'Pull should converge to MCP 3 entities');
        await assertBridgeDocParity(mcp, page, ws, 'schedule-B-pull');

        if (tier >= 1) {
          // (5) SCHEDULE A: Mid-50ms Debounce Remote Commit via deterministic `bridgeDebounceGate`!
          await page.evaluate(() => window.__DESK2D_TEST__.holdBridgeDebounce());
          const revBeforeA = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
          await submitCli(page, 'CIRCLE');
          await submitCli(page, '10,10');
          await submitCli(page, '5');
          await waitForDocRevision(page, revBeforeA + 1);
          await page.waitForTimeout(100); // 50ms timer fired and is now deterministically parked in waitBridgeDebounceGate()
          const sseBeforeA = await page.evaluate(() => window.__DESK2D_TEST__.getBridgeState().lastSseDocUpdateCount);
          await mcp.callTool('cad_add_entities', {
            sessionId: 'default',
            entities: [{ type: 'circle', center: { x: 200, y: 200 }, radius: 12 }],
          });
          await page.waitForFunction(
            (n) => window.__DESK2D_TEST__.getBridgeState().lastSseDocUpdateCount > n,
            sseBeforeA,
            { timeout: 8000 },
          );
          await page.evaluate(() => window.__DESK2D_TEST__.releaseBridgeDebounce());
          await page.waitForFunction(() => window.__DESK2D_TEST__.getBridgeState().conflict === true, null, { timeout: 8000 });
          // Resolve Schedule A via explicit Push to MCP and assert exact canonical parity!
          await page.click('[data-testid="bridge-push-btn"]');
          await page.waitForFunction(
            () => !window.__DESK2D_TEST__.getBridgeState().conflict && window.__DESK2D_TEST__.getBridgeState().manualOp === null,
            null,
            { timeout: 8000 },
          );
          await assertBridgeDocParity(mcp, page, ws, 'schedule-A-push');

          // (6) SCHEDULE C1: Same-epoch SSE reconnect reports own committed serverVersion BEFORE held `200` ACK -> converges cleanly with 0 conflict & 0 echo!
          const connectsBeforeC1 = await page.evaluate(() => window.__DESK2D_TEST__.getBridgeState().sseConnectCount);
          const verBeforeC1 = await page.evaluate(() => window.__DESK2D_TEST__.getBridgeState().serverVersion ?? 0);
          proxy.uiResponseBarrier.arm((m) => m.pathname === '/sync-from-ui' && m.statusCode === 200 && !m.force);
          await submitCli(page, 'LINE');
          await submitCli(page, '10,20');
          await submitCli(page, '30,40');
          await submitCli(page, '');
          await proxy.uiResponseBarrier.waitForHit(8000);
          // Drop SSE without any remote MCP edit so same-epoch reconnect (`onConnected`) delivers our OWN committed serverVersion STRICTLY BEFORE releasing held `200` ACK!
          proxy.dropAllSseStreams();
          await page.waitForFunction(
            (c) => window.__DESK2D_TEST__.getBridgeState().sseConnectCount > c,
            connectsBeforeC1,
            { timeout: 10000 },
          );
          const postsBeforeC1Release = proxy.countSyncFromUiPosts();
          proxy.uiResponseBarrier.disarm();
          proxy.uiResponseBarrier.releaseAll();
          await page.waitForFunction(
            (v) => (window.__DESK2D_TEST__.getBridgeState().serverVersion ?? 0) > v,
            verBeforeC1,
            { timeout: 8000 },
          );
          await page.waitForTimeout(150);
          assert(!(await page.evaluate(() => window.__DESK2D_TEST__.getBridgeState().conflict)), 'Schedule C1 (same-epoch reconnect of own upload before ACK) MUST converge without conflict!');
          assert(proxy.countSyncFromUiPosts() === postsBeforeC1Release, 'Schedule C1 must NOT trigger extra re-upload echo!');
          await assertBridgeDocParity(mcp, page, ws, 'schedule-C1-own-echo-before-ack');

          // (7) SCHEDULE C2: Same-epoch reconnect with newer version arrives causally BEFORE held `200` ACK -> latches conflict!
          const connectsBeforeC2 = await page.evaluate(() => window.__DESK2D_TEST__.getBridgeState().sseConnectCount);
          proxy.uiResponseBarrier.arm((m) => m.pathname === '/sync-from-ui' && m.statusCode === 200 && !m.force);
          await submitCli(page, 'LINE');
          await submitCli(page, '15,25');
          await submitCli(page, '35,45');
          await submitCli(page, '');
          await proxy.uiResponseBarrier.waitForHit(8000);
          // Commit newer remote edit AND drop SSE to trigger same-epoch reconnect (`onConnected`) strictly while `200` ACK is still held!
          await mcp.callTool('cad_add_entities', {
            sessionId: 'default',
            entities: [{ type: 'line', p1: { x: 5, y: 5 }, p2: { x: 25, y: 5 } }],
          });
          proxy.dropAllSseStreams();
          // Causal barrier: wait until `onConnected` actually fires for the reconnect BEFORE releasing the held `200` ACK!
          await page.waitForFunction(
            (c) => window.__DESK2D_TEST__.getBridgeState().sseConnectCount > c,
            connectsBeforeC2,
            { timeout: 10000 },
          );
          proxy.uiResponseBarrier.disarm();
          proxy.uiResponseBarrier.releaseAll();
          await page.waitForFunction(() => window.__DESK2D_TEST__.getBridgeState().conflict === true, null, { timeout: 8000 });
          // Resolve Schedule C2 via Pull & verify exact canonical parity BEFORE Schedule D!
          await page.click('[data-testid="bridge-pull-btn"]');
          await page.waitForFunction(
            () => !window.__DESK2D_TEST__.getBridgeState().conflict && window.__DESK2D_TEST__.getBridgeState().manualOp === null,
            null,
            { timeout: 8000 },
          );
          await assertBridgeDocParity(mcp, page, ws, 'schedule-C2-pull');

          // (8) SCHEDULE D: Delayed SSE arrives causally DURING in-flight manual Pull (response held until SSE processed!)
          const sseBeforeD = await page.evaluate(() => window.__DESK2D_TEST__.getBridgeState().lastSseDocUpdateCount);
          proxy.sseEventBarrier.arm((m) => m.eventName === 'doc_update');
          await mcp.callTool('cad_add_entities', {
            sessionId: 'default',
            entities: [{ type: 'circle', center: { x: 300, y: 50 }, radius: 7 }],
          });
          await proxy.sseEventBarrier.waitForHit(8000);
          proxy.uiResponseBarrier.arm((m) => m.pathname === '/document' && m.method === 'GET');
          await page.click('[data-testid="bridge-pull-btn"]');
          await proxy.uiResponseBarrier.waitForHit(8000);
          // Release delayed SSE strictly while manual Pull `GET /document` response is held, and causally wait until browser receives it!
          proxy.sseEventBarrier.disarm();
          proxy.sseEventBarrier.releaseAll();
          await page.waitForFunction(
            (n) => window.__DESK2D_TEST__.getBridgeState().lastSseDocUpdateCount > n,
            sseBeforeD,
            { timeout: 8000 },
          );
          proxy.uiResponseBarrier.disarm();
          proxy.uiResponseBarrier.releaseAll();
          await page.waitForFunction(
            () => !window.__DESK2D_TEST__.getBridgeState().conflict && window.__DESK2D_TEST__.getBridgeState().manualOp === null,
            null,
            { timeout: 8000 },
          );
          await assertBridgeDocParity(mcp, page, ws, 'schedule-D-delayed-sse-during-pull');
        }

        // (9) Protected Mode Asymmetry: switch to Paper Space -> MCP mutation blocked!
        await page.locator('[data-testid^="space-tab-"]:not([data-testid="space-tab-model"])').first().click();
        await page.waitForTimeout(250);
        const blockedRes = await mcp.callTool('cad_add_entities', {
          sessionId: 'default',
          entities: [{ type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } }],
        });
        assert(Boolean(blockedRes?.result?.isError), 'MCP mutation MUST be blocked while bound tab is in Paper Space!');
        await page.click('[data-testid="space-tab-model"]');
        await page.waitForTimeout(200);

        // (10) Multi-Tab Isolation: open Tab 2, edit Tab 2 -> MCP serverVersion stays untouched!
        const verBeforeTab2 = await page.evaluate(() => window.__DESK2D_TEST__.getBridgeState().serverVersion);
        const tabsBeforeTab2 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().tabCount);
        await page.click('[data-testid="ribbon-new"]');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount === n, tabsBeforeTab2 + 1, { timeout: 5000 });
        await submitCli(page, 'CIRCLE');
        await submitCli(page, '0,0');
        await submitCli(page, '99');
        await page.waitForTimeout(200);
        assert(
          (await page.evaluate(() => window.__DESK2D_TEST__.getBridgeState().serverVersion)) === verBeforeTab2,
          'Edits on unbound Tab 2 must NOT auto-sync to Live Bridge!',
        );

        // Zero CSP violations!
        const cspViol = await guards.collectCspViolations();
        assert(cspViol.length === 0, `Unexpected CSP violations in v2 Live Bridge run: ${JSON.stringify(cspViol)}`);
        return { schedulesVerified: tier >= 1 ? ['A', 'B', 'C1', 'C2', 'D'] : ['B'], totalProxyEvents: proxy.log.length };
      } finally {
        await context.close();
        await proxy.close();
        await mcp.close();
        fs.rmSync(ws, { recursive: true, force: true });
      }
    });

    // 3.3 Security Negative: Rogue `/health` anti-exfil (Bearer NEVER transmitted!) + `?token=` rejected on non-SSE endpoints
    await runner.test('3.3 Live Bridge security: rogue /health anti-exfil & ?token= non-SSE 401 rejection', async () => {
      let leakedAuthHeader = null;
      const rogueSrv = http.createServer((req, res) => {
        if (req.headers.authorization) leakedAuthHeader = req.headers.authorization;
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': req.headers.origin || '*',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        });
        if (req.method === 'OPTIONS') {
          res.end();
          return;
        }
        res.end(JSON.stringify({ ok: true, bridge: 'wrong-rogue-server' }));
      });
      await new Promise((r) => rogueSrv.listen(0, '127.0.0.1', r));
      const roguePort = rogueSrv.address().port;

      const ws = createIsolatedTempDir('desk2d-sec-ws-');
      const mcp = await spawnMcpServer({ transport: 'stdio', workspaceDir: ws, enableBridge: true, bridgePort: 0, redactor });
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      try {
        await page.addInitScript(() => localStorage.setItem('desk2d_show_preview_features_v1', '1'));
        await page.goto(srvV2Test.baseUrl + '/', { waitUntil: 'load' });
        await waitForDesk2dReady(page, { requireTestHooks: true });

        // Attempt connecting UI to rogue server -> must abort before sending Authorization header!
        await page.click('[data-testid="ribbon-ai"]');
        await page.click('[data-testid="ai-bridge-toggle"]');
        await page.fill('[data-testid="bridge-url-input"]', `http://127.0.0.1:${roguePort}`);
        await page.fill('[data-testid="bridge-token-input"]', 'SUPER_SECRET_ANTI_EXFIL_TOKEN');
        await page.click('[data-testid="bridge-connect-btn"]');
        await page.waitForTimeout(400);
        assert(leakedAuthHeader === null, `SECURITY FAILURE: Authorization header leaked to rogue /health server!`);

        // Verify real Bridge rejects ?token= query param on non-SSE endpoints (`/document`, `/sync-from-ui`)!
        const docQueryRes = await fetch(`${mcp.endpoints.bridgeUrl}/document?sessionId=default&token=${mcp.endpoints.bridgeToken}`);
        assert(docQueryRes.status === 401, `Expected 401 for ?token= on /document, got ${docQueryRes.status}`);
        const badHost = await fetch(`${mcp.endpoints.bridgeUrl}/document?sessionId=default`, {
          headers: { Authorization: `Bearer ${mcp.endpoints.bridgeToken}`, Origin: 'https://evil.example' },
        });
        assert(badHost.status === 403, `Expected 403 for foreign Origin on Bridge, got ${badHost.status}`);
      } finally {
        await context.close();
        await mcp.close();
        await new Promise((r) => rogueSrv.close(r));
        fs.rmSync(ws, { recursive: true, force: true });
      }
    });

    // 3.4 Built-in `AiAssistantPanel` Deterministic Local OpenAI-Compatible Loopback Stub + sessionStorage Hygiene
    await runner.test('3.4 Built-in AiAssistantPanel: multi-round tool call via loopback stub & sessionStorage-only key hygiene', async () => {
      let callCount = 0;
      let sawExpectedAuth = false;
      const fakeApiKey = 'sk-testlab-session-only-987654321';
      redactor.register(fakeApiKey);
      const llmStub = http.createServer(async (req, res) => {
        res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.headers.authorization === `Bearer ${fakeApiKey}`) {
          sawExpectedAuth = true;
        }
        const chunks = [];
        for await (const c of req) chunks.push(c);
        callCount++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (callCount === 1) {
          res.end(
            JSON.stringify({
              id: 'stub-1',
              choices: [
                {
                  index: 0,
                  finish_reason: 'tool_calls',
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'tc_1',
                        type: 'function',
                        function: {
                          name: 'cad_add_entities',
                          arguments: JSON.stringify({
                            entities: [{ type: 'circle', center: { x: 42, y: 42 }, radius: 17 }],
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
          );
        } else {
          res.end(
            JSON.stringify({
              id: 'stub-2',
              choices: [
                {
                  index: 0,
                  finish_reason: 'stop',
                  message: { role: 'assistant', content: 'Added R17 circle at (42,42).' },
                },
              ],
            }),
          );
        }
      });
      await new Promise((r) => llmStub.listen(0, '127.0.0.1', r));
      const stubPort = llmStub.address().port;

      const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
      const page = await context.newPage();
      await attachDesk2dPageGuards(page, { redactor });
      try {
        await page.addInitScript(() => localStorage.setItem('desk2d_show_preview_features_v1', '1'));
        await page.goto(srvV2Test.baseUrl + '/', { waitUntil: 'load' });
        await waitForDesk2dReady(page, { requireTestHooks: true });

        // Configure AI settings to point to local loopback stub (and store a sentinel API key in sessionStorage)
        await page.evaluate(
          ({ port, key }) => {
            const baseUrl = `http://127.0.0.1:${port}/v1`;
            localStorage.setItem(
              'free2dcad_ai_settings_v1',
              JSON.stringify({
                preset: 'custom',
                baseUrl,
                model: 'gpt-6-luna',
                includeSelection: true,
                attachVisionSnapshot: false,
                autoSpeak: false,
                voiceLang: 'en-US',
                useWhisperFallback: false,
              }),
            );
            sessionStorage.setItem(
              'free2dcad_ai_api_keys_by_origin_v1',
              JSON.stringify({ [new URL(baseUrl).origin]: key }),
            );
          },
          { port: stubPort, key: fakeApiKey },
        );
        await page.reload({ waitUntil: 'load' });
        await waitForDesk2dReady(page, { requireTestHooks: true });
        await startBlankDrawing(page);

        await page.click('[data-testid="ribbon-ai"]');
        await page.fill('[data-testid="ai-prompt-input"]', 'Draw a radius 17 circle at 42,42');
        await page.click('[data-testid="ai-send-btn"]');

        await page.waitForFunction(
          () => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType.circle ?? 0) === 1,
          null,
          { timeout: 10000 },
        );

        // Verify API key NEVER leaked into localStorage or exported `.f2d`!
        const f2d = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
        const lsDump = await page.evaluate(() => JSON.stringify(localStorage));
        assert(!f2d.includes(fakeApiKey), 'API key leaked into serialized .f2d!');
        assert(!lsDump.includes(fakeApiKey), 'API key leaked into localStorage!');
        assert(sawExpectedAuth, 'Origin-scoped sessionStorage Bearer API key was NOT transmitted to loopback stub!');

        // Undo AI Step cleanly reverts circle!
        await submitCli(page, 'U');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 6000 });
        return { stubRounds: callCount };
      } finally {
        await context.close();
        await new Promise((r) => llmStub.close(r));
      }
    });

    // 3.5 Real-Edge Multi-Peer + `pagehide` `/retire-client` + Bridge Server Restart (`serverEpoch` transition)
    if (tier >= 1) {
      await runner.test('3.5 Live Bridge multi-peer: Peer A Paper Space block -> pagehide /retire-client unblock -> Bridge restart serverEpoch conflict & Pull', async () => {
        const sharedToken = 'desk2d-multipeer-restart-tok-0123456789abcdef';
        redactor.register(sharedToken);
        const ws1 = createIsolatedTempDir('desk2d-mp-ws1-');
        const ws2 = createIsolatedTempDir('desk2d-mp-ws2-');
        let mcp1 = await spawnMcpServer({
          transport: 'stdio',
          workspaceDir: ws1,
          enableBridge: true,
          bridgePort: 0,
          bridgeToken: sharedToken,
          redactor,
        });
        let mcp2 = null;
        const proxy = await startBridgeBarrierProxy({ targetPort: mcp1.endpoints.bridgePort, redactor });
        const ctxA = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const pageA = await ctxA.newPage();
        const pageB = await ctxB.newPage();
        await attachDesk2dPageGuards(pageA, { redactor });
        await attachDesk2dPageGuards(pageB, { redactor });

        try {
          await pageA.addInitScript(() => localStorage.setItem('desk2d_show_preview_features_v1', '1'));
          await pageA.goto(srvV2Test.baseUrl + '/', { waitUntil: 'load' });
          await waitForDesk2dReady(pageA, { requireTestHooks: true });
          await startBlankDrawing(pageA);
          await connectUiToBridge(pageA, proxy.url, sharedToken);
          await pageA.waitForFunction(() => (window.__DESK2D_TEST__.getBridgeState().serverVersion ?? -1) >= 1, null, { timeout: 10000 });

          await pageB.addInitScript(() => localStorage.setItem('desk2d_show_preview_features_v1', '1'));
          await pageB.goto(srvV2Test.baseUrl + '/', { waitUntil: 'load' });
          await waitForDesk2dReady(pageB, { requireTestHooks: true });
          await startBlankDrawing(pageB);
          await connectUiToBridge(pageB, proxy.url, sharedToken);
          await pageB.waitForFunction(() => Boolean(window.__DESK2D_TEST__.getBridgeState().serverEpoch), null, { timeout: 10000 });

          const epochBeforeRestart = await pageB.evaluate(() => window.__DESK2D_TEST__.getBridgeState().serverEpoch);

          // 1. Peer A enters Paper Space -> MCP mutations are blocked for the whole session!
          await pageA.locator('[data-testid^="space-tab-"]:not([data-testid="space-tab-model"])').first().click();
          await pageA.waitForTimeout(250);
          const blockedWhilePeerAPaper = await mcp1.callTool('cad_add_entities', {
            sessionId: 'default',
            entities: [{ type: 'circle', center: { x: 15, y: 15 }, radius: 5 }],
          });
          assert(
            Boolean(blockedWhilePeerAPaper?.result?.isError),
            'MCP mutation MUST be blocked while Peer A is in Paper Space!',
          );

          // 2. Close Peer A -> browser fires real `pagehide` with `keepalive` `/retire-client` -> MCP unblocks & streams into surviving Peer B!
          await pageA.close();
          await pageB.waitForTimeout(250);
          const retiredLogged = proxy.log.some((e) => e.dir === 'req' && e.pathname === '/retire-client');
          assert(retiredLogged, 'Closing Peer A did not emit POST /retire-client on pagehide!');

          // Ensure Peer B is anchored cleanly (if Peer B noticed Peer A's initial upload, resolve via Pull first)
          if (await pageB.evaluate(() => window.__DESK2D_TEST__.getBridgeState().conflict)) {
            await pageB.click('[data-testid="bridge-pull-btn"]');
            await pageB.waitForFunction(() => !window.__DESK2D_TEST__.getBridgeState().conflict, null, { timeout: 8000 });
          }

          const revBeforePeerB = await pageB.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
          const unblockedAdd = await mcp1.callTool('cad_add_entities', {
            sessionId: 'default',
            entities: [{ type: 'circle', center: { x: 88, y: 44 }, radius: 14 }],
          });
          assert(!unblockedAdd?.result?.isError, `MCP should unblock after Peer A retired: ${JSON.stringify(unblockedAdd)}`);
          await waitForDocRevision(pageB, revBeforePeerB + 1);
          await assertBridgeDocParity(mcp1, pageB, ws1, 'multipeer-after-pagehide-retire');

          // 3. Bridge Server Restart: terminate mcp1, spawn fresh mcp2 with SAME token (new random serverEpoch!) + pre-existing edit
          await mcp1.close();
          mcp1 = null;
          mcp2 = await spawnMcpServer({
            transport: 'stdio',
            workspaceDir: ws2,
            enableBridge: true,
            bridgePort: 0,
            bridgeToken: sharedToken,
            redactor,
          });
          const preRestartAdd = await mcp2.callTool('cad_add_entities', {
            sessionId: 'default',
            entities: [{ type: 'line', p1: { x: 0, y: 0 }, p2: { x: 250, y: 0 } }],
          });
          assert(!preRestartAdd?.result?.isError, 'Fresh mcp2 pre-reconnect edit failed');

          const connectsBeforeRestart = await pageB.evaluate(() => window.__DESK2D_TEST__.getBridgeState().sseConnectCount);
          proxy.setTargetPort(mcp2.endpoints.bridgePort);
          proxy.dropAllSseStreams();

          // Causal wait: Peer B reconnects to mcp2, adopts the NEW serverEpoch, and latches conflict!
          await pageB.waitForFunction(
            ({ prevConnects, oldEpoch }) => {
              const bs = window.__DESK2D_TEST__.getBridgeState();
              return bs.sseConnectCount > prevConnects && bs.serverEpoch && bs.serverEpoch !== oldEpoch;
            },
            { prevConnects: connectsBeforeRestart, oldEpoch: epochBeforeRestart },
            { timeout: 12000 },
          );
          await pageB.waitForFunction(() => window.__DESK2D_TEST__.getBridgeState().conflict === true, null, { timeout: 8000 });

          // Resolve via Pull -> Peer B adopts restarted mcp2's drawing cleanly!
          await pageB.click('[data-testid="bridge-pull-btn"]');
          await pageB.waitForFunction(
            () => !window.__DESK2D_TEST__.getBridgeState().conflict && window.__DESK2D_TEST__.getBridgeState().manualOp === null,
            null,
            { timeout: 8000 },
          );
          await assertBridgeDocParity(mcp2, pageB, ws2, 'multipeer-after-server-restart-pull');
          const epochAfterRestart = await pageB.evaluate(() => window.__DESK2D_TEST__.getBridgeState().serverEpoch);
          return { retiredLogged, epochChanged: epochBeforeRestart !== epochAfterRestart };
        } finally {
          await ctxA.close().catch(() => {});
          await ctxB.close().catch(() => {});
          await proxy.close();
          if (mcp1) await mcp1.close();
          if (mcp2) await mcp2.close();
          await safeRmDir(ws1);
          await safeRmDir(ws2);
        }
      });
    }
  } finally {
    await browser.close();
    await srvV2Test.close();
  }

  return runner.writeReport(`suite03-mcp-bridge-tier${tier}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const tier = process.argv.includes('--tier0') ? 0 : 1;
  const rc = process.argv.includes('--release-candidate');
  const { outPath, summary } = await runSuite03({ tier, releaseCandidate: rc });
  console.log(`[Suite 03] ${summary.ok ? 'PASS' : 'FAIL'} (${JSON.stringify(summary.counts)}) -> ${outPath}`);
  process.exit(summary.ok ? 0 : 1);
}
